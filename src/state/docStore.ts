import { dedupePoints } from '../core/reference';
import type { AppState, Dimension, DimensionAnchor, Point, Polygon, ReferenceLine, Vertex } from '../types';
import { createDefaultState, defaultLayers, REGMARK_LAYER, DIMENSIONS_LAYER, newId } from '../types';
import { vertex } from '../core/vertex';
import { normalizeAllWithStats } from '../normalize';
import localforage from 'localforage';

const DOC_LIST_KEY = 'doc_list';
const CURRENT_DOC_KEY = 'current_doc_id';
const LEGACY_KEY = 'stencil_designer_autosave';
const SAVE_INTERVAL_MS = 5000;

export interface DocMetadata {
  id: string;
  name: string;
  lastModified: number;
  sizeBytes: number;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let isDirty = false;
let autosavePaused = false;

export function markDirty(): void {
  isDirty = true;
}

export function getIsDirty(): boolean {
  return isDirty;
}

export function setAutosavePaused(paused: boolean): void {
  autosavePaused = paused;
}

// Serializes every read-modify-write of the doc list. Never acquire it re-entrantly.
let listLock: Promise<unknown> = Promise.resolve();
function withListLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = listLock.then(fn, fn);
  listLock = run.catch(() => undefined);
  return run;
}

async function setList(list: DocMetadata[]): Promise<void> {
  await localforage.setItem(DOC_LIST_KEY, list);
}

export async function listDocs(): Promise<DocMetadata[]> {
  const list = await localforage.getItem<DocMetadata[]>(DOC_LIST_KEY);
  return list ?? [];
}

export async function loadDoc(id: string): Promise<AppState | null> {
  return (await loadDocWithStats(id))?.state ?? null;
}

/** Like loadDoc, but also reports how many unusable shapes were dropped while loading. */
export async function loadDocWithStats(id: string): Promise<MigrationResult | null> {
  const raw = await localforage.getItem<unknown>(`doc:${id}`);
  if (!raw) return null;
  const result = migrateStateWithStats(raw as Partial<AppState>);
  if (result.droppedShapes > 0) {
    console.warn(`loadDoc: ${result.droppedShapes} unusable shape(s) were dropped from document ${id}`);
  }
  return result;
}

/**
 * Writes a document blob and updates its list entry. Never touches the dirty flag, so it is safe
 * for writing a document that is not the one being edited. Returns false when the doc no longer exists.
 */
async function writeDocBlob(id: string, snapshot: AppState): Promise<boolean> {
  // Skip docs that no longer exist (e.g. deleted while still current) so no orphan blob is resurrected.
  const listBefore = await listDocs();
  if (!listBefore.some((d) => d.id === id)) return false;
  await localforage.setItem(`doc:${id}`, snapshot);
  await withListLock(async () => {
    const list = await listDocs();
    const idx = list.findIndex((d) => d.id === id);
    if (idx >= 0) {
      list[idx].lastModified = Date.now();
      list[idx].sizeBytes = JSON.stringify(snapshot).length;
      await setList(list);
    }
  });
  return true;
}

/** Writes a document other than the one being edited, leaving the global dirty flag untouched. */
export async function writeDoc(id: string, state: AppState): Promise<void> {
  await writeDocBlob(id, JSON.parse(JSON.stringify(state)) as AppState);
}

export async function saveDoc(id: string, state: AppState): Promise<void> {
  // The snapshot and the flag reset happen at the same synchronous point, so an edit made
  // during any later await re-sets the flag and is not lost.
  const snapshot = JSON.parse(JSON.stringify(state)) as AppState;
  isDirty = false;
  try {
    await writeDocBlob(id, snapshot);
  } catch (e) {
    isDirty = true;
    throw e;
  }
}

/**
 * crypto.randomUUID exists only in secure contexts (HTTPS or localhost), so it is undefined when the
 * app is opened over plain HTTP from another machine on the LAN. Fall back to getRandomValues,
 * which is available everywhere.
 */
export function newDocId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export async function createDoc(name?: string): Promise<DocMetadata> {
  const id = newDocId();
  const state = createDefaultState();
  await localforage.setItem(`doc:${id}`, JSON.parse(JSON.stringify(state)));
  const meta: DocMetadata = {
    id,
    name: name ?? 'Untitled',
    lastModified: Date.now(),
    sizeBytes: JSON.stringify(state).length,
  };
  await withListLock(async () => {
    const list = await listDocs();
    list.push(meta);
    await setList(list);
  });
  return meta;
}

export async function deleteDoc(id: string): Promise<void> {
  await localforage.removeItem(`doc:${id}`);
  await withListLock(async () => {
    const list = await listDocs();
    await setList(list.filter((d) => d.id !== id));
  });
}

export async function renameDoc(id: string, name: string): Promise<void> {
  await withListLock(async () => {
    const list = await listDocs();
    const meta = list.find((d) => d.id === id);
    if (meta) {
      meta.name = name;
      await setList(list);
    }
  });
}

export async function getCurrentDocId(): Promise<string | null> {
  return localforage.getItem<string>(CURRENT_DOC_KEY);
}

export async function setCurrentDocId(id: string | null): Promise<void> {
  if (id) {
    await localforage.setItem(CURRENT_DOC_KEY, id);
  } else {
    await localforage.removeItem(CURRENT_DOC_KEY);
  }
}

export async function getStorageEstimate(): Promise<{ usage: number; quota: number } | null> {
  if (!navigator.storage?.estimate) return null;
  const est = await navigator.storage.estimate();
  if (est.usage === undefined || est.quota === undefined) return null;
  return { usage: est.usage, quota: est.quota };
}

export async function migrateLegacyKey(): Promise<void> {
  await localforage.removeItem(LEGACY_KEY);
}

/** Returns baseName, or "baseName 2", "baseName 3", ... if it is already taken. */
export function uniqueDocName(docs: DocMetadata[], baseName: string): string {
  const used = new Set(docs.map((d) => d.name));
  if (!used.has(baseName)) return baseName;
  for (let i = 2; ; i++) {
    const n = `${baseName} ${i}`;
    if (!used.has(n)) return n;
  }
}

export function uniqueUntitledName(docs: DocMetadata[]): string {
  return uniqueDocName(docs, 'Untitled');
}

export function startDocAutosave(
  getDocId: () => string | null,
  getState: () => AppState,
  onError: (msg: string) => void
): () => void {
  const tick = async () => {
    const id = getDocId();
    if (isDirty && id && !autosavePaused) {
      try {
        await saveDoc(id, getState());
      } catch (e) {
        if (e instanceof DOMException && e.name === 'QuotaExceededError') {
          onError('Storage full — please download or delete documents');
        }
      }
    }
    saveTimer = setTimeout(tick, SAVE_INTERVAL_MS);
  };
  saveTimer = setTimeout(tick, SAVE_INTERVAL_MS);
  return () => {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  };
}

export async function saveDocAndStop(id: string, state: AppState): Promise<void> {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  await saveDoc(id, state);
}

// ── Schema migration (handles JSON files imported from disk as well) ──────────

/** Imported files are untrusted: keeps only usable lines with integer coordinates. */
function sanitizeReferences(raw: unknown): ReferenceLine[] {
  if (!Array.isArray(raw)) return [];
  const result: ReferenceLine[] = [];
  for (const line of raw as Array<Partial<ReferenceLine> | null>) {
    if (!line || !Array.isArray(line.points)) continue;
    const points = dedupePoints(line.points
      .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
      .map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })));
    if (points.length < 2) continue;
    result.push({ id: line.id || newId(), layer: line.layer ?? '0', points });
  }
  return result;
}

/** Newest schema this build can read. */
export const CURRENT_SCHEMA_VERSION = 8;

function cleanRing(raw: unknown): Vertex[] {
  if (!Array.isArray(raw)) return [];
  const out: Vertex[] = [];
  for (const p of raw as Array<{ x?: unknown; y?: unknown; id?: unknown } | null>) {
    if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') continue;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    out.push(vertex(p.x, p.y, typeof p.id === 'string' && p.id ? p.id : undefined));
  }
  return out;
}

/**
 * Imported files are untrusted: repairs shape structure (missing holes, non-finite or fractional
 * coordinates, missing or duplicate ids) so that normalization does not have to throw.
 * Shapes without a usable outline are dropped and counted.
 */
function sanitizeShapes(raw: unknown): { shapes: Polygon[]; dropped: number } {
  if (!Array.isArray(raw)) return { shapes: [], dropped: 0 };
  const shapes: Polygon[] = [];
  const seenIds = new Set<string>();
  let dropped = 0;
  for (const shape of raw as Array<Record<string, unknown> | null>) {
    if (!shape || typeof shape !== 'object') { dropped++; continue; }
    const outer = cleanRing(shape.outer);
    if (outer.length < 3) { dropped++; continue; }
    const holes = Array.isArray(shape.holes) ? (shape.holes as unknown[]).map(cleanRing) : [];
    let id = typeof shape.id === 'string' && shape.id ? shape.id : newId();
    if (seenIds.has(id)) id = newId();
    seenIds.add(id);
    shapes.push({ ...(shape as unknown as Polygon), id, outer, holes });
  }
  return { shapes, dropped };
}

function roundPoint(p: unknown): Point | undefined {
  const q = p as { x?: unknown; y?: unknown } | null;
  if (!q || typeof q.x !== 'number' || typeof q.y !== 'number') return undefined;
  if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) return undefined;
  return { x: Math.round(q.x), y: Math.round(q.y) };
}

/** Returns undefined when the anchor has no usable point (the dimension cannot be placed). */
function roundAnchor(a: DimensionAnchor): DimensionAnchor | undefined {
  if (a.kind === 'free') {
    const point = roundPoint(a.point);
    return point ? { ...a, point } : undefined;
  }
  const cachedPoint = roundPoint(a.cachedPoint);
  return cachedPoint ? { ...a, cachedPoint } : undefined;
}

function sanitizeDimensions(raw: unknown): { dimensions: Dimension[]; dropped: number } {
  if (!Array.isArray(raw)) return { dimensions: [], dropped: 0 };
  const dimensions: Dimension[] = [];
  let dropped = 0;
  for (const d of raw as Dimension[]) {
    if (!d || typeof d !== 'object') continue;
    const anchor1 = d.anchor1 ? roundAnchor(d.anchor1) : undefined;
    const anchor2 = d.anchor2 ? roundAnchor(d.anchor2) : undefined;
    if (!anchor1 || !anchor2) { dropped++; continue; }
    dimensions.push({ ...d, anchor1, anchor2, offset: Number.isFinite(d.offset) ? Math.round(d.offset) : 0 });
  }
  return { dimensions, dropped };
}

function sanitizeAnnotations(raw: unknown): { annotations: AppState['annotations']; dropped: number } {
  if (!Array.isArray(raw)) return { annotations: [], dropped: 0 };
  const annotations: AppState['annotations'] = [];
  let dropped = 0;
  for (const a of raw as AppState['annotations']) {
    if (!a || typeof a !== 'object') continue;
    const origin = roundPoint(a.origin);
    if (!origin) { dropped++; continue; }
    annotations.push({ ...a, origin, heightUm: Number.isFinite(a.heightUm) ? Math.round(a.heightUm) : 5000 });
  }
  return { annotations, dropped };
}

export interface MigrationResult {
  state: AppState;
  /** Shapes that could not be repaired or normalized and are missing from the state. */
  droppedShapes: number;
  /** Dimensions whose anchor points were unusable and are missing from the state. */
  droppedDimensions: number;
  /** Annotations with an unusable origin that are missing from the state. */
  droppedAnnotations: number;
}

/** Brings a stored or imported document up to the current schema and repairs it. */
export function migrateStateWithStats(s: Partial<AppState>): MigrationResult {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const v = (s as any).schemaVersion ?? 1;
  const sanitizedShapes = sanitizeShapes(s.shapes);
  let state: Partial<AppState> = {
    ...s,
    shapes: sanitizedShapes.shapes,
    layers: Array.isArray(s.layers) ? s.layers : defaultLayers(),
  };

  if (v < 2) {
    state = {
      ...createDefaultState(),
      ...state,
      layers: defaultLayers(),
      activeLayerName: '0',
      schemaVersion: 2,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      shapes: ((state.shapes as any[]) ?? []).map((p: any) => ({ ...p, layer: '0' })),
    };
  }

  if (v < 3) {
    const existingLayers = state.layers ?? defaultLayers();
    state = {
      ...state,
      schemaVersion: 3,
      layers: existingLayers.some((l) => l.name === 'REGMARK')
        ? existingLayers
        : [...existingLayers, { ...REGMARK_LAYER }],
    };
  }

  if (v < 4) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const assignIds = (ring: any[]): any[] =>
      ring.map((p: any) => (p.id ? p : vertex(p.x, p.y)));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const migratedShapes = ((state.shapes ?? []) as any[]).map((shape: any) => ({
      ...shape,
      outer: assignIds(shape.outer ?? []),
      holes: (shape.holes ?? []).map(assignIds),
    }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const migratedDims: Dimension[] = ((state as any).dimensions ?? []).map((d: any): Dimension => {
      if (d.anchor1 && d.anchor2) return d as Dimension;
      const freeAnchor = (pt: { x: number; y: number }): DimensionAnchor => ({
        kind: 'free',
        point: { x: pt.x, y: pt.y },
      });
      return {
        id: d.id,
        kind: d.kind,
        anchor1: freeAnchor(d.p1 ?? { x: 0, y: 0 }),
        anchor2: freeAnchor(d.p2 ?? { x: 0, y: 0 }),
        offset: d.offset ?? 0,
        layer: d.layer ?? 'DIMENSIONS',
        frozen: true,
      };
    });
    state = {
      ...state,
      schemaVersion: 4,
      shapes: migratedShapes,
      dimensions: migratedDims,
    };
  }

  if (v < 5) {
    const LEGACY = new Set(['REGMARK', 'OUTLINE']);
    const newLayers = (state.layers ?? []).filter((l) => !LEGACY.has(l.name));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const newShapes = ((state.shapes ?? []) as any[]).map((s: any) =>
      LEGACY.has(s.layer) ? { ...s, layer: '0' } : s
    );
    state = { ...state, schemaVersion: 5, layers: newLayers, shapes: newShapes };
  }

  if (v < 6) {
    state = { ...state, schemaVersion: 6, displayUnit: 'mm' };
  }

  if (v < 7) {
    state = { ...state, schemaVersion: 7 };
  }

  if (v < 8) {
    state = { ...state, schemaVersion: 8 };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sanitizedDims = sanitizeDimensions((state as any).dimensions);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sanitizedAnns = sanitizeAnnotations((state as any).annotations);
  const finalState = {
    ...(state as AppState),
    dimensions: sanitizedDims.dimensions,
    annotations: sanitizedAnns.annotations,
    references: sanitizeReferences(state.references),
    showReferences: state.showReferences ?? true,
  };

  const defaultApertureMap: Record<string, boolean> = {
    '0': true, REGMARK: true, OUTLINE: false, DIMENSIONS: false,
  };
  finalState.layers = finalState.layers.map((l) => {
    if (l.name === 'DIMENSIONS') return { ...DIMENSIONS_LAYER, visible: l.visible, locked: l.locked };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if ((l as any).isAperture === undefined) {
      return { ...l, isAperture: defaultApertureMap[l.name] ?? false };
    }
    return l;
  });
  if (!finalState.layers.some((l) => l.name === '0')) {
    finalState.layers = [defaultLayers()[0], ...finalState.layers];
  }
  const layerNames = new Set(finalState.layers.map((l) => l.name));
  if (
    finalState.activeLayerName === 'DIMENSIONS' ||
    !layerNames.has(finalState.activeLayerName)
  ) {
    const fallback = finalState.layers.find((l) => l.name !== 'DIMENSIONS' && l.visible);
    finalState.activeLayerName = fallback ? fallback.name : '0';
  }
  const fixLayer = <T extends { layer: string }>(o: T): T =>
    layerNames.has(o.layer) ? o : { ...o, layer: '0' };
  finalState.shapes = finalState.shapes.map(fixLayer);
  finalState.dimensions = finalState.dimensions.map(fixLayer);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  finalState.annotations = (finalState.annotations as any[]).map(fixLayer) as typeof finalState.annotations;

  finalState.references = finalState.references.map(fixLayer);
  const normalized = normalizeAllWithStats(finalState.shapes);
  finalState.shapes = normalized.polygons;

  return {
    state: finalState,
    droppedShapes: sanitizedShapes.dropped + normalized.droppedCount,
    droppedDimensions: sanitizedDims.dropped,
    droppedAnnotations: sanitizedAnns.dropped,
  };
}
