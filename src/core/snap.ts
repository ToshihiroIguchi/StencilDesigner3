import type { Point, Polygon, Ring } from '../types';
import { dist, isRingCircleLike, ringCentroid, midpoint, snapToGrid, snapToGridShifted, polygonBbox } from './geometry';
import type { ReferenceIndex, ReferenceSegment } from './reference';

export type SnapKind = 'grid' | 'vertex' | 'midpoint' | 'center' | 'edge';

export type SnapRef =
  | { kind: 'vertex'; shapeId: string; ringIndex: number; vertexId: string }
  | { kind: 'midpoint'; shapeId: string; ringIndex: number; edgeStartId: string; edgeEndId: string }
  | { kind: 'center'; shapeId: string; ringIndex: number }
  | { kind: 'edge'; shapeId: string; ringIndex: number; edgeStartId: string; edgeEndId: string; t: number };

export interface SnapResult {
  point: Point;
  kind: SnapKind;
  ref?: SnapRef; // undefined when kind === 'grid'
}

function nearestOnSegment(p: Point, a: Point, b: Point): { point: Point; t: number } {
  const dx = b.x - a.x, dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return { point: { x: a.x, y: a.y }, t: 0 };
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return { point: { x: Math.round(a.x + t * dx), y: Math.round(a.y + t * dy) }, t };
}

function rings(shape: Polygon): { ring: Ring; ringIndex: number }[] {
  return [
    { ring: shape.outer, ringIndex: -1 },
    ...shape.holes.map((h, i) => ({ ring: h, ringIndex: i })),
  ];
}

/** Reference lines that can be snapped to. */
export interface ReferenceSnapSource {
  index: ReferenceIndex;
  hiddenLayers: ReadonlySet<string>;
}

/**
 * Find the best snap point for worldPt. A caller that only wants results closer
 * than `limit` can pass it to search the reference lines less widely.
 *
 * Priority (two-tier):
 *   Tier 1 — center / vertex / midpoint (all compete; whichever is closest wins)
 *   Tier 2 — nearest point on any edge (only when Tier 1 found nothing within snapRadius)
 *   Tier 3 — grid snap
 */
export function findSnap(
  worldPt: Point,
  shapes: Polygon[],
  gridSize: number,
  snapRadius: number,
  excludeShapeId?: string,
  gridOrigin?: Point,
  references?: ReferenceSnapSource,
  limit = snapRadius,
): SnapResult {
  let best: SnapResult = { point: worldPt, kind: 'grid' };
  let bestDist = snapRadius;

  // ── Tier 1 ──
  for (const shape of shapes) {
    if (shape.id === excludeShapeId) continue;
    for (const { ring, ringIndex } of rings(shape)) {
      if (isRingCircleLike(ring)) {
        const c = ringCentroid(ring);
        const d = dist(worldPt, c);
        if (d < bestDist) {
          bestDist = d;
          best = { point: c, kind: 'center', ref: { kind: 'center', shapeId: shape.id, ringIndex } };
        }
      }
      for (const v of ring) {
        const d = dist(worldPt, { x: v.x, y: v.y });
        if (d < bestDist) {
          bestDist = d;
          best = { point: { x: v.x, y: v.y }, kind: 'vertex', ref: { kind: 'vertex', shapeId: shape.id, ringIndex, vertexId: v.id } };
        }
      }
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        const mp = midpoint(a, b);
        const d = dist(worldPt, mp);
        if (d < bestDist) {
          bestDist = d;
          best = { point: mp, kind: 'midpoint', ref: { kind: 'midpoint', shapeId: shape.id, ringIndex, edgeStartId: a.id, edgeEndId: b.id } };
        }
      }
    }
  }
  // Reference lines snap without a ref, so anchors placed on them stay free. Shapes win ties.
  const nearby: ReferenceSegment[] = references
    ? references.index.query(worldPt, limit, references.hiddenLayers)
    : [];
  for (const { line, start } of nearby) {
    const a = line.points[start];
    const b = line.points[start + 1];
    for (const v of start === 0 ? [a, b] : [b]) {
      const d = dist(worldPt, v);
      if (d < bestDist) {
        bestDist = d;
        best = { point: { x: v.x, y: v.y }, kind: 'vertex' };
      }
    }
    const mp = midpoint(a, b);
    const md = dist(worldPt, mp);
    if (md < bestDist) {
      bestDist = md;
      best = { point: mp, kind: 'midpoint' };
    }
  }
  if (bestDist < snapRadius) return best;

  const gridResult = (): SnapResult => ({
    point: gridOrigin ? snapToGridShifted(worldPt, gridSize, gridOrigin) : snapToGrid(worldPt, gridSize),
    kind: 'grid',
  });
  // A point farther than the limit still takes priority over any edge.
  if (limit < snapRadius && references?.index.hasSnapPointWithin(worldPt, snapRadius, references.hiddenLayers)) {
    return gridResult();
  }

  // ── Tier 2: edge nearest point ──
  for (const shape of shapes) {
    if (shape.id === excludeShapeId) continue;
    for (const { ring, ringIndex } of rings(shape)) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        const { point: np, t } = nearestOnSegment(worldPt, a, b);
        const d = dist(worldPt, np);
        if (d < bestDist) {
          bestDist = d;
          best = { point: np, kind: 'edge', ref: { kind: 'edge', shapeId: shape.id, ringIndex, edgeStartId: a.id, edgeEndId: b.id, t } };
        }
      }
    }
  }
  for (const { line, start } of nearby) {
    const { point: np } = nearestOnSegment(worldPt, line.points[start], line.points[start + 1]);
    const d = dist(worldPt, np);
    if (d < bestDist) {
      bestDist = d;
      best = { point: np, kind: 'edge' };
    }
  }
  if (bestDist < snapRadius) return best;

  return gridResult();
}

export interface SelectionSnapResult {
  delta: { x: number; y: number }; // Snapped translation vector
  kind: SnapKind;
  movingPoint?: Point;             // Vertex on the moving shape that snapped
  targetPoint?: Point;             // target point on the stationary shape/grid
  ref?: SnapRef;                   // Snapping reference on the static shape
}

export function findSelectionSnap(
  movingShapes: Polygon[],
  dragStartWorld: Point,
  currentMouseWorld: Point,
  staticShapes: Polygon[],
  gridSize: number,
  snapRadius: number,
  gridOrigin?: Point,
  references?: ReferenceSnapSource,
): SelectionSnapResult {
  const rawDx = currentMouseWorld.x - dragStartWorld.x;
  const rawDy = currentMouseWorld.y - dragStartWorld.y;

  // Collect all unique vertices from moving shapes' outer rings and holes
  const movingVertices: Point[] = [];
  const seen = new Set<string>();
  for (const shape of movingShapes) {
    const rings = [shape.outer, ...shape.holes];
    for (const ring of rings) {
      for (const v of ring) {
        const key = `${v.x},${v.y}`;
        if (!seen.has(key)) {
          seen.add(key);
          movingVertices.push({ x: v.x, y: v.y });
        }
      }
    }
  }

  let bestCandidate: {
    movingPt: Point;
    snapRes: SnapResult;
    dist: number;
  } | null = null;

  let bestDist = snapRadius;

  if (staticShapes.length > 0 || references) {
    // Every snap point of a shape lies within its bounding box.
    const boxes = staticShapes.map(polygonBbox);

    for (const v of movingVertices) {
      // Find where this vertex would end up under raw mouse dragging
      const vDragged = {
        x: Math.round(v.x + rawDx),
        y: Math.round(v.y + rawDy),
      };

      // Only a reference line closer than the best candidate can improve it. Testing that
      // first keeps large selections responsive over a dense underlay.
      const nearShapes = staticShapes.filter((_, i) => {
        const bb = boxes[i];
        return vDragged.x >= bb.minX - snapRadius && vDragged.x <= bb.maxX + snapRadius
          && vDragged.y >= bb.minY - snapRadius && vDragged.y <= bb.maxY + snapRadius;
      });
      if (nearShapes.length === 0
        && !references?.index.hasSegmentWithin(vDragged, bestDist, references.hiddenLayers)) continue;

      // Check if this dragged vertex snaps to any static shape within snapRadius
      const snapRes = findSnap(
        vDragged, nearShapes, gridSize, snapRadius, undefined, gridOrigin, references, bestDist,
      );
      if (snapRes.kind !== 'grid') {
        const d = dist(vDragged, snapRes.point);
        if (d < bestDist) {
          bestDist = d;
          bestCandidate = {
            movingPt: v,
            snapRes,
            dist: d,
          };
        }
      }
    }
  }

  // If we found a valid vertex-to-vertex/edge/center/midpoint snap, align it!
  if (bestCandidate) {
    const targetPt = bestCandidate.snapRes.point;
    const movingPt = bestCandidate.movingPt;
    const deltaX = Math.round(targetPt.x - movingPt.x);
    const deltaY = Math.round(targetPt.y - movingPt.y);

    return {
      delta: { x: deltaX, y: deltaY },
      kind: bestCandidate.snapRes.kind,
      movingPoint: movingPt,
      targetPoint: targetPt,
      ref: bestCandidate.snapRes.ref,
    };
  }

  // Otherwise, fall back to mouse grid snapping
  const snappedMouse = gridOrigin ? snapToGridShifted(currentMouseWorld, gridSize, gridOrigin) : snapToGrid(currentMouseWorld, gridSize);
  const deltaX = Math.round(snappedMouse.x - dragStartWorld.x);
  const deltaY = Math.round(snappedMouse.y - dragStartWorld.y);

  return {
    delta: { x: deltaX, y: deltaY },
    kind: 'grid',
  };
}

