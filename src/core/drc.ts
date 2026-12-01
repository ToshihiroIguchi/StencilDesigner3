import type { Polygon, DrcError, Layer } from '../types';
import { UnitConverter } from './format';
import { polygonBbox, polygonEdgeDistance, polygonNarrowestPassage } from './geometry';
import { BoxIndex } from './box-index';

export interface DrcConfig {
  minApertureUm: number;
  minSpacingUm: number;
}

export const DEFAULT_DRC_CONFIG: DrcConfig = {
  minApertureUm: 30,
  minSpacingUm: 30,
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

const MAX_ERRORS = 20;
// Aperture findings use at most half of the budget so spacing/overlap checks always get room.
const MAX_APERTURE_ERRORS = MAX_ERRORS / 2;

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
  const reach = config.minSpacingUm;
  spacingCheck: for (let i = 0; i < items.length; i++) {
    const { minX, minY, maxX, maxY } = items[i].bb;
    // Only shapes whose bbox comes within the minimum spacing can violate it.
    const near = index.query({
      minX: minX - reach, minY: minY - reach, maxX: maxX + reach, maxY: maxY + reach,
    });
    for (const j of near) {
      if (j <= i) continue;
      if (errors.length >= MAX_ERRORS) break spacingCheck;

      // bbox clearance is a lower bound of actual distance — skip if clearly far enough
      if (bboxClearance(items[i].bb, items[j].bb) > config.minSpacingUm) continue;

      const { dist: gap, loc } = polygonEdgeDistance(items[i].shape, items[j].shape);
      if (gap === 0) {
        errors.push({
          shapeId: items[i].shape.id,
          shapeId2: items[j].shape.id,
          message: 'Shapes overlap',
          severity: 'error',
          loc,
        });
      } else if (gap < config.minSpacingUm) {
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

  return errors;
}
