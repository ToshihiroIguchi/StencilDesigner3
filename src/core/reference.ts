import type { AppState, Layer, Point, ReferenceLine } from '../types';
import { dist, midpoint } from './geometry';

export interface Bbox { minX: number; minY: number; maxX: number; maxY: number; }

const bboxCache = new WeakMap<ReferenceLine, Bbox>();

/** Bounding box of a reference line. Cached, as reference lines are never edited in place. */
export function referenceBbox(line: ReferenceLine): Bbox {
  let bb = bboxCache.get(line);
  if (!bb) {
    bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const p of line.points) {
      if (p.x < bb.minX) bb.minX = p.x;
      if (p.y < bb.minY) bb.minY = p.y;
      if (p.x > bb.maxX) bb.maxX = p.x;
      if (p.y > bb.maxY) bb.maxY = p.y;
    }
    bboxCache.set(line, bb);
  }
  return bb;
}

/** Copies a point list without consecutive duplicates (and without any extra vertex data). */
export function dedupePoints(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const prev = out[out.length - 1];
    if (!prev || prev.x !== p.x || prev.y !== p.y) out.push({ x: p.x, y: p.y });
  }
  return out;
}

export function hiddenLayerNames(layers: Layer[]): Set<string> {
  return new Set(layers.filter((l) => !l.visible).map((l) => l.name));
}

/** Reference lines currently drawn on screen. */
export function visibleReferences(state: AppState): ReferenceLine[] {
  if (!state.showReferences) return [];
  const hidden = hiddenLayerNames(state.layers);
  return state.references.filter((r) => !hidden.has(r.layer));
}

/** The segment from points[start] to points[start + 1] of a reference line. */
export interface ReferenceSegment {
  line: ReferenceLine;
  start: number;
}

/** Segments covering more cells than this are checked by every query instead. */
const MAX_CELLS_PER_SEGMENT = 64;

/** Uniform grid over the segments of the reference lines, for proximity queries. */
export class ReferenceIndex {
  private readonly segments: ReferenceSegment[] = [];
  private readonly cells = new Map<number, number[]>();
  private readonly longSegments: number[] = [];
  private originX = 0;
  private originY = 0;
  private cellSize = 1;
  private cols = 1;
  private rows = 1;

  constructor(lines: ReferenceLine[]) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const line of lines) {
      const bb = referenceBbox(line);
      minX = Math.min(minX, bb.minX);
      minY = Math.min(minY, bb.minY);
      maxX = Math.max(maxX, bb.maxX);
      maxY = Math.max(maxY, bb.maxY);
      for (let start = 0; start < line.points.length - 1; start++) {
        this.segments.push({ line, start });
      }
    }
    const count = this.segments.length;
    if (count === 0) return;

    // About one cell per segment; the second term bounds the grid for very flat drawings.
    const w = maxX - minX;
    const h = maxY - minY;
    this.originX = minX;
    this.originY = minY;
    this.cellSize = Math.max(1, Math.ceil(Math.sqrt((w * h) / count)), Math.ceil(Math.max(w, h) / count));
    this.cols = this.cellX(maxX) + 1;
    this.rows = this.cellY(maxY) + 1;

    for (let id = 0; id < count; id++) {
      const [a, b] = this.ends(id);
      const x0 = this.cellX(Math.min(a.x, b.x)), x1 = this.cellX(Math.max(a.x, b.x));
      const y0 = this.cellY(Math.min(a.y, b.y)), y1 = this.cellY(Math.max(a.y, b.y));
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_CELLS_PER_SEGMENT) {
        this.longSegments.push(id);
        continue;
      }
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const key = cy * this.cols + cx;
          const cell = this.cells.get(key);
          if (cell) cell.push(id);
          else this.cells.set(key, [id]);
        }
      }
    }
  }

  private cellX(x: number): number { return Math.floor((x - this.originX) / this.cellSize); }
  private cellY(y: number): number { return Math.floor((y - this.originY) / this.cellSize); }

  private ends(id: number): [Point, Point] {
    const { line, start } = this.segments[id];
    return [line.points[start], line.points[start + 1]];
  }

  /**
   * Calls visit for every segment on a shown layer whose bounding box is within
   * radius of p, until it returns true. A segment may be visited more than once.
   */
  private search(p: Point, radius: number, hiddenLayers: ReadonlySet<string>, visit: (id: number) => boolean): boolean {
    if (this.segments.length === 0) return false;
    const minX = p.x - radius, maxX = p.x + radius;
    const minY = p.y - radius, maxY = p.y + radius;
    const x0 = Math.max(0, this.cellX(minX)), x1 = Math.min(this.cols - 1, this.cellX(maxX));
    const y0 = Math.max(0, this.cellY(minY)), y1 = Math.min(this.rows - 1, this.cellY(maxY));

    const consider = (id: number): boolean => {
      const { line, start } = this.segments[id];
      const a = line.points[start];
      const b = line.points[start + 1];
      if ((a.x < minX && b.x < minX) || (a.x > maxX && b.x > maxX)) return false;
      if ((a.y < minY && b.y < minY) || (a.y > maxY && b.y > maxY)) return false;
      return !hiddenLayers.has(line.layer) && visit(id);
    };

    const cellCount = Math.max(0, x1 - x0 + 1) * Math.max(0, y1 - y0 + 1);
    if (cellCount > this.segments.length) {
      // Zoomed far out: scanning every segment is cheaper than visiting every cell.
      for (let id = 0; id < this.segments.length; id++) {
        if (consider(id)) return true;
      }
      return false;
    }
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const cell = this.cells.get(cy * this.cols + cx);
        if (cell?.some(consider)) return true;
      }
    }
    return this.longSegments.some(consider);
  }

  /**
   * Segments on shown layers whose bounding box is within radius of p,
   * in the order of the lines and of their points.
   */
  query(p: Point, radius: number, hiddenLayers: ReadonlySet<string>): ReferenceSegment[] {
    const found = new Set<number>();
    this.search(p, radius, hiddenLayers, (id) => {
      found.add(id);
      return false;
    });
    return [...found].sort((a, b) => a - b).map((id) => this.segments[id]);
  }

  /** Whether an end point or midpoint of a segment is closer to p than radius. */
  hasSnapPointWithin(p: Point, radius: number, hiddenLayers: ReadonlySet<string>): boolean {
    return this.search(p, radius, hiddenLayers, (id) => {
      const [a, b] = this.ends(id);
      return dist(p, a) < radius || dist(p, b) < radius || dist(p, midpoint(a, b)) < radius;
    });
  }

  /** Cheap test for whether query would return anything. */
  hasSegmentWithin(p: Point, radius: number, hiddenLayers: ReadonlySet<string>): boolean {
    return this.search(p, radius, hiddenLayers, () => true);
  }
}

const indexCache = new WeakMap<ReferenceLine[], ReferenceIndex>();

/** Index of a reference list. Cached, as commands replace the array instead of editing it. */
export function referenceIndex(lines: ReferenceLine[]): ReferenceIndex {
  let index = indexCache.get(lines);
  if (!index) {
    index = new ReferenceIndex(lines);
    indexCache.set(lines, index);
  }
  return index;
}
