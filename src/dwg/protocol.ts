// Messages between the main thread and the DWG worker.
// The unchained source geometry is far larger than the result built from it, so
// it stays in the worker, which also does the rebuilding.

import type { ImportResult } from '../dxf/importer';

export type DwgRequest =
  | { id: number; type: 'parse'; buf: ArrayBuffer }
  | { id: number; type: 'rebuild'; gapToleranceUm: number; includeHidden: boolean }
  /** Drops the retained source geometry; not answered. */
  | { type: 'release' };

export interface DwgImport {
  /** Without `source`. */
  result: ImportResult;
  /** True when the drawing has open lines, so the gap tolerance matters. */
  hasSegments: boolean;
}

export type DwgResponse =
  | ({ id: number } & DwgImport)
  | { id: number; error: string };
