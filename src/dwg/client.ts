// Main-thread side of the DWG worker.

import type { DwgImport, DwgRequest, DwgResponse } from './protocol';

interface Pending {
  resolve: (value: DwgImport) => void;
  reject: (reason: Error) => void;
}

export class DwgWorkerClient {
  private worker: Worker | null = null;
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();

  constructor(
    private readonly createWorker: () => Worker =
      () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
  ) {}

  /** Parses a DWG file. buf is transferred (zero-copy). */
  parse(buf: ArrayBuffer): Promise<DwgImport> {
    this.worker ??= this.start();
    return this.request(this.worker, (id) => ({ id, type: 'parse', buf }), [buf]);
  }

  /** Rebuilds the last parsed drawing with another gap tolerance or choice of hidden objects. */
  rebuild(gapToleranceUm: number, includeHidden: boolean): Promise<DwgImport> {
    if (!this.worker) return Promise.reject(new Error('The DWG data is no longer available'));
    return this.request(this.worker, (id) => ({ id, type: 'rebuild', gapToleranceUm, includeHidden }));
  }

  /** Frees the geometry the worker retains for rebuilding. */
  release(): void {
    const message: DwgRequest = { type: 'release' };
    this.worker?.postMessage(message);
  }

  private start(): Worker {
    const worker = this.createWorker();
    worker.onmessage = (e: MessageEvent<DwgResponse>) => {
      const response = e.data;
      if ('error' in response) {
        this.fail(response.error);
        return;
      }
      const waiting = this.pending.get(response.id);
      this.pending.delete(response.id);
      waiting?.resolve({ result: response.result, hasSegments: response.hasSegments });
    };
    worker.onerror = (e) => this.fail(e.message || 'The worker raised an error');
    return worker;
  }

  private request(
    worker: Worker, message: (id: number) => DwgRequest, transfer: Transferable[] = [],
  ): Promise<DwgImport> {
    const id = this.nextId++;
    return new Promise<DwgImport>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage(message(id), transfer);
    });
  }

  /** A worker that reported a failure is discarded, as its WASM state may be corrupt. */
  private fail(message: string): void {
    this.worker?.terminate();
    this.worker = null;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const { reject } of waiting) reject(new Error(message));
  }
}
