import { jsPDF } from 'jspdf';
import type { AppState, Polygon, Dimension, Layer, Ring, Annotation } from '../types';
import { resolveDimension } from '../core/dimension-resolve';
import { ARROW_HALF_ANGLE, dimensionLineEnds, layoutDimension, type DimLabel, type DimStyle } from '../core/dimension-layout';
import { layoutAnnotation } from '../core/annotation-layout';
import { CENTERLINE_PATTERN, LINETYPE_PATTERN, dashPattern, isLayerShown } from '../core/plot-style';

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

const A4_W = 210, A4_H = 297;
const MARGIN_LR = 10;
const TITLE_H = 12;
const FOOTER_H = 14;

function umToMm(v: number): number { return v / 1000; }

/** Dash patterns are defined in screen pixels; this converts them to mm on paper. */
const DASH_PX_TO_MM = 0.25;

interface BBox { minX: number; minY: number; maxX: number; maxY: number; }

export function computeBBox(
  shapes: Polygon[],
  dimensions: Dimension[],
  layers: Layer[],
  annotations?: Annotation[],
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
  for (const d of dimensions) {
    if (!isLayerShown(layerMap, d.layer)) continue;
    const { p1, p2 } = resolveDimension(d, shapes);
    for (const p of [p1, p2, ...dimensionLineEnds(d.kind, p1, p2, d.offset)]) expand(p.x, p.y);
  }
  for (const a of annotations ?? []) {
    if (!a.text.trim() || !isLayerShown(layerMap, a.layer)) continue;
    const { bbox } = layoutAnnotation(a);
    expand(bbox.minX, bbox.minY);
    expand(bbox.maxX, bbox.maxY);
  }
  if (!any) return null;

  // 8% padding on each side for labels and extension-line overshoot
  const pw = (maxX - minX) * 0.08 || 500;
  const ph = (maxY - minY) * 0.08 || 500;
  return { minX: minX - pw, minY: minY - ph, maxX: maxX + pw, maxY: maxY + ph };
}

export function pickOrientation(bbox: BBox): 'portrait' | 'landscape' {
  const w = umToMm(bbox.maxX - bbox.minX);
  const h = umToMm(bbox.maxY - bbox.minY);
  if (w <= 0 || h <= 0) return 'portrait';
  const portraitDrawW = A4_W - 2 * MARGIN_LR;
  const portraitDrawH = A4_H - TITLE_H - FOOTER_H;
  const landscapeDrawW = A4_H - 2 * MARGIN_LR;
  const landscapeDrawH = A4_W - TITLE_H - FOOTER_H;
  const sp = Math.min(portraitDrawW / w, portraitDrawH / h);
  const sl = Math.min(landscapeDrawW / w, landscapeDrawH / h);
  return sl > sp ? 'landscape' : 'portrait';
}

export function formatScaleRatio(scale: number): string {
  if (scale >= 1) {
    return `${scale.toFixed(scale >= 10 ? 0 : 1)}:1`;
  }
  const inv = 1 / scale;
  return `1:${inv >= 10 ? Math.round(inv) : inv.toFixed(1)}`;
}

/** Format scale bar label, respecting displayUnit. */
export function formatBarLabel(mm: number, unit: 'mm' | 'um'): string {
  if (unit === 'um') {
    return `${Math.round(mm * 1000)} µm`;
  }
  if (mm >= 1) return `${mm} mm`;
  return `${mm.toFixed(2)} mm`;
}

interface FrameInfo {
  pdf: jsPDF;
  orientation: 'portrait' | 'landscape';
  pageW: number; pageH: number;
  drawX: number; drawY: number; drawW: number; drawH: number;
  scale: number;
  offsetX: number; offsetY: number;
  bbox: BBox;
}

function setupFrame(bbox: BBox): FrameInfo {
  const orientation = pickOrientation(bbox);
  const pageW = orientation === 'portrait' ? A4_W : A4_H;
  const pageH = orientation === 'portrait' ? A4_H : A4_W;
  const drawX = MARGIN_LR;
  const drawY = TITLE_H;
  const drawW = pageW - 2 * MARGIN_LR;
  const drawH = pageH - TITLE_H - FOOTER_H;
  const bboxWmm = umToMm(bbox.maxX - bbox.minX) || 1;
  const bboxHmm = umToMm(bbox.maxY - bbox.minY) || 1;
  const scale = Math.min(drawW / bboxWmm, drawH / bboxHmm);
  const usedW = bboxWmm * scale;
  const usedH = bboxHmm * scale;
  const offsetX = drawX + (drawW - usedW) / 2;
  const offsetY = drawY + (drawH - usedH) / 2;
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation });
  return { pdf, orientation, pageW, pageH, drawX, drawY, drawW, drawH, scale, offsetX, offsetY, bbox };
}

function wx(x: number, f: FrameInfo): number { return f.offsetX + (umToMm(x) - umToMm(f.bbox.minX)) * f.scale; }
function wy(y: number, f: FrameInfo): number { return f.offsetY + (umToMm(y) - umToMm(f.bbox.minY)) * f.scale; }

function drawRing(pdf: jsPDF, ring: Ring, f: FrameInfo): void {
  if (ring.length < 2) return;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    pdf.line(wx(a.x, f), wy(a.y, f), wx(b.x, f), wy(b.y, f));
  }
}

function drawShapes(f: FrameInfo, shapes: Polygon[], layers: Layer[]): void {
  const layerMap = new Map(layers.map(l => [l.name, l]));
  for (const s of shapes) {
    if (!isLayerShown(layerMap, s.layer)) continue;
    const layer = layerMap.get(s.layer);
    f.pdf.setDrawColor(layer?.color ?? '#000000');
    f.pdf.setLineWidth(0.15);
    f.pdf.setLineDashPattern(dashPattern(layer && LINETYPE_PATTERN[layer.linetype], DASH_PX_TO_MM), 0);
    drawRing(f.pdf, s.outer, f);
    for (const h of s.holes) drawRing(f.pdf, h, f);
  }
  f.pdf.setLineDashPattern([], 0);
}

const DIM_FONT_MM = 3.175; // 12px @ 96 dpi = 3.175 mm, matches canvas renderer
const DIM_FONT_PT = DIM_FONT_MM * (72 / 25.4); // Convert mm to points (approx 8.5 pt)
const DIM_LABEL_PAD = 0.6;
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

function drawDimLabelPdf(f: FrameInfo, label: DimLabel, color: string, fontName: string): void {
  const { pdf } = f;
  const x = wx(label.center.x, f);
  const y = wy(label.center.y, f);
  pdf.setFontSize(DIM_FONT_PT);
  pdf.setFont(fontName, 'normal');
  const textW = pdf.getTextWidth(label.text);
  const w = textW + DIM_LABEL_PAD * 2;
  const h = DIM_FONT_MM * 0.9 + DIM_LABEL_PAD * 2;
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

function drawDimensions(
  f: FrameInfo,
  dimensions: Dimension[],
  shapes: Polygon[],
  layers: Layer[],
  unit: 'mm' | 'um',
  fontName: string,
): void {
  const layerMap = new Map(layers.map(l => [l.name, l]));
  const style = dimStyleForScale(f.scale);
  for (const d of dimensions) {
    if (!isLayerShown(layerMap, d.layer)) continue;
    const { p1, p2, frozen } = resolveDimension(d, shapes);
    const color = frozen ? '#888888' : (layerMap.get(d.layer)?.color ?? '#888888');
    const layout = layoutDimension(d.kind, p1, p2, d.offset, shapes, unit, style);

    f.pdf.setDrawColor(color);
    f.pdf.setLineWidth(frozen ? 0.08 : 0.1);
    f.pdf.setLineDashPattern(layout.dashed ? dashPattern(CENTERLINE_PATTERN, DASH_PX_TO_MM) : [], 0);
    for (const [a, b] of layout.segments) {
      f.pdf.line(wx(a.x, f), wy(a.y, f), wx(b.x, f), wy(b.y, f));
    }
    if (layout.label) drawDimLabelPdf(f, layout.label, color, fontName);
  }
  f.pdf.setLineDashPattern([], 0);
}

function drawTitleBar(f: FrameInfo, docName: string, fontName: string, appName: string): void {
  const { pdf, pageW } = f;
  pdf.setFontSize(11);
  pdf.setTextColor('#333333');
  pdf.setFont('helvetica', 'bold');
  pdf.text(appName, MARGIN_LR, 8);
  
  const appNameWidth = pdf.getTextWidth(appName);
  if (fontName !== 'helvetica') {
    pdf.setFont(fontName, 'normal');
  } else {
    pdf.setFont('helvetica', 'normal');
  }
  pdf.text(docName, MARGIN_LR + appNameWidth + 4, 8);

  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  const dateTimeStr = `${yyyy}-${mm}-${dd} ${hh}:${min}`;
  
  pdf.setFont('helvetica', 'normal');
  pdf.text(dateTimeStr, pageW - MARGIN_LR, 8, { align: 'right' });
  
  pdf.setDrawColor('#888888');
  pdf.setLineWidth(0.2);
  pdf.line(MARGIN_LR, TITLE_H - 2, pageW - MARGIN_LR, TITLE_H - 2);
}

export function pickScaleBarWorldMm(scale: number): number {
  const targetWorld = 30 / scale;
  const nice = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
  let best = nice[0];
  for (const n of nice) if (n <= targetWorld) best = n;
  return best;
}

function drawFooter(f: FrameInfo, layers: Layer[], unit: 'mm' | 'um', fontName: string): void {
  const { pdf, pageW, pageH } = f;
  const y = pageH - FOOTER_H + 4;
  pdf.setDrawColor('#888888');
  pdf.setLineWidth(0.2);
  pdf.line(MARGIN_LR, pageH - FOOTER_H + 1, pageW - MARGIN_LR, pageH - FOOTER_H + 1);

  let x = MARGIN_LR;
  pdf.setFontSize(8);
  pdf.setTextColor('#333333');
  if (fontName !== 'helvetica') {
    pdf.setFont(fontName, 'normal');
  } else {
    pdf.setFont('helvetica', 'normal');
  }
  for (const l of layers.filter(l => l.visible)) {
    pdf.setFillColor(l.color);
    pdf.rect(x, y - 2, 3, 3, 'F');
    pdf.text(l.name, x + 4, y + 0.5);
    x += 4 + pdf.getTextWidth(l.name) + 5;
    if (x > pageW * 0.65) break;
  }

  const scaleText = `Scale ${formatScaleRatio(f.scale)}`;
  pdf.setFontSize(9);
  pdf.text(scaleText, pageW - MARGIN_LR, y + 1, { align: 'right' });

  const barWorldMm = pickScaleBarWorldMm(f.scale);
  const barPaperMm = barWorldMm * f.scale;
  const barX = pageW - MARGIN_LR - barPaperMm;
  const barY = y + 6;
  pdf.setDrawColor('#000000');
  pdf.setLineWidth(0.3);
  pdf.line(barX, barY, barX + barPaperMm, barY);
  pdf.line(barX, barY - 1, barX, barY + 1);
  pdf.line(barX + barPaperMm, barY - 1, barX + barPaperMm, barY + 1);
  pdf.setFontSize(7);
  pdf.text(formatBarLabel(barWorldMm, unit), barX + barPaperMm / 2, barY + 3.5, { align: 'center' });
}

function drawAnnotations(f: FrameInfo, annotations: Annotation[], layers: Layer[], fontName: string): void {
  const layerMap = new Map(layers.map(l => [l.name, l]));
  for (const ann of annotations) {
    if (!ann.text.trim() || !isLayerShown(layerMap, ann.layer)) continue;

    const color = layerMap.get(ann.layer)?.color ?? '#aabbdd';
    const sizePt = umToMm(ann.heightUm) * f.scale * (72 / 25.4);

    f.pdf.setFontSize(sizePt);
    f.pdf.setTextColor(color);
    f.pdf.setFont(fontName, 'normal');

    for (const line of layoutAnnotation(ann).lines) {
      f.pdf.text(line.text, wx(line.x, f), wy(line.y, f), { align: 'left', baseline: 'top' });
    }
  }
}

export async function buildPdf(state: AppState, docName: string, appName = 'StencilDesigner3'): Promise<jsPDF | null> {
  const bbox = computeBBox(state.shapes, state.dimensions, state.layers, state.annotations);
  if (!bbox) return null;

  // 1. Detect if any text to render contains Japanese
  let hasJp = containsJapanese(docName);
  if (!hasJp) {
    const visibleLayers = new Set(state.layers.filter(l => l.visible).map(l => l.name));
    for (const a of state.annotations) {
      if (visibleLayers.has(a.layer) && containsJapanese(a.text)) {
        hasJp = true;
        break;
      }
    }
    if (!hasJp) {
      for (const l of state.layers) {
        if (l.visible && containsJapanese(l.name)) {
          hasJp = true;
          break;
        }
      }
    }
  }

  if (!hasJp && state.displayUnit === 'um') {
    hasJp = true;
  }

  // 2. Setup A4 page framework
  const f = setupFrame(bbox);

  // 3. Dynamic font loading (Japanese support)
  let activeFont = 'helvetica';
  if (hasJp) {
    const fontBase64 = await loadJpFont();
    if (fontBase64) {
      try {
        f.pdf.addFileToVFS('NotoSansJP-Regular.ttf', fontBase64);
        f.pdf.addFont('NotoSansJP-Regular.ttf', 'NotoSansJP', 'normal');
        activeFont = 'NotoSansJP';
      } catch (err) {
        console.warn('Error adding custom font to jsPDF:', err);
      }
    }
  }

  // Apply font base
  if (activeFont !== 'helvetica') {
    f.pdf.setFont(activeFont, 'normal');
  }

  // 4. Drawing elements
  drawTitleBar(f, docName || 'Untitled', activeFont, appName);
  drawShapes(f, state.shapes, state.layers);
  drawDimensions(f, state.dimensions, state.shapes, state.layers, state.displayUnit, activeFont);
  drawAnnotations(f, state.annotations, state.layers, activeFont);
  drawFooter(f, state.layers, state.displayUnit, activeFont);

  return f.pdf;
}

/** Saves the PDF. Returns null when there is nothing to export, else the list of unsupported characters. */
export async function downloadPdf(state: AppState, docName: string, filename?: string, appName = 'StencilDesigner3'): Promise<string[] | null> {
  const pdf = await buildPdf(state, docName, appName);
  if (!pdf) return null;
  pdf.save(filename ?? `${docName || 'stencil'}.pdf`);
  const visible = new Set(state.layers.filter((l) => l.visible).map((l) => l.name));
  return findUnsupportedPdfChars([
    docName,
    ...state.layers.filter((l) => l.visible).map((l) => l.name),
    ...state.annotations.filter((a) => visible.has(a.layer)).map((a) => a.text),
  ]);
}
