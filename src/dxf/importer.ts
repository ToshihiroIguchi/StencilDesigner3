import type { Polygon, Ring, Layer, Vertex, Annotation, Point } from '../types';
import { dedupePoints } from '../core/reference';
import { EndpointIndex } from './endpoint-index';
import { shortEdgeTest, splitExactParts } from './exact-parts';
import { recoverLoops, type LoopEdge } from './loop-recovery';
import { decodeMtext, decodePercentCodes, decodeUnicodeEscapes, estimateTextExtentUm, topLeftOffset } from './mtext';
import { newId } from '../types';
import { normalizeAllWithStats, bbox, pointInRing, hasSelfIntersection } from '../normalize';
import { dist, distSqPointToSegment } from '../core/geometry';
import { BoxIndex } from '../core/box-index';
import { vertex } from '../core/vertex';
import { aciToHex, rgbIntToHex } from './aci';
import { parseDxfLayerTable } from './layer-table';
import { sanitizeLineweight } from '../core/lineweight';
import {
  mmToUm,
  RAD2DEG,
  arcPointsMm,
  bulgeArcMm,
  expandVertsMm,
  splinePointsMm,
  ellipsePointsMm,
  type Pt,
} from '../core/curve-approx';
import { type Mat, identity, multiply, apply, OCS_MIRROR_X } from '../dwg/blocks';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import * as ClipperLib from 'clipper-lib';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DxfEntity = any;

/** A chain of segments that could not be closed into a ring. */
export interface OpenPath {
  layer: string;
  points: Point[];
  hidden?: boolean;
}

/** Source geometry; hidden items are only built when hidden objects are included. */
export interface ImportSegment { seg: [Vertex, Vertex]; layer: string; hidden?: boolean; }
export interface ImportRing { ring: Ring; layer: string; hidden?: boolean; }
export type ImportAnnotation = Annotation & { hidden?: boolean };

export interface ImportResult {
  polygons: Polygon[];
  layers: Layer[];
  ignoredCounts: Record<string, number>;
  unitName?: string;
  scale?: number;
  /** Free text annotations recovered from text entities. */
  annotations?: Annotation[];
  /** Geometry before line chaining, kept so it can be rebuilt with another gap tolerance. */
  source?: ImportSource;
  /** Lines that form no shape (open chains and degenerate outlines), offered as reference lines. */
  openPaths?: OpenPath[];
  /** How many of the dropped degenerate shapes are kept in openPaths. */
  degenerateAsPaths?: number;
  /** Number of objects the drawing hides, imported only on request. */
  hiddenCount?: number;
  /** True when the file declares no usable unit and the unit was guessed. */
  unitAssumed?: boolean;
  /** Set with unitAssumed when the file declares a unit code that is not supported. */
  unitUnsupportedCode?: number;
}

export interface ImportSource {
  segments: ImportSegment[];
  closedRings: ImportRing[];
  rawLayers: RawLayer[];
  options: BuildImportOptions;
}

export type RawLayer = Partial<Layer> & {
  name: string; colorIndex?: number; frozen?: boolean; lineType?: string;
};

/** Line ends this close (µm) are always treated as the same point. */
export const DEFAULT_GAP_TOLERANCE_UM = 10;

export { mmToUm };

/**
 * Resolves the scaling factor to convert DXF/DWG file coordinates to integer µm.
 * Based on the AutoCAD $INSUNITS header variable. When $INSUNITS is 0 (unitless),
 * missing or unmapped, $MEASUREMENT (0 = imperial, 1 = metric) picks inches or
 * millimetres, and `assumed` is set so the user can be told.
 */
export function resolveUnitScale(
  insunits: number | undefined,
  measurement?: number,
): { scale: number; unitName: string; assumed: boolean; unsupportedCode?: number } {
  switch (insunits) {
    case 1:  return { scale: 25400, unitName: 'in', assumed: false };
    case 2:  return { scale: 304800, unitName: 'ft', assumed: false };
    case 3:  return { scale: 1609344000, unitName: 'mi', assumed: false };
    case 4:  return { scale: 1000, unitName: 'mm', assumed: false };
    case 5:  return { scale: 10000, unitName: 'cm', assumed: false };
    case 6:  return { scale: 1000000, unitName: 'm', assumed: false };
    case 7:  return { scale: 1000000000, unitName: 'km', assumed: false };
    case 8:  return { scale: 0.0254, unitName: 'µin', assumed: false };
    case 9:  return { scale: 25.4, unitName: 'mil', assumed: false };
    case 10: return { scale: 914400, unitName: 'yd', assumed: false };
    case 12: return { scale: 0.001, unitName: 'nm', assumed: false };
    case 13: return { scale: 1, unitName: 'µm', assumed: false };
    case 14: return { scale: 100000, unitName: 'dm', assumed: false };
    case 15: return { scale: 10000000, unitName: 'dam', assumed: false };
    case 16: return { scale: 100000000, unitName: 'hm', assumed: false };
    case 11: return { scale: 0.0001, unitName: 'Å', assumed: false };
    case 17: return { scale: 1e15, unitName: 'Gm', assumed: false };
    case 18: return { scale: 1.495978707e17, unitName: 'AU', assumed: false };
    case 19: return { scale: 9.4607304725808e21, unitName: 'ly', assumed: false };
    case 20: return { scale: 3.0856775814913673e22, unitName: 'pc', assumed: false };
    case 21: return { scale: 1200e6 / 3937, unitName: 'ft (US survey)', assumed: false };
    default: {
      // 0 and a missing variable mean "unitless"; any other code is declared but unknown.
      const unsupportedCode = insunits !== undefined && insunits !== 0 ? insunits : undefined;
      if (measurement === 0) return { scale: 25400, unitName: 'in', assumed: true, unsupportedCode };
      return { scale: 1000, unitName: 'mm', assumed: true, unsupportedCode }; // Screen printing default is mm
    }
  }
}

type RawGroup = { code: number; value: string };

/**
 * dxf-parser drops or misreads some groups of an entity. Wraps its handler so that `fix`
 * can correct the parsed entity from the raw groups.
 */
function patchEntity(
  parser: object, entityName: string, fix: (entity: DxfEntity, groups: RawGroup[]) => void,
): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handlers = (parser as any)._entityHandlers as Record<string, any>; // dxf-parser internals
  const orig = handlers[entityName];
  if (!orig) return;
  handlers[entityName] = {
    ForEntityName: entityName,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    parseEntity(scanner: any, curr: any) {
      const start: number = scanner._pointer;
      const entity = orig.parseEntity(scanner, curr);
      const data: unknown = scanner._data;
      // If dxf-parser's internals change, keep the entity as parsed rather than failing the import.
      if (typeof start !== 'number' || !Array.isArray(data) || !entity) return entity;
      const groups: RawGroup[] = [];
      for (let i = start; i + 1 < data.length; i += 2) {
        const code = parseInt(data[i]);
        // 0 starts the next entity, 101 an embedded object with groups of its own.
        if (code === 0 || code === 101) break;
        groups.push({ code, value: data[i + 1] });
      }
      fix(entity, groups);
      return entity;
    },
  };
}

/** Stores the extrusion direction (210/220/230) as extrusionDirectionX/Y/Z. */
function readExtrusion(entity: DxfEntity, groups: RawGroup[]): void {
  for (const { code, value } of groups) {
    const key = code === 210 ? 'extrusionDirectionX' : code === 220 ? 'extrusionDirectionY'
      : code === 230 ? 'extrusionDirectionZ' : undefined;
    if (key && entity[key] === undefined) entity[key] = parseFloat(value);
  }
}

/**
 * Reads the vertices of an LWPOLYLINE. dxf-parser starts over at every group it does not
 * know, such as the vertex identifier (91), and keeps only the vertices after the last one.
 */
function readLwpolylineVertices(entity: DxfEntity, groups: RawGroup[]): void {
  const vertices: Array<{ x: number; y: number; bulge?: number }> = [];
  for (const { code, value } of groups) {
    const last = vertices[vertices.length - 1];
    if (code === 10) vertices.push({ x: parseFloat(value), y: 0 });
    else if (code === 20 && last) last.y = parseFloat(value);
    else if (code === 42 && last) last.bulge = parseFloat(value);
  }
  entity.vertices = vertices;
}

/** Stores the control point weights (41) of a SPLINE, which dxf-parser drops. */
function readSplineWeights(entity: DxfEntity, groups: RawGroup[]): void {
  const weights = groups.filter(({ code }) => code === 41).map(({ value }) => parseFloat(value));
  if (weights.length > 0) entity.weights = weights;
}

/** True when the extrusion Z is negative, i.e. the OCS x axis is mirrored. */
function ocsMirrored(z: unknown): boolean {
  return typeof z === 'number' && z < 0;
}

/** Approximate arc as polyline segments. Returns vertices with new IDs. */
export function arcToPoints(cx: number, cy: number, r: number, startAngle: number, endAngle: number, ccw = true, scale = 1000): Vertex[] {
  const pts = arcPointsMm(cx, cy, r, startAngle, endAngle, ccw, scale);
  return pts.map((p) => vertex(Math.round(p.x * scale), Math.round(-p.y * scale)));
}

/**
 * Convert a DXF LWPOLYLINE bulge segment to arc vertices.
 * Inputs are in DXF mm space (Y-up). arcToPoints handles the Y-flip.
 * Returns vertices from p1 toward p2 (inclusive of both endpoints).
 */
export function bulgeToArcPoints(
  p1x: number, p1y: number,
  p2x: number, p2y: number,
  bulge: number,
  scale = 1000
): Vertex[] {
  const pts = bulgeArcMm(p1x, p1y, p2x, p2y, bulge, scale);
  return pts.map((p) => vertex(Math.round(p.x * scale), Math.round(-p.y * scale)));
}

/**
 * Expand a LWPOLYLINE/POLYLINE vertex list, handling bulge (arc) segments.
 * dxfVerts: [{x, y, bulge?}] in DXF mm space.
 * isClosed: whether the last vertex connects back to the first.
 * Returns vertices in screen µm space (Y-flipped).
 */
export function expandPolylineVerts(
  dxfVerts: Array<{ x: number; y: number; bulge?: number }>,
  isClosed: boolean,
  scale = 1000
): Vertex[] {
  const pts = expandVertsMm(dxfVerts, isClosed, scale);
  return pts.map((p) => vertex(Math.round(p.x * scale), Math.round(-p.y * scale)));
}

/**
 * Applies matrix transform to mm-space points, applies scale, and converts to screen µm (Y-flipped).
 */
function toScreenVertices(m: Mat, pts: Pt[], scale: number): Vertex[] {
  return pts.map((pt) => {
    const p = apply(m, pt.x, pt.y);
    return vertex(Math.round(p.x * scale), Math.round(-p.y * scale));
  });
}

/** Drawn size in µm of one unit of an entity placed through `m` and `scale`, along its longer axis. */
export function drawnUmPerUnit(m: Mat, scale: number): number {
  return Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d)) * scale;
}

/** DEFAULT_GAP_TOLERANCE_UM in the units of an entity drawn through `m` and `scale`. */
export function samePointTolerance(m: Mat, scale: number): number {
  const stretch = drawnUmPerUnit(m, scale);
  return stretch > 0 ? DEFAULT_GAP_TOLERANCE_UM / stretch : 0;
}

/**
 * Builds the affine transform matrix for a DXF INSERT entity.
 * DXF rotation is in degrees.
 */
export function dxfInsertMatrix(
  ins: { position?: { x: number; y: number }; xScale?: number; yScale?: number; rotation?: number },
  basePoint?: { x: number; y: number }
): Mat {
  const sx = ins.xScale ?? 1;
  const sy = ins.yScale ?? 1;
  const rot = (ins.rotation ?? 0) * (Math.PI / 180);
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const ip = ins.position ?? { x: 0, y: 0 };
  const bp = basePoint ?? { x: 0, y: 0 };

  const rs: Mat = {
    a: cos * sx, b: sin * sx,
    c: -sin * sy, d: cos * sy,
    e: ip.x, f: ip.y,
  };
  const tNegBase: Mat = { a: 1, b: 0, c: 0, d: 1, e: -bp.x, f: -bp.y };
  return multiply(rs, tNegBase);
}

export interface PlacedDxfEntity {
  entity: any;
  matrix: Mat;
  /** Part of a dimension: shown, but never made into a shape. */
  referenceOnly?: boolean;
  /** Set invisible in the drawing, directly or through the block that contains it. */
  hidden?: boolean;
}

/**
 * Recursively flattens DXF entities by expanding INSERT (block references).
 * Entities defined on layer "0" inherit the layer of their parent INSERT block.
 * Paper space entities are skipped unless the drawing has no model space entities.
 */
export function flattenDxfEntities(
  entities: any[],
  blockMap: Record<string, { position?: { x: number; y: number }; entities?: any[] }>,
  skipped: Record<string, number> = {},
  hiddenSkipped: Record<string, number> = {},
): PlacedDxfEntity[] {
  const out: PlacedDxfEntity[] = [];
  const skipPaperSpace = entities.some((e) => !e.inPaperSpace);

  const skip = (reason: string, hidden: boolean) => {
    const counts = hidden ? hiddenSkipped : skipped;
    counts[reason] = (counts[reason] ?? 0) + 1;
  };
  const findBlock = (name: unknown) => (typeof name === 'string'
    ? blockMap[name] ?? blockMap[name.toUpperCase()] ?? blockMap[name.toLowerCase()]
    : undefined);

  function recurse(
    ents: any[], matrix: Mat, visited: Set<string>, depth: number,
    parentLayer?: string, referenceOnly = false, parentHidden = false,
  ): void {
    if (depth > 16) {
      skip('NESTED_TOO_DEEP', parentHidden);
      return;
    }
    for (const ent of ents) {
      if (skipPaperSpace && ent.inPaperSpace) continue;
      const effectiveLayer = (ent.layer === '0' || !ent.layer) && parentLayer ? parentLayer : (ent.layer ?? '0');
      const resolvedEnt = ent.layer !== effectiveLayer ? { ...ent, layer: effectiveLayer } : ent;

      const hidden = parentHidden || ent.visible === false; // group code 60

      if (ent.type === 'DIMENSION') {
        const block = findBlock(ent.block);
        if (block) recurse(block.entities ?? [], matrix, visited, depth + 1, effectiveLayer, true, hidden);
        else skip('MISSING_BLOCK', hidden);
      } else if (ent.type === 'INSERT') {
        const blockName = ent.name;
        const block = findBlock(blockName);
        if (!block) {
          skip('MISSING_BLOCK', hidden);
          continue;
        }
        if (visited.has(blockName)) {
          skip('NESTED_TOO_DEEP', hidden);
          continue;
        }
        const cols = Math.max(1, ent.columnCount ?? 1);
        const rows = Math.max(1, ent.rowCount ?? 1);
        const colSp = ent.columnSpacing ?? 0;
        const rowSp = ent.rowSpacing ?? 0;
        const rot = (ent.rotation ?? 0) * (Math.PI / 180);
        const cos = Math.cos(rot);
        const sin = Math.sin(rot);
        const baseM = dxfInsertMatrix(ent, block.position);
        const nextVisited = new Set(visited);
        nextVisited.add(ent.name);
        const insLayer = effectiveLayer;

        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const lx = c * colSp;
            const ly = r * rowSp;
            const dx = lx * cos - ly * sin;
            const dy = lx * sin + ly * cos;
            const offset: Mat = { a: 1, b: 0, c: 0, d: 1, e: dx, f: dy };
            const cellM = multiply(offset, baseM);
            // OCS with extrusion z<0: the insertion and block contents are mirrored in x.
            const placedM = ocsMirrored(ent.extrusionDirection?.z) ? multiply(OCS_MIRROR_X, cellM) : cellM;
            recurse(block.entities ?? [], multiply(matrix, placedM), nextVisited, depth + 1, insLayer, referenceOnly, hidden);
          }
        }
      } else {
        out.push({ entity: resolvedEnt, matrix, referenceOnly, hidden });
      }
    }
  }

  recurse(entities, identity(), new Set<string>(), 0);
  return out;
}

/**
 * Repairs a self-intersecting ring using Clipper.SimplifyPolygon.
 * Splits complex self-intersecting loops (e.g. figure-8) into sound simple rings.
 */
export function repairSelfIntersectingRing(ring: Ring): Ring[] {
  if (ring.length < 4 || !hasSelfIntersection(ring)) return [ring];

  const SCALE = 100;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const C = ClipperLib as any;
  const path = ring.map((p) => ({ X: p.x * SCALE, Y: p.y * SCALE }));
  const simplified = C.Clipper.SimplifyPolygon(path, C.PolyFillType.pftEvenOdd);
  if (!simplified || simplified.length === 0) return [ring];

  const result: Ring[] = [];
  for (const p of simplified) {
    if (p.length < 3) continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r: Ring = p.map((pt: any) => vertex(Math.round(pt.X / SCALE), Math.round(pt.Y / SCALE)));
    result.push(r);
  }
  return result.length > 0 ? result : [ring];
}

/** Ends this close are the same drawn point; the rest is rounding to whole µm. */
const EXACT_TOUCH_UM = 1.5;

/**
 * Joins segments into closed rings and open chains. Where corners are closer together than the
 * default tolerance, as at the tip of a narrow shape, outlines whose lines meet exactly are
 * taken first; the rest is joined across the default and the given gap tolerance.
 * `isShortEdge` tells whether a line is drawn between two points, on any layer.
 */
function chainSegments(
  segments: [Vertex, Vertex][],
  gapToleranceUm = DEFAULT_GAP_TOLERANCE_UM,
  isShortEdge: (a: Vertex, b: Vertex) => boolean = () => false,
): { rings: Ring[]; openChains: Vertex[][] } {
  const tolerance = Math.max(DEFAULT_GAP_TOLERANCE_UM, gapToleranceUm);
  const toSegments = (chain: Vertex[]) => chain.slice(1).map((v, i): [Vertex, Vertex] => [chain[i], v]);
  const split = splitExactParts(segments, EXACT_TOUCH_UM, DEFAULT_GAP_TOLERANCE_UM, tolerance);

  const rings: Ring[] = [];
  let rest = split.exactParts;
  // Identical ends first, so that lines of about 1 µm keep their order.
  for (const touch of [0, EXACT_TOUCH_UM]) {
    if (rest.length === 0) break;
    const exact = joinSegments(rest, touch, touch, isShortEdge, split.isCorner);
    // A line drawn twice comes back as a ring of two points, which is no outline.
    rings.push(...exact.rings.filter((ring) => ring.length >= 3));
    const open = [
      ...exact.openChains,
      ...exact.rings.filter((ring) => ring.length < 3).map((ring) => [...ring, ring[0]]),
    ].flatMap(toSegments);

    const { groups } = recoverLoops(open.map(([a, b]) => ({ a, b, layer: '' })), touch);
    const recovered = new Set(groups.flatMap((group) => group.edges));
    for (const group of groups) {
      for (const { ring } of group.rings) rings.push(...repairSelfIntersectingRing(ring));
    }
    rest = [
      ...open.filter((_, i) => !recovered.has(i)),
      ...groups.flatMap((group) => group.paths.flatMap(({ points }) => toSegments(points))),
    ];
  }

  const joined = joinSegments([...split.rest, ...rest], DEFAULT_GAP_TOLERANCE_UM, tolerance, isShortEdge, split.isCorner);
  return { rings: [...rings, ...joined.rings], openChains: joined.openChains };
}

/**
 * Chains open segments into closed rings using a spatial endpoint index
 * (about O(n log n)). Each step joins the nearest free endpoint within the
 * tolerance; gaps wider than the touching distance are bridged with a straight edge so
 * that no drawn vertex is lost. Also returns the chains that could not be closed.
 */
function joinSegments(
  segments: [Vertex, Vertex][],
  touch: number,
  tolerance: number,
  isShortEdge: (a: Vertex, b: Vertex) => boolean,
  isCorner: (p: Vertex) => boolean,
): { rings: Ring[]; openChains: Vertex[][] } {
  if (segments.length === 0) return { rings: [], openChains: [] };

  const areTwoCorners = (a: Vertex, b: Vertex) => isShortEdge(a, b) || (isCorner(a) && isCorner(b));
  // An end is numbered 2 * segment index + end (0: first point, 1: second point).
  // Among equally near ends, the index prefers the earlier one in this order: by
  // tolerance-sized cell (x, then y), then by number.
  const points = segments.flatMap(([a, b]) => [a, b]);
  const cellSize = Math.max(1, tolerance);
  const cellX = points.map((p) => Math.round(p.x / cellSize));
  const cellY = points.map((p) => Math.round(p.y / cellSize));
  const byPreference = points.map((_, i) => i)
    .sort((i, j) => cellX[i] - cellX[j] || cellY[i] - cellY[j] || i - j);
  const rank = new Int32Array(points.length);
  byPreference.forEach((end, i) => { rank[end] = i; });
  const ends = new EndpointIndex(byPreference.map((end) => points[end]));

  function findNearest(p: Vertex): { idx: number; end: 0 | 1; distance: number } | null {
    // All ends within touch count as touching, except that a step from one corner to another
    // must not replace a line drawn from exactly here.
    let found = ends.nearest(p, tolerance, touch);
    if (!found) return null;
    const q = points[byPreference[found.id]];
    if (found.distance === 0 && dist(p, q) > 0 && areTwoCorners(p, q)) {
      const same = Math.min(EXACT_TOUCH_UM, touch);
      found = ends.nearest(p, 0, 0) ?? ends.nearest(p, same, same) ?? found;
    }
    const end = byPreference[found.id];
    return { idx: end >> 1, end: (end & 1) as 0 | 1, distance: found.distance };
  }

  const used = new Array(segments.length).fill(false);
  const rings: Ring[] = [];
  const openChains: Vertex[][] = [];

  /** Marks a segment as used and removes its endpoints from the index. */
  function take(idx: number): void {
    used[idx] = true;
    ends.remove(rank[2 * idx]);
    ends.remove(rank[2 * idx + 1]);
  }

  for (let start = 0; start < segments.length; start++) {
    if (used[start]) continue;

    const chain: Vertex[] = [...segments[start]];
    take(start);

    for (;;) {
      const tail = chain[chain.length - 1];
      // Back at the start after a real loop (at least three corners): the shape is complete.
      // Going on would swallow whatever else touches this point, such as a diagonal or a
      // doubled edge, and leave the whole outline open.
      if (chain.length >= 4 && dist(chain[0], tail) <= touch) break;
      const next = findNearest(tail);
      // Do not bridge a gap when the start of the chain is at least as near.
      const closing = dist(chain[0], tail);
      if (!next || (next.distance > 0 && chain.length >= 3 && closing <= next.distance)) break;
      take(next.idx);
      const near = segments[next.idx][next.end];
      const far = segments[next.idx][next.end === 0 ? 1 : 0];
      if (next.distance > 0 || isShortEdge(tail, near)) chain.push(near);
      chain.push(far);
    }

    const closing = dist(chain[0], chain[chain.length - 1]);
    if (chain.length >= 3 && closing <= tolerance) {
      // Drop the closing duplicate; across a wider gap both ends are real vertices.
      if (closing <= touch && !isShortEdge(chain[chain.length - 1], chain[0])) chain.pop();
      // Repair self-intersection if present
      const repaired = repairSelfIntersectingRing(chain);
      rings.push(...repaired);
    } else if (chain.length >= 2) {
      openChains.push(chain);
    }
  }

  return { rings, openChains };
}

/**
 * Checks whether two rings are geometric duplicates: the same vertices to within 1 µm, from
 * any starting vertex and in either direction.
 */
function ringsAreDuplicate(r1: Ring, r2: Ring): boolean {
  if (r1.length !== r2.length) return false;
  const n = r1.length;
  const same = (p: Point, q: Point) => Math.abs(p.x - q.x) <= 1 && Math.abs(p.y - q.y) <= 1;
  for (let start = 0; start < n; start++) {
    if (!same(r1[0], r2[start])) continue;
    if (r1.every((p, i) => same(p, r2[(start + i) % n]))) return true;
    if (r1.every((p, i) => same(p, r2[(start - i + n) % n]))) return true;
  }
  return false;
}

/** Keeps the first of every group of duplicate rings, in the original order. */
function removeDuplicateRings(rings: Ring[]): Ring[] {
  const kept: Ring[] = [];
  // Duplicates have the same vertex count and bbox corners at most 1 µm apart.
  const byCorner = new Map<string, Ring[]>();
  for (const ring of rings) {
    const { minX, minY } = bbox(ring);
    let duplicate = false;
    for (let dx = -1; dx <= 1 && !duplicate; dx++) {
      for (let dy = -1; dy <= 1 && !duplicate; dy++) {
        const near = byCorner.get(`${ring.length},${minX + dx},${minY + dy}`);
        duplicate = !!near?.some((existing) => ringsAreDuplicate(existing, ring));
      }
    }
    if (duplicate) continue;
    kept.push(ring);
    const key = `${ring.length},${minX},${minY}`;
    const bucket = byCorner.get(key);
    if (bucket) bucket.push(ring);
    else byCorner.set(key, [ring]);
  }
  return kept;
}

/**
 * Removes open chains that only run along the edges of a shape on the same layer, as the
 * second copy of a doubled line does. They would only be drawn on top of the outline.
 * Ends closer than the default gap tolerance count as the same point. A chain whose longest
 * line is no longer than that tolerance must be closer, within half that line, so that a
 * separate tiny line nearby is kept.
 */
function dropRetracedChains(
  openByLayer: Map<string, Vertex[][]>,
  rings: Array<{ ring: Ring; layer: string }>,
): void {
  const touch = DEFAULT_GAP_TOLERANCE_UM;
  type Edge = [Point, Point];
  const cell = (p: Point) => `${Math.floor(p.x / touch)},${Math.floor(p.y / touch)}`;
  // Per layer, the edges of its shapes, found by the cell of either end.
  const edgesOf = new Map<string, Map<string, Edge[]>>();
  for (const { ring, layer } of rings) {
    let cells = edgesOf.get(layer);
    if (!cells) edgesOf.set(layer, cells = new Map());
    ring.forEach((v, i) => {
      const edge: Edge = [v, ring[(i + 1) % ring.length]];
      for (const end of edge) {
        const key = cell(end);
        const list = cells!.get(key);
        if (list) list.push(edge);
        else cells!.set(key, [edge]);
      }
    });
  }
  const retraces = (cells: Map<string, Edge[]>, p: Point, q: Point, near: number): boolean => {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const key = `${Math.floor(p.x / touch) + dx},${Math.floor(p.y / touch) + dy}`;
        for (const [a, b] of cells.get(key) ?? []) {
          if ((dist(a, p) <= near && dist(b, q) <= near) || (dist(a, q) <= near && dist(b, p) <= near)) return true;
        }
      }
    }
    return false;
  };
  for (const [layer, chains] of [...openByLayer]) {
    const cells = edgesOf.get(layer);
    if (!cells) continue;
    const kept = chains.filter((chain) => {
      const longest = chain.reduce((max, v, i) => (i === 0 ? 0 : Math.max(max, dist(chain[i - 1], v))), 0);
      const near = longest > touch ? touch : Math.max(EXACT_TOUCH_UM, longest / 2);
      return !chain.every((v, i) => i === 0 || retraces(cells, chain[i - 1], v, near));
    });
    if (kept.length === chains.length) continue;
    if (kept.length > 0) openByLayer.set(layer, kept);
    else openByLayer.delete(layer);
  }
}

/**
 * Closes outlines that the chaining left open, because a diagonal, a doubled edge or a
 * stray line touches them, or because one side is drawn on another layer. Every layer is
 * tried on its own first, then all layers together, so that a layer keeps its own lines
 * where it can. Open chains that are not part of such an outline stay as they are.
 */
function recoverOpenLoops(
  openByLayer: Map<string, Vertex[][]>,
  rings: Array<{ ring: Ring; layer: string }>,
): number {
  /** Runs one search and returns how many groups were too large to search. */
  const run = (layers: string[], touchUm: number): number => {
    let lines: LoopEdge[] = [];
    const owners: Array<{ layer: string; chain: Vertex[] }> = [];
    let ownerOfLine: number[] = [];
    for (const layer of layers) {
      for (const chain of openByLayer.get(layer) ?? []) {
        owners.push({ layer, chain });
        for (let i = 0; i + 1 < chain.length; i++) {
          lines.push({ a: chain[i], b: chain[i + 1], layer });
          ownerOfLine.push(owners.length - 1);
        }
      }
    }
    if (touchUm < DEFAULT_GAP_TOLERANCE_UM) {
      // Only where corners are close together; elsewhere a loop could split an outline with a gap.
      const segments = lines.map(({ a, b }): [Vertex, Vertex] => [a, b]);
      const { exactParts } = splitExactParts(segments, touchUm, DEFAULT_GAP_TOLERANCE_UM, DEFAULT_GAP_TOLERANCE_UM);
      const exact = new Set(exactParts);
      lines = lines.filter((_, i) => exact.has(segments[i]));
      ownerOfLine = ownerOfLine.filter((_, i) => exact.has(segments[i]));
    }
    const { groups, skipped } = recoverLoops(lines, touchUm);
    if (groups.length === 0) return skipped;

    const replaced = new Set<number>();
    const next = new Map<string, Vertex[][]>();
    const add = (layer: string, chain: Vertex[]) => {
      const list = next.get(layer);
      if (list) list.push(chain);
      else next.set(layer, [chain]);
    };
    for (const group of groups) {
      for (const i of group.edges) replaced.add(ownerOfLine[i]);
      for (const { ring, layer } of group.rings) {
        for (const repaired of repairSelfIntersectingRing(ring)) rings.push({ ring: repaired, layer });
      }
      for (const { layer, points } of group.paths) add(layer, points);
    }
    owners.forEach((owner, i) => { if (!replaced.has(i)) add(owner.layer, owner.chain); });
    for (const layer of layers) {
      const chains = next.get(layer);
      if (chains) openByLayer.set(layer, chains);
      else openByLayer.delete(layer);
    }
    return skipped;
  };

  // Lines that meet exactly come first: the wider distance would merge the two corners at
  // the tip of a narrow shape.
  const distances = [EXACT_TOUCH_UM, DEFAULT_GAP_TOLERANCE_UM];
  // Every search sees the groups that were too large before again.
  let skipped = 0;
  for (const touchUm of distances) {
    let perLayer = 0;
    for (const layer of [...openByLayer.keys()]) perLayer += run([layer], touchUm);
    skipped = Math.max(skipped, perLayer);
  }
  for (const touchUm of distances) {
    if (openByLayer.size > 1) skipped = Math.max(skipped, run([...openByLayer.keys()], touchUm));
  }
  return skipped;
}

/**
 * Classify a flat list of rings into Polygons with correct outer/hole nesting.
 * Deduplicates identical rings to avoid hole-cancellation and repairs self-intersections.
 */
function classifyAndBuildPolygons(allRings: Array<{ ring: Ring; layer: string }>): Polygon[] {
  const valid = allRings.filter(({ ring }) => ring.length >= 3);
  if (valid.length === 0) return [];

  const polygons: Polygon[] = [];

  // Group by layer
  const byLayer = new Map<string, Ring[]>();
  for (const { ring, layer } of valid) {
    if (!byLayer.has(layer)) byLayer.set(layer, []);
    byLayer.get(layer)!.push(ring);
  }

  for (const [layer, rawRings] of byLayer) {
    // Deduplicate identical rings to prevent duplicate CAD lines from cancelling outer rings
    const rings = removeDuplicateRings(rawRings);

    const n = rings.length;
    if (n === 1) {
      polygons.push({ id: newId(), outer: rings[0], holes: [], layer });
      continue;
    }

    // Nesting depth: the number of other rings that contain ring[i][0]
    const index = new BoxIndex(rings.map((r) => bbox(r)));
    // A shape touching another at a corner must not count as lying inside it, so the
    // test uses a point that is not a corner of the other ring.
    const cornerSets = new Map<number, Set<string>>();
    const cornersOf = (j: number): Set<string> => {
      let set = cornerSets.get(j);
      if (!set) {
        set = new Set(rings[j].map((v) => `${v.x},${v.y}`));
        cornerSets.set(j, set);
      }
      return set;
    };
    const onBoundary = (p: Point, other: Ring): boolean =>
      other.some((v, i) => distSqPointToSegment(p, v, other[(i + 1) % other.length]) <= 4);
    const probe = (ring: Ring, j: number): Point => {
      const corners = cornersOf(j);
      const other = rings[j];
      // A point that is neither a corner of the other ring nor on its edges; failing that,
      // the middle of one of the ring's own edges.
      for (const v of ring) {
        if (!corners.has(`${v.x},${v.y}`) && !onBoundary(v, other)) return v;
      }
      for (let i = 0; i < ring.length; i++) {
        const next = ring[(i + 1) % ring.length];
        const mid = { x: Math.round((ring[i].x + next.x) / 2), y: Math.round((ring[i].y + next.y) / 2) };
        if (!onBoundary(mid, other)) return mid;
      }
      return ring[0];
    };
    const containers = rings.map((ring, i) => {
      const { x, y } = ring[0];
      return index.query({ minX: x, minY: y, maxX: x, maxY: y })
        .filter((j) => j !== i && pointInRing(probe(ring, j), rings[j]));
    });
    const depths = containers.map((c) => c.length);

    // Even depth = outer, odd depth = hole of every containing ring one level up
    const holes: Ring[][] = rings.map(() => []);
    for (let hi = 0; hi < n; hi++) {
      if (depths[hi] % 2 === 0) continue;
      for (const oi of containers[hi]) {
        if (depths[oi] === depths[hi] - 1) holes[oi].push(rings[hi]);
      }
    }
    for (let oi = 0; oi < n; oi++) {
      if (depths[oi] % 2 !== 0) continue;
      polygons.push({ id: newId(), outer: rings[oi], holes: holes[oi], layer });
    }
  }

  return polygons;
}

function normalizeLinetype(lt: string | undefined): Layer['linetype'] {
  if (!lt) return 'CONTINUOUS';
  const upper = lt.toUpperCase();
  const valid = ['CONTINUOUS', 'DASHED', 'HIDDEN', 'CENTER', 'PHANTOM', 'DASHDOT'];
  return valid.includes(upper) ? upper as Layer['linetype'] : 'CONTINUOUS';
}

/**
 * Converts open line chains into thin rectangular polygons (stroked lines)
 * so that fiducials, centerlines, and slit cuts are preserved for screen-printing.
 */
function strokeOpenChains(chains: Vertex[][], widthUm: number, layer: string): Polygon[] {
  const half = Math.max(1, Math.round(widthUm / 2));
  const polys: Polygon[] = [];

  for (const chain of chains) {
    for (let i = 0; i < chain.length - 1; i++) {
      const p1 = chain[i];
      const p2 = chain[i + 1];
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len < 1) continue;
      const nx = -dy / len;
      const ny = dx / len;
      const ox = Math.round(nx * half);
      const oy = Math.round(ny * half);

      const outer: Ring = [
        vertex(p1.x + ox, p1.y + oy),
        vertex(p2.x + ox, p2.y + oy),
        vertex(p2.x - ox, p2.y - oy),
        vertex(p1.x - ox, p1.y - oy),
      ];
      polys.push({ id: newId(), outer, holes: [], layer });
    }
  }
  return polys;
}

export interface BuildImportOptions {
  strokeOpenPaths?: boolean;
  strokeWidthUm?: number;
  unitName?: string;
  scale?: number;
  gapToleranceUm?: number;
  /** Geometry that is only ever a reference line, such as hatch boundaries and dimensions. */
  referencePaths?: OpenPath[];
  annotations?: ImportAnnotation[];
  /** Entities that could not be imported, by type or reason. */
  ignoredCounts?: Record<string, number>;
  /** The same for hidden entities, reported only when hidden objects are included. */
  hiddenIgnoredCounts?: Record<string, number>;
  hiddenCount?: number;
  unitAssumed?: boolean;
  unitUnsupportedCode?: number;
  includeHidden?: boolean;
}

export interface NormalizedImport {
  polygons: Polygon[];
  /** Outlines that cannot become shapes, to be kept as reference lines. */
  paths: OpenPath[];
  /** Shapes and holes that were dropped. */
  degenerateCount: number;
  /** How many of them are kept in paths. */
  degenerateAsPaths: number;
}

/** Normalizes imported polygons, keeping the outline of everything that is dropped. */
export function normalizeKeepingOutlines(
  polygons: Polygon[],
  shortRings: Array<{ ring: Ring; layer: string }> = [],
): NormalizedImport {
  const { polygons: normalized, dropped, droppedHoles } = normalizeAllWithStats(polygons);
  const paths: OpenPath[] = [];
  const addOutline = (ring: Ring, layer: string): boolean => {
    const points = dedupePoints(ring.length > 2 ? [...ring, ring[0]] : ring);
    if (points.length < 2) return false;
    paths.push({ layer, points });
    return true;
  };
  // Each entry is one dropped item; a dropped polygon takes its holes with it.
  const items = [
    ...dropped.map((p) => ({ rings: [p.outer, ...p.holes], layer: p.layer })),
    ...[...droppedHoles, ...shortRings].map((r) => ({ rings: [r.ring], layer: r.layer })),
  ];
  let degenerateAsPaths = 0;
  for (const { rings, layer } of items) {
    if (rings.map((ring) => addOutline(ring, layer)).includes(true)) degenerateAsPaths++;
  }
  return { polygons: normalized, paths, degenerateCount: items.length, degenerateAsPaths };
}

/** Horizontal (0 left, 1 center, 2 right) and vertical (0 top, 1 middle, 2 bottom, 3 baseline). */
export interface TextAlignment {
  h: 0 | 1 | 2;
  v: 0 | 1 | 2 | 3;
}

/** Alignment of an MTEXT attachment point (1 top left ... 9 bottom right). */
export function mtextAlignment(attachmentPoint: unknown): TextAlignment {
  const ap = Number(attachmentPoint) || 1;
  if (ap < 1 || ap > 9) return { h: 0, v: 0 };
  return { h: ((ap - 1) % 3) as 0 | 1 | 2, v: Math.floor((ap - 1) / 3) as 0 | 1 | 2 };
}

/** Alignment of TEXT group codes 72 (horizontal) and 73 (vertical). */
export function textAlignment(halign: unknown, valign: unknown): TextAlignment {
  const h = Number(halign) || 0;
  const v = Number(valign) || 0;
  return { h: h === 1 || h === 4 ? 1 : h === 2 ? 2 : 0, v: v === 3 ? 0 : v === 2 ? 1 : v === 1 ? 2 : 3 };
}

/** Annotation for a text anchored at (x, y) of the drawing space transformed by matrix. */
export function createTextAnnotation(
  text: string, matrix: Mat, x: number, y: number, height: number,
  align: TextAlignment, layer: string, scale: number,
): Annotation {
  const p = apply(matrix, x, y);
  const heightUm = Math.max(1, Math.round(height * Math.hypot(matrix.c, matrix.d) * scale));
  const ext = estimateTextExtentUm(text, heightUm);
  const off = topLeftOffset(ext.w, ext.h, align.h, align.v, heightUm);
  return {
    id: newId(),
    text,
    origin: { x: Math.round(p.x * scale) + off.dx, y: Math.round(-p.y * scale) + off.dy },
    heightUm,
    layer,
  };
}

/** Joins consecutive segments that share an end point into polylines. */
export function segmentsToPaths(segments: Array<{ seg: [Vertex, Vertex]; layer: string }>): OpenPath[] {
  const paths: OpenPath[] = [];
  for (const { seg: [a, b], layer } of segments) {
    const last = paths[paths.length - 1];
    const end = last?.points[last.points.length - 1];
    if (last && last.layer === layer && end.x === a.x && end.y === a.y) last.points.push(b);
    else paths.push({ layer, points: [a, b] });
  }
  return paths;
}

/** Geometry collected while the entities of a drawing are converted. */
export interface ImportCollections {
  segments: ImportSegment[];
  closedRings: ImportRing[];
  referencePaths: OpenPath[];
  annotations: ImportAnnotation[];
}

/** Marks everything added to the collections after the call as hidden. */
export function hiddenMarker(collections: ImportCollections): () => void {
  const lists: Array<Array<{ hidden?: boolean }>> = [
    collections.segments, collections.closedRings, collections.referencePaths, collections.annotations,
  ];
  const starts = lists.map((list) => list.length);
  return () => lists.forEach((list, i) => {
    for (const item of list.slice(starts[i])) item.hidden = true;
  });
}

/**
 * Moves the geometry added since the given lengths into reference paths, so that
 * it is displayed without ever becoming a shape.
 */
export function moveToReferencePaths(
  segments: Array<{ seg: [Vertex, Vertex]; layer: string }>, segmentStart: number,
  closedRings: Array<{ ring: Ring; layer: string }>, ringStart: number,
  referencePaths: OpenPath[],
): void {
  referencePaths.push(...segmentsToPaths(segments.splice(segmentStart)));
  for (const { ring, layer } of closedRings.splice(ringStart)) {
    if (ring.length > 0) referencePaths.push({ layer, points: [...ring, ring[0]] });
  }
}

/** Outline of a SOLID or TRACE, whose third and fourth corners are stored crosswise. */
export function solidOutline<T>(corners: T[]): T[] {
  const [a, b, c, d = c] = corners;
  return [a, b, d, c, a];
}

/**
 * Shared back-end stage that builds an ImportResult from segments, closed rings,
 * and layer info. Used by both DXF and DWG importers.
 */
export function buildImportResult(
  allSegments: ImportSegment[],
  allClosedRings: ImportRing[],
  rawLayers: RawLayer[],
  options: BuildImportOptions = {}
): ImportResult {
  const shown = <T extends { hidden?: boolean }>(items: T[]): T[] =>
    (options.includeHidden ? items : items.filter((item) => !item.hidden));
  const segments = shown(allSegments);
  const closedRings = shown(allClosedRings);
  const annotations = shown(options.annotations ?? []).map((a) => {
    const copy: ImportAnnotation = { ...a };
    delete copy.hidden;
    return copy;
  });

  const chainedRings: Array<{ ring: Ring; layer: string }> = [];
  const openChainsByLayer = new Map<string, Vertex[][]>();
  let skippedGroups = 0;

  if (segments.length > 0) {
    const layerGroups = new Map<string, [Vertex, Vertex][]>();
    for (const { seg, layer } of segments) {
      if (!layerGroups.has(layer)) layerGroups.set(layer, []);
      layerGroups.get(layer)!.push(seg);
    }
    const isShortEdge = shortEdgeTest(segments.map(({ seg }) => seg), EXACT_TOUCH_UM, DEFAULT_GAP_TOLERANCE_UM);
    for (const [layer, segs] of layerGroups) {
      const { rings, openChains } = chainSegments(segs, options.gapToleranceUm, isShortEdge);
      for (const ring of rings) {
        chainedRings.push({ ring, layer });
      }
      if (openChains.length > 0) openChainsByLayer.set(layer, openChains);
    }
    dropRetracedChains(openChainsByLayer, chainedRings);
    skippedGroups = recoverOpenLoops(openChainsByLayer, chainedRings);
  }
  let totalOpenChains = 0;
  for (const chains of openChainsByLayer.values()) totalOpenChains += chains.length;

  // Repair self-intersections in closed rings as well
  const repairedClosedRings: Array<{ ring: Ring; layer: string }> = [];
  for (const { ring, layer } of closedRings) {
    const repaired = repairSelfIntersectingRing(ring);
    for (const r of repaired) {
      repairedClosedRings.push({ ring: r, layer });
    }
  }

  const openPaths: OpenPath[] = [];
  for (const [layer, chains] of openChainsByLayer) {
    for (const chain of chains) {
      const points = dedupePoints(chain);
      if (points.length >= 2) openPaths.push({ layer, points });
    }
  }

  const allRings = [...repairedClosedRings, ...chainedRings];
  const classifiedPolygons = classifyAndBuildPolygons(allRings);

  // Preserve open paths as stroked guide polygons only if explicitly requested
  const strokedPolygons: Polygon[] = [];
  if (options.strokeOpenPaths === true && totalOpenChains > 0) {
    const width = options.strokeWidthUm ?? 100; // 0.1 mm default stroke
    for (const [layer, chains] of openChainsByLayer) {
      strokedPolygons.push(...strokeOpenChains(chains, width, layer));
    }
  }

  const allPolygons = [...classifiedPolygons, ...strokedPolygons];

  // Build the layer table
  const importedLayers: Layer[] = rawLayers.map((rl) => {
    const colorIndex = Math.abs(rl.colorIndex ?? 7);
    const visible = (rl.colorIndex ?? 7) >= 0 && !rl.frozen;
    const name: string = rl.name;
    return {
      name,
      color: rl.color ?? aciToHex(colorIndex),
      linetype: normalizeLinetype(rl.lineType),
      lineweight: sanitizeLineweight(rl.lineweight),
      visible,
      locked: !!rl.locked,
      plot: rl.plot !== false,
      isAperture: rl.isAperture ?? (name === 'REGMARK' || name.toUpperCase().includes('PASTE') || name.toUpperCase().includes('PAD')),
    };
  });

  const referencePaths = shown(options.referencePaths ?? [])
    .map((p) => ({ layer: p.layer, points: dedupePoints(p.points) }))
    .filter((p) => p.points.length >= 2);
  // Every layer of the source is listed, so that the list does not depend on what is included.
  const usedLayerNames = new Set(
    [...allClosedRings, ...allSegments, ...(options.referencePaths ?? []), ...(options.annotations ?? [])]
      .map((g) => g.layer),
  );
  for (const name of usedLayerNames) {
    if (!importedLayers.some((l) => l.name === name)) {
      importedLayers.push({
        name, color: '#ffffff', linetype: 'CONTINUOUS', lineweight: -1,
        visible: true, locked: false, plot: true,
        isAperture: name === 'REGMARK' || name.toUpperCase().includes('PASTE') || name.toUpperCase().includes('PAD'),
      });
    }
  }

  // Closed rings with fewer than 3 points never reach the shape builder.
  const outlines = normalizeKeepingOutlines(allPolygons, allRings.filter(({ ring }) => ring.length < 3));
  openPaths.push(...outlines.paths, ...referencePaths);
  const ignoredCounts: Record<string, number> = { ...options.ignoredCounts };
  if (options.includeHidden) {
    for (const [type, count] of Object.entries(options.hiddenIgnoredCounts ?? {})) {
      ignoredCounts[type] = (ignoredCounts[type] ?? 0) + count;
    }
  }
  if (outlines.degenerateCount > 0) {
    ignoredCounts['DROPPED_DEGENERATE'] = outlines.degenerateCount;
  }
  if (referencePaths.length > 0) {
    ignoredCounts['REFERENCE_ONLY'] = referencePaths.length;
  }
  if (totalOpenChains > 0 && !options.strokeOpenPaths) {
    ignoredCounts['OPEN_PATHS'] = totalOpenChains;
  }
  if (skippedGroups > 0) {
    ignoredCounts['LARGE_LINE_GROUPS'] = skippedGroups;
  }

  return {
    polygons: outlines.polygons,
    layers: importedLayers,
    ignoredCounts,
    openPaths: options.strokeOpenPaths ? [] : openPaths,
    degenerateAsPaths: options.strokeOpenPaths ? 0 : outlines.degenerateAsPaths,
    unitName: options.unitName ?? 'mm',
    scale: options.scale ?? 1000,
    annotations: annotations.length > 0 ? annotations : undefined,
    hiddenCount: options.hiddenCount ?? 0,
    unitAssumed: options.unitAssumed,
    unitUnsupportedCode: options.unitAssumed ? options.unitUnsupportedCode : undefined,
    // Needed to rebuild with another gap tolerance or with the hidden objects.
    source: allSegments.length > 0 || options.hiddenCount
      ? { segments: allSegments, closedRings: allClosedRings, rawLayers, options }
      : undefined,
  };
}

/** Rebuilds an import with another gap tolerance (file-scale µm) or choice of hidden objects. */
export function rechainImport(result: ImportResult, gapToleranceUm: number, includeHidden = false): ImportResult {
  if (!result.source) return result;
  const { segments, closedRings, rawLayers, options } = result.source;
  return buildImportResult(segments, closedRings, rawLayers, { ...options, gapToleranceUm, includeHidden });
}

/** Parse DXF text and return polygons with layer information. */
export async function importDxf(dxfText: string, options: BuildImportOptions = {}): Promise<ImportResult> {
  const DxfParser = await import('dxf-parser');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const parser = new (DxfParser as any).default();
  patchEntity(parser, 'CIRCLE', readExtrusion);
  patchEntity(parser, 'TEXT', readExtrusion);
  patchEntity(parser, 'ELLIPSE', readExtrusion);
  patchEntity(parser, 'LWPOLYLINE', readLwpolylineVertices);
  patchEntity(parser, 'SPLINE', readSplineWeights);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let dxf: any;
  try {
    dxf = parser.parseSync(dxfText);
  } catch (e) {
    throw new Error(`DXF parse error: ${e}`);
  }

  // Resolve units from $INSUNITS header
  const insunits = typeof dxf?.header?.$INSUNITS === 'number' ? dxf.header.$INSUNITS : undefined;
  const measurement = typeof dxf?.header?.$MEASUREMENT === 'number' ? dxf.header.$MEASUREMENT : undefined;
  const { scale, unitName, assumed: unitAssumed, unsupportedCode: unitUnsupportedCode } = resolveUnitScale(insunits, measurement);

  const blockMap: Record<string, any> = dxf?.blocks ?? {};
  const rawEntities: DxfEntity[] = dxf?.entities ?? [];
  const visibleIgnored: Record<string, number> = {};
  const hiddenIgnored: Record<string, number> = {};
  const placed = flattenDxfEntities(rawEntities, blockMap, visibleIgnored, hiddenIgnored);
  let hiddenCount = Object.values(hiddenIgnored).reduce((n, c) => n + c, 0);

  const segments: ImportSegment[] = [];
  const closedRings: ImportRing[] = [];
  const annotations: ImportAnnotation[] = [];
  const referencePaths: OpenPath[] = [];

  for (const { entity: ent, matrix, referenceOnly, hidden } of placed) {
    const ignoredCounts = hidden ? hiddenIgnored : visibleIgnored;
    if (hidden) hiddenCount++;
    const markHidden = hiddenMarker({ segments, closedRings, referencePaths, annotations });
    const lyrName = decodeUnicodeEscapes(ent.layer ?? '0');
    const umPerUnit = drawnUmPerUnit(matrix, scale);
    const segmentStart = segments.length;
    const ringStart = closedRings.length;
    try {
      switch (ent.type) {
      case 'LINE': {
        const a = apply(matrix, ent.vertices[0].x, ent.vertices[0].y);
        const b = apply(matrix, ent.vertices[1].x, ent.vertices[1].y);
        const va = vertex(Math.round(a.x * scale), Math.round(-a.y * scale));
        const vb = vertex(Math.round(b.x * scale), Math.round(-b.y * scale));
        segments.push({ seg: [va, vb], layer: lyrName });
        break;
      }

      case 'ARC': {
        // dxf-parser reports ARC angles in radians; arcPointsMm takes degrees.
        // With extrusion z<0 the OCS x axis is mirrored: angle t maps to pi - t.
        const pts = ocsMirrored(ent.extrusionDirectionZ)
          ? arcPointsMm(-ent.center.x, ent.center.y, ent.radius, (Math.PI - ent.endAngle) * RAD2DEG, (Math.PI - ent.startAngle) * RAD2DEG, true, umPerUnit)
          : arcPointsMm(ent.center.x, ent.center.y, ent.radius, ent.startAngle * RAD2DEG, ent.endAngle * RAD2DEG, true, umPerUnit);
        const verts = toScreenVertices(matrix, pts, scale);
        for (let i = 0; i < verts.length - 1; i++) {
          segments.push({ seg: [verts[i], verts[i + 1]], layer: lyrName });
        }
        break;
      }

      case 'CIRCLE': {
        const cx = ocsMirrored(ent.extrusionDirectionZ) ? -ent.center.x : ent.center.x;
        const pts = arcPointsMm(cx, ent.center.y, ent.radius, 0, 360, true, umPerUnit);
        const verts = toScreenVertices(matrix, pts.slice(0, -1), scale);
        closedRings.push({ ring: verts, layer: lyrName });
        break;
      }

      case 'LWPOLYLINE':
      case 'POLYLINE': {
        const isClosed = !!(ent.shape || ent.closed);
        // 3D polylines and meshes have WCS vertices, so only 2D polylines are mirrored.
        const wcsVertices = ent.type === 'POLYLINE'
          && (ent.is3dPolyline || ent.is3dPolygonMesh || ent.isPolyfaceMesh);
        const mirrored = !wcsVertices
          && ocsMirrored(ent.type === 'POLYLINE' ? ent.extrusionDirection?.z : ent.extrusionDirectionZ);
        // Control points of a spline-fitted POLYLINE frame the curve and are not part of it.
        const outline = (ent.vertices ?? []).filter((v: { splineControlPoint?: boolean }) => !v.splineControlPoint);
        const srcVerts: Array<{ x: number; y: number; bulge?: number }> = mirrored
          ? outline.map((v: { x: number; y: number; bulge?: number }) => ({
            x: -v.x, y: v.y, bulge: v.bulge === undefined ? undefined : -v.bulge,
          }))
          : outline;
        const pts = expandVertsMm(srcVerts, isClosed, umPerUnit);
        const verts = toScreenVertices(matrix, pts, scale);
        if (isClosed) {
          closedRings.push({ ring: verts, layer: lyrName });
        } else {
          for (let i = 0; i < verts.length - 1; i++) {
            segments.push({ seg: [verts[i], verts[i + 1]], layer: lyrName });
          }
        }
        break;
      }

      case 'ELLIPSE': {
        const isFull = Math.abs((ent.endAngle - ent.startAngle) - 2 * Math.PI) < 1e-6
          || (Math.abs(ent.startAngle) < 1e-9 && (Math.abs(ent.endAngle) < 1e-9 || Math.abs(ent.endAngle - 2 * Math.PI) < 1e-6));
        // Centre and axis are WCS; seen from below (z<0) parameter t maps to -t.
        const flip = ocsMirrored(ent.extrusionDirectionZ) && !isFull;
        const pts = ellipsePointsMm(
          ent.center.x, ent.center.y,
          ent.majorAxisEndPoint.x, ent.majorAxisEndPoint.y,
          ent.axisRatio,
          flip ? -ent.endAngle : ent.startAngle,
          flip ? -ent.startAngle : (isFull ? ent.startAngle + 2 * Math.PI : ent.endAngle),
          umPerUnit,
        );
        if (isFull) {
          closedRings.push({ ring: toScreenVertices(matrix, pts.slice(0, -1), scale), layer: lyrName });
        } else {
          const verts = toScreenVertices(matrix, pts, scale);
          for (let i = 0; i < verts.length - 1; i++) {
            segments.push({ seg: [verts[i], verts[i + 1]], layer: lyrName });
          }
        }
        break;
      }

      case 'SPLINE': {
        const isClosed = !!ent.closed;
        const mmPts = splinePointsMm({
          degree: ent.degreeOfSplineCurve, controlPoints: ent.controlPoints, knots: ent.knotValues,
          weights: ent.weights, fitPoints: ent.fitPoints,
        }, isClosed, samePointTolerance(matrix, scale), umPerUnit);
        if (mmPts && mmPts.length >= 2) {
          const verts = toScreenVertices(matrix, mmPts, scale);
          if (isClosed) {
            const ring = (verts.length > 1 && verts[0].x === verts[verts.length - 1].x && verts[0].y === verts[verts.length - 1].y)
              ? verts.slice(0, -1)
              : verts;
            closedRings.push({ ring, layer: lyrName });
          } else {
            for (let i = 0; i < verts.length - 1; i++) {
              segments.push({ seg: [verts[i], verts[i + 1]], layer: lyrName });
            }
          }
        } else {
          // Spline with insufficient points (< 2) is ignored
          ignoredCounts[ent.type] = (ignoredCounts[ent.type] ?? 0) + 1;
        }
        break;
      }

      case 'MTEXT':
      case 'TEXT': {
        // Dimension labels written by the exporter (MTEXT on the DIMENSIONS layer) come back as
        // notes, so the values stay visible next to the reference lines that replace the dimensions.
        let posSrc = ent.type === 'MTEXT' ? ent.position : ent.startPoint;
        const align = ent.type === 'MTEXT'
          ? mtextAlignment(ent.attachmentPoint)
          : textAlignment(ent.halign, ent.valign);
        // An aligned TEXT is anchored at its second point.
        if (ent.type === 'TEXT' && (Number(ent.halign) || Number(ent.valign)) && ent.endPoint) {
          posSrc = ent.endPoint;
        }
        if (ent.type === 'TEXT' && ocsMirrored(ent.extrusionDirectionZ)) posSrc = { ...posSrc, x: -posSrc.x };
        if (ent.rotation) console.warn('DXF text rotation is ignored on import:', ent.rotation);
        const rawText: string | undefined = ent.text;
        if (!posSrc || typeof rawText !== 'string') {
          ignoredCounts[ent.type] = (ignoredCounts[ent.type] ?? 0) + 1;
          break;
        }
        const text = ent.type === 'MTEXT' ? decodeMtext(rawText) : decodePercentCodes(rawText);
        if (text.trim() === '') break;
        const hMm: number = (ent.type === 'MTEXT' ? ent.height : ent.textHeight) ?? 0;
        annotations.push(createTextAnnotation(text, matrix, posSrc.x, posSrc.y, hMm, align, lyrName, scale));
        break;
      }

      case 'SOLID': {
        const corners: Pt[] = (ent.points ?? []).filter(Boolean);
        if (corners.length < 3) {
          ignoredCounts[ent.type] = (ignoredCounts[ent.type] ?? 0) + 1;
          break;
        }
        referencePaths.push({ layer: lyrName, points: toScreenVertices(matrix, solidOutline(corners), scale) });
        break;
      }

      default: {
        // Definition points of a dimension are not drawn.
        if (!(referenceOnly && ent.type === 'POINT')) {
          ignoredCounts[ent.type] = (ignoredCounts[ent.type] ?? 0) + 1;
        }
        break;
      }
    }
    if (referenceOnly) moveToReferencePaths(segments, segmentStart, closedRings, ringStart, referencePaths);
    if (hidden) markHidden();
  } catch (e) {
    console.warn(`Error converting DXF entity ${ent.type}:`, e);
    ignoredCounts[ent.type] = (ignoredCounts[ent.type] ?? 0) + 1;
  }
}

  // The LAYER table is read directly because dxf-parser drops most layer
  // attributes. Its parsed table is only a fallback.
  let rawLayers: Parameters<typeof buildImportResult>[2] = parseDxfLayerTable(dxfText).map((l) => ({
    ...l,
    color: l.trueColor === undefined ? undefined : rgbIntToHex(l.trueColor),
  }));
  if (rawLayers.length === 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rawLayerMap: Record<string, any> = dxf?.tables?.layer?.layers ?? {};
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rawLayers = Object.values(rawLayerMap).map((rl: any) => ({
      name: decodeUnicodeEscapes((rl.name ?? '0') as string),
      colorIndex: rl.colorIndex as number | undefined,
      frozen: rl.frozen as boolean | undefined,
    }));
  }

  return buildImportResult(segments, closedRings, rawLayers, {
    ...options, unitName, scale, referencePaths, annotations,
    ignoredCounts: visibleIgnored, hiddenIgnoredCounts: hiddenIgnored, hiddenCount,
    unitAssumed: options.scale === undefined && unitAssumed,
    unitUnsupportedCode,
  });
}
