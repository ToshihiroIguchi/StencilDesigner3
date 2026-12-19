// Boolean operations using clipper-lib (local npm bundle, no CDN required).
// Scale factor 100 converts integer µm to Clipper's fixed-point integers.

import type { Polygon, Ring } from '../types';
import { newId } from '../types';
import { normalize } from '../normalize';
import { vertex } from './vertex';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import * as ClipperLib from 'clipper-lib';

const SCALE = 100;

type ClipperPoint = { X: number; Y: number };
type ClipperPath = ClipperPoint[];

function toClipperPath(ring: Ring): ClipperPath {
  return ring.map((p) => ({ X: p.x * SCALE, Y: p.y * SCALE }));
}

// Boolean operations produce new geometry — new vertex IDs are assigned.
function fromClipperPath(path: ClipperPath): Ring {
  return path.map((p) => vertex(Math.round(p.X / SCALE), Math.round(p.Y / SCALE)));
}

function toClipperPaths(polygon: Polygon): ClipperPath[] {
  return [toClipperPath(polygon.outer), ...polygon.holes.map(toClipperPath)];
}

function clipperResultToPolygons(solution: ClipperPath[], layer: string): Polygon[] {
  if (!solution || solution.length === 0) return [];

  const outerPaths: ClipperPath[] = [];
  const holePaths: ClipperPath[] = [];

  for (const path of solution) {
    if (path.length < 3) continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const a = (ClipperLib as any).Clipper.Area(path);
    if (a > 0) {
      outerPaths.push(path);
    } else {
      holePaths.push(path);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const C = ClipperLib as any;
  // Each hole belongs to the smallest outer that contains it. An island sitting in a
  // hole (the inner square of a glyph like '回') is itself inside the larger outer,
  // and must not hand its own hole to that outer as well.
  const outerAreas = outerPaths.map((path) => C.Clipper.Area(path) as number);
  const holesOf: Ring[][] = outerPaths.map(() => []);
  for (const hole of holePaths) {
    const testPt = hole[0];
    let owner = -1;
    for (let k = 0; k < outerPaths.length; k++) {
      if (owner >= 0 && outerAreas[k] >= outerAreas[owner]) continue;
      if (C.Clipper.PointInPolygon({ X: testPt.X, Y: testPt.Y }, outerPaths[k]) !== 0) owner = k;
    }
    if (owner >= 0) holesOf[owner].push(fromClipperPath(hole));
  }

  const polys: Polygon[] = [];
  for (let k = 0; k < outerPaths.length; k++) {
    const ring = fromClipperPath(outerPaths[k]);
    const holes = holesOf[k];
    try {
      polys.push(normalize({ id: newId(), outer: ring, holes, layer }));
    } catch {
      // Degenerate result - skip
    }
  }

  return polys;
}

function runClipper(
  subjectPaths: ClipperPath[],
  clipPaths: ClipperPath[],
  clipType: number
): ClipperPath[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const C = ClipperLib as any;
  const cpr = new C.Clipper();
  cpr.AddPaths(subjectPaths, C.PolyType.ptSubject, true);
  cpr.AddPaths(clipPaths, C.PolyType.ptClip, true);
  const solution: ClipperPath[] = [];
  cpr.Execute(clipType, solution, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
  return solution;
}

/** Union multiple polygons into one or more result polygons. */
export function union(polygons: Polygon[]): Polygon[] {
  if (polygons.length === 0) return [];
  if (polygons.length === 1) return [polygons[0]];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const C = ClipperLib as any;
  const layer = polygons[0].layer;
  const subjectPaths = polygons.flatMap(toClipperPaths);

  const cpr = new C.Clipper();
  cpr.AddPaths(subjectPaths, C.PolyType.ptSubject, true);
  const solution: ClipperPath[] = [];
  cpr.Execute(
    C.ClipType.ctUnion,
    solution,
    C.PolyFillType.pftNonZero,
    C.PolyFillType.pftNonZero
  );

  return clipperResultToPolygons(solution, layer);
}

/**
 * Resolve a set of closed contours into polygons using the non-zero winding rule.
 * Contours of opposite orientation cut holes; overlapping contours of the same
 * orientation merge. This is how font outlines are meant to be filled.
 */
export function unionRings(rings: Ring[], layer: string): Polygon[] {
  if (rings.length === 0) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const C = ClipperLib as any;
  const cpr = new C.Clipper();
  cpr.AddPaths(rings.map(toClipperPath), C.PolyType.ptSubject, true);
  const solution: ClipperPath[] = [];
  cpr.Execute(C.ClipType.ctUnion, solution, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
  return clipperResultToPolygons(solution, layer);
}

/** Subtract polygon b from polygon a. */
export function difference(a: Polygon, b: Polygon): Polygon[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const C = ClipperLib as any;
  const solution = runClipper(
    toClipperPaths(a),
    toClipperPaths(b),
    C.ClipType.ctDifference
  );
  return clipperResultToPolygons(solution, a.layer);
}

/** Intersect two polygons. */
export function intersection(a: Polygon, b: Polygon): Polygon[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const C = ClipperLib as any;
  const solution = runClipper(
    toClipperPaths(a),
    toClipperPaths(b),
    C.ClipType.ctIntersection
  );
  return clipperResultToPolygons(solution, a.layer);
}
