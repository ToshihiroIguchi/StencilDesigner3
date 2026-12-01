import { describe, it, expect } from 'vitest';
import { dimensionLineEnds, layoutDimension, ARROW_HALF_ANGLE, type DimStyle } from '../../src/core/dimension-layout';
import { rectToPolygon } from '../../src/core/geometry';

const style: DimStyle = {
  arrowLen: 100, arrowHalfAngle: ARROW_HALF_ANGLE, extGap: 60, extOver: 40, textGap: 200, textHeight: 300,
};
const rect = rectToPolygon(0, 0, 10000, 5000, '0');

describe('dimensionLineEnds', () => {
  const p1 = { x: 0, y: 0 };
  const p2 = { x: 1000, y: 500 };

  it('projects the endpoints onto the dimension line', () => {
    expect(dimensionLineEnds('linear-h', p1, p2, 900)).toEqual([{ x: 0, y: 900 }, { x: 1000, y: 900 }]);
    expect(dimensionLineEnds('linear-v', p1, p2, 900)).toEqual([{ x: 900, y: 0 }, { x: 900, y: 500 }]);
  });

  it('returns the endpoints for arrows and centerlines', () => {
    expect(dimensionLineEnds('arrow', p1, p2, 0)).toEqual([p1, p2]);
    expect(dimensionLineEnds('centerline', p1, p2, 0)).toEqual([p1, p2]);
  });
});

describe('layoutDimension', () => {
  it('starts horizontal extension lines beyond the measured vertical edge', () => {
    const layout = layoutDimension('linear-h', { x: 0, y: 0 }, { x: 10000, y: 0 }, 8000, [rect], 'mm', style);
    expect(layout.segments[0]).toEqual([{ x: 0, y: 5060 }, { x: 0, y: 8040 }]);
    expect(layout.segments[1]).toEqual([{ x: 10000, y: 5060 }, { x: 10000, y: 8040 }]);
    expect(layout.segments[2]).toEqual([{ x: 0, y: 8000 }, { x: 10000, y: 8000 }]);
    expect(layout.segments).toHaveLength(7); // 2 extensions, dimension line, 2 arrowheads of 2 barbs
  });

  it('starts vertical extension lines beyond the measured horizontal edge', () => {
    const layout = layoutDimension('linear-v', { x: 0, y: 0 }, { x: 0, y: 5000 }, -3000, [rect], 'mm', style);
    expect(layout.segments[0]).toEqual([{ x: -60, y: 0 }, { x: -3040, y: 0 }]);
    expect(layout.segments[1]).toEqual([{ x: -60, y: 5000 }, { x: -3040, y: 5000 }]);
  });

  it('places the horizontal label between the line and the measured points', () => {
    const layout = layoutDimension('linear-h', { x: 0, y: 0 }, { x: 10000, y: 0 }, -3000, [], 'mm', style);
    expect(layout.label).toEqual({
      text: '10.000 mm', center: { x: 5000, y: -2800 }, rotation: 0,
      line: [{ x: 0, y: -3000 }, { x: 10000, y: -3000 }],
    });
  });

  it('rotates the vertical label and clears the dimension line by half its height', () => {
    const layout = layoutDimension('linear-v', { x: 0, y: 0 }, { x: 0, y: 5000 }, 3000, [], 'um', style);
    expect(layout.label!.rotation).toBe(90);
    expect(layout.label!.center).toEqual({ x: 2650, y: 2500 });
  });

  it('points arrowheads outwards regardless of the point order', () => {
    for (const [a, b] of [[0, 1000], [1000, 0]]) {
      const layout = layoutDimension('linear-h', { x: a, y: 0 }, { x: b, y: 0 }, 500, [], 'mm', style);
      // Every barb of both arrowheads stays between the two ends of the dimension line.
      for (const [, end] of layout.segments.slice(3)) {
        expect(end.x).toBeGreaterThan(0);
        expect(end.x).toBeLessThan(1000);
      }
    }
  });

  it('draws an arrow with its head at p2', () => {
    const layout = layoutDimension('arrow', { x: 0, y: 0 }, { x: 1000, y: 0 }, 0, [], 'mm', style);
    expect(layout.segments).toHaveLength(3);
    expect(layout.segments[1][0]).toEqual({ x: 1000, y: 0 });
    expect(layout.segments[1][1].x).toBeLessThan(1000);
    expect(layout.label).toBeUndefined();
  });

  it('draws a centerline as a single dashed segment', () => {
    const layout = layoutDimension('centerline', { x: 0, y: 0 }, { x: 0, y: 900 }, 0, [], 'mm', style);
    expect(layout).toEqual({ segments: [[{ x: 0, y: 0 }, { x: 0, y: 900 }]], dashed: 'center' });
  });
});
