import type { Font } from 'opentype.js';

// Solid (non-stencil) font: bridges would leave unwanted gaps on a mesh screen.
// The same file is embedded in PDF exports, so its bytes are fetched once and shared.

const FONT_FILE = 'NotoSansJP-Regular.ttf';

let bytesPending: Promise<ArrayBuffer> | null = null;
let cached: Font | null = null;
let pending: Promise<Font> | null = null;

/** Raw bytes of the bundled font, fetched once. A failed fetch is retried on the next call. */
export function loadFontBytes(): Promise<ArrayBuffer> {
  if (bytesPending) return bytesPending;
  bytesPending = fetch(`${import.meta.env.BASE_URL}fonts/${FONT_FILE}`)
    .then((r) => {
      if (!r.ok) throw new Error(`Font load failed: ${r.status}`);
      return r.arrayBuffer();
    })
    .catch((e: unknown) => {
      bytesPending = null;
      throw e;
    });
  return bytesPending;
}

export function getCachedFont(): Font | null { return cached; }

/** The bundled font parsed for glyph outlines. A failed load is retried on the next call. */
export async function loadFont(): Promise<Font> {
  if (cached) return cached;
  if (pending) return pending;
  // opentype.js is loaded on first use so it stays out of the startup bundle.
  pending = Promise.all([loadFontBytes(), import('opentype.js')])
    .then(([buf, { parse }]) => {
      cached = parse(buf);
      return cached;
    })
    .catch((e: unknown) => {
      pending = null;
      throw e;
    });
  return pending;
}
