import type { Point, Ring } from '../types';

/** Corners turning by up to this angle are taken as part of a curve (an octagon turns by 45°). */
const MAX_CURVE_TURN = (50 * Math.PI) / 180;
/**
 * Limits of the turn that whole-µm rounding may add to a curve or take from it, so that a
 * square corner never passes, neither outward nor inward.
 */
const MAX_ROUNDING_OUTWARD = (30 * Math.PI) / 180;
const MAX_ROUNDING_INWARD = (60 * Math.PI) / 180;
/** Largest total turn of a round end. Beyond it the outline closes again behind a neck. */
const MAX_END_TURN = (190 * Math.PI) / 180;
/**
 * Width (µm) that a curve can lose on both sides together to its approximation by straight
 * edges and to the rounding of its vertices.
 */
const CURVE_WIDTH_ALLOWANCE_UM = 2.4;

/**
 * Tells the curved parts of a ring from its corners, for measuring widths. The distance
 * between two edges of a curve is not a width of the shape: on a circle it takes every
 * value from zero up to the diameter.
 */
export class RoundOutline {
  private readonly n: number;
  /** Turn at each vertex, and how much of it rounding can account for. */
  private readonly turns: number[];
  private readonly noise: number[];
  private readonly lengths: number[];
  /** Per turning direction, how many of the vertices before each index break a curve. */
  private readonly breaks: [number[], number[]] = [[0], [0]];
  /** Sum of the turns at the vertices before each index. */
  private readonly turned: number[] = [0];

  // Indices run over the ring twice, so that a run of vertices may pass its start.
  constructor(private readonly ring: Ring) {
    const n = this.n = ring.length;
    this.lengths = ring.map((p, i) => {
      const q = ring[(i + 1) % n];
      return Math.hypot(q.x - p.x, q.y - p.y);
    });
    const turns = this.turns = ring.map((p, i) => {
      const o = ring[(i + n - 1) % n], q = ring[(i + 1) % n];
      const ux = p.x - o.x, uy = p.y - o.y, vx = q.x - p.x, vy = q.y - p.y;
      return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    });
    // Rounding moves each end of an edge by up to half a µm in x and y.
    const tilt = this.lengths.map((length) => Math.SQRT2 / length);
    this.noise = tilt.map((t, v) => t + tilt[(v + n - 1) % n]);
    // Per turning direction, the least direction an edge can have after the ones before it.
    // It bounds the inward turns together: many small ones are a real hollow, not rounding.
    const reached = [-tilt[n - 1], -tilt[n - 1]];
    for (let k = 0; k < 2 * n; k++) {
      const v = k % n;
      const rounding = this.noise[v];
      this.turned.push(this.turned[k] + turns[v]);
      [turns[v], -turns[v]].forEach((turn, side) => {
        const direction = side === 0 ? this.turned[k + 1] : -this.turned[k + 1];
        const curved = turn >= -Math.min(rounding, MAX_ROUNDING_INWARD)
          && turn <= MAX_CURVE_TURN + Math.min(rounding, MAX_ROUNDING_OUTWARD)
          && direction + tilt[v] >= reached[side];
        reached[side] = curved ? Math.max(reached[side], direction - tilt[v]) : direction - tilt[v];
        this.breaks[side].push(this.breaks[side][k] + (curved ? 0 : 1));
      });
    }
  }

  /** Whether the ring has no corners at all. */
  private get isRound(): boolean {
    return this.breaks.some((side) => side[2 * this.n] === 0);
  }

  /** Whether the outline curves in one direction at all vertices from..to, both included. */
  private isCurve(from: number, to: number): boolean {
    return this.breaks.some((side) => side[to + 1] === side[from]);
  }

  /**
   * Whether edges i < j, `gap` apart, lie across a round end of the outline: one of them is
   * a step of the curve that joins them. `forward` tells whether that curve runs from i to j
   * or on from j to i. Sides longer than the gap are not steps, so the narrow end of a
   * tapered slot still counts as a width.
   */
  isRoundEnd(i: number, j: number, forward: boolean, gap: number): boolean {
    const [a, b] = forward ? [i, j] : [j, i + this.n];
    // Edge a runs from vertex a to a + 1, and edge b from vertex b to b + 1.
    if (!this.isCurve(a + 1, b)) return false;
    if (!this.isRound && Math.abs(this.turned[b + 1] - this.turned[a + 1]) > MAX_END_TURN) return false;
    const { n, lengths } = this;
    return (lengths[a % n] < gap && this.isCurve(a, b))
      || (lengths[b % n] < gap && this.isCurve(a + 1, Math.min(b + 1, 2 * n - 1)));
  }

  /**
   * Whether edge i is a straight side of a shape `width` wide, not a step of a curve: it is
   * too long for a step of a circle that wide, and either much longer than the edges beside
   * it or, as in an octagon, between two real corners.
   */
  private isSide(i: number, width: number): boolean {
    const { n, lengths, turns, noise } = this;
    const next = (i + 1) % n;
    const length = lengths[i] - Math.SQRT2;
    // Steps of a circle stay within 0.5 µm of it, or 1 µm where rounding has merged two.
    if (length <= 0 || length ** 2 <= 4 * width) return false;
    return length > 2 * Math.max(lengths[(i + n - 1) % n], lengths[next])
      || (Math.abs(turns[i]) > noise[i] && Math.abs(turns[next]) > noise[next]);
  }

  /**
   * Smallest width of a ring without corners, if it is below `limit`. Unless it lies between
   * two straight sides, it must be below by more than the approximation can account for.
   */
  width(limit: number): { width: number; loc: Point } | null {
    const { ring, n } = this;
    if (n < 5 || !this.isRound) return null;

    let twiceArea = 0;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % n];
      twiceArea += p.x * q.y - q.x * p.y;
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    });
    // A shape is at least as wide as its area divided by its longest extent.
    if (Math.abs(twiceArea) / 2 >= limit * Math.hypot(maxX - minX, maxY - minY)) return null;

    let best: { width: number; loc: Point } | null = null;
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n];
      const nx = -(b.y - a.y) / this.lengths[i], ny = (b.x - a.x) / this.lengths[i];
      let lo = 0, hi = 0;
      let farAt = i;
      const across = (p: Point) => (p.x - a.x) * nx + (p.y - a.y) * ny;
      for (let k = 0; k < n; k++) {
        const d = across(ring[k]);
        if (d < lo) { lo = d; if (-lo > hi) farAt = k; }
        if (d > hi) { hi = d; if (hi >= -lo) farAt = k; }
      }
      const width = hi - lo;
      if (width >= (best?.width ?? limit)) continue;
      const far = ring[farAt];
      // The opposite side starts or ends at the farthest vertex.
      const before = (farAt + n - 1) % n;
      const isParallel = (k: number) => Math.abs(across(ring[k]) - across(far)) <= Math.SQRT2;
      const betweenSides = this.isSide(i, width)
        && ((isParallel((farAt + 1) % n) && this.isSide(farAt, width))
          || (isParallel(before) && this.isSide(before, width)));
      if (!betweenSides && width >= limit - CURVE_WIDTH_ALLOWANCE_UM) continue;
      const midX = (a.x + b.x) / 2, midY = (a.y + b.y) / 2;
      best = { width, loc: { x: Math.round((midX + far.x) / 2), y: Math.round((midY + far.y) / 2) } };
    }
    return best;
  }
}
