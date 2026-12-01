// Request handling of the DWG worker, kept apart from the worker globals.

import { rechainImport, type ImportResult } from '../dxf/importer';
import type { DwgImport, DwgRequest, DwgResponse } from './protocol';

/**
 * Returns a handler that parses with `parse` and keeps the last parsed result so
 * that it can be rebuilt. It resolves to the response to post, or null.
 */
export function createDwgSession(
  parse: (buf: ArrayBuffer) => Promise<ImportResult>,
): (request: DwgRequest) => Promise<DwgResponse | null> {
  let parsed: ImportResult | null = null;

  const strip = (result: ImportResult): DwgImport => {
    const copy: ImportResult = { ...result };
    delete copy.source;
    return { result: copy, hasSegments: !!parsed?.source?.segments.length };
  };

  return async (request) => {
    if (request.type === 'release') {
      parsed = null;
      return null;
    }
    const { id } = request;
    try {
      if (request.type === 'parse') {
        parsed = null;
        parsed = await parse(request.buf);
        return { id, ...strip(parsed) };
      }
      if (!parsed) throw new Error('The DWG data is no longer available');
      return { id, ...strip(rechainImport(parsed, request.gapToleranceUm, request.includeHidden)) };
    } catch (err) {
      return { id, error: err instanceof Error ? err.message : String(err) };
    }
  };
}
