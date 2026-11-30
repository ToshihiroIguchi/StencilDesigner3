import type { Point, ReferenceLine } from '../types';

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
