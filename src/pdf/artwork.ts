// 1:1 artwork: the apertures alone in solid black, for film output and fit checks.
import { jsPDF } from 'jspdf';
import type { AppState, Ring } from '../types';
import { computeBBox } from './exporter';
import { pageSize, type Orientation, type PaperSize } from './paper';

/** Unprintable border kept clear on every side, in mm. */
export const ARTWORK_MARGIN = 5;

export interface ArtworkOptions { paper: PaperSize; negative: boolean; mirror: boolean; }

export type ArtworkResult =
  | { pdf: jsPDF }
  | { error: 'empty' }
  | { error: 'too-large'; widthUm: number; heightUm: number };

/**
 * Draws the shapes on shown aperture layers at exactly 1:1, centred on one page.
 * Nothing else is drawn, and outlines are not stroked as that would widen the apertures.
 */
export function buildArtworkPdf(state: AppState, options: ArtworkOptions): ArtworkResult {
  const apertureNames = new Set(state.layers.filter((l) => l.visible && l.isAperture).map((l) => l.name));
  const apertures = state.shapes.filter((s) => apertureNames.has(s.layer));
  const bbox = computeBBox(apertures, [], state.layers);
  if (!bbox) return { error: 'empty' };

  const widthUm = bbox.maxX - bbox.minX;
  const heightUm = bbox.maxY - bbox.minY;
  const orientation = (['portrait', 'landscape'] as Orientation[]).find((o) => {
    const page = pageSize(options.paper, o);
    return widthUm / 1000 <= page.w - 2 * ARTWORK_MARGIN && heightUm / 1000 <= page.h - 2 * ARTWORK_MARGIN;
  });
  if (!orientation) return { error: 'too-large', widthUm, heightUm };

  const page = pageSize(options.paper, orientation);
  const pdf = new jsPDF({ unit: 'mm', format: options.paper, orientation });
  // Ask viewers to print at actual size instead of fitting the page.
  pdf.viewerPreferences({ PrintScaling: 'None' });

  const direction = options.mirror ? -1 : 1;
  const x = (um: number) => page.w / 2 + (direction * (um - (bbox.minX + bbox.maxX) / 2)) / 1000;
  const y = (um: number) => page.h / 2 + (um - (bbox.minY + bbox.maxY) / 2) / 1000;
  const trace = (ring: Ring) => {
    ring.forEach((p, i) => {
      if (i === 0) pdf.moveTo(x(p.x), y(p.y));
      else pdf.lineTo(x(p.x), y(p.y));
    });
    pdf.close();
  };

  // A single gray channel keeps black and white free of colour inks.
  if (options.negative) {
    pdf.setFillColor('#000000');
    pdf.rect(ARTWORK_MARGIN, ARTWORK_MARGIN, page.w - 2 * ARTWORK_MARGIN, page.h - 2 * ARTWORK_MARGIN, 'F');
  }
  pdf.setFillColor(options.negative ? '#ffffff' : '#000000');
  // One fill per shape, so that overlapping shapes join instead of cancelling out.
  for (const shape of apertures) {
    for (const ring of [shape.outer, ...shape.holes]) trace(ring);
    pdf.fillEvenOdd();
  }
  return { pdf };
}
