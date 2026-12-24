// Finds the lines that have to be joined at their exact ends.
//
// Line ends within the touching distance normally count as one point. Where two corners of
// a drawing are that close to each other, as at the tip of a narrow arm, this would skip
// the short edge between them. Such parts are joined by exact ends first, unless a line
// end nearby shows that the part has a gap that still needs the wider distance.

import type { Vertex } from '../types';
import { dist } from '../core/geometry';

export type Segment = [Vertex, Vertex];

/** Points in square cells, for finding those within one cell size of a position. */
class PointGrid {
  // A cell number may be shared by far-apart cells; that only adds candidates to check.
  private readonly cells = new Map<number, number[]>();

  constructor(private readonly points: Vertex[], private readonly size: number) {}

  add(id: number): void {
    const { x, y } = this.points[id];
    const key = this.key(Math.floor(x / this.size), Math.floor(y / this.size));
    const cell = this.cells.get(key);
    if (cell) cell.push(id);
    else this.cells.set(key, [id]);
  }

  /** Calls visit for the points within one cell size of p until it returns true. */
  some(p: Vertex, visit: (id: number) => boolean): boolean {
    const cx = Math.floor(p.x / this.size);
    const cy = Math.floor(p.y / this.size);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const id of this.cells.get(this.key(cx + dx, cy + dy)) ?? []) {
          if (dist(this.points[id], p) <= this.size && visit(id)) return true;
        }
      }
    }
    return false;
  }

  private key(cx: number, cy: number): number {
    return cx * 1_000_003 + cy;
  }
}

export interface ExactSplit {
  exactParts: Segment[];
  rest: Segment[];
  /** Whether lines meet exactly at a point, so that it is a corner and not an open end. */
  isCorner: (p: Vertex) => boolean;
}

/**
 * Splits segments into those to be joined at ends within `exact` first, and the rest.
 * `touch` is the distance at which ends normally count as one point, and `gap` the one
 * across which open ends are joined.
 */
export function splitExactParts(
  segments: Segment[], exact: number, touch: number, gap: number,
): ExactSplit {
  const nodes: Vertex[] = [];
  const merged = new PointGrid(nodes, exact);
  // The same position always gives the same node, even when others are added near it later.
  const nodeOf = new Map<string, number>();
  const nodeAt = (p: Vertex): number => {
    const key = `${p.x},${p.y}`;
    let node = nodeOf.get(key);
    if (node === undefined) {
      if (!merged.some(p, (id) => { node = id; return true; })) {
        node = nodes.push(p) - 1;
        merged.add(node);
      }
      nodeOf.set(key, node!);
    }
    return node!;
  };
  const ends = segments.map(([a, b]) => [nodeAt(a), nodeAt(b)]);

  // Lines that meet form one part. A node with a single neighbour is an open end.
  const parent = nodes.map((_, i) => i);
  const partOf = (n: number): number => {
    while (parent[n] !== n) n = parent[n] = parent[parent[n]];
    return n;
  };
  const neighbour = new Int32Array(nodes.length).fill(-1);
  const isOpen = new Uint8Array(nodes.length).fill(1);
  const connect = (n: number, other: number): void => {
    if (neighbour[n] === -1) neighbour[n] = other;
    else if (neighbour[n] !== other) isOpen[n] = 0;
  };
  for (const [u, w] of ends) {
    if (u === w) continue;
    connect(u, w);
    connect(w, u);
    parent[partOf(u)] = partOf(w);
  }

  const isCorner = (p: Vertex): boolean => {
    const node = nodeOf.get(`${p.x},${p.y}`);
    return node !== undefined && !isOpen[node];
  };

  const close = new PointGrid(nodes, touch);
  nodes.forEach((_, n) => close.add(n));
  const needsExact = new Set<number>();
  nodes.forEach((p, n) => {
    if (!isOpen[n] && !needsExact.has(partOf(n)) && close.some(p, (m) => m !== n && !isOpen[m])) {
      needsExact.add(partOf(n));
    }
  });
  if (needsExact.size === 0) return { exactParts: [], rest: segments, isCorner };

  // A part without open ends has no gap of its own, so an unrelated line ending near it
  // must not send it to the wider distance.
  const hasOpenEnd = new Set<number>();
  nodes.forEach((_, n) => { if (isOpen[n]) hasOpenEnd.add(partOf(n)); });

  const reach = new PointGrid(nodes, Math.max(touch, gap));
  nodes.forEach((_, n) => reach.add(n));
  nodes.forEach((p, n) => {
    if (!isOpen[n]) return;
    reach.some(p, (m) => {
      if (m !== n && m !== neighbour[n]) {
        needsExact.delete(partOf(n));
        if (hasOpenEnd.has(partOf(m))) needsExact.delete(partOf(m));
      }
      return false;
    });
  });

  const exactParts: Segment[] = [];
  const rest: Segment[] = [];
  segments.forEach((segment, i) => {
    (needsExact.has(partOf(ends[i][0])) ? exactParts : rest).push(segment);
  });
  return { exactParts, rest, isCorner };
}

/**
 * Returns a test for whether one of the segments runs between two points that are close to
 * each other. The points are then two corners, not one that was drawn inexactly.
 */
export function shortEdgeTest(
  segments: Segment[], exact: number, touch: number,
): (a: Vertex, b: Vertex) => boolean {
  const short = segments.filter(([a, b]) => {
    const length = dist(a, b);
    return length > exact && length <= touch + 2 * exact;
  });
  const starts = short.flatMap(([a, b]) => [a, b]);
  const others = short.flatMap(([a, b]) => [b, a]);
  const grid = new PointGrid(starts, exact);
  starts.forEach((_, i) => grid.add(i));
  return (a, b) => dist(a, b) > exact && grid.some(a, (i) => dist(others[i], b) <= exact);
}
