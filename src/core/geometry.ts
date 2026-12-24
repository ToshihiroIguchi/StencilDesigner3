import type { Point, Ring, Polygon, Vertex } from '../types';
import { newId } from '../types';
import { normalize, bbox, area } from '../normalize';
import { vertex } from './vertex';
import { RoundOutline } from './round-outline';

/** 
 * Calculate number of sides for a circle approximation to keep chord error small.
 * Max chord error of 0.5 µm ensures the polygon stays visually and physically smooth.
 */
export function getCircleSegments(r: number): number {
  if (r <= 0) return 4;
  const maxChordError = 0.5; // µm
  if (r <= maxChordError) return 8;
  const theta = 2 * Math.acos(1 - maxChordError / r);
  const calculated = Math.ceil((2 * Math.PI) / theta);
  return Math.min(2048, Math.max(32, calculated));
}

/** Approximate a circle as a polygon with dynamic or explicit sides. */
export function circleToPolygon(cx: number, cy: number, r: number, sides?: number, layer = '0'): Polygon {
  const nSides = sides ?? getCircleSegments(r);
  const outer: Ring = [];
  for (let i = 0; i < nSides; i++) {
    const angle = (2 * Math.PI * i) / nSides;
    outer.push(vertex(cx + r * Math.cos(angle), cy + r * Math.sin(angle)));
  }
  return normalize({ id: newId(), outer, holes: [], layer });
}

/** Create a rectangle polygon from two corner points. */
export function rectToPolygon(x1: number, y1: number, x2: number, y2: number, layer = '0'): Polygon {
  const minX = Math.min(x1, x2);
  const minY = Math.min(y1, y2);
  const maxX = Math.max(x1, x2);
  const maxY = Math.max(y1, y2);
  const outer: Ring = [
    vertex(minX, minY),
    vertex(maxX, minY),
    vertex(maxX, maxY),
    vertex(minX, maxY),
  ];
  return normalize({ id: newId(), outer, holes: [], layer });
}

/** Get polygon bounding box. */
export function polygonBbox(poly: Polygon): { minX: number; minY: number; maxX: number; maxY: number } {
  return bbox(poly.outer);
}

/** Get polygon area in µm². */
export function polygonArea(poly: Polygon): number {
  let a = area(poly.outer);
  for (const hole of poly.holes) {
    a -= area(hole);
  }
  return a;
}

/** Translate a ring by (dx, dy), preserving vertex IDs. */
export function translateRing(ring: Ring, dx: number, dy: number): Ring {
  return ring.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
}

/** Translate a polygon by (dx, dy). All values must be integers. */
export function translatePolygon(poly: Polygon, dx: number, dy: number): Polygon {
  return {
    ...poly,
    id: newId(),
    outer: translateRing(poly.outer, dx, dy),
    holes: poly.holes.map((h) => translateRing(h, dx, dy)),
  };
}

/** Deep clone a polygon with a new ID, preserving vertex IDs. */
export function clonePolygon(poly: Polygon): Polygon {
  return {
    id: newId(),
    layer: poly.layer,
    outer: poly.outer.map((p) => ({ ...p })),
    holes: poly.holes.map((h) => h.map((p) => ({ ...p }))),
  };
}

/** Distance squared from point to segment (for hit testing). */
export function distSqPointToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ex = p.x - a.x, ey = p.y - a.y;
    return ex * ex + ey * ey;
  }
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const cx = a.x + t * dx;
  const cy = a.y + t * dy;
  const fx = p.x - cx, fy = p.y - cy;
  return fx * fx + fy * fy;
}

/** Midpoint of a segment (integer). */
export function midpoint(a: Point, b: Point): Point {
  return { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) };
}

/** Spacing of the fine grid between the grid lines: a whole number of µm that divides them evenly. */
export function subGridSize(gridSize: number): number {
  return gridSize >= 5 ? Math.round(gridSize / 5) : 1;
}

/** Snap a world point to the nearest grid point. */
export function snapToGrid(p: Point, gridSize: number): Point {
  return {
    x: Math.round(p.x / gridSize) * gridSize,
    y: Math.round(p.y / gridSize) * gridSize,
  };
}

/** Snap a world point to the nearest grid point shifted by a custom origin. */
export function snapToGridShifted(p: Point, gridSize: number, origin: Point): Point {
  return {
    x: origin.x + Math.round((p.x - origin.x) / gridSize) * gridSize,
    y: origin.y + Math.round((p.y - origin.y) / gridSize) * gridSize,
  };
}


/** Distance between two points. */
export function dist(a: Point, b: Point): number {
  const dx = a.x - b.x, dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Minimum distance squared between two line segments. */
export function segmentMinDistanceSq(a1: Point, a2: Point, b1: Point, b2: Point): number {
  if (segmentsIntersect(a1, a2, b1, b2)) return 0;
  return Math.min(
    distSqPointToSegment(a1, b1, b2),
    distSqPointToSegment(a2, b1, b2),
    distSqPointToSegment(b1, a1, a2),
    distSqPointToSegment(b2, a1, a2),
  );
}

/**
 * Compute the intersection point of segment a1→a2 with segment b1→b2.
 * Returns null if segments don't intersect or are collinear/parallel.
 * Returns the parameter t along a1→a2 and the integer-rounded intersection point.
 */
export function segmentIntersectionPoint(
  a1: Point, a2: Point, b1: Point, b2: Point,
): { t: number; u: number; pt: Point } | null {
  const dax = a2.x - a1.x, day = a2.y - a1.y;
  const dbx = b2.x - b1.x, dby = b2.y - b1.y;
  const denom = dax * dby - day * dbx;
  if (denom === 0) return null; // parallel or collinear
  const cx = b1.x - a1.x, cy = b1.y - a1.y;
  const t = (cx * dby - cy * dbx) / denom;
  const u = (cx * day - cy * dax) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return {
    t,
    u,
    pt: { x: Math.round(a1.x + t * dax), y: Math.round(a1.y + t * day) },
  };
}

/** Returns true if segment a1→a2 and b1→b2 properly intersect (strict sign change). */
export function segmentsIntersect(a1: Point, a2: Point, b1: Point, b2: Point): boolean {
  const cross = (o: Point, p: Point, q: Point) =>
    (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const d1 = cross(b1, b2, a1), d2 = cross(b1, b2, a2);
  const d3 = cross(a1, a2, b1), d4 = cross(a1, a2, b2);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
         ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Point-in-ring test (ray casting, even-odd rule). */
export function pointInRing(p: Point, ring: Ring): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i].x, yi = ring[i].y;
    const xj = ring[j].x, yj = ring[j].y;
    if (((yi > p.y) !== (yj > p.y)) &&
        p.x < (xj - xi) * (p.y - yi) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Returns true if any edge of ring a intersects any edge of ring b. */
export function ringsEdgesIntersect(a: Ring, b: Ring): boolean {
  const na = a.length, nb = b.length;
  for (let i = 0; i < na; i++) {
    const a1 = a[i], a2 = a[(i + 1) % na];
    for (let j = 0; j < nb; j++) {
      if (segmentsIntersect(a1, a2, b[j], b[(j + 1) % nb])) return true;
    }
  }
  return false;
}

/** True if p lies exactly on any edge of the ring. */
function pointOnRingBoundary(p: Point, ring: Ring): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    if (distSqPointToSegment(p, ring[i], ring[(i + 1) % n]) === 0) return true;
  }
  return false;
}

/** True if p is strictly inside the polygon body (inside outer, not on any boundary, not in a hole). */
function pointStrictlyInPolygon(p: Point, poly: Polygon): boolean {
  if (pointOnRingBoundary(p, poly.outer) || !pointInRing(p, poly.outer)) return false;
  for (const hole of poly.holes) {
    if (pointOnRingBoundary(p, hole) || pointInRing(p, hole)) return false;
  }
  return true;
}

/** Sample points of an outer ring: vertices and (unrounded, test-only) edge midpoints. */
function ringSamples(ring: Ring): Point[] {
  const out: Point[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const p = ring[i], q = ring[(i + 1) % n];
    out.push(p, { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  }
  return out;
}

/**
 * Returns true if polygon a and b share AREA (interiors intersect).
 * Merely touching along an edge or at a point is NOT an overlap (the edge
 * distance of such polygons is still 0, see polygonEdgeDistance).
 * Detection: a proper edge crossing, or any vertex / edge midpoint of one
 * polygon strictly inside the other, or identical outlines.
 */
export function polygonsOverlap(a: Polygon, b: Polygon): boolean {
  if (ringsEdgesIntersect(a.outer, b.outer)) return true;
  for (const h of b.holes) if (ringsEdgesIntersect(a.outer, h)) return true;
  for (const h of a.holes) if (ringsEdgesIntersect(b.outer, h)) return true;
  for (const p of ringSamples(a.outer)) if (pointStrictlyInPolygon(p, b)) return true;
  for (const p of ringSamples(b.outer)) if (pointStrictlyInPolygon(p, a)) return true;
  // Identical outlines: every sample lies on the other's boundary.
  const sa = ringSamples(a.outer), sb = ringSamples(b.outer);
  if (sa.every((p) => pointOnRingBoundary(p, b.outer)) &&
      sb.every((p) => pointOnRingBoundary(p, a.outer))) {
    return true;
  }
  return false;
}

export function ringCentroid(ring: Ring): Point {
  let sx = 0, sy = 0;
  for (const p of ring) { sx += p.x; sy += p.y; }
  return { x: Math.round(sx / ring.length), y: Math.round(sy / ring.length) };
}

/**
 * True if the ring is an approximately regular n-gon with n >= 12 (≈ a circle).
 */
export function isRingCircleLike(ring: Ring): boolean {
  if (ring.length < 12) return false;
  const c = ringCentroid(ring);
  let sum = 0;
  for (const p of ring) sum += dist(p, c);
  const avg = sum / ring.length;
  if (avg < 1) return false;
  const tol = Math.max(2, avg * 0.02);
  for (const p of ring) {
    if (Math.abs(dist(p, c) - avg) > tol) return false;
  }
  return true;
}

/**
 * Minimum edge-to-edge distance between two polygons.
 * Returns dist=0 if they overlap, with loc at the approximate midpoint.
 */
export function polygonEdgeDistance(a: Polygon, b: Polygon): { dist: number; loc: Point } {
  if (polygonsOverlap(a, b)) {
    const ca = ringCentroid(a.outer), cb = ringCentroid(b.outer);
    return { dist: 0, loc: { x: Math.round((ca.x + cb.x) / 2), y: Math.round((ca.y + cb.y) / 2) } };
  }
  let minSq = Infinity;
  let midA: Point = a.outer[0], midB: Point = b.outer[0];
  for (const ra of [a.outer, ...a.holes]) {
    const na = ra.length;
    for (const rb of [b.outer, ...b.holes]) {
      const nb = rb.length;
      for (let i = 0; i < na; i++) {
        const a1 = ra[i], a2 = ra[(i + 1) % na];
        for (let j = 0; j < nb; j++) {
          const b1 = rb[j], b2 = rb[(j + 1) % nb];
          const dsq = segmentMinDistanceSq(a1, a2, b1, b2);
          if (dsq < minSq) {
            minSq = dsq;
            midA = { x: Math.round((a1.x + a2.x) / 2), y: Math.round((a1.y + a2.y) / 2) };
            midB = { x: Math.round((b1.x + b2.x) / 2), y: Math.round((b1.y + b2.y) / 2) };
          }
        }
      }
    }
  }
  return {
    dist: Math.sqrt(minSq),
    loc: { x: Math.round((midA.x + midB.x) / 2), y: Math.round((midA.y + midB.y) / 2) },
  };
}

/** Nearest point on segment s1→s2 to point p (float arithmetic for internal use). */
function nearestOnSegmentF(
  px: number, py: number, s1x: number, s1y: number, s2x: number, s2y: number,
): [number, number] {
  const dx = s2x - s1x, dy = s2y - s1y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return [s1x, s1y];
  const t = Math.max(0, Math.min(1, ((px - s1x) * dx + (py - s1y) * dy) / lenSq));
  return [s1x + t * dx, s1y + t * dy];
}

function connectingDirNearlyParallel(a1: Point, a2: Point, b1: Point, b2: Point): boolean {
  const candidates: Array<[number, number, number, number]> = [
    [a1.x, a1.y, ...nearestOnSegmentF(a1.x, a1.y, b1.x, b1.y, b2.x, b2.y)],
    [a2.x, a2.y, ...nearestOnSegmentF(a2.x, a2.y, b1.x, b1.y, b2.x, b2.y)],
    [...nearestOnSegmentF(b1.x, b1.y, a1.x, a1.y, a2.x, a2.y), b1.x, b1.y],
    [...nearestOnSegmentF(b2.x, b2.y, a1.x, a1.y, a2.x, a2.y), b2.x, b2.y],
  ];
  let minDsq = Infinity, px = 0, py = 0, qx = 0, qy = 0;
  for (const [ax, ay, bx, by] of candidates) {
    const d = (ax - bx) ** 2 + (ay - by) ** 2;
    if (d < minDsq) { minDsq = d; px = ax; py = ay; qx = bx; qy = by; }
  }
  const dx = qx - px, dy = qy - py;
  const dLen = Math.sqrt(dx * dx + dy * dy);
  if (dLen < 0.5) return false;

  const dax = a2.x - a1.x, day = a2.y - a1.y;
  const dbx = b2.x - b1.x, dby = b2.y - b1.y;
  const daLen = Math.sqrt(dax * dax + day * day);
  const dbLen = Math.sqrt(dbx * dbx + dby * dby);
  if (daLen < 0.5 || dbLen < 0.5) return false;

  const cosA = Math.abs(dax * dx + day * dy) / (daLen * dLen);
  const cosB = Math.abs(dbx * dx + dby * dy) / (dbLen * dLen);
  return cosA > 0.7 || cosB > 0.7;
}

/** Squared distance between the bboxes of two segments, a lower bound of their distance. */
function segmentBoxGapSq(a1: Point, a2: Point, b1: Point, b2: Point): number {
  const gap = (p: number, q: number, r: number, s: number) =>
    Math.max(0, Math.min(r, s) - Math.max(p, q), Math.min(p, q) - Math.max(r, s));
  const dx = gap(a1.x, a2.x, b1.x, b2.x);
  const dy = gap(a1.y, a2.y, b1.y, b2.y);
  return dx * dx + dy * dy;
}

/**
 * Closest pair of points between two segments (float arithmetic for internal use).
 * When the minimum is reached along a stretch, as between parallel segments, `middle` is
 * the middle of that stretch rather than one of its ends. `closest` is always a closest pair.
 */
function closestPointsF(
  a1: Point, a2: Point, b1: Point, b2: Point,
): { middle: [number, number, number, number]; closest: [number, number, number, number] } {
  const candidates: Array<[number, number, number, number]> = [
    [a1.x, a1.y, ...nearestOnSegmentF(a1.x, a1.y, b1.x, b1.y, b2.x, b2.y)],
    [a2.x, a2.y, ...nearestOnSegmentF(a2.x, a2.y, b1.x, b1.y, b2.x, b2.y)],
    [...nearestOnSegmentF(b1.x, b1.y, a1.x, a1.y, a2.x, a2.y), b1.x, b1.y],
    [...nearestOnSegmentF(b2.x, b2.y, a1.x, a1.y, a2.x, a2.y), b2.x, b2.y],
  ];
  const dists = candidates.map((c) => Math.hypot(c[0] - c[2], c[1] - c[3]));
  const min = Math.min(...dists);
  const sum: [number, number, number, number] = [0, 0, 0, 0];
  let count = 0;
  candidates.forEach((c, k) => {
    if (dists[k] > min + 0.5) return;
    for (let m = 0; m < 4; m++) sum[m] += c[m];
    count++;
  });
  return {
    middle: [sum[0] / count, sum[1] / count, sum[2] / count, sum[3] / count],
    closest: candidates[dists.indexOf(min)],
  };
}

/**
 * When the outline joins the two ends of a measured width by a path hardly longer than
 * the width itself, the two edges are linked by a short chain of the outline. If they
 * run apart from there, as at the few-µm steps left where font contours are merged,
 * the width is just that step and not a passage. If they run together, the chain is
 * the flat tip of a wedge, which is measured.
 */
const PASSAGE_DETOUR_FACTOR = 1.1;

export interface NarrowWidth { width: number; loc: Point }

/**
 * Narrowest widths of a polygon, measured between non-adjacent edges and split by
 * what lies between them: the opening itself (aperture) or emulsion, e.g. a notch
 * cut into the outline or a hole inside the opening.
 * Only widths below the given limits are searched for; when there is none, the
 * width equals its limit and `loc` is meaningless.
 */
export function polygonNarrowestWidths(
  poly: Polygon, apertureLimit = Infinity, emulsionLimit = 0,
): { aperture: NarrowWidth; emulsion: NarrowWidth } {
  const rings = [poly.outer, ...poly.holes];
  let apSq = apertureLimit * apertureLimit;
  let emSq = emulsionLimit * emulsionLimit;
  let apLoc: Point = poly.outer[0];
  let emLoc: Point = poly.outer[0];

  const insideOpening = (x: number, y: number): boolean => {
    const m = { x, y };
    return pointInRing(m, poly.outer) && !poly.holes.some((h) => pointInRing(m, h));
  };

  // Side of each ring's directed edges on which the opening lies: +1 left, -1 right.
  // The opening is inside the outer ring and outside every hole, whatever their winding.
  const openingSide = rings.map((ring, r) => {
    let a2 = 0;
    for (let k = 0; k < ring.length; k++) {
      const p = ring[k], q = ring[(k + 1) % ring.length];
      a2 += p.x * q.y - q.x * p.y;
    }
    return (a2 >= 0 ? 1 : -1) * (r === 0 ? 1 : -1);
  });

  // Arc-length position of every vertex along its ring, for outline path lengths.
  const cumulative = rings.map((ring) => {
    const out = [0];
    for (let i = 0; i < ring.length; i++) out.push(out[i] + dist(ring[i], ring[(i + 1) % ring.length]));
    return out;
  });

  const curves = rings.map((ring) => new RoundOutline(ring));

  /**
   * Edge a belongs to ring `ra`. Pass `r` with edge indices `i` < `j` when both edges
   * are on that same ring.
   */
  const consider = (a1: Point, a2: Point, b1: Point, b2: Point, ra: number, r = -1, i = 0, j = 0): void => {
    const gapSq = segmentBoxGapSq(a1, a2, b1, b2);
    if (gapSq >= apSq && gapSq >= emSq) return;
    const dsq = segmentMinDistanceSq(a1, a2, b1, b2);
    if ((dsq >= apSq && dsq >= emSq) || connectingDirNearlyParallel(a1, a2, b1, b2)) return;
    const { middle: [px, py, qx, qy], closest } = closestPointsF(a1, a2, b1, b2);
    if (r >= 0) {
      const cum = cumulative[r];
      const pathBetween = ([ax, ay, bx, by]: [number, number, number, number]): [number, number] => {
        const path = Math.abs(cum[j] + Math.hypot(bx - b1.x, by - b1.y) - cum[i] - Math.hypot(ax - a1.x, ay - a1.y));
        return [path, cum[cum.length - 1] - path];
      };
      const [along, back] = pathBetween([px, py, qx, qy]);
      // Across a round end the outline is only closing up, as at any point of a circle.
      if (curves[r].isRoundEnd(i, j, along <= back, Math.sqrt(dsq))) return;
      // Measured from the closest points themselves: on a narrow shape the middle lies far
      // enough along the outline to hide that one edge links the two.
      const [exactAlong, exactBack] = pathBetween(closest);
      if (Math.min(exactAlong, exactBack) < PASSAGE_DETOUR_FACTOR * Math.sqrt(dsq)) {
        // Directions in which both edges leave the chain that links them.
        const [ux, uy, vx, vy] = exactAlong <= exactBack
          ? [a1.x - a2.x, a1.y - a2.y, b2.x - b1.x, b2.y - b1.y]
          : [a2.x - a1.x, a2.y - a1.y, b1.x - b2.x, b1.y - b2.y];
        if (ux * vx + uy * vy <= 0) return;
      }
    }
    const loc = { x: Math.round((px + qx) / 2), y: Math.round((py + qy) / 2) };
    // The width spans the opening when it leaves edge a towards the opening side.
    // Edges that (nearly) touch give no direction: fall back to testing the midpoint.
    const cross = (a2.x - a1.x) * (qy - py) - (a2.y - a1.y) * (qx - px);
    const spansOpening = Math.abs(cross) > 1e-6 * dist(a1, a2)
      ? cross * openingSide[ra] > 0
      : insideOpening((px + qx) / 2, (py + qy) / 2);
    if (spansOpening) {
      if (dsq < apSq) { apSq = dsq; apLoc = loc; }
    } else if (dsq < emSq) {
      emSq = dsq; emLoc = loc;
    }
  };

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    const n = ring.length;
    if (n === 3) {
      // Triangle: narrowest passage is the minimum altitude (2*area / longest edge).
      const [p, q, s] = ring;
      const twiceArea = Math.abs((q.x - p.x) * (s.y - p.y) - (s.x - p.x) * (q.y - p.y));
      const longest = Math.max(dist(p, q), dist(q, s), dist(s, p));
      const alt = longest > 0 ? twiceArea / longest : 0;
      // A triangular outer ring spans the opening; a triangular hole spans emulsion.
      if (r === 0) {
        if (alt * alt < apSq) { apSq = alt * alt; apLoc = ringCentroid(ring); }
      } else if (alt * alt < emSq) {
        emSq = alt * alt; emLoc = ringCentroid(ring);
      }
    } else if (n >= 4) {
      for (let i = 0; i < n; i++) {
        for (let j = i + 2; j < n; j++) {
          if (i === 0 && j === n - 1) continue; // wrapping adjacency
          consider(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n], r, r, i, j);
        }
      }
    }
    // A ring without corners, such as a circle, is as wide as the closest pair of parallel
    // lines it fits between.
    const across = curves[r].width(Math.sqrt(r === 0 ? apSq : emSq));
    if (across) {
      if (r === 0) { apSq = across.width ** 2; apLoc = across.loc; }
      else { emSq = across.width ** 2; emLoc = across.loc; }
    }
    // Cross-ring pairs (outer vs hole, hole vs hole)
    for (let r2 = r + 1; r2 < rings.length; r2++) {
      const o = rings[r2];
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < o.length; j++) {
          consider(ring[i], ring[(i + 1) % n], o[j], o[(j + 1) % o.length], r);
        }
      }
    }
  }
  return {
    aperture: { width: Math.sqrt(apSq), loc: apLoc },
    emulsion: { width: Math.sqrt(emSq), loc: emLoc },
  };
}

/**
 * Constrain point `to` to multiples of `stepDeg` degrees from `from`.
 * The distance between the two points is preserved.
 * Result coordinates are rounded to the nearest integer µm.
 */
export function constrainAngle(from: Point, to: Point, stepDeg: number): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distVal = Math.sqrt(dx * dx + dy * dy);
  if (distVal === 0) return to;
  const angleDeg = Math.atan2(dy, dx) * (180 / Math.PI);
  const snappedDeg = Math.round(angleDeg / stepDeg) * stepDeg;
  const rad = snappedDeg * (Math.PI / 180);
  return {
    x: Math.round(from.x + distVal * Math.cos(rad)),
    y: Math.round(from.y + distVal * Math.sin(rad)),
  };
}

// Re-export Vertex for convenience
export type { Vertex };
