// Text note layout, shared by hit testing and the canvas, PDF and DXF outputs.
import type { Annotation } from '../types';

/** Line pitch as a multiple of the text height. */
export const LINE_RATIO = 1.2;
/** Estimated character width / text height, for when no font metrics are available. */
export const CHAR_ASPECT = 0.6;

export interface AnnotationLayout {
  /** Top-left of every line, world µm (drawing only; may be fractional). */
  lines: { text: string; x: number; y: number }[];
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
}

const estimateEm = (line: string): number => Math.max(line.length, 1) * CHAR_ASPECT;

/**
 * @param measureEm width of a line as a multiple of the text height. Outputs with
 * real font metrics pass their own; the default estimates from the character count.
 */
export function layoutAnnotation(
  ann: Pick<Annotation, 'text' | 'origin' | 'heightUm'>,
  measureEm: (line: string) => number = estimateEm,
): AnnotationLayout {
  const { x, y } = ann.origin;
  const pitch = ann.heightUm * LINE_RATIO;
  const lines = ann.text.split('\n').map((text, i) => ({ text, x, y: y + i * pitch }));
  const width = Math.max(...lines.map((l) => measureEm(l.text))) * ann.heightUm;
  return {
    lines,
    bbox: { minX: x, minY: y, maxX: x + width, maxY: y + lines.length * pitch },
  };
}
