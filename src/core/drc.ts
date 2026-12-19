import type { Polygon, DrcError, Layer, Point, Ring } from '../types';
import { UnitConverter } from './format';
import { polygonArea, polygonBbox, polygonEdgeDistance, polygonNarrowestPassage } from './geometry';
import { signedArea2 } from '../normalize';
import { BoxIndex } from './box-index';

export interface DrcConfig {
  minApertureUm: number;
  minSpacingUm: number;
  /** Warn about material enclosed by holes (it falls out of a cut stencil). */
  checkIslands: boolean;
  /** Minimum aperture area in µm²; 0 disables the check. */
  minAreaUm2: number;
  /** Minimum aperture corner angle in degrees; 0 disables the check. */
  minCornerAngleDeg: number;
}

export const DEFAULT_DRC_CONFIG: DrcConfig = {
  minApertureUm: 30,
  minSpacingUm: 30,
  checkIslands: true,
  minAreaUm2: 0,
  minCornerAngleDeg: 0,
};

type Bbox = ReturnType<typeof polygonBbox>;

/** Clearance between two axis-aligned bboxes (negative = overlap). Used as a fast pre-filter. */
function bboxClearance(a: Bbox, b: Bbox): number {
  const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  if (ox > 0 && oy > 0) return -Math.min(ox, oy);
  const gapX = ox < 0 ? -ox : 0;
  const gapY = oy < 0 ? -oy : 0;
  return Math.sqrt(gapX * gapX + gapY * gapY);
}

// Each rule category has its own budget so one noisy rule cannot starve the others.
const MAX_APERTURE_ERRORS = 10;
const MAX_SPACING_ERRORS = 20;
const MAX_ISLAND_ERRORS = 10;
const MAX_AREA_ERRORS = 10;
const MAX_CORNER_ERRORS = 10;

/**
 * Interior angles (degrees) of the aperture (opening) at every vertex of a ring.
 * For an outer ring this is the ring's own interior angle; for a hole the opening
 * lies outside the ring, so the angle is the complement to 360.
 */
function apertureCornerAngles(ring: Ring, isHole: boolean): { p: Point; deg: number }[] {
  const n = ring.length;
  const out: { p: Point; deg: number }[] = [];
  if (n < 3) return out;
  const orient = signedArea2(ring) >= 0 ? 1 : -1;
  for (let i = 0; i < n; i++) {
    const a = ring[(i + n - 1) % n];
    const b = ring[i];
    const c = ring[(i + 1) % n];
    const v1x = a.x - b.x, v1y = a.y - b.y;
    const v2x = c.x - b.x, v2y = c.y - b.y;
    const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
    if (l1 === 0 || l2 === 0) continue;
    const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
    const theta = Math.acos(cos) * 180 / Math.PI; // 0..180
    // Turn direction of a->b->c; same sign as the ring orientation means a convex vertex.
    const turn = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    const convex = turn * orient > 0;
    const interior = convex ? theta : 360 - theta;
    out.push({ p: b, deg: isHole ? 360 - interior : interior });
  }
  return out;
}

export function runDrc(
  shapes: Polygon[], layers: Layer[], config: DrcConfig, unit: 'mm' | 'um' = 'um',
): DrcError[] {
  const fmt = (um: number) => UnitConverter.formatOutput(um, unit, true);
  const apertureNames = new Set(layers.filter((l) => l.isAperture).map((l) => l.name));
  const targets = shapes.filter((s) => apertureNames.has(s.layer));
  const errors: DrcError[] = [];
  const items = targets.map((s) => ({ shape: s, bb: polygonBbox(s) }));

  // Aperture check: narrowest passage width (catches thin arms, not just bbox dimensions)
  let apertureCount = 0;
  for (const { shape } of items) {
    if (apertureCount >= MAX_APERTURE_ERRORS) break;
    // Wider passages are of no interest, which lets most edge pairs be skipped.
    const { width, loc } = polygonNarrowestPassage(shape, config.minApertureUm);
    if (width < config.minApertureUm) {
      apertureCount++;
      errors.push({
        shapeId: shape.id,
        message: `Aperture ${fmt(Math.round(width))} < ${fmt(config.minApertureUm)}`,
        severity: 'error',
        loc,
      });
    }
  }

  // Spacing check: real edge-to-edge distance with bbox pre-filter
  const index = new BoxIndex(items.map((item) => item.bb));
  let spacingCount = 0;
  const reach = config.minSpacingUm;
  spacingCheck: for (let i = 0; i < items.length; i++) {
    const { minX, minY, maxX, maxY } = items[i].bb;
    // Only shapes whose bbox comes within the minimum spacing can violate it.
    const near = index.query({
      minX: minX - reach, minY: minY - reach, maxX: maxX + reach, maxY: maxY + reach,
    });
    for (const j of near) {
      if (j <= i) continue;
      if (spacingCount >= MAX_SPACING_ERRORS) break spacingCheck;

      // bbox clearance is a lower bound of actual distance — skip if clearly far enough
      if (bboxClearance(items[i].bb, items[j].bb) > config.minSpacingUm) continue;

      const { dist: gap, loc } = polygonEdgeDistance(items[i].shape, items[j].shape);
      if (gap === 0) {
        spacingCount++;
        errors.push({
          shapeId: items[i].shape.id,
          shapeId2: items[j].shape.id,
          message: 'Shapes overlap',
          severity: 'error',
          loc,
        });
      } else if (gap < config.minSpacingUm) {
        spacingCount++;
        errors.push({
          shapeId: items[i].shape.id,
          shapeId2: items[j].shape.id,
          message: `Spacing ${fmt(Math.round(gap))} < ${fmt(config.minSpacingUm)}`,
          severity: 'warning',
          loc,
        });
      }
    }
  }

  // Island check: material enclosed by a hole is unsupported in a cut stencil
  if (config.checkIslands) {
    let count = 0;
    for (const { shape } of items) {
      if (count >= MAX_ISLAND_ERRORS) break;
      if (shape.holes.length === 0) continue;
      count++;
      // A loop rather than Math.min(...spread): imported rings can be too long for the call stack.
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of shape.holes[0]) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const loc = { x: Math.round((minX + maxX) / 2), y: Math.round((minY + maxY) / 2) };
      const n = shape.holes.length;
      errors.push({
        shapeId: shape.id,
        message: `Island: ${n} ${n === 1 ? 'hole leaves' : 'holes leave'} unsupported material`,
        severity: 'warning',
        loc,
      });
    }
  }

  // Minimum aperture area
  if (config.minAreaUm2 > 0) {
    let count = 0;
    for (const { shape, bb } of items) {
      if (count >= MAX_AREA_ERRORS) break;
      const a = polygonArea(shape);
      if (a >= config.minAreaUm2) continue;
      count++;
      errors.push({
        shapeId: shape.id,
        message: `Area ${UnitConverter.formatArea(a, unit, true)} < ${UnitConverter.formatArea(config.minAreaUm2, unit, true)}`,
        severity: 'warning',
        loc: { x: Math.round((bb.minX + bb.maxX) / 2), y: Math.round((bb.minY + bb.maxY) / 2) },
      });
    }
  }

  // Sharp corners of the opening
  if (config.minCornerAngleDeg > 0) {
    let count = 0;
    cornerCheck: for (const { shape } of items) {
      const rings: [Ring, boolean][] = [[shape.outer, false], ...shape.holes.map((h): [Ring, boolean] => [h, true])];
      for (const [ring, isHole] of rings) {
        for (const { p, deg } of apertureCornerAngles(ring, isHole)) {
          if (deg >= config.minCornerAngleDeg) continue;
          if (count >= MAX_CORNER_ERRORS) break cornerCheck;
          count++;
          errors.push({
            shapeId: shape.id,
            message: `Sharp corner ${Math.round(deg)}° < ${config.minCornerAngleDeg}°`,
            severity: 'warning',
            loc: { x: p.x, y: p.y },
          });
        }
      }
    }
  }

  return errors;
}
