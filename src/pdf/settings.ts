import type { ColorMode } from '../core/plot-style';
import type { PaperSize } from './paper';

/** Choices made in the PDF export dialog. */
export interface PdfSettings {
  /** A scaled drawing for review, or the apertures alone at 1:1. */
  type: 'review' | 'artwork';
  paper: PaperSize;
  colorMode: ColorMode;
  includeReferences: boolean;
  /** Artwork only: white apertures on black. */
  negative: boolean;
  /** Artwork only: flip left to right. */
  mirror: boolean;
}

export const DEFAULT_PDF_SETTINGS: PdfSettings = {
  type: 'review',
  paper: 'a4',
  colorMode: 'color',
  includeReferences: false,
  negative: false,
  mirror: false,
};
