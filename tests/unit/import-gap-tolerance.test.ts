import { describe, it, expect } from 'vitest';
import { buildImportResult, rechainImport } from '../../src/dxf/importer';
import { vertex } from '../../src/core/vertex';
import type { Vertex } from '../../src/types';

type Line = [number, number, number, number];
const segs = (lines: Line[], layer = 'A') => lines.map(([x1, y1, x2, y2]) => ({
  seg: [vertex(x1, y1), vertex(x2, y2)] as [Vertex, Vertex], layer,
}));
const build = (lines: Line[], gapToleranceUm?: number) =>
  buildImportResult(segs(lines), [], [], { gapToleranceUm });
const coords = (ring: Vertex[]) => ring.map((v) => `${v.x},${v.y}`).sort();

/** A 10 mm square whose last edge stops about 280 µm short of the start. */
const gappedSquare: Line[] = [
  [0, 0, 10000, 0], [10000, 0, 10000, 10000], [10000, 10000, 0, 10000], [0, 10000, 200, 200],
];

describe('import gap tolerance', () => {
  it('leaves a gapped outline open by default but still lists its layer', () => {
    const result = build(gappedSquare);
    expect(result.polygons).toHaveLength(0);
    expect(result.ignoredCounts['OPEN_PATHS']).toBeGreaterThan(0);
    expect(result.layers.map((l) => l.name)).toEqual(['A']);
  });

  it('closes it with a wider tolerance without losing the end vertex', () => {
    const result = build(gappedSquare, 300);
    expect(result.polygons).toHaveLength(1);
    expect(result.ignoredCounts['OPEN_PATHS']).toBeUndefined();
    expect(coords(result.polygons[0].outer)).toContain('200,200');
  });

  it('keeps both vertices of a gap in the middle of an outline', () => {
    const result = build([
      [0, 0, 10000, 0], [10200, 100, 10000, 10000], [10000, 10000, 0, 10000], [0, 10000, 0, 0],
    ], 300);
    expect(result.polygons).toHaveLength(1);
    expect(coords(result.polygons[0].outer)).toEqual(
      ['0,0', '0,10000', '10000,0', '10000,10000', '10200,100']);
  });

  it('does not close early when segments are shorter than the tolerance', () => {
    const lines: Line[] = [
      [0, 0, 100, 0], [100, 0, 200, 100], [200, 100, 100, 200], [100, 200, 0, 200], [0, 200, -100, 100], [-100, 100, 0, 0],
    ];
    const result = build(lines, 1000);
    expect(result.polygons).toHaveLength(1);
    expect(result.polygons[0].outer).toHaveLength(6);
  });

  it('joins the nearest endpoint, not the first one found', () => {
    const result = build([...gappedSquare.slice(0, 3), [300, 10000, 300, 5000], [0, 10000, 0, 0]], 400);
    expect(coords(result.polygons[0].outer)).toEqual(['0,0', '0,10000', '10000,0', '10000,10000']);
  });

  it('can be applied repeatedly and keeps other ignored counts', () => {
    const parsed = buildImportResult(segs(gappedSquare), [], [], { ignoredCounts: { HATCH: 2 } });
    const wide = rechainImport(parsed, 300);
    expect(wide.polygons).toHaveLength(1);
    expect(wide.ignoredCounts).toEqual({ HATCH: 2 });
    const narrow = rechainImport(wide, 10);
    expect(narrow.polygons).toHaveLength(0);
    expect(narrow.ignoredCounts['HATCH']).toBe(2);
    expect(narrow.ignoredCounts['OPEN_PATHS']).toBeGreaterThan(0);
  });
});
