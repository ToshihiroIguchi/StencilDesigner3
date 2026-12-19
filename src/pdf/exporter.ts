import { jsPDF } from 'jspdf';
import type { AppState, Polygon, Dimension, Layer, Ring, Annotation, ReferenceLine } from '../types';
import { UnitConverter } from '../core/format';
import { resolveDimension } from '../core/dimension-resolve';
import { ARROW_HALF_ANGLE, dimensionLineEnds, layoutDimension, type DimLabel, type DimStyle } from '../core/dimension-layout';
import { arrangeDimLabels, type LabelBox } from '../core/dimension-labels';
import { layoutAnnotation } from '../core/annotation-layout';
import {
  CENTERLINE_PATTERN, LINETYPE_PATTERN, dashPattern, fillTint, isLayerShown, paperColor, type ColorMode,
} from '../core/plot-style';
import { pageSize, type Orientation, type PaperSize } from './paper';

function containsJapanese(text: string): boolean {
  return /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f\u00b5\u03bc]/.test(text);
}

/**
 * Returns the unique characters that the embedded font cannot be expected to render:
 * anything outside Latin/symbols, kana, CJK ideographs and fullwidth forms (e.g. emoji, astral-plane chars).
 */
export function findUnsupportedPdfChars(texts: string[]): string[] {
  const seen = new Set<string>();
  for (const t of texts) {
    for (const ch of t) {
      if (ch === '\n' || ch === '\r' || ch === '\t') continue;
      const cp = ch.codePointAt(0) ?? 0;
      const ok = cp < 0x2000                       // Latin, Greek, Cyrillic, etc.
        || (cp >= 0x2000 && cp <= 0x2bff)          // punctuation, symbols, arrows, math
        || (cp >= 0x3000 && cp <= 0x30ff)          // CJK punctuation, hiragana, katakana
        || (cp >= 0x3400 && cp <= 0x4dbf)
        || (cp >= 0x4e00 && cp <= 0x9fff)
        || (cp >= 0xf900 && cp <= 0xfaff)
        || (cp >= 0xff00 && cp <= 0xffef);         // fullwidth / halfwidth forms
      if (!ok) seen.add(ch);
    }
  }
  return [...seen];
}

function uint8ArrayToBase64(uint8: Uint8Array): string {
  let binary = '';
  const len = uint8.byteLength;
  const chunk = 8192;
  for (let i = 0; i < len; i += chunk) {
    const sub = uint8.subarray(i, i + chunk);
    binary += String.fromCharCode.apply(null, sub as any);
  }
  return btoa(binary);
}

let jpFontCache: string | null = null;
let jpFontLoadingPromise: Promise<string | null> | null = null;

async function loadJpFont(): Promise<string | null> {
  if (jpFontCache) return jpFontCache;
  if (jpFontLoadingPromise) return jpFontLoadingPromise;

  const baseUrl = (typeof import.meta.env !== 'undefined' && import.meta.env.BASE_URL) || '/';
  jpFontLoadingPromise = (async () => {
    try {
      const url = `${baseUrl}fonts/NotoSansJP-Regular.ttf`;
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to load font from ${url} (status ${response.status})`);
      }
      
      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('text/html')) {
        throw new Error(`Fetched resource is text/html, not a valid font file (dev server 404 HTML fallback).`);
      }

      const buffer = await response.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (bytes.length > 0 && bytes[0] === 0x3C) { // '<' character, indicating HTML/XML
        throw new Error(`Fetched resource starts with '<', indicating it is HTML (dev server 404 fallback).`);
      }

      // Validate TrueType outline format. jsPDF's built-in TTFFont parser only supports TrueType outlines
      // (0x00010000 or 'true'), and crashes with 'Cannot use in operator on undefined' if given OpenType CFF ('OTTO').
      if (bytes.length < 4) {
        throw new Error('Font file is too small to be a valid font.');
      }
      const isTrueType = (bytes[0] === 0x00 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00)
        || (bytes[0] === 0x74 && bytes[1] === 0x72 && bytes[2] === 0x75 && bytes[3] === 0x65);
      if (!isTrueType) {
        const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
        throw new Error(`Unsupported font format (magic: '${magic}'). jsPDF requires TrueType outlines (glyf table), not CFF/OTTO.`);
      }

      const base64 = uint8ArrayToBase64(bytes);
      jpFontCache = base64;
      return base64;
    } catch (e) {
      console.warn('Failed to load Japanese font NotoSansJP-Regular.ttf, falling back to standard helvetica:', e);
      jpFontLoadingPromise = null;
      return null;
    }
  })();

  return jpFontLoadingPromise;
}

const MARGIN = 10;
/** Height reserved at the bottom of the page for the title block, legend and scale bar. */
const FOOTER_H = 36;
/** Clear space inside the drawing area for dimension decorations, which have a fixed paper size. */
const LABEL_MARGIN = 6;

function umToMm(v: number): number { return v / 1000; }

/** Dash patterns are defined in screen pixels; this converts them to mm on paper. */
const DASH_PX_TO_MM = 0.25;

interface BBox { minX: number; minY: number; maxX: number; maxY: number; }

/**
 * Bounds of everything that is drawn, in world µm, or null when nothing is shown.
 * `measureEm` gives the real width of note lines (see layoutAnnotation).
 */
export function computeBBox(
  shapes: Polygon[],
  dimensions: Dimension[],
  layers: Layer[],
  annotations?: Annotation[],
  measureEm?: (line: string) => number,
  references: ReferenceLine[] = [],
): BBox | null {
  const layerMap = new Map(layers.map(l => [l.name, l]));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let any = false;

  const expand = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    any = true;
  };

  for (const s of shapes) {
    if (!isLayerShown(layerMap, s.layer)) continue;
    for (const ring of [s.outer, ...s.holes]) {
      for (const p of ring) expand(p.x, p.y);
    }
  }
  for (const line of references) {
    if (!isLayerShown(layerMap, line.layer)) continue;
    for (const p of line.points) expand(p.x, p.y);
  }
  for (const d of dimensions) {
    if (!isLayerShown(layerMap, d.layer)) continue;
    const { p1, p2 } = resolveDimension(d, shapes);
    for (const p of [p1, p2, ...dimensionLineEnds(d.kind, p1, p2, d.offset)]) expand(p.x, p.y);
  }
  for (const a of annotations ?? []) {
    if (!a.text.trim() || !isLayerShown(layerMap, a.layer)) continue;
    const { bbox } = layoutAnnotation(a, measureEm);
    expand(bbox.minX, bbox.minY);
    expand(bbox.maxX, bbox.maxY);
  }
  return any ? { minX, minY, maxX, maxY } : null;
}

/** The area of the page that holds the drawing, in mm. */
function drawingArea(paper: PaperSize, orientation: Orientation): { x: number; y: number; w: number; h: number } {
  const page = pageSize(paper, orientation);
  return { x: MARGIN, y: MARGIN, w: page.w - 2 * MARGIN, h: page.h - MARGIN - FOOTER_H };
}

/** The largest magnification at which the bounds fit the drawing area. */
function fitScale(bbox: BBox, paper: PaperSize, orientation: Orientation): number {
  const area = drawingArea(paper, orientation);
  const w = umToMm(bbox.maxX - bbox.minX) || 1;
  const h = umToMm(bbox.maxY - bbox.minY) || 1;
  return Math.min((area.w - 2 * LABEL_MARGIN) / w, (area.h - 2 * LABEL_MARGIN) / h);
}

export function pickOrientation(bbox: BBox, paper: PaperSize = 'a4'): Orientation {
  return fitScale(bbox, paper, 'landscape') > fitScale(bbox, paper, 'portrait') ? 'landscape' : 'portrait';
}

/** The largest drawing scale of the 1-2-5 series (10:1, 5:1, 1:1, 1:2, ...) not above `fit`. */
export function pickStandardScale(fit: number): number {
  const exponent = Math.floor(Math.log10(fit));
  for (const step of [5, 2, 1]) {
    // Divide for negative exponents so that 0.2 and friends stay exact.
    const scale = exponent >= 0 ? step * 10 ** exponent : step / 10 ** -exponent;
    if (scale <= fit) return scale;
  }
  return 10 ** exponent;
}

/** Label of a standard scale: "10:1" for enlargements, "1:20" for reductions. */
export function formatScaleRatio(scale: number): string {
  return scale >= 1 ? `${Math.round(scale)}:1` : `1:${Math.round(1 / scale)}`;
}

/** Format scale bar label, respecting displayUnit. */
export function formatBarLabel(mm: number, unit: 'mm' | 'um'): string {
  if (unit === 'um') {
    return `${Math.round(mm * 1000)} µm`;
  }
  if (mm >= 1) return `${mm} mm`;
  return `${mm.toFixed(2)} mm`;
}

export interface ApertureSummary { count: number; widthUm: number; heightUm: number; }

/** Number and overall size of the shapes on shown aperture layers, or null when there are none. */
export function summarizeApertures(shapes: Polygon[], layers: Layer[]): ApertureSummary | null {
  const apertureNames = new Set(layers.filter(l => l.visible && l.isAperture).map(l => l.name));
  const apertures = shapes.filter(s => apertureNames.has(s.layer));
  const bbox = computeBBox(apertures, [], layers);
  if (!bbox) return null;
  return { count: apertures.length, widthUm: bbox.maxX - bbox.minX, heightUm: bbox.maxY - bbox.minY };
}

/** Everything the drawing routines need about the page being written. */
interface FrameInfo {
  pdf: jsPDF;
  paper: PaperSize;
  orientation: Orientation;
  pageW: number; pageH: number;
  scale: number;
  offsetX: number; offsetY: number;
  bbox: BBox;
  fontName: string;
  /** Converts a layer or UI colour to the colour printed on paper. */
  ink: (color: string) => string;
  mode: ColorMode;
}

function setupFrame(pdf: jsPDF, bbox: BBox, paper: PaperSize, fontName: string, mode: ColorMode): FrameInfo {
  const orientation = pickOrientation(bbox, paper);
  // The document starts as a portrait page; replace it when the drawing is wider.
  if (orientation === 'landscape') {
    pdf.addPage(paper, orientation);
    pdf.deletePage(1);
  }
  const area = drawingArea(paper, orientation);
  const scale = pickStandardScale(fitScale(bbox, paper, orientation));
  const offsetX = area.x + (area.w - umToMm(bbox.maxX - bbox.minX) * scale) / 2;
  const offsetY = area.y + (area.h - umToMm(bbox.maxY - bbox.minY) * scale) / 2;
  const { w: pageW, h: pageH } = pageSize(paper, orientation);
  return {
    pdf, paper, orientation, pageW, pageH, scale, offsetX, offsetY, bbox, fontName, mode,
    ink: (color) => paperColor(color, mode),
  };
}

function wx(x: number, f: FrameInfo): number { return f.offsetX + (umToMm(x) - umToMm(f.bbox.minX)) * f.scale; }
function wy(y: number, f: FrameInfo): number { return f.offsetY + (umToMm(y) - umToMm(f.bbox.minY)) * f.scale; }

function traceRing(f: FrameInfo, ring: Ring): void {
  ring.forEach((p, i) => {
    if (i === 0) f.pdf.moveTo(wx(p.x, f), wy(p.y, f));
    else f.pdf.lineTo(wx(p.x, f), wy(p.y, f));
  });
  f.pdf.close();
}

/** Underlay lines are printed gray in both colour modes, to set them apart from shapes. */
const REFERENCE_COLOR = '#999999';

function drawReferences(f: FrameInfo, references: ReferenceLine[], layerMap: Map<string, Layer>): void {
  f.pdf.setDrawColor(REFERENCE_COLOR);
  f.pdf.setLineWidth(0.08);
  for (const line of references) {
    if (!isLayerShown(layerMap, line.layer)) continue;
    line.points.forEach((p, i) => {
      if (i === 0) f.pdf.moveTo(wx(p.x, f), wy(p.y, f));
      else f.pdf.lineTo(wx(p.x, f), wy(p.y, f));
    });
    f.pdf.stroke();
  }
}

function drawShapes(f: FrameInfo, shapes: Polygon[], layers: Layer[], references: ReferenceLine[]): void {
  const layerMap = new Map(layers.map(l => [l.name, l]));
  const shown = shapes.filter(s => isLayerShown(layerMap, s.layer) && s.outer.length >= 2);

  // Tint the apertures first, so that no fill covers an outline. Holes stay white.
  for (const s of shown) {
    const layer = layerMap.get(s.layer);
    if (!layer?.isAperture) continue;
    f.pdf.setFillColor(fillTint(layer.color, f.mode));
    for (const ring of [s.outer, ...s.holes]) traceRing(f, ring);
    f.pdf.fillEvenOdd();
  }

  drawReferences(f, references, layerMap);

  f.pdf.setLineWidth(0.15);
  for (const s of shown) {
    const layer = layerMap.get(s.layer);
    f.pdf.setDrawColor(f.ink(layer?.color ?? '#000000'));
    f.pdf.setLineDashPattern(dashPattern(layer && LINETYPE_PATTERN[layer.linetype], DASH_PX_TO_MM), 0);
    for (const ring of [s.outer, ...s.holes]) {
      traceRing(f, ring);
      f.pdf.stroke();
    }
  }
  f.pdf.setLineDashPattern([], 0);
}

const DIM_FONT_MM = 3.175; // 12px @ 96 dpi = 3.175 mm, matches canvas renderer
const DIM_FONT_PT = DIM_FONT_MM * (72 / 25.4); // Convert mm to points (approx 8.5 pt)
const DIM_LABEL_PAD = 0.6;
const DIM_LABEL_H = DIM_FONT_MM * 0.9 + DIM_LABEL_PAD * 2;
/** Distance from the middle of a line of text to its baseline, as a multiple of the font size. */
const BASELINE_FROM_MIDDLE = 0.35;
/** Dimension decoration sizes in mm on paper. */
const DIM_STYLE_MM: DimStyle = {
  arrowLen: 1.0, arrowHalfAngle: ARROW_HALF_ANGLE, extGap: 0.8, extOver: 0.8, textGap: 2.2, textHeight: DIM_FONT_MM,
};

/** The paper sizes expressed in world µm at the drawing scale. */
function dimStyleForScale(scale: number): DimStyle {
  const toWorld = (mm: number) => (mm * 1000) / scale;
  return {
    arrowLen: toWorld(DIM_STYLE_MM.arrowLen),
    arrowHalfAngle: DIM_STYLE_MM.arrowHalfAngle,
    extGap: toWorld(DIM_STYLE_MM.extGap),
    extOver: toWorld(DIM_STYLE_MM.extOver),
    textGap: toWorld(DIM_STYLE_MM.textGap),
    textHeight: toWorld(DIM_STYLE_MM.textHeight),
  };
}

function drawDimLabelPdf(f: FrameInfo, label: DimLabel, color: string): void {
  const { pdf } = f;
  const x = wx(label.center.x, f);
  const y = wy(label.center.y, f);
  pdf.setFontSize(DIM_FONT_PT);
  pdf.setFont(f.fontName, 'normal');
  const textW = pdf.getTextWidth(label.text);
  const w = textW + DIM_LABEL_PAD * 2;
  const h = DIM_LABEL_H;
  const vertical = label.rotation === 90;
  const boxW = vertical ? h : w;
  const boxH = vertical ? w : h;
  pdf.setFillColor('#ffffff');
  pdf.rect(x - boxW / 2, y - boxH / 2, boxW, boxH, 'F');
  pdf.setTextColor(color);
  if (vertical) {
    // jsPDF applies `align` and `baseline` before rotating, so rotated text is positioned by hand.
    pdf.text(label.text, x + DIM_FONT_MM * BASELINE_FROM_MIDDLE, y + textW / 2, { angle: 90 });
  } else {
    pdf.text(label.text, x, y, { align: 'center', baseline: 'middle' });
  }
}

/** Whether a box in world µm lies inside the drawing area of the page. */
function isOnPage(f: FrameInfo, box: LabelBox): boolean {
  const area = drawingArea(f.paper, f.orientation);
  return wx(box.minX, f) >= area.x && wx(box.maxX, f) <= area.x + area.w
    && wy(box.minY, f) >= area.y && wy(box.maxY, f) <= area.y + area.h;
}

function drawDimensions(
  f: FrameInfo,
  dimensions: Dimension[],
  shapes: Polygon[],
  layers: Layer[],
  unit: 'mm' | 'um',
): void {
  const layerMap = new Map(layers.map(l => [l.name, l]));
  const style = dimStyleForScale(f.scale);
  const items = dimensions.filter(d => isLayerShown(layerMap, d.layer)).map(d => {
    const { p1, p2, frozen } = resolveDimension(d, shapes);
    return {
      layout: layoutDimension(d.kind, p1, p2, d.offset, shapes, unit, style),
      color: f.ink(frozen ? '#888888' : (layerMap.get(d.layer)?.color ?? '#888888')),
      frozen,
    };
  });

  const toWorld = (mm: number) => (mm * 1000) / f.scale;
  f.pdf.setFontSize(DIM_FONT_PT);
  f.pdf.setFont(f.fontName, 'normal');
  arrangeDimLabels(items.map(i => i.layout), {
    width: (text) => toWorld(f.pdf.getTextWidth(text) + DIM_LABEL_PAD * 2),
    height: toWorld(DIM_LABEL_H),
    gap: style.extOver,
    accepts: (box) => isOnPage(f, box),
  });

  for (const { layout, color, frozen } of items) {
    f.pdf.setDrawColor(color);
    f.pdf.setLineWidth(frozen ? 0.08 : 0.1);
    f.pdf.setLineDashPattern(layout.dashed ? dashPattern(CENTERLINE_PATTERN, DASH_PX_TO_MM) : [], 0);
    for (const [a, b] of layout.segments) {
      f.pdf.line(wx(a.x, f), wy(a.y, f), wx(b.x, f), wy(b.y, f));
    }
  }
  f.pdf.setLineDashPattern([], 0);
  // Labels go on top, so that no later dimension line crosses them out.
  for (const { layout, color } of items) {
    if (layout.label) drawDimLabelPdf(f, layout.label, color);
  }
}

function drawAnnotations(f: FrameInfo, annotations: Annotation[], layers: Layer[]): void {
  const layerMap = new Map(layers.map(l => [l.name, l]));
  for (const ann of annotations) {
    if (!ann.text.trim() || !isLayerShown(layerMap, ann.layer)) continue;

    const sizePt = umToMm(ann.heightUm) * f.scale * (72 / 25.4);
    f.pdf.setFontSize(sizePt);
    f.pdf.setTextColor(f.ink(layerMap.get(ann.layer)?.color ?? '#aabbdd'));
    f.pdf.setFont(f.fontName, 'normal');

    for (const line of layoutAnnotation(ann).lines) {
      f.pdf.text(line.text, wx(line.x, f), wy(line.y, f), { align: 'left', baseline: 'top' });
    }
  }
}

const BLOCK_W = 105;
const BLOCK_ROW_H = 6;
/** Column widths of the title block: label, value, label, value. */
const BLOCK_COLUMNS = [18, 32, 12, 43];

/** Shortens text with an ellipsis until it fits the width at the current font size. */
function fitText(pdf: jsPDF, text: string, maxW: number): string {
  if (pdf.getTextWidth(text) <= maxW) return text;
  const chars = [...text];
  while (chars.length > 0 && pdf.getTextWidth(`${chars.join('')}...`) > maxW) chars.pop();
  return `${chars.join('')}...`;
}

interface BlockCell { label?: string; value: string; span: number; }

function formatNow(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} `
    + `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** Draws the title block in the bottom right corner of the page. */
function drawTitleBlock(f: FrameInfo, state: AppState, docName: string, appName: string): void {
  const { pdf } = f;
  const unit = state.displayUnit;
  const summary = summarizeApertures(state.shapes, state.layers);
  // `span` counts the columns a cell covers, including its label column.
  const rows: BlockCell[][] = [
    [{ label: 'Drawing', value: docName, span: 4 }],
    [
      { label: 'Scale', value: formatScaleRatio(f.scale), span: 2 },
      { label: 'Unit', value: unit === 'um' ? 'µm' : 'mm', span: 2 },
    ],
  ];
  if (summary) {
    const size = `${UnitConverter.formatOutput(summary.widthUm, unit)} × `
      + UnitConverter.formatOutput(summary.heightUm, unit, true);
    rows.push([
      { label: 'Apertures', value: String(summary.count), span: 2 },
      { label: 'Size', value: size, span: 2 },
    ]);
  }
  rows.push([{ label: 'Date', value: formatNow(), span: 2 }, { value: appName, span: 2 }]);

  const left = f.pageW - MARGIN - BLOCK_W;
  let y = f.pageH - MARGIN - rows.length * BLOCK_ROW_H;
  pdf.setDrawColor(f.ink('#888888'));
  pdf.setLineWidth(0.2);
  pdf.setFont(f.fontName, 'normal');

  for (const row of rows) {
    let x = left;
    let column = 0;
    for (const cell of row) {
      const widths = BLOCK_COLUMNS.slice(column, column + cell.span);
      const cellW = widths.reduce((sum, w) => sum + w, 0);
      pdf.rect(x, y, cellW, BLOCK_ROW_H, 'S');
      const labelW = cell.label ? widths[0] : 0;
      if (cell.label) {
        pdf.setFontSize(7);
        pdf.setTextColor(f.ink('#666666'));
        pdf.text(cell.label, x + 1.5, y + BLOCK_ROW_H / 2, { baseline: 'middle' });
      }
      pdf.setFontSize(8);
      pdf.setTextColor(f.ink('#222222'));
      pdf.text(fitText(pdf, cell.value, cellW - labelW - 3), x + labelW + 1.5, y + BLOCK_ROW_H / 2, { baseline: 'middle' });
      x += cellW;
      column += cell.span;
    }
    y += BLOCK_ROW_H;
  }
}

export function pickScaleBarWorldMm(scale: number): number {
  const targetWorld = 30 / scale;
  const nice = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
  let best = nice[0];
  for (const n of nice) if (n <= targetWorld) best = n;
  return best;
}

const LEGEND_ROWS = 3;
const LEGEND_ROW_H = 5;

/** Draws the layer legend and the scale bar to the left of the title block. */
function drawLegendAndScaleBar(f: FrameInfo, layers: Layer[], unit: 'mm' | 'um'): void {
  const { pdf, pageW, pageH } = f;
  const right = pageW - MARGIN - BLOCK_W - 4;
  const top = pageH - FOOTER_H + 5;

  pdf.setFont(f.fontName, 'normal');
  pdf.setFontSize(8);
  pdf.setTextColor(f.ink('#333333'));
  const shown = layers.filter(l => l.visible);
  let x = MARGIN;
  let row = 0;
  for (let i = 0; i < shown.length; i++) {
    const layer = shown[i];
    const name = fitText(pdf, layer.isAperture ? `${layer.name} [A]` : layer.name, right - MARGIN - 4);
    const entryW = 4 + pdf.getTextWidth(name) + 5;
    if (row < LEGEND_ROWS - 1 && x > MARGIN && x + entryW > right) {
      x = MARGIN;
      row++;
    }
    // Keep room on the last row for the count of layers left out.
    const reserved = i < shown.length - 1 ? 15 : 0;
    if (row === LEGEND_ROWS - 1 && x + entryW + reserved > right) {
      pdf.text(`+${shown.length - i} more`, x, top + row * LEGEND_ROW_H, { baseline: 'middle' });
      break;
    }
    const y = top + row * LEGEND_ROW_H;
    pdf.setFillColor(f.ink(layer.color));
    pdf.rect(x, y - 1.5, 3, 3, 'F');
    pdf.text(name, x + 4, y, { baseline: 'middle' });
    x += entryW;
  }

  const barWorldMm = pickScaleBarWorldMm(f.scale);
  const barPaperMm = barWorldMm * f.scale;
  const barY = pageH - MARGIN - 5;
  pdf.setDrawColor('#000000');
  pdf.setLineWidth(0.3);
  pdf.line(MARGIN, barY, MARGIN + barPaperMm, barY);
  pdf.line(MARGIN, barY - 1, MARGIN, barY + 1);
  pdf.line(MARGIN + barPaperMm, barY - 1, MARGIN + barPaperMm, barY + 1);
  pdf.setFontSize(7);
  pdf.text(formatBarLabel(barWorldMm, unit), MARGIN + barPaperMm / 2, barY + 3.5, { align: 'center' });
}

export interface PdfOptions {
  colorMode?: ColorMode;
  paper?: PaperSize;
  includeReferences?: boolean;
}

export async function buildPdf(
  state: AppState, docName: string, appName = 'StencilDesigner3', options: PdfOptions = {},
): Promise<jsPDF | null> {
  const paper = options.paper ?? 'a4';
  const references = options.includeReferences ? state.references : [];
  const boundsWith = (measureEm?: (line: string) => number) => computeBBox(
    state.shapes, state.dimensions, state.layers, state.annotations, measureEm, references,
  );
  if (!boundsWith()) return null;
  const title = docName || 'Untitled';

  // 1. Detect if any text to render contains Japanese
  const layerMap = new Map(state.layers.map(l => [l.name, l]));
  const hasJp = state.displayUnit === 'um'
    || containsJapanese(title)
    || state.layers.some(l => l.visible && containsJapanese(l.name))
    || state.annotations.some(a => isLayerShown(layerMap, a.layer) && containsJapanese(a.text));

  const pdf = new jsPDF({ unit: 'mm', format: paper, orientation: 'portrait' });

  // 2. Dynamic font loading (Japanese support)
  let activeFont = 'helvetica';
  if (hasJp) {
    const fontBase64 = await loadJpFont();
    if (fontBase64) {
      try {
        pdf.addFileToVFS('NotoSansJP-Regular.ttf', fontBase64);
        pdf.addFont('NotoSansJP-Regular.ttf', 'NotoSansJP', 'normal');
        activeFont = 'NotoSansJP';
      } catch (err) {
        console.warn('Error adding custom font to jsPDF:', err);
      }
    }
  }
  pdf.setFont(activeFont, 'normal');

  // 3. Fit the page to the bounds, measuring the notes with the embedded font
  const bbox = boundsWith((line) => pdf.getStringUnitWidth(line))!;
  const f = setupFrame(pdf, bbox, paper, activeFont, options.colorMode ?? 'color');

  // 4. Drawing elements
  drawShapes(f, state.shapes, state.layers, references);
  drawDimensions(f, state.dimensions, state.shapes, state.layers, state.displayUnit);
  drawAnnotations(f, state.annotations, state.layers);
  drawTitleBlock(f, state, title, appName);
  drawLegendAndScaleBar(f, state.layers, state.displayUnit);

  return f.pdf;
}

/** Saves the PDF. Returns null when there is nothing to export, else the list of unsupported characters. */
export async function downloadPdf(
  state: AppState, docName: string, filename?: string, appName = 'StencilDesigner3', options: PdfOptions = {},
): Promise<string[] | null> {
  const pdf = await buildPdf(state, docName, appName, options);
  if (!pdf) return null;
  pdf.save(filename ?? `${docName || 'screen-plate'}.pdf`);
  const visible = new Set(state.layers.filter((l) => l.visible).map((l) => l.name));
  return findUnsupportedPdfChars([
    docName,
    ...state.layers.filter((l) => l.visible).map((l) => l.name),
    ...state.annotations.filter((a) => visible.has(a.layer)).map((a) => a.text),
  ]);
}
