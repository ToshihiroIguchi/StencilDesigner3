import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, unknown>();
let setDelay: Promise<void> | null = null;

vi.mock('localforage', () => ({
  default: {
    setItem: async (k: string, v: unknown) => {
      if (setDelay) await setDelay;
      store.set(k, JSON.parse(JSON.stringify(v)));
    },
    getItem: async (k: string) => {
      const v = store.get(k);
      return v === undefined ? null : JSON.parse(JSON.stringify(v));
    },
    removeItem: async (k: string) => { store.delete(k); },
  },
}));

vi.mock('../../src/ui/modals', () => ({ showMessageModal: vi.fn(async () => true) }));

beforeEach(() => {
  store.clear();
  setDelay = null;
  vi.resetModules();
});

const sq = (x0: number, y0: number, n: number) => [
  { x: x0, y: y0 }, { x: x0 + n, y: y0 }, { x: x0 + n, y: y0 + n }, { x: x0, y: y0 + n },
];

describe('writeDoc', () => {
  it('does not clear the dirty flag', async () => {
    const m = await import('../../src/state/docStore');
    const { createDefaultState } = await import('../../src/types');
    const meta = await m.createDoc('A');
    m.markDirty();
    await m.writeDoc(meta.id, createDefaultState());
    expect(m.getIsDirty()).toBe(true);
  });

  it('keeps the dirty flag across a project file import', async () => {
    const m = await import('../../src/state/docStore');
    const { importProjectFile } = await import('../../src/ui/fileManager');
    m.markDirty();
    const file = new File([JSON.stringify({ shapes: [], layers: [] })], 'p.sd3');
    let dirtyAtOpen: boolean | null = null;
    await importProjectFile(file, async () => { dirtyAtOpen = m.getIsDirty(); });
    expect(dirtyAtOpen).toBe(true);
  });
});

describe('saveDoc race', () => {
  it('keeps an edit made while the doc list is being read', async () => {
    const m = await import('../../src/state/docStore');
    const { createDefaultState } = await import('../../src/types');
    const meta = await m.createDoc('A');
    m.markDirty();
    const p = m.saveDoc(meta.id, createDefaultState());
    m.markDirty(); // edit during the first await
    await p;
    expect(m.getIsDirty()).toBe(true);
  });
});

describe('document sanitizing', () => {
  it('repairs missing holes, bad points and fractional coordinates', async () => {
    const { migrateStateWithStats } = await import('../../src/state/docStore');
    const { createDefaultState } = await import('../../src/types');
    const base = createDefaultState();
    const { state, droppedShapes } = migrateStateWithStats({
      ...base,
      shapes: [
        { id: 'a', layer: '0', outer: sq(0.4, 0.4, 1000) },
        { id: 'b', layer: '0', outer: [{ x: 0, y: 0 }, { x: NaN, y: 1 }] },
        { id: 'c', layer: '0', outer: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 5 }, { x: 'x', y: 2 }], holes: [] },
      ] as never,
      dimensions: [{
        id: 'd', kind: 'linear-h', offset: 10.6, layer: 'DIMENSIONS', frozen: false,
        anchor1: { kind: 'free', point: { x: 1.5, y: 2.5 } },
        anchor2: { kind: 'free', point: { x: 3, y: 4 } },
      }] as never,
      annotations: [{ id: 'n', text: 't', origin: { x: 1.2, y: 3.7 }, heightUm: 5000.4, layer: 'DIMENSIONS' }] as never,
    });
    expect(state.shapes.map((s) => s.id)).toEqual(['a', 'c']);
    expect(state.shapes[0].holes).toEqual([]);
    for (const p of state.shapes[0].outer) {
      expect(Number.isInteger(p.x) && Number.isInteger(p.y)).toBe(true);
    }
    expect(droppedShapes).toBe(1);
    const d = state.dimensions[0];
    expect(d.offset).toBe(11);
    expect(d.anchor1).toMatchObject({ point: { x: 2, y: 3 } });
    expect(state.annotations[0].origin).toEqual({ x: 1, y: 4 });
    expect(Number.isInteger(state.annotations[0].heightUm)).toBe(true);
  });

  it('assigns missing ids and makes shape ids unique', async () => {
    const { migrateStateWithStats } = await import('../../src/state/docStore');
    const { createDefaultState } = await import('../../src/types');
    const { state } = migrateStateWithStats({
      ...createDefaultState(),
      shapes: [
        { id: 'a', layer: '0', outer: sq(0, 0, 1000), holes: [] },
        { id: 'a', layer: '0', outer: sq(5000, 0, 1000), holes: [] },
        { layer: '0', outer: sq(10000, 0, 1000), holes: [] },
      ] as never,
    });
    const ids = state.shapes.map((s) => s.id);
    expect(ids[0]).toBe('a');
    expect(new Set(ids).size).toBe(3);
    expect(ids.every((i) => typeof i === 'string' && i.length > 0)).toBe(true);
    const vids = state.shapes.flatMap((s) => s.outer.map((v) => v.id));
    expect(vids.every((i) => typeof i === 'string' && i.length > 0)).toBe(true);
    expect(new Set(vids).size).toBe(vids.length);
  });

  it('drops dimensions and annotations with unusable points instead of moving them to the origin', async () => {
    const { migrateStateWithStats } = await import('../../src/state/docStore');
    const { createDefaultState } = await import('../../src/types');
    const dim = (a1: unknown, a2: unknown) => ({ id: 'd', kind: 'linear-h', offset: 0, layer: 'DIMENSIONS', frozen: false, anchor1: a1, anchor2: a2 });
    const ok = { kind: 'free', point: { x: 1, y: 2 } };
    const r = migrateStateWithStats({
      ...createDefaultState(),
      dimensions: [
        dim(ok, ok),
        dim({ kind: 'free' }, ok),
        dim({ kind: 'vertex', shapeId: 's', ringIndex: -1, vertexId: 'v', cachedPoint: { x: NaN, y: 0 } }, ok),
      ] as never,
      annotations: [
        { id: 'n1', text: 't', origin: { x: 1, y: 2 }, heightUm: 5000, layer: 'DIMENSIONS' },
        { id: 'n2', text: 't', heightUm: 5000, layer: 'DIMENSIONS' },
      ] as never,
    });
    expect(r.state.dimensions).toHaveLength(1);
    expect(r.droppedDimensions).toBe(2);
    expect(r.state.annotations).toHaveLength(1);
    expect(r.droppedAnnotations).toBe(1);
  });

  it('falls back to default layers when the document has no layers', async () => {
    const { migrateStateWithStats } = await import('../../src/state/docStore');
    const { state } = migrateStateWithStats({ schemaVersion: 8, shapes: [] } as never);
    expect(state.layers.some((l) => l.name === '0')).toBe(true);
  });

  it('defaults a missing or invalid display unit to mm and keeps a valid one', async () => {
    const { migrateStateWithStats } = await import('../../src/state/docStore');
    expect(migrateStateWithStats({ shapes: [] }).state.displayUnit).toBe('mm');
    expect(migrateStateWithStats({ shapes: [], displayUnit: 'inch' } as never).state.displayUnit).toBe('mm');
    expect(migrateStateWithStats({ shapes: [], displayUnit: 'um' }).state.displayUnit).toBe('um');
  });

  it('stamps the current schema version but keeps a newer stored one', async () => {
    const { migrateStateWithStats, CURRENT_SCHEMA_VERSION } = await import('../../src/state/docStore');
    expect(migrateStateWithStats({ shapes: [], schemaVersion: 3 }).state.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrateStateWithStats({ shapes: [] }).state.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(migrateStateWithStats({ shapes: [], schemaVersion: CURRENT_SCHEMA_VERSION + 1 }).state.schemaVersion)
      .toBe(CURRENT_SCHEMA_VERSION + 1);
  });

  it('reports dropped shapes after a project import', async () => {
    const { importProjectFile } = await import('../../src/ui/fileManager');
    const { showMessageModal } = await import('../../src/ui/modals');
    const raw = { shapes: [{ id: 'a', layer: '0', outer: sq(0, 0, 1000), holes: [] }, { id: 'b', outer: [{ x: 0, y: 0 }] }] };
    await importProjectFile(new File([JSON.stringify(raw)], 'p.sd3'), async () => undefined);
    expect(showMessageModal).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('1 shape') }));
  });
});

describe('validateProjectJson version check', () => {
  it('rejects files from a newer schema', async () => {
    const { validateProjectJson } = await import('../../src/ui/fileManager');
    expect(() => validateProjectJson({ shapes: [], schemaVersion: 999 })).toThrow('newer version');
    expect(() => validateProjectJson({ shapes: [], schemaVersion: 8 })).not.toThrow();
  });
});
