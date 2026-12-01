// Keeps dimension labels from covering each other.
import type { DimLayout, LayoutPoint } from './dimension-layout';

export interface LabelBox { minX: number; minY: number; maxX: number; maxY: number; }

export interface LabelMetrics {
  /** Width of a label in world µm, including any padding around the text. */
  width: (text: string) => number;
  /** Height of a label in world µm, including any padding. */
  height: number;
  /** Clearance kept between the end of a dimension line and a label placed beyond it. */
  gap: number;
  /** Rejects positions an output cannot show, such as outside the page. */
  accepts?: (box: LabelBox) => boolean;
}

/** How many label heights further from the dimension line are tried. */
const OUTER_STEPS = 3;
const OUTER_PITCH = 1.2;

function overlaps(a: LabelBox, b: LabelBox): boolean {
  return a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
}

/** The stretch of a dimension line along its axis, and its position across it. */
interface Span { vertical: boolean; line: number; start: number; end: number; }

function spanOf(layout: DimLayout): Span | null {
  if (!layout.label) return null;
  const vertical = layout.label.rotation === 90;
  const [e1, e2] = layout.label.line;
  const along = vertical ? 'y' : 'x';
  return {
    vertical,
    line: e1[vertical ? 'x' : 'y'],
    start: Math.min(e1[along], e2[along]),
    end: Math.max(e1[along], e2[along]),
  };
}

/**
 * Moves each label to the first position that is clear of the labels before it. A label
 * longer than its dimension line goes beyond one end, unless that would put it over
 * another dimension of the same chain, where it could be read as that value. Labels
 * keep their default position when no candidate is clear. Updates the layouts in place.
 */
export function arrangeDimLabels(layouts: DimLayout[], metrics: LabelMetrics): void {
  const placed: LabelBox[] = [];
  const spans = layouts.map(spanOf);
  for (const [index, layout] of layouts.entries()) {
    const label = layout.label;
    if (!label) continue;
    const vertical = label.rotation === 90;
    const across = vertical ? 'x' : 'y';
    const at = (alongValue: number, acrossValue: number): LayoutPoint =>
      vertical ? { x: acrossValue, y: alongValue } : { x: alongValue, y: acrossValue };

    const length = metrics.width(label.text);
    const boxAt = (center: LayoutPoint): LabelBox => {
      const halfW = (vertical ? metrics.height : length) / 2;
      const halfH = (vertical ? length : metrics.height) / 2;
      return { minX: center.x - halfW, minY: center.y - halfH, maxX: center.x + halfW, maxY: center.y + halfH };
    };

    const { start, end, line } = spans[index]!;
    // Other dimensions in line with this one, such as the rest of a chain.
    const chain = spans.filter((s): s is Span => s !== null && s.vertical === vertical && s.line === line
      && (s.start >= end || s.end <= start));
    const middle = (start + end) / 2;
    const near = label.center[across] - line;
    const side = Math.sign(near) || 1;

    const beyond = [end + metrics.gap + length / 2, start - metrics.gap - length / 2];
    const alongs = length <= end - start
      ? [middle, start + length / 2, end - length / 2, ...beyond]
      : [...beyond, middle];
    const offsets = [near, -near];
    for (let step = 1; step <= OUTER_STEPS; step++) {
      const further = near + side * step * OUTER_PITCH * metrics.height;
      offsets.push(further, -further);
    }

    let chosen: { alongValue: number; offset: number } | null = null;
    for (const offset of offsets) {
      for (const alongValue of alongs) {
        const box = boxAt(at(alongValue, line + offset));
        if (placed.some((other) => overlaps(box, other))) continue;
        const outside = alongValue < start || alongValue > end;
        const from = vertical ? box.minY : box.minX;
        const to = vertical ? box.maxY : box.maxX;
        if (outside && chain.some((s) => from < s.end && s.start < to)) continue;
        if (metrics.accepts && !metrics.accepts(box)) continue;
        chosen = { alongValue, offset };
        break;
      }
      if (chosen) break;
    }

    if (chosen) {
      const { alongValue, offset } = chosen;
      label.center = at(alongValue, line + offset);
      // Carry the dimension line under a label placed beyond its end.
      if (alongValue > end) layout.segments.push([at(end, line), at(alongValue, line)]);
      if (alongValue < start) layout.segments.push([at(start, line), at(alongValue, line)]);
      // Point at a label that moved away from its line.
      if (Math.abs(offset) > Math.abs(near)) {
        const edge = line + offset - Math.sign(offset) * metrics.height / 2;
        layout.segments.push([at(alongValue, line), at(alongValue, edge)]);
      }
    }
    placed.push(boxAt(label.center));
  }
}
