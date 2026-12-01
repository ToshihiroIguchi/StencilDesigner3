import { describe, it, expect } from 'vitest';
import { exportDxf } from '../../src/dxf/exporter';
import { rectToPolygon } from '../../src/core/geometry';
import { defaultLayers, DIMENSIONS_LAYER } from '../../src/types';
import type { Annotation, Layer, Dimension } from '../../src/types';

const layers = defaultLayers();
const apertureLayer = layers.find((l) => l.isAperture && l.name === '0')!;
const outlineLayer = layers.find((l) => l.name === 'OUTLINE')!;

describe('exportDxf — structure', () => {
  it('output starts with HEADER and ends with EOF', () => {
    const dxf = exportDxf([], layers);
    expect(dxf).toContain('0\nSECTION\n2\nHEADER');
    expect(dxf).toContain('0\nENDSEC');
    expect(dxf.trimEnd().endsWith('0\nEOF')).toBe(true);
  });

  it('ENTITIES section is present', () => {
    const dxf = exportDxf([], layers);
    expect(dxf).toContain('0\nSECTION\n2\nENTITIES');
  });

  it('LAYER table lists all layers', () => {
    const dxf = exportDxf([], layers);
    for (const l of layers) {
      expect(dxf).toContain(`2\n${l.name}`);
    }
  });
});

describe('exportDxf — aperture filtering', () => {
  const rect = rectToPolygon(0, 0, 2000, 1000, '0'); // aperture layer
  const outlineRect = rectToPolygon(0, 0, 2000, 1000, 'OUTLINE'); // non-aperture

  it('exports aperture polygon by default (aperturesOnly=true)', () => {
    const dxf = exportDxf([rect], layers);
    expect(dxf).toContain('0\nLWPOLYLINE');
    expect(dxf).toContain(`8\n${rect.layer}`);
  });

  it('skips non-aperture polygon when aperturesOnly=true', () => {
    const dxf = exportDxf([outlineRect], layers);
    expect(dxf).not.toContain('0\nLWPOLYLINE');
  });

  it('exports non-aperture polygon when aperturesOnly=false', () => {
    const dxf = exportDxf([outlineRect], layers, [], { aperturesOnly: false });
    expect(dxf).toContain('0\nLWPOLYLINE');
    expect(dxf).toContain(`8\nOUTLINE`);
  });
});

describe('exportDxf — coordinate conversion', () => {
  it('converts µm to mm and negates Y (2000µm x, 1000µm y → 2.000000mm, -1.000000mm)', () => {
    const rect = rectToPolygon(0, 0, 2000, 1000, '0');
    const dxf = exportDxf([rect], layers);
    expect(dxf).toContain('10\n2.000000');
    expect(dxf).toContain('20\n-1.000000');
  });

  it('rect is closed (flag 70 = 1)', () => {
    const rect = rectToPolygon(0, 0, 2000, 1000, '0');
    const dxf = exportDxf([rect], layers);
    expect(dxf).toContain('70\n1');
  });

  it('vertex count matches polygon outer ring', () => {
    const rect = rectToPolygon(0, 0, 2000, 1000, '0');
    const dxf = exportDxf([rect], layers);
    expect(dxf).toContain(`90\n${rect.outer.length}`);
  });
});

describe('exportDxf — annotations (MTEXT)', () => {
  const layersWithDim = [...defaultLayers(), { ...DIMENSIONS_LAYER }];

  function makeAnn(text: string, visible = true): Annotation {
    const layers = layersWithDim.map((l) =>
      l.name === 'DIMENSIONS' ? { ...l, visible } : l
    );
    void layers; // layers visibility is driven by the layer table passed to exportDxf
    return { id: 'a1', text, origin: { x: 5000, y: 3000 }, heightUm: 2000, layer: 'DIMENSIONS' };
  }

  it('emits MTEXT entity for an annotation', () => {
    const ann = makeAnn('Hello');
    const dxf = exportDxf([], layersWithDim, [ann]);
    expect(dxf).toContain('0\nMTEXT');
    expect(dxf).toContain('8\nDIMENSIONS');
  });

  it('converts origin: x µm→mm, y negated µm→mm', () => {
    const ann = makeAnn('test');
    const dxf = exportDxf([], layersWithDim, [ann]);
    expect(dxf).toContain('10\n5.000000');
    expect(dxf).toContain('20\n-3.000000');
  });

  it('converts heightUm to mm', () => {
    const ann = makeAnn('test');
    const dxf = exportDxf([], layersWithDim, [ann]);
    expect(dxf).toContain('40\n2.000000');
  });

  it('encodes newline as \\P', () => {
    const ann = makeAnn('line1\nline2');
    const dxf = exportDxf([], layersWithDim, [ann]);
    expect(dxf).toContain('line1\\Pline2');
  });

  it('escapes backslash, braces', () => {
    const ann = makeAnn('a\\b{c}');
    const dxf = exportDxf([], layersWithDim, [ann]);
    expect(dxf).toContain('a\\\\b\\{c\\}');
  });

  it('writes non-ASCII (Japanese) text as UTF-8', () => {
    const ann = makeAnn('\u30C6\u30B9\u30C8'); // Katakana: U+30C6 U+30B9 U+30C8
    const dxf = exportDxf([], layersWithDim, [ann]);
    expect(dxf).toContain('1\n\u30C6\u30B9\u30C8');
  });

  it('skips annotation on invisible layer', () => {
    const ann = makeAnn('hidden');
    const hiddenLayers = layersWithDim.map((l) =>
      l.name === 'DIMENSIONS' ? { ...l, visible: false } : l
    );
    const dxf = exportDxf([], hiddenLayers, [ann]);
    expect(dxf).not.toContain('0\nMTEXT');
  });

  it('skips empty/whitespace annotation', () => {
    const ann = makeAnn('   ');
    const dxf = exportDxf([], layersWithDim, [ann]);
    expect(dxf).not.toContain('0\nMTEXT');
  });

  it('omits MTEXT when includeAnnotations=false', () => {
    const ann = makeAnn('note');
    const dxf = exportDxf([], layersWithDim, [ann], { includeAnnotations: false });
    expect(dxf).not.toContain('0\nMTEXT');
  });
});

describe('exportDxf — holes', () => {
  it('hole is exported as a separate LWPOLYLINE', () => {
    const outer = rectToPolygon(0, 0, 4000, 4000, '0');
    // Manually add a hole (CW ring) — use inner rect vertices
    const innerRect = rectToPolygon(1000, 1000, 3000, 3000, '0');
    const polyWithHole = { ...outer, holes: [innerRect.outer] };

    const dxf = exportDxf([polyWithHole], layers);
    // Count LWPOLYLINE occurrences (outer + 1 hole)
    const count = (dxf.match(/0\nLWPOLYLINE/g) ?? []).length;
    expect(count).toBe(2);
  });
});

describe('exportDxf — ACI color mapping', () => {
  it('maps custom colors to closest standard ACI index', () => {
    const customLayers: Layer[] = [
      { name: 'RedLayer', color: '#ff1010', linetype: 'CONTINUOUS', lineweight: -1, visible: true, locked: false, plot: true, isAperture: true },
      { name: 'BlueLayer', color: '#0505fa', linetype: 'CONTINUOUS', lineweight: -1, visible: true, locked: false, plot: true, isAperture: true },
      { name: 'InvisibleGreen', color: '#10ef10', linetype: 'CONTINUOUS', lineweight: -1, visible: false, locked: false, plot: true, isAperture: true },
    ];
    const dxf = exportDxf([], customLayers);

    const redIdx = dxf.indexOf('2\nRedLayer');
    expect(redIdx).toBeGreaterThan(-1);
    const redAciSection = dxf.slice(redIdx, redIdx + 200);
    expect(redAciSection).toContain('62\n1');

    const blueIdx = dxf.indexOf('2\nBlueLayer');
    expect(blueIdx).toBeGreaterThan(-1);
    const blueAciSection = dxf.slice(blueIdx, blueIdx + 200);
    expect(blueAciSection).toContain('62\n5');

    const greenIdx = dxf.indexOf('2\nInvisibleGreen');
    expect(greenIdx).toBeGreaterThan(-1);
    const greenAciSection = dxf.slice(greenIdx, greenIdx + 200);
    // #10ef10 maps to ACI 96 (#1fff1f) with the full 255-colour palette; layer is
    // hidden so the sign is negated.
    expect(greenAciSection).toContain('62\n-96');
  });
});

describe('exportDxf — dimension export', () => {
  it('exports horizontal linear dimension and centerline as DXF entities', () => {
    const dim: Dimension = {
      id: 'd1',
      kind: 'linear-h',
      anchor1: { kind: 'free', point: { x: 1000, y: 1000 } },
      anchor2: { kind: 'free', point: { x: 5000, y: 1000 } },
      offset: 3000,
      layer: 'DIMENSIONS',
      frozen: false,
    };
    const cl: Dimension = {
      id: 'cl1',
      kind: 'centerline',
      anchor1: { kind: 'free', point: { x: 2000, y: 2000 } },
      anchor2: { kind: 'free', point: { x: 2000, y: 8000 } },
      offset: 0,
      layer: 'DIMENSIONS',
      frozen: false,
    };
    const dxf = exportDxf([], layers, [], [dim, cl]);
    expect(dxf).toContain('2\nDIMENSIONS');
    expect(dxf).toContain('0\nLINE');
    expect(dxf).toContain('0\nMTEXT');
    expect(dxf).toContain('4.000 mm');
  });
});

describe('exportDxf — shared dimension layout', () => {
  const dim: Dimension = {
    id: 'd1',
    kind: 'linear-v',
    anchor1: { kind: 'free', point: { x: 0, y: 0 } },
    anchor2: { kind: 'free', point: { x: 0, y: 5000 } },
    offset: 10000,
    layer: 'DIMENSIONS',
    frozen: false,
  };

  it('leaves a gap at the extension lines and rotates the vertical label', () => {
    const dxf = exportDxf([rectToPolygon(0, 0, 4000, 5000, '0')], layers, [], [dim]);
    // The first extension line starts 0.8 mm to the right of the measured edge (x = 4 mm).
    expect(dxf).toContain('8\nDIMENSIONS\n100\nAcDbLine\n10\n4.800000');
    expect(dxf).toContain('11\n0.0\n21\n1.0\n31\n0.0');
  });
});

describe('exportDxf \u2014 file structure', () => {
  const dxf = exportDxf([rectToPolygon(0, 0, 4000, 5000, '0')], layers, [
    { id: 'a', text: 'note', origin: { x: 0, y: 0 }, heightUm: 1000, layer: '0' },
  ]);
  const tokens = dxf.split('\n');
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) pairs.push([Number(tokens[i]), tokens[i + 1]]);

  it('declares AC1021 with all required sections', () => {
    expect(dxf).toContain('$ACADVER\n1\nAC1021');
    const sections = pairs.filter(([c, v], i) => c === 2 && pairs[i - 1]?.[1] === 'SECTION').map(([, v]) => v);
    expect(sections).toEqual(['HEADER', 'CLASSES', 'TABLES', 'BLOCKS', 'ENTITIES', 'OBJECTS']);
  });

  it('gives unique handles below the handle seed and resolves every reference', () => {
    const seed = parseInt(pairs[pairs.findIndex(([, v]) => v === '$HANDSEED') + 1][1], 16);
    const handles = pairs
      .filter(([c, v], i) => (c === 5 || c === 105) && pairs[i - 1]?.[1] !== '$HANDSEED')
      .map(([, v]) => v);
    expect(new Set(handles).size).toBe(handles.length);
    for (const h of handles) expect(parseInt(h, 16)).toBeLessThan(seed);
    const references = pairs.filter(([c]) => c === 330 || c === 340 || c === 350 || c === 390);
    for (const [, v] of references) if (v !== '0') expect(handles).toContain(v);
  });

  it('marks every entity with its subclass', () => {
    expect(dxf).toContain('100\nAcDbEntity\n8\n0\n100\nAcDbPolyline');
    expect(dxf).toContain('100\nAcDbEntity\n8\n0\n100\nAcDbMText');
  });
});
