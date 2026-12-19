import type { Font, Glyph } from 'opentype.js';
import type { Polygon, Ring } from '../types';
import { unionRings } from './boolean';
import { vertex } from './vertex';

const CUBIC_SEGMENTS = 16;
const QUAD_SEGMENTS = 8;

/**
 * Returns the distinct characters of `text` that the font cannot draw
 * (glyph index 0 = .notdef). Control characters are ignored.
 */
export function findMissingGlyphs(text: string, font: Font): string[] {
  const missing = new Set<string>();
  // opentype.js types omit Font.glyphs; glyph 0 (.notdef) is what unmapped characters resolve to.
  const notdef = (font as unknown as { glyphs: { get(i: number): Glyph } }).glyphs.get(0);
  for (const ch of text) {
    if (/[\u0000-\u001F\u007F]/.test(ch)) continue;
    if (font.charToGlyph(ch) === notdef) missing.add(ch);
  }
  return [...missing];
}

/**
 * Compute the total advance width of a text string in µm, matching textToPolygons layout.
 * Useful for positioning a cursor at the end of the text.
 */
export function computeTextAdvance(
  text: string,
  font: Font,
  capHeightUm: number,
  letterSpacingUm: number,
): number {
  if (text.length === 0) return 0;
  const capHeightFU: number =
    (font.tables.os2?.sCapHeight ?? 0) > 0
      ? font.tables.os2!.sCapHeight
      : Math.round(font.unitsPerEm * 0.7);
  const scale = capHeightUm / capHeightFU;
  let advance = 0;
  // Code points, not UTF-16 units, so characters outside the BMP stay whole.
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i++) {
    const glyph: Glyph = font.charToGlyph(chars[i]);
    const nextGlyph: Glyph | null = i + 1 < chars.length ? font.charToGlyph(chars[i + 1]) : null;
    const kern = nextGlyph ? font.getKerningValue(glyph, nextGlyph) : 0;
    advance += Math.round((glyph.advanceWidth + kern) * scale) + letterSpacingUm;
  }
  return advance;
}

/**
 * Convert a text string to Polygon[] using the given opentype.js Font.
 * Each glyph may produce one or more Polygons (e.g. 'i' → dot + body).
 * Placement origin is the baseline start in world µm coordinates.
 *
 * @param capHeightUm  Desired cap-height in µm (height of capital letters like 'I')
 */
export function textToPolygons(
  text: string,
  font: Font,
  capHeightUm: number,
  originX: number,
  originY: number,
  letterSpacingUm: number,
  layer: string,
): Polygon[] {
  // Scale so cap-height matches capHeightUm.
  // sCapHeight is in font units; fall back to 70% of unitsPerEm if missing.
  const capHeightFU: number =
    (font.tables.os2?.sCapHeight ?? 0) > 0
      ? font.tables.os2!.sCapHeight
      : Math.round(font.unitsPerEm * 0.7);
  const scale = capHeightUm / capHeightFU;

  const result: Polygon[] = [];
  let cursorX = originX;

  // Code points, not UTF-16 units, so characters outside the BMP stay whole.
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i++) {
    const glyph: Glyph = font.charToGlyph(chars[i]);

    const rings = glyphToRings(glyph, scale, cursorX, originY, font.unitsPerEm);
    // Non-zero winding: font contours may overlap (common in CJK glyphs).
    const polys = unionRings(rings, layer);
    result.push(...polys);

    const nextGlyph: Glyph | null = i + 1 < chars.length ? font.charToGlyph(chars[i + 1]) : null;
    const kern = nextGlyph ? font.getKerningValue(glyph, nextGlyph) : 0;
    cursorX += Math.round((glyph.advanceWidth + kern) * scale) + letterSpacingUm;
  }

  return result;
}

// ── Glyph → Ring[] ───────────────────────────────────────────────────────────

function glyphToRings(
  glyph: Glyph,
  scale: number,
  originX: number,
  originY: number,
  unitsPerEm: number,
): Ring[] {
  // getPath(x, y, fontSize=unitsPerEm) returns coords in font units with Y already flipped
  // (opentype.js convention: Y+ down, matching screen coords).
  // Using unitsPerEm as fontSize gives 1:1 font-unit coordinates, so our scale applies directly.
  const path = glyph.getPath(0, 0, unitsPerEm);
  const rings: Ring[] = [];
  let cur: Ring = [];
  let px = 0;
  let py = 0;

  // No additional Y-flip needed: opentype already converted to Y+ down.
  const toWorld = (fx: number, fy: number) =>
    vertex(originX + fx * scale, originY + fy * scale);

  for (const cmd of path.commands) {
    switch (cmd.type) {
      case 'M':
        if (cur.length >= 3) rings.push(cur);
        cur = [];
        cur.push(toWorld(cmd.x, cmd.y));
        px = cmd.x; py = cmd.y;
        break;

      case 'L':
        cur.push(toWorld(cmd.x, cmd.y));
        px = cmd.x; py = cmd.y;
        break;

      case 'C': {
        // Cubic Bézier: P0=current, P1=(x1,y1), P2=(x2,y2), P3=(x,y)
        const x1 = cmd.x1 ?? cmd.x, y1 = cmd.y1 ?? cmd.y;
        const x2 = cmd.x2 ?? cmd.x, y2 = cmd.y2 ?? cmd.y;
        for (let s = 1; s <= CUBIC_SEGMENTS; s++) {
          const t = s / CUBIC_SEGMENTS;
          const mt = 1 - t;
          const fx = mt*mt*mt*px + 3*mt*mt*t*x1 + 3*mt*t*t*x2 + t*t*t*cmd.x;
          const fy = mt*mt*mt*py + 3*mt*mt*t*y1 + 3*mt*t*t*y2 + t*t*t*cmd.y;
          cur.push(toWorld(fx, fy));
        }
        px = cmd.x; py = cmd.y;
        break;
      }

      case 'Q': {
        // Quadratic Bézier: P0=current, P1=(x1,y1), P2=(x,y)
        const x1 = cmd.x1 ?? cmd.x, y1 = cmd.y1 ?? cmd.y;
        for (let s = 1; s <= QUAD_SEGMENTS; s++) {
          const t = s / QUAD_SEGMENTS;
          const mt = 1 - t;
          const fx = mt*mt*px + 2*mt*t*x1 + t*t*cmd.x;
          const fy = mt*mt*py + 2*mt*t*y1 + t*t*cmd.y;
          cur.push(toWorld(fx, fy));
        }
        px = cmd.x; py = cmd.y;
        break;
      }

      case 'Z':
        if (cur.length >= 3) rings.push(cur);
        cur = [];
        break;
    }
  }
  if (cur.length >= 3) rings.push(cur);
  return rings;
}
