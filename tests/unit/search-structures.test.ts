import { describe, it, expect } from 'vitest';
import { EndpointIndex } from '../../src/dxf/endpoint-index';
import { hasSelfIntersection, hasSelfIntersectionBy, type SelfIntersectionStrategy } from '../../src/normalize';
import { dist } from '../../src/core/geometry';
import { vertex } from '../../src/core/vertex';
import type { Point, Ring } from '../../src/types';

// The 60,000 vertex cases build their rings and run the check twice, which can outlast
// Vitest's 5 s default on a busy CI runner with coverage enabled. The explicit 8 s bound on
// the check itself still catches a regression to an all-pairs comparison.
const LARGE_RING_TIMEOUT = 30_000;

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
  const STRATEGIES: SelfIntersectionStrategy[] = ['sweep-x', 'sweep-y', 'grid'];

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

  it('agrees with a comparison of every edge pair on rings with more edges', () => {
    const rand = randomInts(23);
    let intersecting = 0;
    for (let n = 0; n < 300; n++) {
      const count = 33 + rand(120);
      // A star around the origin is simple; the odd far spike gives edges that span many
      // grid cells, and swapping two corners in half of the rings makes most of them cross.
      const ring = Array.from({ length: count }, (_, k) => {
        const radius = rand(15) === 0 ? 5000 + rand(5000) : 200 + rand(300);
        const angle = (2 * Math.PI * k) / count;
        return vertex(Math.round(radius * Math.cos(angle)), Math.round(radius * Math.sin(angle)));
      });
      if (n % 2 === 1) {
        const a = rand(count);
        const b = rand(count);
        [ring[a], ring[b]] = [ring[b], ring[a]];
      }
      const expected = bruteForce(ring);
      if (expected) intersecting++;

      // Stretching along one axis or swapping the axes keeps the answer but changes which
      // of the sweeps and the grid is cheapest, so each of them gets checked.
      const variants = [
        ring,
        ring.map((p) => vertex(p.y, p.x)),
        ring.map((p) => vertex(p.x * 50, p.y)),
        ring.map((p) => vertex(p.x, p.y * 50)),
      ];
      for (const variant of variants) {
        expect(hasSelfIntersection(variant)).toBe(expected);
        for (const strategy of STRATEGIES) expect(hasSelfIntersectionBy(variant, strategy)).toBe(expected);
      }
    }
    expect(intersecting).toBeGreaterThan(0);
    expect(intersecting).toBeLessThan(300);
  });

  it('agrees with a comparison of every edge pair on jagged rings', () => {
    const rand = randomInts(37);
    let intersecting = 0;
    for (let n = 0; n < 40; n++) {
      const count = 400 + rand(400);
      // Corners jumping in and out make edges overlap a lot along both axes, which only
      // the grid keeps cheap.
      const ring = Array.from({ length: count }, (_, k) => {
        const radius = 1000 + rand(1000);
        const angle = (2 * Math.PI * k) / count;
        return vertex(Math.round(radius * Math.cos(angle)), Math.round(radius * Math.sin(angle)));
      });
      if (n % 2 === 1) {
        const a = rand(count);
        const b = (a + 2 + rand(5)) % count;
        [ring[a], ring[b]] = [ring[b], ring[a]];
      }
      const expected = bruteForce(ring);
      if (expected) intersecting++;

      expect(hasSelfIntersection(ring)).toBe(expected);
      for (const strategy of STRATEGIES) expect(hasSelfIntersectionBy(ring, strategy)).toBe(expected);
    }
    expect(intersecting).toBeGreaterThan(0);
    expect(intersecting).toBeLessThan(40);
  });

  /**
   * A comb of 4 * teeth + 2 vertices. Along its teeth every edge spans the same range, so
   * a sweep along that axis compares every pair; teeth as long as the comb is wide make
   * the edges cover many grid cells too.
   */
  function comb(teeth: number, toothLength: number, vertical: boolean): Ring {
    const at = (along: number, across: number) => (vertical ? vertex(across, along) : vertex(along, across));
    const ring: Ring = [at(0, 0)];
    for (let k = 0; k < teeth; k++) {
      ring.push(at(toothLength, 2000 * k), at(toothLength, 2000 * k + 1000));
      ring.push(at(1000, 2000 * k + 1000), at(1000, 2000 * k + 2000));
    }
    ring.push(at(0, 2000 * teeth));
    return ring;
  }

  it.each([
    ['horizontal short', 10_000, false],
    ['horizontal long', 30_000_000, false],
    ['vertical short', 10_000, true],
    ['vertical long', 30_000_000, true],
  ])('checks a 60,000 vertex %s-toothed comb quickly', (_, toothLength, vertical) => {
    const teeth = 15_000;
    const ring = comb(teeth, toothLength as number, vertical as boolean);
    const start = performance.now();
    expect(hasSelfIntersection(ring)).toBe(false);
    // An all-pairs comparison takes tens of seconds here.
    expect(performance.now() - start).toBeLessThan(8_000);

    // Moving one tooth tip into the next tooth makes the ring cross itself.
    const crossed = [...ring];
    const tip = crossed[2 + 4 * 7_000];
    crossed[2 + 4 * 7_000] = vertical ? vertex(tip.x + 1500, tip.y) : vertex(tip.x, tip.y + 1500);
    expect(hasSelfIntersection(crossed)).toBe(true);
  }, LARGE_RING_TIMEOUT);

  it('checks a 60,000 vertex ring jagged along both axes quickly', () => {
    // Corners jumping in and out around a circle: edges overlap heavily along x and y and
    // are long next to the grid cells, so neither sweep helps and the grid must follow the
    // edges cell by cell.
    const rand = randomInts(5);
    const count = 60_000;
    const ring = Array.from({ length: count }, (_, k) => {
      const radius = 50_000 + rand(10_000);
      const angle = (2 * Math.PI * k) / count;
      return vertex(Math.round(radius * Math.cos(angle)), Math.round(radius * Math.sin(angle)));
    });
    const start = performance.now();
    expect(hasSelfIntersection(ring)).toBe(false);
    // An all-pairs comparison takes tens of seconds here.
    expect(performance.now() - start).toBeLessThan(8_000);

    // Swapping two corners on opposite sides makes the ring cross itself.
    const crossed = [...ring];
    [crossed[10_000], crossed[40_000]] = [crossed[40_000], crossed[10_000]];
    expect(hasSelfIntersection(crossed)).toBe(true);
  }, LARGE_RING_TIMEOUT);
});
