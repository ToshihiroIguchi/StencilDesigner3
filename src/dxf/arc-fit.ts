import type { Ring } from '../types';

/**
 * Export-time arc detection for DXF output.
 *
 * Circles, fillets and imported arcs are stored as polygon approximations. This module finds
 * runs of vertices that lie on a common circle so the exporter can write them as LWPOLYLINE
 * bulge segments. The internal data model is never changed.
 */

/** Output vertex in DXF space (Y up, integer µm). `bulge` applies to the segment to the next vertex. */
export interface ArcVertex {
  x: number;
  y: number;
  bulge: number;
}

/**
 * Radial tolerance in µm. The source generators round every vertex to an integer (error <= ~0.71 µm)
 * and size circles for a chord error of 0.5 µm, so 2 µm accepts them with margin while a
 * hand-drawn coarse polygon (large sagitta per chord) is still rejected.
 */
export const ARC_TOLERANCE_UM = 2;

/** An arc must span at least this many polygon segments. */
const MIN_ARC_SEGMENTS = 4;
/** Larger radii are treated as straight. */
const MAX_RADIUS_UM = 1e7;
/**
 * Largest turn between two segments of an arc. On shapes of a few µm the radial tolerance
 * alone would accept any outline, such as the square corners of a small L.
 */
const MAX_ARC_TURN = (60 * Math.PI) / 180;
/** Edges up to this length (µm) can be steps left by rounding a small arc, whatever they turn by. */
const ROUNDING_STEP_UM = 1.5;
/** Allowed ratio of a segment's turn angle to the run's mean turn angle. */
const STEP_RATIO_MIN = 0.4;
const STEP_RATIO_MAX = 2.5;

interface RunFit {
  /** Signed total sweep in radians (CCW positive, DXF space). */
  sweep: number;
  /** Signed angular step of each segment. */
  steps: number[];
}

function normAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a <= -Math.PI) a += 2 * Math.PI;
  return a;
}

/** Whether the outline turns sharply at vertex `i`, as at a drawn corner. */
function isCorner(pts: ReadonlyArray<{ x: number; y: number }>, i: number): boolean {
  const n = pts.length;
  const p = pts[(i + n - 1) % n], q = pts[i % n], r = pts[(i + 1) % n];
  const ux = q.x - p.x, uy = q.y - p.y, vx = r.x - q.x, vy = r.y - q.y;
  if (Math.min(Math.hypot(ux, uy), Math.hypot(vx, vy)) <= ROUNDING_STEP_UM) return false;
  return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)) > MAX_ARC_TURN;
}

/** Tests whether the `len` segments starting at vertex `i` lie on one circle. */
function fitRun(pts: ReadonlyArray<{ x: number; y: number }>, i: number, len: number): RunFit | null {
  const n = pts.length;
  const at = (k: number) => pts[(i + k) % n];
  const closed = len === n;
  for (let k = closed ? 0 : 1; k < len; k++) if (isCorner(pts, i + k)) return null;
  const ka = 0;
  const kb = closed ? Math.round(len / 3) : Math.floor(len / 2);
  const kc = closed ? Math.round((2 * len) / 3) : len;
  const a = at(ka), b = at(kb), c = at(kc);
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a.x * a.x + a.y * a.y, b2 = b.x * b.x + b.y * b.y, c2 = c.x * c.x + c.y * c.y;
  const cx = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const cy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  const r = Math.hypot(a.x - cx, a.y - cy);
  if (!(r > 0) || r > MAX_RADIUS_UM) return null;

  const steps: number[] = [];
  let sweep = 0;
  let prevAngle = Math.atan2(a.y - cy, a.x - cx);
  for (let k = 1; k <= len; k++) {
    const p = at(k);
    if (Math.abs(Math.hypot(p.x - cx, p.y - cy) - r) > ARC_TOLERANCE_UM) return null;
    const q = at(k - 1);
    // Chord midpoint must stay close to the circle, so coarse polygons are not read as arcs.
    if (r - Math.hypot((p.x + q.x) / 2 - cx, (p.y + q.y) / 2 - cy) > ARC_TOLERANCE_UM) return null;
    const ang = k === len && closed ? Math.atan2(a.y - cy, a.x - cx) : Math.atan2(p.y - cy, p.x - cx);
    const step = normAngle(ang - prevAngle);
    steps.push(step);
    sweep += step;
    prevAngle = ang;
  }
  if (Math.abs(sweep) > 2 * Math.PI + 1e-6) return null;
  const sign = Math.sign(sweep);
  const mean = Math.abs(sweep) / len;
  for (const s of steps) {
    if (Math.sign(s) !== sign) return null;
    const ratio = Math.abs(s) / mean;
    if (ratio < STEP_RATIO_MIN || ratio > STEP_RATIO_MAX) return null;
  }
  return { sweep, steps };
}

/**
 * Converts a closed ring (world space, Y down) into DXF-space vertices (Y up) with bulges.
 * Arcs longer than 180 degrees are split so every bulge magnitude stays about 1 or less.
 */
export function ringToArcVertices(ring: Ring): ArcVertex[] {
  const n = ring.length;
  let pts = ring.map((p) => ({ x: p.x, y: -p.y }));
  const out: ArcVertex[] = [];
  const emitArc = (start: number, len: number, fit: RunFit): void => {
    const pieces = Math.min(len, Math.max(1, Math.ceil(Math.abs(fit.sweep) / Math.PI - 1e-9)));
    let k = 0;
    for (let m = 0; m < pieces; m++) {
      const end = Math.round(((m + 1) * len) / pieces);
      let sweep = 0;
      for (let s = k; s < end; s++) sweep += fit.steps[s];
      const p = pts[(start + k) % n];
      out.push({ x: p.x, y: p.y, bulge: Math.tan(sweep / 4) });
      k = end;
    }
  };

  if (n >= MIN_ARC_SEGMENTS + 1) {
    const whole = fitRun(pts, 0, n);
    if (whole) { emitArc(0, n, whole); return out; }
  }

  // Start the scan at a vertex that is not inside an arc, so an arc spanning index 0 stays whole.
  let first = 0;
  if (n > MIN_ARC_SEGMENTS) {
    for (let v = 0; v < n; v++) {
      let inside = false;
      for (let j = 1; j < MIN_ARC_SEGMENTS && !inside; j++) {
        if (fitRun(pts, (v - j + n) % n, MIN_ARC_SEGMENTS)) inside = true;
      }
      if (!inside) { first = v; break; }
    }
  }
  // Array literal spread, not call-argument spread: long rings would overflow the call stack.
  if (first !== 0) pts = [...pts.slice(first), ...pts.slice(0, first)];

  let i = 0;
  while (i < n) {
    let best: { len: number; fit: RunFit } | null = null;
    for (let len = MIN_ARC_SEGMENTS; i + len <= n; len++) {
      const fit = fitRun(pts, i, len);
      if (!fit) break;
      best = { len, fit };
    }
    if (best) {
      emitArc(i, best.len, best.fit);
      i += best.len;
    } else {
      out.push({ x: pts[i].x, y: pts[i].y, bulge: 0 });
      i++;
    }
  }
  return out;
}
