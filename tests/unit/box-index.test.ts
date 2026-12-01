import { describe, it, expect } from 'vitest';
import { BoxIndex, type Box } from '../../src/core/box-index';

let seed = 1;
const random = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
const randomBox = (): Box => {
  const minX = random(1000), minY = random(1000);
  return { minX, minY, maxX: minX + random(random(10) === 0 ? 1000 : 40), maxY: minY + random(40) };
};

describe('BoxIndex', () => {
  it('returns nothing when empty', () => {
    expect(new BoxIndex([]).query({ minX: 0, minY: 0, maxX: 1, maxY: 1 })).toEqual([]);
  });

  it('includes touching boxes', () => {
    const index = new BoxIndex([{ minX: 0, minY: 0, maxX: 10, maxY: 10 }]);
    expect(index.query({ minX: 10, minY: 10, maxX: 20, maxY: 20 })).toEqual([0]);
  });

  it('matches a linear scan, in ascending order', () => {
    const boxes = Array.from({ length: 500 }, randomBox);
    const index = new BoxIndex(boxes);
    for (let i = 0; i < 200; i++) {
      const q = randomBox();
      const expected = boxes.flatMap((b, j) =>
        (b.minX <= q.maxX && b.maxX >= q.minX && b.minY <= q.maxY && b.maxY >= q.minY ? [j] : []));
      expect(index.query(q)).toEqual(expected);
    }
  });
});
