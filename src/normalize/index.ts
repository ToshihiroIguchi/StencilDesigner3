import type { Point, Ring, Polygon } from '../types';

/** Remove consecutive duplicate points from a ring, preserving vertex IDs. */
function removeDuplicates(ring: Ring): Ring {
  const result: Ring = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const prev = result[result.length - 1];
    if (!prev || prev.x !== p.x || prev.y !== p.y) {
      result.push(p); // preserve vertex with its ID
    }
  }
  // Remove last point if it equals the first (explicit closure not allowed)
  if (result.length > 1) {
    const first = result[0];
    const last = result[result.length - 1];
    if (first.x === last.x && first.y === last.y) {
      result.pop();
    }
  }
  return result;
}

/** Remove collinear points, preserving vertex IDs of surviving vertices. */
function removeCollinear(ring: Ring): Ring {
  if (ring.length < 3) return ring;
  const result: Ring = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const prev = ring[(i - 1 + n) % n];
    const curr = ring[i];
    const next = ring[(i + 1) % n];
    const cross = (curr.x - prev.x) * (next.y - prev.y) - (curr.y - prev.y) * (next.x - prev.x);
    if (cross !== 0) {
      result.push(curr); // preserve vertex with its ID
    }
  }
  return result;
}

/** Signed area × 2 (integer, no division). Positive = CCW, Negative = CW. */
export function signedArea2(ring: Ring): number {
  let area = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += ring[i].x * ring[j].y;
    area -= ring[j].x * ring[i].y;
  }
  return area;
}

/** Ensure ring is counter-clockwise (CCW). Used for outer rings. Preserves vertex IDs. */
function ensureCCW(ring: Ring): Ring {
  return signedArea2(ring) >= 0 ? ring : [...ring].reverse();
}

/** Ensure ring is clockwise (CW). Used for holes. Preserves vertex IDs. */
function ensureCW(ring: Ring): Ring {
  return signedArea2(ring) <= 0 ? ring : [...ring].reverse();
}

/** Rings up to this many edges compare every pair. */
const SELF_INTERSECTION_BRUTE_FORCE_EDGES = 32;
/**
 * The grid is skipped when its edges would fill more than this many cells per edge on
 * average, which bounds its memory.
 */
const SELF_INTERSECTION_MAX_CELLS_PER_EDGE = 32;

/**
 * Number of pairs whose closed intervals [lo, hi] overlap: what a sweep along that axis
 * compares.
 */
function overlappingIntervalPairs(lo: Float64Array, hi: Float64Array): number {
  const n = lo.length;
  const sorted = Float64Array.from(lo).sort();
  let disjoint = 0;
  for (let i = 0; i < n; i++) {
    // Edges starting after this one ends.
    let a = 0;
    let b = n;
    while (a < b) {
      const mid = (a + b) >> 1;
      if (sorted[mid] <= hi[i]) a = mid + 1;
      else b = mid;
    }
    disjoint += n - a;
  }
  return (n * (n - 1)) / 2 - disjoint;
}

/**
 * A sweep along x that needs no more than this many comparisons per edge settles the
 * question at once; past that, the cheapest strategy is worked out first.
 */
const SELF_INTERSECTION_QUICK_SWEEP_BUDGET = 8;

/** Ways of finding the pairs of edges that could meet. */
export type SelfIntersectionStrategy = 'sweep-x' | 'sweep-y' | 'grid';

/** Bounding boxes of a ring's edges, and the exact test of one pair. */
interface RingEdges {
  minX: Float64Array;
  minY: Float64Array;
  maxX: Float64Array;
  maxY: Float64Array;
  crosses: (i: number, j: number) => boolean;
}

function ringEdges(ring: Ring): RingEdges {
  const n = ring.length;
  const minX = new Float64Array(n);
  const minY = new Float64Array(n);
  const maxX = new Float64Array(n);
  const maxY = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    minX[i] = Math.min(a.x, b.x);
    minY[i] = Math.min(a.y, b.y);
    maxX[i] = Math.max(a.x, b.x);
    maxY[i] = Math.max(a.y, b.y);
  }
  const crosses = (i: number, j: number): boolean => {
    const gap = Math.abs(i - j);
    if (gap <= 1 || gap === n - 1) return false; // the same or adjacent edges
    if (minX[j] > maxX[i] || maxX[j] < minX[i] || minY[j] > maxY[i] || maxY[j] < minY[i]) return false;
    return segmentsIntersect(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n]);
  };
  return { minX, minY, maxX, maxY, crosses };
}

/**
 * Returns true if self-intersecting (touching counts). Only edges that could meet are
 * compared. Most rings are settled by a short sweep along x; for the rest, whichever is
 * cheapest of a sweep along x, a sweep along y and a uniform grid is counted out first,
 * so a ring that is slow for one (a comb whose teeth all span the same x range, say)
 * goes to another, and rings with tens of thousands of vertices stay fast.
 */
export function hasSelfIntersection(ring: Ring): boolean {
  const n = ring.length;
  if (n < 4) return false;
  const edges = ringEdges(ring);
  const { minX, minY, maxX, maxY, crosses } = edges;

  if (n <= SELF_INTERSECTION_BRUTE_FORCE_EDGES) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 2; j < n; j++) if (crosses(i, j)) return true;
    }
    return false;
  }

  const quick = sweep(minX, maxX, crosses, SELF_INTERSECTION_QUICK_SWEEP_BUDGET * n);
  if (quick !== undefined) return quick;

  const grid = planGrid(ring, edges);
  const costX = overlappingIntervalPairs(minX, maxX);
  const costY = overlappingIntervalPairs(minY, maxY);
  if (grid && grid.cost < costX && grid.cost < costY) return grid.run();
  return (costX <= costY ? sweep(minX, maxX, crosses) : sweep(minY, maxY, crosses)) === true;
}

/**
 * Checks a ring with one given strategy, so that tests can compare each of them with an
 * all-pairs check. Returns null when the grid would take too much memory for this ring.
 */
export function hasSelfIntersectionBy(ring: Ring, strategy: SelfIntersectionStrategy): boolean | null {
  if (ring.length < 4) return false;
  const edges = ringEdges(ring);
  if (strategy === 'sweep-x') return sweep(edges.minX, edges.maxX, edges.crosses) === true;
  if (strategy === 'sweep-y') return sweep(edges.minY, edges.maxY, edges.crosses) === true;
  const grid = planGrid(ring, edges);
  return grid ? grid.run() : null;
}

/**
 * Compares the edges whose [lo, hi] intervals overlap, in order of lo. Returns undefined
 * when more than budget pairs would have to be compared and none of those crossed.
 */
function sweep(
  lo: Float64Array,
  hi: Float64Array,
  crosses: (i: number, j: number) => boolean,
  budget = Infinity,
): boolean | undefined {
  const n = lo.length;
  const order: number[] = new Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => lo[a] - lo[b]);
  let compared = 0;
  for (let k = 0; k < n; k++) {
    const i = order[k];
    for (let m = k + 1; m < n && lo[order[m]] <= hi[i]; m++) {
      if (crosses(i, order[m])) return true;
      if (++compared > budget) return undefined;
    }
  }
  return false;
}

/**
 * Lays a grid of about one cell per edge over the ring, puts each edge in the cells its
 * line passes through, and counts the pairs it would compare: edges sharing a cell.
 * Returns null when the edges would fill too many cells.
 *
 * Cell positions are worked out in floating point. They only choose which pairs to test,
 * and are widened so that they can only add candidates; every pair is still decided by
 * the exact integer test in segmentsIntersect, and no coordinate is produced.
 */
function planGrid(ring: Ring, edges: RingEdges): { cost: number; run: () => boolean } | null {
  const { minX, minY, maxX, maxY, crosses } = edges;
  const n = minX.length;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    x0 = Math.min(x0, minX[i]);
    y0 = Math.min(y0, minY[i]);
    x1 = Math.max(x1, maxX[i]);
    y1 = Math.max(y1, maxY[i]);
  }
  const w = x1 - x0;
  const h = y1 - y0;
  // About n cells over the bounding box, and never more than n along one side, so there
  // are at most about 3n cells.
  const size = Math.max(1, Math.ceil(Math.sqrt((Math.max(w, 1) * Math.max(h, 1)) / n)), Math.ceil(Math.max(w, h) / n));
  const cols = Math.floor(w / size) + 1;
  const rows = Math.floor(h / size) + 1;
  // Cell ranges are widened by this much (in cells) so that rounding in the slab
  // arithmetic can only add cells, never miss one a point of the edge lies in.
  const slack = 1e-7;
  const clampInt = (v: number, hi: number) => Math.min(hi, Math.max(0, v));

  /**
   * Calls visit with every cell edge i passes through: column by column, the rows its
   * line spans within that column.
   */
  const traverse = (i: number, visit: (cell: number) => void): void => {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const ax = (a.x - x0) / size, ay = (a.y - y0) / size;
    const bx = (b.x - x0) / size, by = (b.y - y0) / size;
    const xa = Math.min(ax, bx), xb = Math.max(ax, bx);
    const c0 = clampInt(Math.floor(xa - slack), cols - 1);
    const c1 = clampInt(Math.floor(xb + slack), cols - 1);
    const yAt = (x: number) => (bx === ax ? ay : ay + ((x - ax) * (by - ay)) / (bx - ax));
    for (let c = c0; c <= c1; c++) {
      let lo: number, hi: number;
      if (bx === ax) {
        lo = Math.min(ay, by);
        hi = Math.max(ay, by);
      } else {
        const ya = yAt(Math.min(xb, Math.max(xa, c)));
        const yb = yAt(Math.min(xb, Math.max(xa, c + 1)));
        lo = Math.min(ya, yb);
        hi = Math.max(ya, yb);
      }
      const r0 = clampInt(Math.floor(lo - slack), rows - 1);
      const r1 = clampInt(Math.floor(hi + slack), rows - 1);
      for (let r = r0; r <= r1; r++) visit(r * cols + c);
    }
  };

  const counts = new Int32Array(cols * rows);
  let total = 0;
  for (let i = 0; i < n && total <= SELF_INTERSECTION_MAX_CELLS_PER_EDGE * n; i++) {
    traverse(i, (cell) => {
      counts[cell]++;
      total++;
    });
  }
  if (total > SELF_INTERSECTION_MAX_CELLS_PER_EDGE * n) return null;
  let cost = total;
  for (let c = 0; c < counts.length; c++) cost += (counts[c] * (counts[c] - 1)) / 2;

  const run = (): boolean => {
    // Cell c holds items[start[c]] up to items[start[c + 1]].
    const start = new Int32Array(counts.length + 1);
    for (let c = 0; c < counts.length; c++) start[c + 1] = start[c] + counts[c];
    const fill = start.slice(0, counts.length);
    const items = new Int32Array(total);
    for (let i = 0; i < n; i++) traverse(i, (cell) => { items[fill[cell]++] = i; });

    // Each edge is compared with the later edges in its cells; seen[j] === i marks a pair
    // already compared through another shared cell.
    const seen = new Int32Array(n).fill(-1);
    let found = false;
    for (let i = 0; i < n && !found; i++) {
      traverse(i, (cell) => {
        for (let k = start[cell]; k < start[cell + 1] && !found; k++) {
          const j = items[k];
          if (j <= i || seen[j] === i) continue;
          seen[j] = i;
          if (crosses(i, j)) found = true;
        }
      });
    }
    return found;
  };
  return { cost, run };
}

function cross2d(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function onSegment(p: Point, a: Point, b: Point): boolean {
  return (
    Math.min(a.x, b.x) <= p.x &&
    p.x <= Math.max(a.x, b.x) &&
    Math.min(a.y, b.y) <= p.y &&
    p.y <= Math.max(a.y, b.y)
  );
}

function segmentsIntersect(a1: Point, a2: Point, b1: Point, b2: Point): boolean {
  const d1 = cross2d(b1, b2, a1);
  const d2 = cross2d(b1, b2, a2);
  const d3 = cross2d(a1, a2, b1);
  const d4 = cross2d(a1, a2, b2);

  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  if (d1 === 0 && onSegment(a1, b1, b2)) return true;
  if (d2 === 0 && onSegment(a2, b1, b2)) return true;
  if (d3 === 0 && onSegment(b1, a1, a2)) return true;
  if (d4 === 0 && onSegment(b2, a1, a2)) return true;
  return false;
}

/** Normalize a single ring: remove duplicates, collinear points, enforce orientation. */
function normalizeRing(ring: Ring, isHole: boolean): Ring {
  let r = removeDuplicates(ring);
  r = removeCollinear(r);
  // Fewer than 3 points or zero area means a degenerate ring
  if (r.length < 3 || signedArea2(r) === 0) return [];
  return isHole ? ensureCW(r) : ensureCCW(r);
}

/** Validate and normalize a polygon. Throws if geometry is irreparably invalid. */
export function normalize(polygon: Polygon): Polygon {
  const outer = normalizeRing(polygon.outer, false);
  if (outer.length < 3) {
    throw new Error(`Polygon ${polygon.id}: outer ring has fewer than 3 points after normalization`);
  }
  if (hasSelfIntersection(outer)) {
    // Flag as DRC error but keep the polygon for display
    console.warn(`Polygon ${polygon.id}: outer ring has self-intersections`);
  }

  const holes = polygon.holes
    .map((h) => normalizeRing(h, true))
    .filter((h) => h.length >= 3);

  return { ...polygon, outer, holes };
}

export interface NormalizeAllStats {
  polygons: Polygon[];
  droppedCount: number;
  /** Input polygons that could not be normalized. */
  dropped: Polygon[];
  /** Degenerate holes removed from polygons that were kept. */
  droppedHoles: Array<{ ring: Ring; layer: string }>;
}

/** Normalize all polygons in a list with statistics on dropped degenerate shapes. */
export function normalizeAllWithStats(polygons: Polygon[]): NormalizeAllStats {
  const result: Polygon[] = [];
  const dropped: Polygon[] = [];
  const droppedHoles: NormalizeAllStats['droppedHoles'] = [];
  for (const poly of polygons) {
    try {
      const normalized = normalize(poly);
      result.push(normalized);
      if (normalized.holes.length < poly.holes.length) {
        for (const ring of poly.holes) {
          if (normalizeRing(ring, true).length < 3) droppedHoles.push({ ring, layer: poly.layer });
        }
      }
    } catch (e) {
      dropped.push(poly);
      console.warn(`normalizeAll: dropped polygon ${poly.id} (layer="${poly.layer}"): ${e}`);
    }
  }
  return { polygons: result, droppedCount: dropped.length, dropped, droppedHoles };
}

/** Normalize all polygons in a list. Filters out degenerate ones. */
export function normalizeAll(polygons: Polygon[]): Polygon[] {
  return normalizeAllWithStats(polygons).polygons;
}

/** Compute signed area in µm² (may be large, use BigInt if needed for very large shapes). */
export function area(ring: Ring): number {
  return Math.abs(signedArea2(ring)) / 2;
}

/** Bounding box of a ring. */
export function bbox(ring: Ring): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/** Point-in-polygon test (ray casting). */
export function pointInRing(p: Point, ring: Ring): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i].x, yi = ring[i].y;
    const xj = ring[j].x, yj = ring[j].y;
    const intersect = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}
