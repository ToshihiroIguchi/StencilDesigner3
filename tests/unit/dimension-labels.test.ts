import { describe, it, expect } from 'vitest';
import { arrangeDimLabels, type LabelBox, type LabelMetrics } from '../../src/core/dimension-labels';
import { layoutDimension, ARROW_HALF_ANGLE, type DimLayout, type DimStyle } from '../../src/core/dimension-layout';

const style: DimStyle = {
  arrowLen: 100, arrowHalfAngle: ARROW_HALF_ANGLE, extGap: 60, extOver: 40, textGap: 200, textHeight: 300,
};
const metrics: LabelMetrics = { width: () => 2000, height: 300, gap: 40 };
const horizontal = (x1: number, x2: number, offset = 3000) =>
  layoutDimension('linear-h', { x: x1, y: 0 }, { x: x2, y: 0 }, offset, [], 'um', style);
const boxOf = (l: DimLayout, m = metrics): LabelBox => {
  const { center, text, rotation } = l.label!;
  const w = rotation === 90 ? m.height : m.width(text);
  const h = rotation === 90 ? m.width(text) : m.height;
  return { minX: center.x - w / 2, minY: center.y - h / 2, maxX: center.x + w / 2, maxY: center.y + h / 2 };
};
const overlap = (a: LabelBox, b: LabelBox) =>
  a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;

describe('arrangeDimLabels', () => {
  it('leaves a label that fits and covers nothing', () => {
    const layout = horizontal(0, 10000);
    const before = structuredClone(layout);
    arrangeDimLabels([layout], metrics);
    expect(layout).toEqual(before);
  });

  it('moves a label longer than its dimension beyond the end and extends the line', () => {
    const layout = horizontal(0, 500);
    const segments = layout.segments.length;
    arrangeDimLabels([layout], metrics);
    expect(layout.label!.center).toEqual({ x: 1540, y: 2800 });
    expect(layout.segments).toHaveLength(segments + 1);
    expect(layout.segments.at(-1)).toEqual([{ x: 500, y: 3000 }, { x: 1540, y: 3000 }]);
  });

  it('separates many identical dimensions', () => {
    const layouts = Array.from({ length: 6 }, () => horizontal(0, 10000));
    arrangeDimLabels(layouts, metrics);
    for (let i = 0; i < layouts.length; i++) {
      for (let j = i + 1; j < layouts.length; j++) {
        expect(overlap(boxOf(layouts[i]), boxOf(layouts[j]))).toBe(false);
      }
    }
  });

  it('separates a vertical label from a horizontal one', () => {
    const h = horizontal(-1000, 1000, 0);
    const v = layoutDimension('linear-v', { x: 0, y: -1000 }, { x: 0, y: 1000 }, -200, [], 'um', style);
    arrangeDimLabels([h, v], metrics);
    expect(overlap(boxOf(h), boxOf(v))).toBe(false);
  });

  it('keeps the labels of a chain over their own dimensions', () => {
    const layouts = [horizontal(0, 1500), horizontal(1500, 3000), horizontal(3000, 4500)];
    arrangeDimLabels(layouts, metrics);
    // The ends of the chain may use the free space; the middle one stays centred.
    expect(layouts[1].label!.center.x).toBe(2250);
    for (let i = 0; i < 3; i++) {
      for (let j = i + 1; j < 3; j++) expect(overlap(boxOf(layouts[i]), boxOf(layouts[j]))).toBe(false);
    }
  });

  it('keeps the default position when every candidate is rejected', () => {
    const layout = horizontal(0, 500);
    const center = { ...layout.label!.center };
    arrangeDimLabels([layout], { ...metrics, accepts: () => false });
    expect(layout.label!.center).toEqual(center);
  });
});
