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

  it('keeps the worker and drawing when one request fails', async () => {
    const worker = fakeWorker();
    const client = clientFor(worker);
    await client.parse(new ArrayBuffer(0));
    const original = worker.postMessage;
    // Make the next request fail in the worker without touching the retained drawing.
    worker.postMessage = (request: DwgRequest) => {
      if ('id' in request && request.type === 'rebuild' && request.gapToleranceUm === 1) {
        worker.onmessage?.({ data: { id: request.id, error: 'boom' } });
        return;
      }
      original(request);
    };
    await expect(client.rebuild(1, false)).rejects.toThrow('boom');
    expect(worker.terminated).toBe(false);
    expect((await client.rebuild(1000, false)).result.polygons).toHaveLength(1);
  });

  it('can parse again on the same worker after a parse failure', async () => {
    let calls = 0;
    const worker = fakeWorker(async () => {
      if (calls++ === 0) throw new Error('bad file');
      return parseOpenSquare();
    });
    const client = clientFor(worker);
    await expect(client.parse(new ArrayBuffer(0))).rejects.toThrow('bad file');
    await expect(client.rebuild(1000, false)).rejects.toThrow('no longer available');
    expect(worker.terminated).toBe(false);
    expect((await client.parse(new ArrayBuffer(0))).hasSegments).toBe(true);
  });

  it('terminates the worker on release and recreates it on the next parse', async () => {
    const first = fakeWorker();
    const client = clientFor(first, fakeWorker());
    await client.parse(new ArrayBuffer(0));
    client.release();
    expect(first.terminated).toBe(true);
    expect((await client.parse(new ArrayBuffer(0))).hasSegments).toBe(true);
  });

  it('tears everything down on a worker error event', async () => {
    const worker = fakeWorker(() => new Promise(() => undefined));
    const client = clientFor(worker);
    const p = client.parse(new ArrayBuffer(0));
    (worker.onerror as unknown as (e: { message: string }) => void)({ message: 'crash' });
    await expect(p).rejects.toThrow('crash');
    expect(worker.terminated).toBe(true);
  });
});
