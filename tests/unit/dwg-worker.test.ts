import { describe, it, expect } from 'vitest';
import { createDwgSession } from '../../src/dwg/session';
import { DwgWorkerClient } from '../../src/dwg/client';
import type { DwgRequest } from '../../src/dwg/protocol';
import { buildImportResult } from '../../src/dxf/importer';
import { vertex } from '../../src/core/vertex';

/** Three sides of a square and a fourth one that stops 500 µm short. */
async function parseOpenSquare() {
  const corners = [vertex(0, 0), vertex(10000, 0), vertex(10000, 10000), vertex(0, 10000), vertex(0, 500)];
  return buildImportResult(
    corners.slice(1).map((v, i) => ({ layer: '0', seg: [corners[i], v] })), [], [],
  );
}

/** A worker that runs the session in this thread. */
function fakeWorker(parse = parseOpenSquare) {
  const handle = createDwgSession(parse);
  const worker = {
    terminated: false,
    onmessage: null as ((e: { data: unknown }) => void) | null,
    onerror: null,
    postMessage(request: DwgRequest) {
      void handle(request).then((data) => { if (data) worker.onmessage?.({ data }); });
    },
    terminate() { worker.terminated = true; },
  };
  return worker;
}

const clientFor = (...workers: ReturnType<typeof fakeWorker>[]) =>
  new DwgWorkerClient(() => workers.shift() as unknown as Worker);

describe('DWG worker', () => {
  it('keeps the source geometry and rebuilds from it', async () => {
    const client = clientFor(fakeWorker());
    const parsed = await client.parse(new ArrayBuffer(0));
    expect(parsed.hasSegments).toBe(true);
    expect(parsed.result.source).toBeUndefined();
    expect(parsed.result.polygons).toHaveLength(0);

    const rebuilt = await client.rebuild(1000, false);
    expect(rebuilt.result.source).toBeUndefined();
    expect(rebuilt.result.polygons).toHaveLength(1);
  });

  it('answers overlapping requests separately', async () => {
    const client = clientFor(fakeWorker());
    await client.parse(new ArrayBuffer(0));
    const [wide, narrow] = await Promise.all([client.rebuild(1000, false), client.rebuild(10, false)]);
    expect(wide.result.polygons).toHaveLength(1);
    expect(narrow.result.polygons).toHaveLength(0);
  });

  it('cannot rebuild after the geometry is released', async () => {
    const client = clientFor(fakeWorker());
    await client.parse(new ArrayBuffer(0));
    client.release();
    await expect(client.rebuild(1000, false)).rejects.toThrow('no longer available');
  });

  it('discards a worker that failed and starts another one', async () => {
    const broken = fakeWorker(async () => { throw new Error('bad file'); });
    const client = clientFor(broken, fakeWorker());
    await expect(client.parse(new ArrayBuffer(0))).rejects.toThrow('bad file');
    expect(broken.terminated).toBe(true);
    await expect(client.rebuild(1000, false)).rejects.toThrow('no longer available');
    expect((await client.parse(new ArrayBuffer(0))).hasSegments).toBe(true);
  });
});
