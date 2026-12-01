import { describe, it, expect } from 'vitest';
import { buildImportResult, type ImportRing, type ImportSegment } from '../../src/dxf/importer';
import { runDrc, DEFAULT_DRC_CONFIG } from '../../src/core/drc';
import { vertex } from '../../src/core/vertex';

// Guards against a return to all-pairs work: each stage takes well under a second
// here, but tens of seconds when it grows with the square of the shape count.
const PADS = 40_000;
const LIMIT_MS = 8_000;

function pads(): ImportRing[] {
  const side = Math.ceil(Math.sqrt(PADS));
  return Array.from({ length: PADS }, (_, i) => {
    const x = (i % side) * 1000;
    const y = Math.floor(i / side) * 1000;
    return { layer: 'PASTE', ring: [vertex(x, y), vertex(x + 500, y), vertex(x + 500, y + 500), vertex(x, y + 500)] };
  });
}

function elapsed<T>(work: () => T): { value: T; ms: number } {
  const start = performance.now();
  const value = work();
  return { value, ms: performance.now() - start };
}

describe('performance with many shapes', () => {
  it('builds closed rings and checks them', { timeout: 120_000 }, () => {
    const rings = pads();
    const built = elapsed(() => buildImportResult([], rings, []));
    expect(built.value.polygons).toHaveLength(PADS);
    expect(built.ms).toBeLessThan(LIMIT_MS);

    const checked = elapsed(() => runDrc(built.value.polygons, built.value.layers, DEFAULT_DRC_CONFIG));
    expect(checked.value).toEqual([]);
    expect(checked.ms).toBeLessThan(LIMIT_MS);
  });

  it('builds rings chained from lines', { timeout: 120_000 }, () => {
    const segments: ImportSegment[] = pads().flatMap(({ ring, layer }) =>
      ring.map((v, k): ImportSegment => ({ layer, seg: [v, ring[(k + 1) % ring.length]] })));
    const built = elapsed(() => buildImportResult(segments, [], []));
    expect(built.value.polygons).toHaveLength(PADS);
    expect(built.ms).toBeLessThan(LIMIT_MS);
  });
});
