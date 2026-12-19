import { describe, it, expect } from 'vitest';
import { recoverLoops, type LoopEdge } from '../../src/dxf/loop-recovery';
import { vertex } from '../../src/core/vertex';

const line = (x1: number, y1: number, x2: number, y2: number, layer = 'A'): LoopEdge => ({
  a: vertex(x1, y1), b: vertex(x2, y2), layer,
});
const pair = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  const p = `${a.x},${a.y}`, q = `${b.x},${b.y}`;
  return p < q ? `${p}|${q}` : `${q}|${p}`;
};

/** Small deterministic random numbers. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('recoverLoops', () => {
  it('returns nothing when no group contains a loop', () => {
    expect(recoverLoops([line(0, 0, 10, 0), line(10, 0, 10, 10), line(10, 10, 20, 20)], 10).groups).toEqual([]);
    expect(recoverLoops([], 10).groups).toEqual([]);
  });

  it('returns only the groups in which a loop was found', () => {
    const lines = [
      line(0, 0, 100, 0), line(100, 0, 100, 100), line(100, 100, 0, 100), line(0, 100, 0, 0), line(0, 0, 100, 100),
      line(1000, 0, 1100, 0), line(1100, 0, 1100, 100),
    ];
    const { groups } = recoverLoops(lines, 10);
    expect(groups).toHaveLength(1);
    expect(groups[0].edges.sort()).toEqual([0, 1, 2, 3, 4]);
    expect(groups[0].rings).toHaveLength(1);
    expect(groups[0].rings[0].ring).toHaveLength(4);
    expect(groups[0].paths.map((p) => p.points.length)).toEqual([2]);
  });

  it('treats line ends within the touch distance as one point', () => {
    const { groups } = recoverLoops([
      line(0, 0, 100, 0), line(104, 3, 100, 100), line(100, 100, 0, 100), line(0, 100, 5, 4), line(0, 0, 100, 100),
    ], 10);
    expect(groups).toHaveLength(1);
    expect(groups[0].rings[0].ring).toHaveLength(4);
  });

  it('uses every line at most once per layer, whatever the drawing looks like', () => {
    const next = random(12345);
    for (let round = 0; round < 300; round++) {
      const points = 4 + Math.floor(next() * 8);
      const grid = Array.from({ length: points }, () => ({ x: Math.floor(next() * 5) * 100, y: Math.floor(next() * 5) * 100 }));
      const lines = Array.from({ length: 3 + Math.floor(next() * 25) }, () => {
        const a = grid[Math.floor(next() * points)];
        const b = grid[Math.floor(next() * points)];
        return line(a.x, a.y, b.x, b.y, next() < 0.3 ? 'B' : 'A');
      });
      const distinct = new Set(lines.filter((l) => l.a.x !== l.b.x || l.a.y !== l.b.y).map((l) => pair(l.a, l.b)));
      // A line drawn on two layers may come back once for each layer, but not more often.
      const layersOf = new Map<string, Set<string>>();
      for (const l of lines) layersOf.set(pair(l.a, l.b), (layersOf.get(pair(l.a, l.b)) ?? new Set()).add(l.layer));

      const { groups } = recoverLoops(lines, 10);
      const seen = new Map<string, number>();
      const count = (a: { x: number; y: number }, b: { x: number; y: number }) => {
        const key = pair(a, b);
        seen.set(key, (seen.get(key) ?? 0) + 1);
      };
      for (const group of groups) {
        for (const { ring } of group.rings) {
          expect(ring.length).toBeGreaterThanOrEqual(3);
          ring.forEach((v, i) => count(v, ring[(i + 1) % ring.length]));
        }
        for (const { points: chain } of group.paths) chain.forEach((v, i) => i > 0 && count(chain[i - 1], v));
      }
      for (const [key, times] of seen) {
        expect(distinct.has(key), `round ${round}: ${key} is not a drawn line`).toBe(true);
        expect(times, `round ${round}: ${key} used ${times} times`).toBeLessThanOrEqual(layersOf.get(key)!.size);
      }
      // Lines of a group that has a loop are all accounted for.
      for (const group of groups) {
        const drawn = new Set(group.edges.map((i) => lines[i]).filter((l) => l.a.x !== l.b.x || l.a.y !== l.b.y).map((l) => pair(l.a, l.b)));
        for (const key of drawn) expect(seen.has(key), `round ${round}: ${key} was lost`).toBe(true);
      }
    }
  });

  it('copes with a large lattice of lines', () => {
    const lines: LoopEdge[] = [];
    const n = 40;
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j < n; j++) {
        lines.push(line(i * 100, j * 100, i * 100, (j + 1) * 100));
        lines.push(line(j * 100, i * 100, (j + 1) * 100, i * 100));
      }
    }
    const { groups } = recoverLoops(lines, 10);
    expect(groups).toHaveLength(1);
    expect(groups[0].rings.length).toBeGreaterThan(0);
  });

  it('keeps a doubled line of another layer that belongs to no outline', () => {
    const { groups } = recoverLoops([
      line(0, 0, 100, 0), line(100, 0, 100, 100), line(100, 100, 0, 100), line(0, 100, 0, 0),
      line(0, 0, 100, 100, 'A'), line(0, 0, 100, 100, 'B'),
    ], 10);
    expect(groups).toHaveLength(1);
    expect(groups[0].paths.map((p) => p.layer).sort()).toEqual(['A', 'B']);
  });

  it('reports a group that is too large to search', () => {
    const lines: LoopEdge[] = [];
    const n = 100; // 2 * 101 * 100 = 20,200 lines in one group
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j < n; j++) {
        lines.push(line(i * 100, j * 100, i * 100, (j + 1) * 100));
        lines.push(line(j * 100, i * 100, (j + 1) * 100, i * 100));
      }
    }
    const result = recoverLoops(lines, 10);
    expect(result.groups).toEqual([]);
    expect(result.skipped).toBe(1);
  });

  it('orders lines that leave a node at nearly the same angle exactly', () => {
    // A square whose top edge has a node 1 µm off the straight line, plus a diagonal.
    const { groups } = recoverLoops([
      line(0, 0, 1_000_000, 0), line(1_000_000, 0, 1_000_000, 1_000_000), line(1_000_000, 1_000_000, 500_000, 1_000_001),
      line(500_000, 1_000_001, 0, 1_000_000), line(0, 1_000_000, 0, 0), line(0, 0, 1_000_000, 1_000_000),
    ], 10);
    expect(groups).toHaveLength(1);
    expect(groups[0].rings[0].ring).toHaveLength(5);
  });
});
