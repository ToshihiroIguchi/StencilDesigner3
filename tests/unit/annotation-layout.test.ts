import { describe, it, expect } from 'vitest';
import { layoutAnnotation } from '../../src/core/annotation-layout';

const ann = { text: 'abcd\nef', origin: { x: 100, y: 200 }, heightUm: 1000 };

describe('layoutAnnotation', () => {
  it('stacks lines with a 1.2 pitch and estimates the width', () => {
    const { lines, bbox } = layoutAnnotation(ann);
    expect(lines).toEqual([{ text: 'abcd', x: 100, y: 200 }, { text: 'ef', x: 100, y: 1400 }]);
    expect(bbox).toEqual({ minX: 100, minY: 200, maxX: 2500, maxY: 2600 });
  });

  it('uses measured widths when given', () => {
    expect(layoutAnnotation(ann, (line) => line.length).bbox.maxX).toBe(4100);
  });
});
