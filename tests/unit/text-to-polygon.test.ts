import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { parse, type Font } from 'opentype.js';
import { textToPolygons, findMissingGlyphs } from '../../src/core/text-to-polygon';
import type { Polygon, Ring } from '../../src/types';

function loadNoto(): Font {
  const b = readFileSync('public/fonts/NotoSansJP-Regular.ttf');
  return parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

function ringArea(r: Ring): number {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const j = (i + 1) % r.length;
    a += r[i].x * r[j].y - r[j].x * r[i].y;
  }
  return a / 2;
}

function expectValid(polys: Polygon[]): void {
  for (const p of polys) {
    expect(ringArea(p.outer)).toBeGreaterThan(0); // CCW
    for (const h of p.holes) expect(ringArea(h)).toBeLessThan(0); // CW
    for (const r of [p.outer, ...p.holes]) {
      expect(r.length).toBeGreaterThanOrEqual(3);
      for (const pt of r) {
        expect(Number.isInteger(pt.x)).toBe(true);
        expect(Number.isInteger(pt.y)).toBe(true);
      }
    }
  }
}

describe('textToPolygons with Noto Sans JP', () => {
  const font = loadNoto();

  it('gives each hole only to its innermost outer in nested glyphs', () => {
    for (const ch of ['回', '◎']) {
      const polys = textToPolygons(ch, font, 5000, 0, 0, 0, '0');
      expectValid(polys);
      // Two nested rings: each piece is an outline with exactly one hole.
      expect(polys).toHaveLength(2);
      for (const p of polys) {
        expect(p.holes).toHaveLength(1);
        const net = ringArea(p.outer) + p.holes.reduce((s, h) => s + ringArea(h), 0);
        expect(net).toBeGreaterThan(0);
      }
    }
  });

  it('keeps a character outside the BMP whole', () => {
    // U+20BB7 is not in the subset font: one missing character, not two surrogate halves.
    expect(findMissingGlyphs('A\u{20BB7}', font)).toEqual(['\u{20BB7}']);
    // Layout advances once per code point: the pair adds a single (.notdef) advance.
    const one = textToPolygons('A\u{20BB7}', font, 5000, 0, 0, 0, '0');
    const two = textToPolygons('A\uD842', font, 5000, 0, 0, 0, '0');
    expect(one.length).toBe(two.length);
  });

  it('converts a Latin string with counters', () => {
    const polys = textToPolygons('AB', font, 5000, 0, 0, 0, '0');
    expect(polys.length).toBeGreaterThanOrEqual(2);
    expect(polys.some((p) => p.holes.length > 0)).toBe(true);
    expectValid(polys);
  });

  it('converts Japanese text with overlapping contours into valid polygons', () => {
    const polys = textToPolygons('製版', font, 5000, 0, 0, 100, '0');
    expect(polys.length).toBeGreaterThan(0);
    expectValid(polys);
  });

  it('reports characters the font has no glyph for', () => {
    expect(findMissingGlyphs('AB製版', font)).toEqual([]);
    expect(findMissingGlyphs('A\u{1F600}ก\u{1F600}', font)).toEqual(['\u{1F600}', 'ก']);
    expect(findMissingGlyphs('A\nB', font)).toEqual([]);
  });
});
