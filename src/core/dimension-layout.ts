// Device-independent dimension layout, shared by the canvas, PDF and DXF outputs.
import type { Dimension, Point, Polygon } from '../types';
import { UnitConverter } from './format';

type Kind = Dimension['kind'];

/**
 * Position in world µm used for drawing only. It may be fractional and must never
 * be written back into a Polygon.
 */
export interface LayoutPoint { x: number; y: number; }

/** Sizes of the dimension decorations, in world µm. Each output converts its own units. */
export interface DimStyle {
  arrowLen: number;
  /** Angle between an arrow barb and the dimension line, in radians. */
  arrowHalfAngle: number;
  extGap: number;
  extOver: number;
  textGap: number;
  textHeight: number;
}

export interface DimLabel {
  text: string;
  center: LayoutPoint;
  /** Degrees, counter-clockwise as seen on the page. */
  rotation: 0 | 90;
  /** Ends of the dimension line the label belongs to. */
  line: [LayoutPoint, LayoutPoint];
}

export interface DimLayout {
  segments: [LayoutPoint, LayoutPoint][];
  dashed: 'center' | null;
  label?: DimLabel;
}

export const ARROW_HALF_ANGLE = Math.PI / 6;

/** Both ends of the dimension line itself (without extension lines). */
export function dimensionLineEnds(kind: Kind, p1: Point, p2: Point, offset: number): [Point, Point] {
  if (kind === 'linear-h') return [{ x: p1.x, y: offset }, { x: p2.x, y: offset }];
  if (kind === 'linear-v') return [{ x: offset, y: p1.y }, { x: offset, y: p2.y }];
  return [p1, p2];
}

/** The y range of a vertical shape edge passing through the point, if any. */
export function findVerticalEdgeBounds(x: number, y: number, shapes: Polygon[]): { min: number; max: number } | null {
  return findEdgeBounds(x, y, shapes, 'x', 'y');
}

/** The x range of a horizontal shape edge passing through the point, if any. */
export function findHorizontalEdgeBounds(x: number, y: number, shapes: Polygon[]): { min: number; max: number } | null {
  return findEdgeBounds(y, x, shapes, 'y', 'x');
}

function findEdgeBounds(
  fixed: number, along: number, shapes: Polygon[], fixedAxis: 'x' | 'y', alongAxis: 'x' | 'y',
): { min: number; max: number } | null {
  for (const shape of shapes) {
    for (const ring of [shape.outer, ...shape.holes]) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        if (a[fixedAxis] !== fixed || b[fixedAxis] !== fixed) continue;
        const min = Math.min(a[alongAxis], b[alongAxis]);
        const max = Math.max(a[alongAxis], b[alongAxis]);
        if (along >= min - 1 && along <= max + 1) return { min, max };
      }
    }
  }
  return null;
}

function arrowhead(tip: LayoutPoint, angle: number, style: DimStyle): [LayoutPoint, LayoutPoint][] {
  return [angle + style.arrowHalfAngle, angle - style.arrowHalfAngle].map((a) => [
    tip,
    { x: tip.x + style.arrowLen * Math.cos(a), y: tip.y + style.arrowLen * Math.sin(a) },
  ]);
}

/**
 * Lays out one dimension from its resolved endpoints (see resolveDimension).
 * `offset` is the world coordinate of the dimension line for linear dimensions.
 */
export function layoutDimension(
  kind: Kind,
  p1: Point,
  p2: Point,
  offset: number,
  shapes: Polygon[],
  unit: 'mm' | 'um',
  style: DimStyle,
): DimLayout {
  if (kind === 'centerline') return { segments: [[p1, p2]], dashed: 'center' };

  if (kind === 'arrow') {
    const back = Math.atan2(p2.y - p1.y, p2.x - p1.x) + Math.PI;
    return { segments: [[p1, p2], ...arrowhead(p2, back, style)], dashed: null };
  }

  // A linear dimension measures along one axis; the extension lines run along the other.
  const horizontal = kind === 'linear-h';
  const along = horizontal ? 'x' : 'y';
  const across = horizontal ? 'y' : 'x';
  const findBounds = horizontal ? findVerticalEdgeBounds : findHorizontalEdgeBounds;
  const at = (alongValue: number, acrossValue: number): LayoutPoint =>
    horizontal ? { x: alongValue, y: acrossValue } : { x: acrossValue, y: alongValue };

  // Start each extension line at the end of the measured edge, so it does not run along the outline.
  const extension = (p: Point): { segment: [LayoutPoint, LayoutPoint]; dir: number } => {
    const bounds = findBounds(p.x, p.y, shapes);
    let start = p[across];
    if (bounds && offset > bounds.max) start = bounds.max;
    else if (bounds && offset < bounds.min) start = bounds.min;
    const dir = Math.sign(offset - start) || 1;
    return { segment: [at(p[along], start + style.extGap * dir), at(p[along], offset + style.extOver * dir)], dir };
  };
  const ext1 = extension(p1);
  const ext2 = extension(p2);

  const [e1, e2] = dimensionLineEnds(kind, p1, p2, offset);
  const forward = horizontal ? 0 : Math.PI / 2;
  const angle1 = p2[along] > p1[along] ? forward : forward + Math.PI;

  // The label sits on the side of the dimension line that faces the measured points.
  const textDir = -ext1.dir;
  const distance = horizontal ? style.textGap : style.textGap + style.textHeight / 2;

  return {
    segments: [
      ext1.segment,
      ext2.segment,
      [e1, e2],
      ...arrowhead(e1, angle1, style),
      ...arrowhead(e2, angle1 + Math.PI, style),
    ],
    dashed: null,
    label: {
      text: UnitConverter.formatOutput(Math.abs(p2[along] - p1[along]), unit, true),
      center: at((p1[along] + p2[along]) / 2, offset + distance * textDir),
      rotation: horizontal ? 0 : 90,
      line: [e1, e2],
    },
  };
}
