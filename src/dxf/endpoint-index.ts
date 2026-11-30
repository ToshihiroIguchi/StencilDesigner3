import type { Point } from '../types';
import { dist } from '../core/geometry';

export interface NearestPoint {
  id: number;
  /** Distance to the point, or 0 when it is within the touching distance. */
  distance: number;
}

const NONE = 0x7fffffff;

/**
 * k-d tree over a fixed point set with removal. Its search time does not depend
 * on how large the search distance is compared with the spacing of the points.
 */
export class EndpointIndex {
  /** Point ids in tree order: each range is split at its middle element. */
  private readonly order: Int32Array;
  private readonly position: Int32Array;
  /** Lowest id not yet removed in the range whose middle is this position, or NONE. */
  private readonly lowest: Int32Array;
  private readonly removed: Uint8Array;

  constructor(private readonly points: Point[]) {
    const n = points.length;
    this.order = Int32Array.from({ length: n }, (_, i) => i);
    this.position = new Int32Array(n);
    this.lowest = new Int32Array(n);
    this.removed = new Uint8Array(n);
    this.build(0, n, 0);
    for (let i = 0; i < n; i++) this.position[this.order[i]] = i;
  }

  private build(lo: number, hi: number, axis: 0 | 1): void {
    if (lo >= hi) return;
    const mid = (lo + hi) >> 1;
    this.select(lo, hi - 1, mid, axis);
    const next = axis === 0 ? 1 : 0;
    this.build(lo, mid, next);
    this.build(mid + 1, hi, next);
    this.update(lo, mid, hi);
  }

  /** Quickselect: puts the element of rank k at k, smaller ones before it. */
  private select(left: number, right: number, k: number, axis: 0 | 1): void {
    const { order, points } = this;
    const value = (id: number) => (axis === 0 ? points[id].x : points[id].y);
    while (right > left) {
      const pivot = order[(left + right) >> 1];
      const pv = value(pivot);
      let i = left;
      let j = right;
      while (i <= j) {
        // Ties are broken by id, so that all keys differ.
        while (value(order[i]) < pv || (value(order[i]) === pv && order[i] < pivot)) i++;
        while (value(order[j]) > pv || (value(order[j]) === pv && order[j] > pivot)) j--;
        if (i <= j) {
          const t = order[i];
          order[i++] = order[j];
          order[j--] = t;
        }
      }
      if (k <= j) right = j;
      else if (k >= i) left = i;
      else return;
    }
  }

  private update(lo: number, mid: number, hi: number): void {
    const id = this.order[mid];
    let low = this.removed[id] ? NONE : id;
    if (lo < mid) low = Math.min(low, this.lowest[(lo + mid) >> 1]);
    if (mid + 1 < hi) low = Math.min(low, this.lowest[(mid + 1 + hi) >> 1]);
    this.lowest[mid] = low;
  }

  remove(id: number): void {
    if (this.removed[id]) return;
    this.removed[id] = 1;
    const target = this.position[id];
    const descend = (lo: number, hi: number): void => {
      const mid = (lo + hi) >> 1;
      if (target < mid) descend(lo, mid);
      else if (target > mid) descend(mid + 1, hi);
      this.update(lo, mid, hi);
    };
    descend(0, this.points.length);
  }

  /**
   * Nearest remaining point within maxDistance of p; the lowest id wins a tie.
   * Any point within touchDistance counts as distance 0.
   */
  nearest(p: Point, maxDistance: number, touchDistance: number): NearestPoint | null {
    let bestId = NONE;
    let bestDistance = Math.max(0, maxDistance);
    const visit = (lo: number, hi: number, axis: 0 | 1): void => {
      if (lo >= hi) return;
      const mid = (lo + hi) >> 1;
      const low = this.lowest[mid];
      if (low === NONE) return;
      // Once touching, only a lower id can still win.
      if (bestId !== NONE && bestDistance === 0 && low > bestId) return;
      const id = this.order[mid];
      const q = this.points[id];
      if (!this.removed[id]) {
        const raw = dist(p, q);
        const distance = raw <= touchDistance ? 0 : raw;
        if (distance < bestDistance || (distance === bestDistance && id < bestId)) {
          bestId = id;
          bestDistance = distance;
        }
      }
      const diff = axis === 0 ? p.x - q.x : p.y - q.y;
      const next = axis === 0 ? 1 : 0;
      // The side containing p first; the other only if it can still hold a winner.
      if (diff <= 0) visit(lo, mid, next);
      else visit(mid + 1, hi, next);
      if (Math.abs(diff) <= Math.max(touchDistance, bestDistance)) {
        if (diff <= 0) visit(mid + 1, hi, next);
        else visit(lo, mid, next);
      }
    };
    visit(0, this.points.length, 0);
    return bestId === NONE ? null : { id: bestId, distance: bestDistance };
  }
}
