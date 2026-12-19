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

  it('falls back to default layers when schemaVersion >= 2 has no layers', async () => {
    const { migrateStateWithStats } = await import('../../src/state/docStore');
    const { state } = migrateStateWithStats({ schemaVersion: 8, shapes: [] } as never);
    expect(state.layers.some((l) => l.name === '0')).toBe(true);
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
