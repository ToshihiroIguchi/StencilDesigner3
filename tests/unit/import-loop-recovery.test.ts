import { describe, it, expect } from 'vitest';
import { buildImportResult } from '../../src/dxf/importer';
import { vertex } from '../../src/core/vertex';
import type { Vertex } from '../../src/types';

type Line = [number, number, number, number];
type Layered = Line | [number, number, number, number, string];

const build = (lines: Layered[]) => buildImportResult(
  lines.map(([x1, y1, x2, y2, layer]) => ({
    seg: [vertex(x1, y1), vertex(x2, y2)] as [Vertex, Vertex], layer: layer ?? 'A',
  })),
  [], [],
);
const coords = (ring: Vertex[]) => ring.map((v) => `${v.x},${v.y}`).sort();
const CORNERS = ['0,0', '0,10000', '10000,0', '10000,10000'];

const square = (x = 0, y = 0, size = 10000, layer?: string): Layered[] => {
  const x2 = x + size, y2 = y + size;
  const l = (a: number, b: number, c: number, d: number): Layered => (layer ? [a, b, c, d, layer] : [a, b, c, d]);
  return [l(x, y, x2, y), l(x2, y, x2, y2), l(x2, y2, x, y2), l(x, y2, x, y)];
};
const openLines = (r: ReturnType<typeof build>) => (r.openPaths ?? []).map((p) => p.points.length);

describe('closed outlines that chaining alone leaves open', () => {
  it('a plain square is still one shape', () => {
    const r = build(square());
    expect(r.polygons).toHaveLength(1);
    expect(r.openPaths).toEqual([]);
  });

  it('keeps the square when a diagonal crosses it', () => {
    const r = build([...square(), [0, 0, 10000, 10000]]);
    expect(r.polygons).toHaveLength(1);
    expect(coords(r.polygons[0].outer)).toEqual(CORNERS);
    expect(openLines(r)).toEqual([2]);
    expect(r.ignoredCounts['OPEN_PATHS']).toBe(1);
  });

  it('keeps the square when one edge is drawn twice', () => {
    const r = build([[0, 0, 10000, 0], ...square()]);
    expect(r.polygons).toHaveLength(1);
    expect(coords(r.polygons[0].outer)).toEqual(CORNERS);
    expect(openLines(r)).toEqual([]);
  });

  it('keeps the square when the doubled edge is drawn the other way round', () => {
    const r = build([...square(), [10000, 0, 0, 0]]);
    expect(r.polygons).toHaveLength(1);
    expect(openLines(r)).toEqual([]);
  });

  it('keeps the square and a line sticking out of a corner', () => {
    const r = build([[-5000, -5000, 0, 0], ...square(), [10000, 10000, 15000, 15000]]);
    expect(r.polygons).toHaveLength(1);
    expect(coords(r.polygons[0].outer)).toEqual(CORNERS);
    expect(openLines(r).sort()).toEqual([2, 2]);
  });

  it('joins a square whose last edge is on another layer', () => {
    const r = build([...square(0, 0, 10000, 'A').slice(0, 3), [0, 10000, 0, 0, 'B']]);
    expect(r.polygons).toHaveLength(1);
    expect(r.polygons[0].layer).toBe('A');
    expect(coords(r.polygons[0].outer)).toEqual(CORNERS);
    expect(r.ignoredCounts['OPEN_PATHS']).toBeUndefined();
  });

  it('takes the layer that draws most of the outline, then the first by name', () => {
    const half = build([
      [0, 0, 10000, 0, 'B'], [10000, 0, 10000, 10000, 'B'],
      [10000, 10000, 0, 10000, 'A'], [0, 10000, 0, 0, 'A'],
    ]);
    expect(half.polygons).toHaveLength(1);
    expect(half.polygons[0].layer).toBe('A');
    const mostlyB = build([
      [0, 0, 10000, 0, 'B'], [10000, 0, 10000, 10000, 'B'],
      [10000, 10000, 0, 10000, 'B'], [0, 10000, 0, 0, 'A'],
    ]);
    expect(mostlyB.polygons[0].layer).toBe('B');
  });

  it('does not take lines of another layer that lead nowhere', () => {
    const r = build([...square(0, 0, 10000, 'A'), [10000, 10000, 20000, 20000, 'B']]);
    expect(r.polygons).toHaveLength(1);
    expect(r.polygons[0].layer).toBe('A');
    expect(openLines(r)).toEqual([2]);
  });

  it('turns the outline of a nested square into a hole, with the line between them kept as a reference', () => {
    const r = build([...square(), ...square(3000, 3000, 4000), [0, 0, 3000, 3000]]);
    expect(r.polygons).toHaveLength(1);
    expect(r.polygons[0].holes).toHaveLength(1);
    expect(openLines(r)).toEqual([2]);
  });

  it('recovers both of two squares that touch at a corner and have a diagonal each', () => {
    const r = build([
      ...square(), [0, 0, 10000, 10000],
      ...square(10000, 10000), [10000, 10000, 20000, 20000],
    ]);
    expect(r.polygons).toHaveLength(2);
    // The two diagonals meet at the shared corner and form one straight line.
    expect(openLines(r)).toEqual([3]);
  });

  it('drops the copy of an edge that is a few µm off, too', () => {
    const r = build([...square(), [2, 1, 10003, 2]]);
    expect(r.polygons).toHaveLength(1);
    expect(openLines(r)).toEqual([]);
  });

  it('closes a square whose corner is a few µm off', () => {
    const r = build([[0, 0, 10000, 0], [10003, 2, 10000, 10000], [10000, 10000, 0, 10000], [0, 10000, 4, 3], [0, 0, 10000, 10000]]);
    expect(r.polygons).toHaveLength(1);
  });
});

describe('what chaining already gets right stays as it is', () => {
  it('two squares sharing a corner', () => {
    const r = build([...square(), ...square(10000, 10000)]);
    expect(r.polygons).toHaveLength(2);
    expect(r.openPaths).toEqual([]);
  });

  it('two squares sharing an edge that is drawn twice', () => {
    const r = build([...square(), ...square(10000, 0)]);
    expect(r.polygons).toHaveLength(2);
    expect(r.openPaths).toEqual([]);
  });

  it('three lines of a square stay an open path', () => {
    const r = build(square().slice(0, 3));
    expect(r.polygons).toHaveLength(0);
    expect(openLines(r)).toEqual([4]);
  });

  it('a lone line stays an open path', () => {
    const r = build([[0, 0, 5000, 0]]);
    expect(r.polygons).toHaveLength(0);
    expect(openLines(r)).toEqual([2]);
  });

  it('a gap wider than the tolerance stays open', () => {
    const r = build([[0, 0, 10000, 0], [10000, 0, 10000, 10000], [10000, 10000, 0, 10000], [0, 10000, 0, 200]]);
    expect(r.polygons).toHaveLength(0);
    expect(openLines(r)).toEqual([5]);
  });

  it('a figure-eight drawn from its crossing becomes two shapes', () => {
    const r = build([
      [0, 0, 5000, 5000], [5000, 5000, 10000, 0], [10000, 0, 5000, -5000], [5000, -5000, 0, 0],
      [0, 0, -5000, 5000], [-5000, 5000, -10000, 0], [-10000, 0, -5000, -5000], [-5000, -5000, 0, 0],
    ]);
    expect(r.polygons).toHaveLength(2);
    expect(r.openPaths).toEqual([]);
  });

  it('keeps a triangle on corners of a notched shape as its own shape, not a hole', () => {
    const notched = [[0, 0], [20000, 0], [20000, 10000], [10000, 10000], [10000, 20000], [0, 20000]]
      .map(([x, y]) => vertex(x, y));
    const triangle = [[20000, 10000], [10000, 20000], [0, 0]].map(([x, y]) => vertex(x, y));
    const r = buildImportResult([], [{ ring: notched, layer: 'A' }, { ring: triangle, layer: 'A' }], []);
    expect(r.polygons).toHaveLength(2);
    expect(r.polygons.every((p) => p.holes.length === 0)).toBe(true);
  });
});
