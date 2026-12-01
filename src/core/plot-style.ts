// Layer styling rules shared by the canvas and PDF outputs.
import type { Layer, LineType } from '../types';

const NEAR_WHITE_CHANNEL = 0xd0;
const COLOR_ON_LIGHT = '#202030';
/** Minimum contrast of a line or label against white paper (WCAG non-text contrast). */
const MIN_PAPER_CONTRAST = 3;
const DARKEN_STEP = 0.95;
/** Share of white in the fill of an aperture on paper. */
const FILL_WHITE_SHARE = 0.85;
const MONO_FILL = '#d9d9d9';

export type ColorMode = 'color' | 'mono';

function parseHex(color: string): number[] | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  return m ? m.slice(1).map((c) => parseInt(c, 16)) : null;
}

function toHex(rgb: number[]): string {
  return `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Colour as shown on the current theme. Like CAD colour 7, near-white turns dark
 * on a light background.
 */
export function displayColor(color: string, isDark: boolean): string {
  if (isDark) return color;
  const rgb = parseHex(color);
  return rgb && rgb.every((c) => c >= NEAR_WHITE_CHANNEL) ? COLOR_ON_LIGHT : color;
}

/** WCAG contrast ratio of an sRGB colour against white. */
export function contrastOnWhite(color: string): number {
  const rgb = parseHex(color);
  if (!rgb) return 1;
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

/** Colour as printed on white paper: pale colours are darkened, keeping their hue. */
export function paperColor(color: string, mode: ColorMode = 'color'): string {
  if (mode === 'mono') return '#000000';
  let result = displayColor(color, false);
  let rgb = parseHex(result);
  while (rgb && contrastOnWhite(result) < MIN_PAPER_CONTRAST) {
    rgb = rgb.map((c) => Math.floor(c * DARKEN_STEP));
    result = toHex(rgb);
  }
  return result;
}

/** Pale fill of an aperture on paper, readable under black or coloured lines. */
export function fillTint(color: string, mode: ColorMode = 'color'): string {
  const rgb = mode === 'color' ? parseHex(paperColor(color)) : null;
  if (!rgb) return MONO_FILL;
  return toHex(rgb.map((c) => Math.round(c + (255 - c) * FILL_WHITE_SHARE)));
}

/** A layer missing from the table counts as shown, so its objects are never silently dropped. */
export function isLayerShown(layerMap: Map<string, Layer>, name: string): boolean {
  return layerMap.get(name)?.visible !== false;
}

/** Dash patterns in screen pixels. Outputs in other units scale them. */
export const LINETYPE_PATTERN: Record<LineType, readonly number[]> = {
  CONTINUOUS: [],
  DASHED: [8, 4],
  HIDDEN: [4, 4],
  CENTER: [12, 4, 4, 4],
  PHANTOM: [12, 4, 4, 4, 4, 4],
  DASHDOT: [10, 4, 2, 4],
};

/** Dash pattern of a centerline dimension, in screen pixels. */
export const CENTERLINE_PATTERN: readonly number[] = [12, 3, 2, 3];

export function dashPattern(pattern: readonly number[] | undefined, scale = 1): number[] {
  return (pattern ?? []).map((v) => v * scale);
}
