import { describe, it, expect } from 'vitest';
import {
  computeBBox, pickOrientation, formatScaleRatio,
  pickScaleBarWorldMm, formatBarLabel, pickStandardScale, summarizeApertures,
  buildPdf,
} from '../../src/pdf/exporter';
import { buildArtworkPdf } from '../../src/pdf/artwork';
import type { AppState, Polygon, Layer, Dimension } from '../../src/types';
import { createDefaultState } from '../../src/types';

const mkLayer = (name: string, visible = true): Layer => ({
  name,
  color: '#4a9eff',
  linetype: 'CONTINUOUS',
  lineweight: -1,
  visible,
  locked: false,
  plot: true,
  isAperture: true,
});

const mkRectShape = (id: string, x: number, y: number, w: number, h: number, layer = '0'): Polygon => ({
  id,
  layer,
  outer: [
    { id: `${id}_v0`, x, y },
    { id: `${id}_v1`, x: x + w, y },
    { id: `${id}_v2`, x: x + w, y: y + h },
    { id: `${id}_v3`, x, y: y + h },
  ],
  holes: [],
});

const mkLinearHDim = (id: string, x1: number, x2: number, y: number, offset: number): Dimension => ({
  id,
  kind: 'linear-h',
  anchor1: { kind: 'free', point: { x: x1, y } },
  anchor2: { kind: 'free', point: { x: x2, y } },
  offset,
  layer: 'DIMENSIONS',
  frozen: false,
});

const mkLinearVDim = (id: string, y1: number, y2: number, x: number, offset: number): Dimension => ({
  id,
  kind: 'linear-v',
  anchor1: { kind: 'free', point: { x, y: y1 } },
  anchor2: { kind: 'free', point: { x, y: y2 } },
  offset,
  layer: 'DIMENSIONS',
  frozen: false,
});

describe('computeBBox', () => {
  it('returns null when no visible shapes', () => {
    expect(computeBBox([], [], [mkLayer('0')])).toBeNull();
  });

  it('includes linear-h dim line offset in bbox', () => {
    const layers = [mkLayer('0'), mkLayer('DIMENSIONS')];
    const shapes = [mkRectShape('s1', 0, 0, 10000, 5000)];
    const dims: Dimension[] = [mkLinearHDim('d1', 0, 10000, 0, 8000)]; // dim line at Y=8000 (outside shape)
    const bbox = computeBBox(shapes, dims, layers);
    expect(bbox!.maxY).toBeGreaterThanOrEqual(8000);
  });

  it('includes linear-v dim line offset in bbox', () => {
    const layers = [mkLayer('0'), mkLayer('DIMENSIONS')];
    const shapes = [mkRectShape('s1', 0, 0, 10000, 5000)];
    const dims: Dimension[] = [mkLinearVDim('d2', 0, 5000, 0, 13000)]; // dim line at X=13000 (outside shape)
    const bbox = computeBBox(shapes, dims, layers);
    expect(bbox!.maxX).toBeGreaterThanOrEqual(13000);
  });

  it('ignores hidden-layer shapes', () => {
    const layers = [mkLayer('0', false)];
    const shapes = [mkRectShape('s1', 0, 0, 1000, 1000)];
    expect(computeBBox(shapes, [], layers)).toBeNull();
  });

  it('covers outer and holes', () => {
    const layers = [mkLayer('0')];
    const shape: Polygon = {
      id: 's1',
      layer: '0',
      outer: [
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 10000, y: 0 },
        { id: 'c', x: 10000, y: 5000 },
        { id: 'd', x: 0, y: 5000 },
      ],
      holes: [
        [
          { id: 'h1', x: 1000, y: 1000 },
          { id: 'h2', x: 2000, y: 1000 },
          { id: 'h3', x: 2000, y: 2000 },
          { id: 'h4', x: 1000, y: 2000 },
        ],
      ],
    };
    const bbox = computeBBox([shape], [], layers);
    expect(bbox).not.toBeNull();
    expect(bbox!.minX).toBeLessThanOrEqual(0);
    expect(bbox!.minY).toBeLessThanOrEqual(0);
    expect(bbox!.maxX).toBeGreaterThanOrEqual(10000);
    expect(bbox!.maxY).toBeGreaterThanOrEqual(5000);
  });
});

describe('pickOrientation', () => {
  it('picks landscape for wide bbox', () => {
    const bbox = { minX: 0, minY: 0, maxX: 200_000, maxY: 50_000 };
    expect(pickOrientation(bbox)).toBe('landscape');
  });

  it('picks portrait for tall bbox', () => {
    const bbox = { minX: 0, minY: 0, maxX: 50_000, maxY: 200_000 };
    expect(pickOrientation(bbox)).toBe('portrait');
  });
});

describe('formatScaleRatio', () => {
  it.each([[1, '1:1'], [10, '10:1'], [0.2, '1:5'], [0.05, '1:20']])('%s -> %s', (scale, label) => {
    expect(formatScaleRatio(scale)).toBe(label);
  });
});

describe('pickStandardScale', () => {
  it.each([
    [12.4, 10], [9.99, 5], [5, 5], [2.3, 2], [1, 1], [0.99, 0.5], [0.37, 0.2], [0.013, 0.01], [1370, 1000],
  ])('fit %s -> %s', (fit, scale) => {
    expect(pickStandardScale(fit)).toBe(scale);
  });
});

describe('pickScaleBarWorldMm', () => {
  it('returns 20 for scale 1.0 (targetWorld=30 → 20)', () => {
    expect(pickScaleBarWorldMm(1.0)).toBe(20);
  });

  it('returns 0.05 for scale 329 (sub-mm range)', () => {
    // targetWorld = 30/329 ≈ 0.091 → max nice ≤ 0.091 → 0.05
    expect(pickScaleBarWorldMm(329)).toBe(0.05);
  });

  it('returns 1 for scale ~30', () => {
    // targetWorld = 30/30 = 1.0 → max nice ≤ 1.0 → 1
    expect(pickScaleBarWorldMm(30)).toBe(1);
  });

  it('caps at 1000 for very small scale', () => {
    // targetWorld = 30/0.001 = 30000 → max nice ≤ 30000 → 1000
    expect(pickScaleBarWorldMm(0.001)).toBe(1000);
  });
});

describe('formatBarLabel', () => {
  it('mm mode: integer ≥ 1mm', () => {
    expect(formatBarLabel(1, 'mm')).toBe('1 mm');
    expect(formatBarLabel(20, 'mm')).toBe('20 mm');
  });

  it('mm mode: 2 decimals for sub-mm', () => {
    expect(formatBarLabel(0.05, 'mm')).toBe('0.05 mm');
    expect(formatBarLabel(0.5, 'mm')).toBe('0.50 mm');
  });

  it('um mode: always µm integer', () => {
    expect(formatBarLabel(0.05, 'um')).toBe('50 µm');
    expect(formatBarLabel(1, 'um')).toBe('1000 µm');
    expect(formatBarLabel(20, 'um')).toBe('20000 µm');
  });
});

describe('buildPdf', () => {
  it('returns null for empty state', async () => {
    const state: AppState = createDefaultState();
    expect(await buildPdf(state, 'Test')).toBeNull();
  });

  it('returns jsPDF with %PDF- header for non-empty state', async () => {
    const state: AppState = {
      ...createDefaultState(),
      shapes: [mkRectShape('s1', 0, 0, 10000, 10000)],
      layers: [mkLayer('0')],
    };
    const pdf = await buildPdf(state, 'Test');
    expect(pdf).not.toBeNull();
    const bytes = pdf!.output('arraybuffer') as ArrayBuffer;
    const header = new TextDecoder().decode(new Uint8Array(bytes).slice(0, 5));
    expect(header).toBe('%PDF-');
  });

  it('produces valid PDF for multiple visible layers', async () => {
    const state: AppState = {
      ...createDefaultState(),
      shapes: [
        mkRectShape('s1', 0, 0, 10000, 10000, '0'),
        mkRectShape('s2', 15000, 0, 10000, 10000, 'OUTLINE'),
      ],
      layers: [mkLayer('0'), mkLayer('OUTLINE')],
    };
    expect(await buildPdf(state, 'MultiLayer')).not.toBeNull();
  });

  it('renders linear-h dimension without crash (offset fix)', async () => {
    const state: AppState = {
      ...createDefaultState(),
      shapes: [mkRectShape('s1', 0, 0, 10000, 10000)],
      dimensions: [mkLinearHDim('d1', 0, 10000, 0, -5000)],
      layers: [mkLayer('0'), mkLayer('DIMENSIONS')],
    };
    expect(await buildPdf(state, 'DimH')).not.toBeNull();
  });

  it('renders linear-v dimension without crash (offset fix)', async () => {
    const state: AppState = {
      ...createDefaultState(),
      shapes: [mkRectShape('s1', 0, 0, 10000, 10000)],
      dimensions: [mkLinearVDim('d2', 0, 10000, 0, 15000)],
      layers: [mkLayer('0'), mkLayer('DIMENSIONS')],
    };
    expect(await buildPdf(state, 'DimV')).not.toBeNull();
  });

  it('respects displayUnit=um for scale bar (µm mode)', async () => {
    const state: AppState = {
      ...createDefaultState(),
      shapes: [mkRectShape('s1', 0, 0, 760, 560)], // sub-mm shape
      layers: [mkLayer('0')],
      displayUnit: 'um',
    };
    // Should not throw even with very large scale factor
    expect(await buildPdf(state, 'UmMode')).not.toBeNull();
  });
});

describe('summarizeApertures', () => {
  const layers = [mkLayer('0'), { ...mkLayer('OUTLINE'), isAperture: false }, mkLayer('HIDDEN', false)];

  it('counts and measures only shapes on shown aperture layers', () => {
    const shapes = [
      mkRectShape('a', 0, 0, 1000, 500),
      mkRectShape('b', 3000, 1000, 1000, 500),
      mkRectShape('frame', -9000, -9000, 30000, 30000, 'OUTLINE'),
      mkRectShape('hidden', 50000, 0, 1000, 1000, 'HIDDEN'),
    ];
    expect(summarizeApertures(shapes, layers)).toEqual({ count: 2, widthUm: 4000, heightUm: 1500 });
  });

  it('returns null without apertures', () => {
    expect(summarizeApertures([mkRectShape('frame', 0, 0, 10, 10, 'OUTLINE')], layers)).toBeNull();
  });
});

describe('buildPdf — review drawing', () => {
  const note = { id: 'n', text: 'x'.repeat(200), origin: { x: 0, y: 0 }, heightUm: 1000, layer: '0' };

  it('widens the bounds to the measured note width', () => {
    const bbox = computeBBox([], [], [mkLayer('0')], [note], () => 150);
    expect(bbox!.maxX).toBe(150_000);
  });

  it.each(['color', 'mono'] as const)('writes a single page for a wide drawing in %s mode', async (colorMode) => {
    const state: AppState = {
      ...createDefaultState(),
      shapes: [mkRectShape('s1', 0, 0, 100_000, 10_000)],
      layers: [{ ...mkLayer('0'), color: '#ffffff' }],
      displayUnit: 'mm',
    };
    const pdf = (await buildPdf(state, 'A very long drawing name '.repeat(10), 'App', { colorMode }))!;
    expect(pdf.getNumberOfPages()).toBe(1);
    expect(pdf.internal.pageSize.getWidth()).toBeCloseTo(297, 0);
  });

  it('keeps a portrait page for a tall drawing', async () => {
    const state: AppState = {
      ...createDefaultState(),
      shapes: [mkRectShape('s1', 0, 0, 10_000, 100_000)],
      layers: Array.from({ length: 40 }, (_, i) => mkLayer(i === 0 ? '0' : `LAYER_${i}`)),
      displayUnit: 'mm',
    };
    const pdf = (await buildPdf(state, 'Tall'))!;
    expect(pdf.internal.pageSize.getWidth()).toBeCloseTo(210, 0);
    // The legend stops after its last row and reports the layers left out.
    const content = pdf.output();
    expect(content).toContain('more)');
    expect(content).not.toContain('(LAYER_39)');
  });
});

describe('buildPdf \u2014 paper and reference lines', () => {
  const state: AppState = {
    ...createDefaultState(),
    shapes: [mkRectShape('s1', 0, 0, 100_000, 10_000)],
    layers: [mkLayer('0')],
    references: [{ id: 'r', layer: '0', points: [{ x: 0, y: 0 }, { x: 0, y: 900_000 }] }],
    displayUnit: 'mm',
  };

  it('writes an A3 page', async () => {
    const pdf = (await buildPdf(state, 'A3', 'App', { paper: 'a3' }))!;
    expect(pdf.internal.pageSize.getWidth()).toBeCloseTo(420, 0);
    expect(pdf.getNumberOfPages()).toBe(1);
  });

  it('fits reference lines only when they are included', async () => {
    const without = (await buildPdf(state, 'Refs', 'App'))!;
    const withRefs = (await buildPdf(state, 'Refs', 'App', { includeReferences: true }))!;
    expect(without.output()).toContain('(2:1)');
    expect(withRefs.output()).toContain('(1:5)');
  });

  it('exports reference lines alone only when they are included', async () => {
    const only: AppState = { ...state, shapes: [] };
    expect(await buildPdf(only, 'Refs')).toBeNull();
    expect(await buildPdf(only, 'Refs', 'App', { includeReferences: true })).not.toBeNull();
  });
});

describe('buildArtworkPdf', () => {
  const state: AppState = {
    ...createDefaultState(),
    shapes: [mkRectShape('s1', 1000, 2000, 10_001, 5000), mkRectShape('frame', 0, 0, 900_000, 900_000, 'FRAME')],
    layers: [mkLayer('0'), { ...mkLayer('FRAME'), isAperture: false }],
  };
  const options = { paper: 'a4' as const, negative: false, mirror: false };
  /** X coordinates of the path starts and line ends in the page content, in mm. */
  const pathX = (content: string) => [...content.matchAll(/^([\d.]+) [\d.]+ [ml]$/gm)]
    .map((m) => (Number(m[1]) * 25.4) / 72);
  const pdfOf = (result: ReturnType<typeof buildArtworkPdf>) => {
    if (!('pdf' in result)) throw new Error(result.error);
    return result.pdf.output();
  };

  it('draws apertures at 1:1, centred, to within a micrometre', () => {
    const xs = pathX(pdfOf(buildArtworkPdf(state, options)));
    expect(xs).toHaveLength(4);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(10.001, 3);
    expect((Math.max(...xs) + Math.min(...xs)) / 2).toBeCloseTo(105, 3);
  });

  it('draws no text and asks for unscaled printing', () => {
    const content = pdfOf(buildArtworkPdf(state, options));
    expect(content).not.toContain(' Tj');
    expect(content).toContain('/PrintScaling /None');
  });

  it('mirrors left to right', () => {
    const triangle: AppState = {
      ...state,
      shapes: [{ ...state.shapes[0], outer: state.shapes[0].outer.slice(0, 3) }],
    };
    const normal = pathX(pdfOf(buildArtworkPdf(triangle, options)));
    const mirrored = pathX(pdfOf(buildArtworkPdf(triangle, { ...options, mirror: true })));
    mirrored.forEach((x, i) => expect(x).toBeCloseTo(210 - normal[i], 3));
  });

  it('fills a black background for the negative', () => {
    const content = pdfOf(buildArtworkPdf(state, { ...options, negative: true }));
    expect(content).toMatch(/0\.? g\n[\s\S]*re\nf[\s\S]*1\.? g\n/);
  });

  it('reports drawings without apertures and drawings too large for the paper', () => {
    expect(buildArtworkPdf({ ...state, shapes: [state.shapes[1]] }, options)).toEqual({ error: 'empty' });
    const large: AppState = { ...state, shapes: [mkRectShape('big', 0, 0, 350_000, 100_000)] };
    expect(buildArtworkPdf(large, options)).toEqual({ error: 'too-large', widthUm: 350_000, heightUm: 100_000 });
    expect(buildArtworkPdf(large, { ...options, paper: 'a3' })).toHaveProperty('pdf');
  });
});
