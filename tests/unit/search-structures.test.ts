import { describe, it, expect } from 'vitest';
import { EndpointIndex } from '../../src/dxf/endpoint-index';
import { hasSelfIntersection } from '../../src/normalize';
import { dist } from '../../src/core/geometry';
import { vertex } from '../../src/core/vertex';
import type { Point, Ring } from '../../src/types';

/** Deterministic pseudo random integers, so that failures can be reproduced. */
function randomInts(seed: number): (max: number) => number {
  let s = seed;
  return (max) => {
    s = (s * 48271) % 2147483647;
    return s % max;
  };
}

describe('EndpointIndex', () => {
  it.each([5, 300, 1_000_000])('finds the same nearest point as a full scan (distance %i)', (maxDistance) => {
    const rand = randomInts(maxDistance);
    const points: Point[] = Array.from({ length: 400 }, () => ({ x: rand(2000), y: rand(2000) }));
    const index = new EndpointIndex(points);
    const left = new Set(points.map((_, i) => i));

    while (left.size > 0) {
      const p = { x: rand(2200) - 100, y: rand(2200) - 100 };
      const distances = [...left].map((id) => dist(points[id], p));
      const nearest = Math.min(...distances.map((d) => (d <= 20 ? 0 : d)));

      const found = index.nearest(p, maxDistance, 20);

      if (nearest > maxDistance) {
        expect(found).toBeNull();
      } else {
        expect(found?.distance).toBe(nearest);
        expect(left.has(found!.id)).toBe(true);
      }
      const gone = [...left][rand(left.size)];
      left.delete(gone);
      index.remove(gone);
    }
    expect(index.nearest({ x: 0, y: 0 }, 1e9, 0)).toBeNull();
  });
});

describe('hasSelfIntersection', () => {
  /** Compares every pair of non adjacent edges. */
  function bruteForce(ring: Ring): boolean {
    const side = (o: Point, a: Point, b: Point) => Math.sign((a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x));
    const within = (p: Point, a: Point, b: Point) => Math.min(a.x, b.x) <= p.x && p.x <= Math.max(a.x, b.x)
      && Math.min(a.y, b.y) <= p.y && p.y <= Math.max(a.y, b.y);
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        const [a, b, c, d] = [ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n]];
        const [d1, d2, d3, d4] = [side(c, d, a), side(c, d, b), side(a, b, c), side(a, b, d)];
        if (d1 * d2 < 0 && d3 * d4 < 0) return true;
        if ((d1 === 0 && within(a, c, d)) || (d2 === 0 && within(b, c, d))
          || (d3 === 0 && within(c, a, b)) || (d4 === 0 && within(d, a, b))) return true;
      }
    }
    return false;
  }

  it('agrees with a comparison of every edge pair', () => {
    const rand = randomInts(11);
    let intersecting = 0;
    for (let n = 0; n < 2000; n++) {
      const ring = Array.from({ length: 4 + rand(6) }, () => vertex(rand(30), rand(30)));
      const expected = bruteForce(ring);
      if (expected) intersecting++;

      expect(hasSelfIntersection(ring)).toBe(expected);
    }
    expect(intersecting).toBeGreaterThan(0);
    expect(intersecting).toBeLessThan(2000);
  });
});
