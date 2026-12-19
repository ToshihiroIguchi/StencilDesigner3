// Recovers closed outlines from lines that the greedy chaining left open.
//
// Chaining follows the nearest free line end, so a diagonal, a doubled edge or a
// stray line touching an outline can make it walk past a corner and leave the whole
// outline open (a square comes out as a "U" plus a line). Here the lines that touch
// are treated as a graph instead: lines that lead nowhere are pruned away, the outer
// boundary is walked, and what remains is searched again for inner outlines. Lines
// that belong to no outline are returned as open chains.
//
// Only groups of touching lines that contain a loop are returned, so that anything
// the chaining already handled keeps its result.

import type { Vertex } from '../types';
import { dist } from '../core/geometry';

/** A line between two drawn points. */
export interface LoopEdge {
  a: Vertex;
  b: Vertex;
  layer: string;
}

export interface RecoveredRing {
  ring: Vertex[];
  /** The layer that has the most length in the outline (the first by name on a tie). */
  layer: string;
}

export interface RecoveredPath {
  layer: string;
  points: Vertex[];
}

/** One group of touching lines in which at least one outline was found. */
export interface RecoveredGroup {
  /** Indices of the input lines that belong to this group. */
  edges: number[];
  rings: RecoveredRing[];
  /** The lines of the group that are part of no outline, joined into chains. */
  paths: RecoveredPath[];
}

/** A group with more lines than this is left as the chaining made it. */
export const MAX_GROUP_EDGES = 20_000;
/** Safety limit for the search for inner outlines. */
const MAX_PASSES = 256;

interface GEdge {
  u: number;
  w: number;
  len: number;
  layer: string;
  /** Other layers that draw the same line, kept when the line belongs to no outline. */
  otherLayers: string[];
  /** Indices of the input lines merged into this edge. */
  inputs: number[];
  alive: boolean;
  inRing: boolean;
  settled: boolean;
}

interface Around {
  edge: number;
  other: number;
  /** Direction from the node to the other end. */
  dx: number;
  dy: number;
}

/**
 * Orders directions counter-clockwise from the positive x axis (0 up to, not including, a
 * full turn), with integer arithmetic only. Exact for coordinates below about 9e7 µm.
 */
function compareDirections(ax: number, ay: number, bx: number, by: number): number {
  const ha = ay > 0 || (ay === 0 && ax > 0) ? 0 : 1;
  const hb = by > 0 || (by === 0 && bx > 0) ? 0 : 1;
  if (ha !== hb) return ha - hb;
  const cross = ax * by - ay * bx;
  return cross > 0 ? -1 : cross < 0 ? 1 : 0;
}

export interface Recovery {
  groups: RecoveredGroup[];
  /** Groups of touching lines that were too large to search. */
  skipped: number;
}

export function recoverLoops(input: LoopEdge[], touchUm: number): Recovery {
  if (input.length < 3) return { groups: [], skipped: 0 };
  const touch = Math.max(1, touchUm);

  // Nodes: line ends within the touch distance are one point. The first vertex stands for it.
  const nodes: Vertex[] = [];
  // A cell number may be shared by far-apart cells; that only adds candidates to check.
  const cells = new Map<number, number[]>();
  const cellKey = (cx: number, cy: number) => cx * 1_000_003 + cy;
  const nodeAt = (p: Vertex): number => {
    const cx = Math.floor(p.x / touch);
    const cy = Math.floor(p.y / touch);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = cells.get(cellKey(cx + dx, cy + dy));
        if (!bucket) continue;
        for (const id of bucket) if (dist(nodes[id], p) <= touch) return id;
      }
    }
    const id = nodes.length;
    nodes.push(p);
    const key = cellKey(cx, cy);
    const bucket = cells.get(key);
    if (bucket) bucket.push(id);
    else cells.set(key, [id]);
    return id;
  };

  // Edges: a line that is only a point is dropped, and lines between the same two nodes are one.
  const edges: GEdge[] = [];
  const byPair = new Map<number, number>();
  // Node numbers stay far below 2^26, so the pair fits a safe integer.
  const pairKey = (a: number, b: number) => (a < b ? a * 67_108_864 + b : b * 67_108_864 + a);
  input.forEach((line, index) => {
    const u = nodeAt(line.a);
    const w = nodeAt(line.b);
    if (u === w) return;
    const key = pairKey(u, w);
    const found = byPair.get(key);
    if (found !== undefined) {
      const same = edges[found];
      same.inputs.push(index);
      if (line.layer !== same.layer && !same.otherLayers.includes(line.layer)) same.otherLayers.push(line.layer);
      return;
    }
    byPair.set(key, edges.length);
    edges.push({
      u, w, len: dist(nodes[u], nodes[w]), layer: line.layer, otherLayers: [], inputs: [index],
      alive: true, inRing: false, settled: false,
    });
  });
  if (edges.length < 3) return { groups: [], skipped: 0 };

  // Around every node, the edges in order of their direction.
  const around: Around[][] = nodes.map(() => []);
  edges.forEach((e, id) => {
    const dx = nodes[e.w].x - nodes[e.u].x;
    const dy = nodes[e.w].y - nodes[e.u].y;
    around[e.u].push({ edge: id, other: e.w, dx, dy });
    around[e.w].push({ edge: id, other: e.u, dx: -dx, dy: -dy });
  });
  // Where an edge stands in the list of its first (u) and second (w) node.
  const indexAtU = new Int32Array(edges.length);
  const indexAtW = new Int32Array(edges.length);
  around.forEach((list, n) => {
    list.sort((p, q) => compareDirections(p.dx, p.dy, q.dx, q.dy) || edges[p.edge].len - edges[q.edge].len || p.edge - q.edge);
    list.forEach((entry, i) => {
      if (edges[entry.edge].u === n) indexAtU[entry.edge] = i;
      else indexAtW[entry.edge] = i;
    });
  });
  const at = (edge: number, node: number) => (edges[edge].u === node ? indexAtU[edge] : indexAtW[edge]);

  const degree = new Int32Array(nodes.length);
  const pruneQueue: number[] = [];
  edges.forEach((e) => { degree[e.u]++; degree[e.w]++; });
  degree.forEach((d, n) => { if (d === 1) pruneQueue.push(n); });

  const kill = (id: number): void => {
    const e = edges[id];
    if (!e.alive) return;
    e.alive = false;
    for (const n of [e.u, e.w]) {
      degree[n]--;
      if (degree[n] === 1) pruneQueue.push(n);
    }
  };
  /** Removes lines that lead nowhere, repeatedly. */
  const prune = (): void => {
    while (pruneQueue.length > 0) {
      const n = pruneQueue.pop()!;
      if (degree[n] !== 1) continue;
      const entry = around[n].find((a) => edges[a.edge].alive);
      if (entry) kill(entry.edge);
    }
  };

  /** Edges reachable from an edge over the given filter. An edge is seen when seen[edge] is tag. */
  const reach = (start: number, filter: (e: GEdge) => boolean, seen: Int32Array, tag: number): number[] => {
    const out: number[] = [];
    const stack = [start];
    seen[start] = tag;
    while (stack.length > 0) {
      const id = stack.pop()!;
      out.push(id);
      visit(edges[id].u);
      visit(edges[id].w);
    }
    return out;

    function visit(n: number): void {
      for (const a of around[n]) {
        if (seen[a.edge] === tag || !filter(edges[a.edge])) continue;
        seen[a.edge] = tag;
        stack.push(a.edge);
      }
    }
  };

  /** The outlines on the outer boundary of one group of lines (each as a list of nodes). */
  const traceOuter = (group: number[]): number[][] => {
    // The leftmost node lies on the outer boundary; start by turning as far as possible
    // to one side, then keep that side of the walk on the outside.
    let start = -1;
    for (const id of group) {
      for (const n of [edges[id].u, edges[id].w]) {
        if (start < 0 || nodes[n].x < nodes[start].x || (nodes[n].x === nodes[start].x && nodes[n].y < nodes[start].y)) start = n;
      }
    }
    // The edge just before the direction pointing out of the drawing (to the left).
    const usable = around[start].filter((a) => edges[a.edge].alive && !edges[a.edge].settled);
    if (usable.length === 0) return [];
    let first = usable[usable.length - 1];
    for (let i = usable.length - 1; i >= 0; i--) {
      if (compareDirections(usable[i].dx, usable[i].dy, -1, 0) < 0) {
        first = usable[i];
        break;
      }
    }

    const walk: number[] = [];
    let cur = start;
    let edge = first.edge;
    for (let guard = 0; guard <= 4 * group.length + 8; guard++) {
      walk.push(cur);
      const next = edges[edge].u === cur ? edges[edge].w : edges[edge].u;
      const list = around[next];
      const i = at(edge, next);
      let j = (i - 1 + list.length) % list.length;
      while (j !== i && !edges[list[j].edge].alive) j = (j - 1 + list.length) % list.length;
      cur = next;
      edge = list[j].edge;
      if (cur === start && edge === first.edge) return splitWalk(walk, start);
    }
    return [];
  };

  /** Cuts a closed walk into simple loops; going back and forth over a line is no outline. */
  const splitWalk = (walk: number[], start: number): number[][] => {
    const loops: number[][] = [];
    const stack: number[] = [];
    const where = new Map<number, number>();
    for (const n of [...walk, start]) {
      const p = where.get(n);
      if (p === undefined) {
        where.set(n, stack.length);
        stack.push(n);
        continue;
      }
      const loop = stack.slice(p);
      if (loop.length >= 3) loops.push(loop);
      for (const gone of stack.splice(p + 1)) where.delete(gone);
    }
    return loops;
  };

  const loopEdges = (loop: number[]): number[] | null => {
    const ids: number[] = [];
    for (let i = 0; i < loop.length; i++) {
      const id = byPair.get(pairKey(loop[i], loop[(i + 1) % loop.length]));
      if (id === undefined || edges[id].inRing || !edges[id].alive) return null;
      ids.push(id);
    }
    return ids;
  };
  const signedArea = (loop: number[]): number => {
    let sum = 0;
    for (let i = 0; i < loop.length; i++) {
      const p = nodes[loop[i]];
      const q = nodes[loop[(i + 1) % loop.length]];
      sum += p.x * q.y - q.x * p.y;
    }
    return sum / 2;
  };

  const grouped = new Int32Array(edges.length);
  const marks = new Int32Array(edges.length);
  const nodeSeen = new Int32Array(nodes.length);
  let stamp = 0;
  const groups: RecoveredGroup[] = [];
  let skipped = 0;
  for (let seed = 0; seed < edges.length; seed++) {
    if (grouped[seed]) continue;
    const members = reach(seed, () => true, grouped, 1);
    if (members.length > MAX_GROUP_EDGES) {
      skipped++;
      continue;
    }
    // Lines that form a tree (no more lines than points would need) have no loop.
    let points = 0;
    for (const id of members) {
      for (const n of [edges[id].u, edges[id].w]) {
        if (nodeSeen[n] !== seed + 1) {
          nodeSeen[n] = seed + 1;
          points++;
        }
      }
    }
    if (members.length < points) continue;

    const rings: RecoveredRing[] = [];
    prune();
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const tag = ++stamp;
      let found = false;
      for (const id of members) {
        if (marks[id] === tag || !edges[id].alive || edges[id].settled) continue;
        const part = reach(id, (e) => e.alive && !e.settled, marks, tag);
        let produced = false;
        for (const loop of traceOuter(part)) {
          const ids = loopEdges(loop);
          if (!ids || signedArea(loop) === 0) continue;
          const lengths = new Map<string, number>();
          for (const eid of ids) lengths.set(edges[eid].layer, (lengths.get(edges[eid].layer) ?? 0) + edges[eid].len);
          const layer = [...lengths].sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1))[0][0];
          rings.push({ ring: loop.map((n) => nodes[n]), layer });
          for (const eid of ids) {
            edges[eid].inRing = true;
            kill(eid);
          }
          produced = true;
        }
        if (produced) found = true;
        else for (const eid of part) edges[eid].settled = true;
      }
      prune();
      if (!found) break;
    }
    if (rings.length === 0) continue;

    groups.push({
      edges: members.flatMap((id) => edges[id].inputs),
      rings,
      paths: remainingPaths(
        members.filter((id) => !edges[id].inRing).flatMap((id) => [
          edges[id], ...edges[id].otherLayers.map((layer) => ({ ...edges[id], layer })),
        ]),
        nodes,
      ),
    });
  }
  return { groups, skipped };
}

/** Joins edges into chains that only break where lines meet or end, separately for every layer. */
function remainingPaths(rest: GEdge[], nodes: Vertex[]): RecoveredPath[] {
  const paths: RecoveredPath[] = [];
  const layers = [...new Set(rest.map((e) => e.layer))].sort();
  for (const layer of layers) {
    const list = rest.filter((e) => e.layer === layer);
    const at = new Map<number, number[]>();
    list.forEach((e, i) => {
      for (const n of [e.u, e.w]) {
        const bucket = at.get(n);
        if (bucket) bucket.push(i);
        else at.set(n, [i]);
      }
    });
    const used = new Array<boolean>(list.length).fill(false);
    const follow = (startNode: number, firstEdge: number): void => {
      const points: Vertex[] = [nodes[startNode]];
      let node = startNode;
      let i = firstEdge;
      for (;;) {
        used[i] = true;
        node = list[i].u === node ? list[i].w : list[i].u;
        points.push(nodes[node]);
        const onward = at.get(node)!;
        if (onward.length !== 2) break;
        const nextEdge = onward[0] === i ? onward[1] : onward[0];
        if (used[nextEdge]) break;
        i = nextEdge;
      }
      paths.push({ layer, points });
    };
    // Chains start where lines end or meet; whatever is left over is a closed loop of lines.
    for (const [node, edgesHere] of at) {
      if (edgesHere.length === 2) continue;
      for (const i of edgesHere) if (!used[i]) follow(node, i);
    }
    for (let i = 0; i < list.length; i++) if (!used[i]) follow(list[i].u, i);
  }
  return paths;
}
