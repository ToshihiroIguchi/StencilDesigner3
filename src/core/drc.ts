import type { Polygon, DrcError, Layer, Point, Ring } from '../types';
import { UnitConverter } from './format';
import { polygonArea, polygonBbox, polygonEdgeDistance, polygonNarrowestWidths } from './geometry';
import { signedArea2 } from '../normalize';
import { BoxIndex } from './box-index';

export interface DrcConfig {
  minApertureUm: number;
  minSpacingUm: number;
  /** Minimum aperture area in µm²; 0 disables the check. */
  minAreaUm2: number;
  /** Minimum aperture corner angle in degrees; 0 disables the check. */
  minCornerAngleDeg: number;
}

export const DEFAULT_DRC_CONFIG: DrcConfig = {
  minApertureUm: 30,
  minSpacingUm: 30,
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
const MAX_EMULSION_ERRORS = 10;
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

  // Width checks within each shape. The opening must be at least the minimum aperture
  // wide; emulsion enclosed by the same shape (a notch in the outline, a hole in the
  // opening) is held to the minimum spacing, as emulsion between two shapes is.
  let apertureCount = 0;
  let emulsionCount = 0;
  for (const { shape } of items) {
    if (apertureCount >= MAX_APERTURE_ERRORS && emulsionCount >= MAX_EMULSION_ERRORS) break;
    // Wider passages are of no interest, which lets most edge pairs be skipped.
    const { aperture, emulsion } = polygonNarrowestWidths(
      shape,
      apertureCount < MAX_APERTURE_ERRORS ? config.minApertureUm : 0,
      emulsionCount < MAX_EMULSION_ERRORS ? config.minSpacingUm : 0,
    );
    if (apertureCount < MAX_APERTURE_ERRORS && aperture.width < config.minApertureUm) {
      apertureCount++;
      errors.push({
        shapeId: shape.id,
        message: `Aperture ${fmt(Math.round(aperture.width))} < ${fmt(config.minApertureUm)}`,
        severity: 'error',
        loc: aperture.loc,
      });
    }
    if (emulsionCount < MAX_EMULSION_ERRORS && emulsion.width < config.minSpacingUm) {
      emulsionCount++;
      errors.push({
        shapeId: shape.id,
        message: `Spacing ${fmt(Math.round(emulsion.width))} < ${fmt(config.minSpacingUm)}`,
        severity: 'warning',
        loc: emulsion.loc,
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
          // Overlapping openings simply merge on the screen, but leave doubled outlines.
          message: 'Shapes overlap (union them)',
          severity: 'warning',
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

  // Minimum aperture area
  if (config.minAreaUm2 > 0) {
    let count = 0;
    for (const { shape, bb } of items) {
      if (count >= MAX_AREA_ERRORS) break;
      const a = polygonArea(shape);
      if (a >= config.minAreaUm2) continue;
      count++;
      // Outer ring vertex nearest the bbox centre: always on the outline, even for concave shapes.
      const cx = (bb.minX + bb.maxX) / 2;
      const cy = (bb.minY + bb.maxY) / 2;
      let loc = { x: shape.outer[0].x, y: shape.outer[0].y };
      let best = Infinity;
      for (const p of shape.outer) {
        const d = (p.x - cx) ** 2 + (p.y - cy) ** 2;
        if (d < best) { best = d; loc = { x: p.x, y: p.y }; }
      }
      errors.push({
        shapeId: shape.id,
        message: `Area ${UnitConverter.formatArea(a, unit, true)} < ${UnitConverter.formatArea(config.minAreaUm2, unit, true)}`,
        severity: 'warning',
        loc,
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
