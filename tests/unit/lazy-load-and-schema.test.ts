import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('localforage', () => {
  const store = new Map<string, unknown>();
  return {
    default: {
      setItem: async (k: string, v: unknown) => { store.set(k, v); },
      getItem: async (k: string) => store.get(k) ?? null,
      removeItem: async (k: string) => { store.delete(k); },
    },
  };
});

describe('loading a document saved by a newer version', () => {
  it('refuses instead of repairing it', async () => {
    const localforage = (await import('localforage')).default;
    const { loadDocWithStats, loadDoc, NewerSchemaError, CURRENT_SCHEMA_VERSION } = await import('../../src/state/docStore');
    await localforage.setItem('doc:newer', { schemaVersion: CURRENT_SCHEMA_VERSION + 1, shapes: [] });
    await expect(loadDocWithStats('newer')).rejects.toBeInstanceOf(NewerSchemaError);
    await expect(loadDoc('newer')).rejects.toBeInstanceOf(NewerSchemaError);
  });

  it('still loads a current document', async () => {
    const localforage = (await import('localforage')).default;
    const { loadDocWithStats, CURRENT_SCHEMA_VERSION } = await import('../../src/state/docStore');
    await localforage.setItem('doc:current', { schemaVersion: CURRENT_SCHEMA_VERSION, shapes: [] });
    const loaded = await loadDocWithStats('current');
    expect(loaded?.state.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });
});

describe('loadFont lazy import', () => {
  afterEach(() => {
    vi.doUnmock('opentype.js');
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('rejects when opentype.js cannot be loaded and retries on the next call', async () => {
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ArrayBuffer(8))));
    vi.doMock('opentype.js', () => { throw new Error('chunk load failed'); });
    const { loadFont } = await import('../../src/core/font-loader');
    await expect(loadFont()).rejects.toThrow();

    const fakeFont = { unitsPerEm: 1000 };
    vi.doUnmock('opentype.js');
    vi.doMock('opentype.js', () => ({ parse: () => fakeFont }));
    await expect(loadFont()).resolves.toBe(fakeFont);
  });
});
