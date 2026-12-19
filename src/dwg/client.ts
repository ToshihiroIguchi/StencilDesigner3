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

  /**
   * Frees the worker with the geometry it retains and its WASM heap. A new worker is created lazily
   * by the next parse. Requests still in flight are rejected.
   */
  release(): void {
    this.discard('The DWG data is no longer available');
  }

  private start(): Worker {
    const worker = this.createWorker();
    worker.onmessage = (e: MessageEvent<DwgResponse>) => {
      const response = e.data;
      if ('error' in response) {
        // A request that failed on its own leaves the worker and its retained drawing usable.
        const failed = this.pending.get(response.id);
        this.pending.delete(response.id);
        failed?.reject(new Error(response.error));
        return;
      }
      const waiting = this.pending.get(response.id);
      this.pending.delete(response.id);
      waiting?.resolve({ result: response.result, hasSegments: response.hasSegments });
    };
    worker.onerror = (e) => this.discard(e.message || 'The worker raised an error');
    worker.onmessageerror = () => this.discard('The worker sent an unreadable message');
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

  /** Terminates the worker and rejects every pending request. Used when the worker itself failed. */
  private discard(message: string): void {
    this.worker?.terminate();
    this.worker = null;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const { reject } of waiting) reject(new Error(message));
  }
}
