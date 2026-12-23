import { describe, it, expect } from 'vitest';
import { importDxf, resolveUnitScale } from '../../src/dxf/importer';

// Minimal DXF wrapper — AC1015, no layers table needed for these tests
function wrapEntities(entities: string): string {
  return [
    '0\nSECTION\n2\nHEADER',
    '9\n$ACADVER\n1\nAC1015',
    '0\nENDSEC',
    '0\nSECTION\n2\nENTITIES',
    entities,
    '0\nENDSEC',
    '0\nEOF',
  ].join('\n');
}

// ---- helpers ----------------------------------------------------------------

/** Minimal closed LWPOLYLINE with optional per-vertex bulge values. */
function lwpoly(
  verts: Array<{ x: number; y: number; bulge?: number }>,
  layer = '0'
): string {
  const lines: string[] = [
    '0\nLWPOLYLINE',
    `8\n${layer}`,
    '70\n1',           // closed
    `90\n${verts.length}`,
  ];
  for (const v of verts) {
    lines.push(`10\n${v.x}`);
    lines.push(`20\n${v.y}`);
    if (v.bulge !== undefined && v.bulge !== 0) {
      lines.push(`42\n${v.bulge}`);
    }
  }
  return lines.join('\n');
}

/** CIRCLE entity. */
function circle(cx: number, cy: number, r: number, layer = '0'): string {
  return [
    '0\nCIRCLE',
    `8\n${layer}`,
    `10\n${cx}`,
    `20\n${cy}`,
    `40\n${r}`,
  ].join('\n');
}

/** Four LINE entities forming a closed rectangle (chained by chainSegments). */
function lineRect(
  x1: number, y1: number, x2: number, y2: number, layer = '0'
): string {
  const segs: Array<[number, number, number, number]> = [
    [x1, y1, x2, y1],
    [x2, y1, x2, y2],
    [x2, y2, x1, y2],
    [x1, y2, x1, y1],
  ];
  return segs.map(([ax, ay, bx, by]) => [
    '0\nLINE',
    `8\n${layer}`,
    `10\n${ax}`, `20\n${ay}`, `30\n0`,
    `11\n${bx}`, `21\n${by}`, `31\n0`,
  ].join('\n')).join('\n');
}

// =============================================================================

describe('importDxf — bulge (arc segments)', () => {
  it('bulge=0 rectangle: 4 vertices, right angles', async () => {
    // 10mm × 5mm rectangle, no bulge → 4 vertices expected after normalize
    const dxf = wrapEntities(lwpoly([
      { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 0, y: 5 },
    ]));
    const { polygons } = await importDxf(dxf);
    expect(polygons).toHaveLength(1);
    expect(polygons[0].outer).toHaveLength(4);
  });

  it('semicircle (bulge=1): generates more than 2 arc vertices between endpoints', async () => {
    // Two-point LWPOLYLINE: (0,0)→(10,0) with bulge=1 (180° arc) + closing segment back
    // The arc from (0,0) to (10,0) with bulge=1 is a semicircle above the chord
    const dxf = wrapEntities(lwpoly([
      { x: 0, y: 0, bulge: 1 },
      { x: 10, y: 0 },
    ]));
    const { polygons } = await importDxf(dxf);
    expect(polygons).toHaveLength(1);
    // A semicircle of r=5mm should have many interpolated vertices (≥16)
    expect(polygons[0].outer.length).toBeGreaterThan(8);
  });

  it('full circle via bulge (two-point LWPOLYLINE, bulge=1 twice): produces circular ring', async () => {
    // (0,0)→(10,0) bulge=1, then (10,0)→(0,0) bulge=1 → full circle
    const dxf = wrapEntities(lwpoly([
      { x: 0, y: 0, bulge: 1 },
      { x: 10, y: 0, bulge: 1 },
    ]));
    const { polygons } = await importDxf(dxf);
    expect(polygons).toHaveLength(1);
    expect(polygons[0].outer.length).toBeGreaterThan(16);
  });

  it('CW arc (bulge=-1): produces arc vertices in opposite direction', async () => {
    const ccwDxf = wrapEntities(lwpoly([{ x: 0, y: 0, bulge: 1 }, { x: 10, y: 0 }]));
    const cwDxf  = wrapEntities(lwpoly([{ x: 0, y: 0, bulge: -1 }, { x: 10, y: 0 }]));
    const [ccw, cw] = await Promise.all([importDxf(ccwDxf), importDxf(cwDxf)]);
    // Both should produce a valid polygon
    expect(ccw.polygons).toHaveLength(1);
    expect(cw.polygons).toHaveLength(1);
    // The arc bows in opposite Y directions — centroids differ
    const centroidY = (poly: typeof ccw.polygons[0]) =>
      poly.outer.reduce((s, v) => s + v.y, 0) / poly.outer.length;
    expect(centroidY(ccw.polygons[0])).not.toBeCloseTo(centroidY(cw.polygons[0]), 0);
  });
});

// =============================================================================

describe('importDxf — outer/hole classification', () => {
  it('two concentric circles → 1 polygon with 1 hole', async () => {
    // outer r=10mm, inner r=5mm — same layer
    const dxf = wrapEntities([circle(0, 0, 10), circle(0, 0, 5)].join('\n'));
    const { polygons } = await importDxf(dxf);
    expect(polygons).toHaveLength(1);
    expect(polygons[0].holes).toHaveLength(1);
    // Outer should have more vertices (larger circle)
    expect(polygons[0].outer.length).toBeGreaterThan(polygons[0].holes[0].length);
  });

  it('two separate circles → 2 independent polygons (no holes)', async () => {
    // Far apart — no containment
    const dxf = wrapEntities([circle(0, 0, 5), circle(100, 0, 5)].join('\n'));
    const { polygons } = await importDxf(dxf);
    expect(polygons).toHaveLength(2);
    expect(polygons[0].holes).toHaveLength(0);
    expect(polygons[1].holes).toHaveLength(0);
  });

  it('different layers: outer on layer A, inner on layer B → 2 separate polygons', async () => {
    // Cross-layer containment should NOT produce a hole
    const dxf = wrapEntities([circle(0, 0, 10, 'A'), circle(0, 0, 5, 'B')].join('\n'));
    const { polygons } = await importDxf(dxf);
    expect(polygons).toHaveLength(2);
    expect(polygons.every((p) => p.holes.length === 0)).toBe(true);
  });

  it('500 scattered circles → 500 independent polygons, no holes', async () => {
    // Performance check: 500 non-overlapping circles, 20mm spacing
    const entities: string[] = [];
    for (let i = 0; i < 500; i++) {
      const x = (i % 25) * 20;
      const y = Math.floor(i / 25) * 20;
      entities.push(circle(x, y, 1));
    }
    const dxf = wrapEntities(entities.join('\n'));
    const { polygons } = await importDxf(dxf);
    expect(polygons).toHaveLength(500);
    expect(polygons.every((p) => p.holes.length === 0)).toBe(true);
  }, 5000); // 5s timeout — verify bbox pre-filter keeps this fast

  it('donut + outer frame → frame polygon with inner donut, donut has its own hole', async () => {
    // frame r=50, donut outer r=10, inner island r=5 — all same layer
    // depth 0 (r=50): outer → polygon
    // depth 1 (r=10): hole of r=50
    // depth 2 (r=5):  even → outer island (inside the hole), no holes of its own
    const dxf = wrapEntities([
      circle(0, 0, 50),
      circle(0, 0, 10),
      circle(0, 0, 5),
    ].join('\n'));
    const { polygons } = await importDxf(dxf);
    expect(polygons).toHaveLength(2);
    const sorted = [...polygons].sort((a, b) => b.outer.length - a.outer.length);
    expect(sorted[0].holes).toHaveLength(1); // frame (r=50) with one hole (r=10)
    expect(sorted[1].holes).toHaveLength(0); // inner island (r=5) has no holes
  });
});

// =============================================================================

describe('importDxf — chainSegments (LINE entities)', () => {
  it('4 LINE segments forming a rectangle → 1 closed polygon', async () => {
    const dxf = wrapEntities(lineRect(0, 0, 10, 5));
    const { polygons } = await importDxf(dxf);
    expect(polygons).toHaveLength(1);
    expect(polygons[0].outer.length).toBeGreaterThanOrEqual(3);
  });

  it('open LINE chain (3 segments, not closed) → no polygon generated', async () => {
    const lines = [
      '0\nLINE\n8\n0\n10\n0\n20\n0\n30\n0\n11\n10\n21\n0\n31\n0',
      '0\nLINE\n8\n0\n10\n10\n20\n0\n30\n0\n11\n10\n21\n5\n31\n0',
      '0\nLINE\n8\n0\n10\n10\n20\n5\n30\n0\n11\n5\n21\n5\n31\n0',
    ].join('\n');
    const dxf = wrapEntities(lines);
    const { polygons } = await importDxf(dxf);
    expect(polygons).toHaveLength(0);
  });
});

// =============================================================================

describe('importDxf — ignoredCounts', () => {
  it('unsupported entities are counted, not thrown', async () => {
    const spline = '0\nSPLINE\n8\n0\n70\n8\n71\n3\n72\n0\n73\n0\n74\n0\n40\n0.0';
    const dxf = wrapEntities(spline);
    const { ignoredCounts } = await importDxf(dxf);
    expect(ignoredCounts['SPLINE']).toBe(1);
  });
});

// =============================================================================

describe('importDxf — BLOCKS and INSERT expansion', () => {
  it('expands block references with rotation, scale, and inherits layer "0"', async () => {
    const dxf = [
      '0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015\n0\nENDSEC',
      '0\nSECTION\n2\nBLOCKS',
      '0\nBLOCK\n2\nPAD\n70\n0\n10\n0\n20\n0\n30\n0\n3\nPAD\n1\n\n8\n0',
      '0\nLWPOLYLINE\n8\n0\n70\n1\n90\n4',
      '10\n-5\n20\n-5',
      '10\n5\n20\n-5',
      '10\n5\n20\n5',
      '10\n-5\n20\n5',
      '0\nENDBLK',
      '0\nENDSEC',
      '0\nSECTION\n2\nENTITIES',
      // Insert block "PAD" at (100, 50), on layer "APERTURE", scale 2.0
      '0\nINSERT\n8\nAPERTURE\n2\nPAD\n10\n100\n20\n50\n30\n0\n41\n2\n42\n2\n43\n1\n50\n0',
      '0\nENDSEC',
      '0\nEOF',
    ].join('\n');

    const { polygons, layers } = await importDxf(dxf);
    expect(polygons).toHaveLength(1);
    const poly = polygons[0];
    // Must inherit parent INSERT layer
    expect(poly.layer).toBe('APERTURE');
    expect(layers.some((l) => l.name === 'APERTURE')).toBe(true);

    // Bbox should be centered at (100mm, -50mm) in µm, sized 20mm x 20mm (scaled 2x from 10mm)
    const xs = poly.outer.map((v) => v.x);
    const ys = poly.outer.map((v) => v.y);
    expect(Math.min(...xs)).toBe(90000);  // 100 - 10 = 90 mm = 90,000 µm
    expect(Math.max(...xs)).toBe(110000); // 100 + 10 = 110 mm = 110,000 µm
    expect(Math.min(...ys)).toBe(-60000); // -(50 + 10) = -60 mm
    expect(Math.max(...ys)).toBe(-40000); // -(50 - 10) = -40 mm
  });
});

// =============================================================================

describe('importDxf — $INSUNITS unit scaling', () => {
  it('correctly scales inches ($INSUNITS=1) to integer µm', async () => {
    // 1 inch square at origin
    const dxf = [
      '0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015',
      '9\n$INSUNITS\n70\n1', // 1 = Inches (1 in = 25400 µm)
      '0\nENDSEC',
      '0\nSECTION\n2\nENTITIES',
      '0\nLWPOLYLINE\n8\n0\n70\n1\n90\n4',
      '10\n0\n20\n0',
      '10\n1\n20\n0',
      '10\n1\n20\n1',
      '10\n0\n20\n1',
      '0\nENDSEC',
      '0\nEOF',
    ].join('\n');

    const result = await importDxf(dxf);
    expect(result.polygons).toHaveLength(1);
    expect(result.unitName).toBe('in');
    expect(result.scale).toBe(25400);

    const poly = result.polygons[0];
    const xs = poly.outer.map((v) => v.x);
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBe(25400);
  });
});

// =============================================================================

describe('importDxf — ELLIPSE support', () => {
  it('imports full ellipse as closed polygon ring', async () => {
    // Ellipse center (10, 20), major axis end (5, 0), ratio 0.5 (semi-minor = 2.5)
    const ellipse = [
      '0\nELLIPSE',
      '8\n0',
      '10\n10\n20\n20\n30\n0',
      '11\n5\n21\n0\n31\n0',
      '40\n0.5',
      '41\n0',
      '42\n6.283185307179586',
    ].join('\n');

    const dxf = wrapEntities(ellipse);
    const { polygons } = await importDxf(dxf);
    expect(polygons).toHaveLength(1);
    expect(polygons[0].outer.length).toBeGreaterThan(16);

    const xs = polygons[0].outer.map((v) => v.x);
    expect(Math.min(...xs)).toBeCloseTo(5000, -2);
    expect(Math.max(...xs)).toBeCloseTo(15000, -2);
  });
});

// =============================================================================

describe('importDxf — duplicate ring deduplication', () => {
  it('does not turn duplicate concentric rings into cancelled holes', async () => {
    // Two identical squares on the same layer
    const dxf = wrapEntities([
      lineRect(0, 0, 10, 10),
      lineRect(0, 0, 10, 10),
    ].join('\n'));

    const { polygons } = await importDxf(dxf);
    // Dedup merges duplicate identical rings, keeping exactly 1 polygon (no hole cancellation)
    expect(polygons).toHaveLength(1);
    expect(polygons[0].holes).toHaveLength(0);
  });
});

// ---- ARC angle units, OCS extrusion, units, hidden counting -----------------

function line(x1: number, y1: number, x2: number, y2: number): string {
  return `0\nLINE\n8\n0\n10\n${x1}\n20\n${y1}\n11\n${x2}\n21\n${y2}`;
}

function arc(cx: number, cy: number, r: number, a0: number, a1: number, extZ?: number): string {
  const ext = extZ === undefined ? '' : `\n210\n0\n220\n0\n230\n${extZ}`;
  return `0\nARC\n8\n0\n10\n${cx}\n20\n${cy}\n40\n${r}\n50\n${a0}\n51\n${a1}${ext}`;
}

function withHeader(vars: string, entities: string): string {
  return [
    '0\nSECTION\n2\nHEADER', vars, '0\nENDSEC',
    '0\nSECTION\n2\nENTITIES', entities, '0\nENDSEC', '0\nEOF',
  ].join('\n');
}

function bounds(poly: { outer: Array<{ x: number; y: number }> }) {
  const xs = poly.outer.map((p) => p.x);
  const ys = poly.outer.map((p) => p.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

describe('importDxf - ARC', () => {
  it('quarter arc 0..90 deg with two LINEs closes into one pie polygon', async () => {
    const dxf = wrapEntities([arc(0, 0, 10, 0, 90), line(0, 10, 0, 0), line(0, 0, 10, 0)].join('\n'));
    const r = await importDxf(dxf);
    expect(r.polygons).toHaveLength(1);
    expect(r.openPaths ?? []).toHaveLength(0);
    const b = bounds(r.polygons[0]);
    expect(b.x0 + 0).toBeCloseTo(0); expect(b.x1).toBe(10000);
    expect(b.y0).toBe(-10000); expect(b.y1 + 0).toBeCloseTo(0);
  });

  it('wrap-around arc 270..90 deg closes with a chord', async () => {
    const dxf = wrapEntities([arc(0, 0, 10, 270, 90), line(0, 10, 0, -10)].join('\n'));
    const r = await importDxf(dxf);
    expect(r.polygons).toHaveLength(1);
    expect(r.openPaths ?? []).toHaveLength(0);
    const b = bounds(r.polygons[0]);
    expect(b.x0 + 0).toBeCloseTo(0); expect(b.x1).toBe(10000);
  });

  it('ARC with extrusion z=-1 is mirrored in x', async () => {
    const dxf = wrapEntities([arc(0, 0, 10, 0, 90, -1), line(0, 10, 0, 0), line(0, 0, -10, 0)].join('\n'));
    const r = await importDxf(dxf);
    expect(r.polygons).toHaveLength(1);
    expect(r.openPaths ?? []).toHaveLength(0);
    const b = bounds(r.polygons[0]);
    expect(b.x0).toBe(-10000); expect(b.x1 + 0).toBeCloseTo(0);
  });

  it('closed LWPOLYLINE with extrusion z=-1 is mirrored in x', async () => {
    const poly = '0\nLWPOLYLINE\n8\n0\n70\n1\n90\n3\n10\n0\n20\n0\n10\n10\n20\n0\n10\n10\n20\n10\n210\n0\n220\n0\n230\n-1';
    const r = await importDxf(wrapEntities(poly));
    expect(r.polygons).toHaveLength(1);
    const b = bounds(r.polygons[0]);
    expect(b.x0).toBe(-10000); expect(b.x1 + 0).toBeCloseTo(0);
  });
});

describe('importDxf - units', () => {
  const sq = lwpoly([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]);

  it('declared $INSUNITS is not flagged as assumed', async () => {
    const r = await importDxf(withHeader('9\n$INSUNITS\n70\n1', sq));
    expect(r.unitName).toBe('in');
    expect(r.unitAssumed).toBe(false);
  });

  it('unitless drawing with $MEASUREMENT=0 assumes inches', async () => {
    const r = await importDxf(withHeader('9\n$INSUNITS\n70\n0\n9\n$MEASUREMENT\n70\n0', sq));
    expect(r.unitName).toBe('in');
    expect(r.scale).toBe(25400);
    expect(r.unitAssumed).toBe(true);
  });

  it('missing units and measurement assume mm', async () => {
    const r = await importDxf(wrapEntities(sq));
    expect(r.unitName).toBe('mm');
    expect(r.unitAssumed).toBe(true);
  });

  it('$MEASUREMENT=1 assumes mm', async () => {
    const r = await importDxf(withHeader('9\n$MEASUREMENT\n70\n1', sq));
    expect(r.unitName).toBe('mm');
    expect(r.unitAssumed).toBe(true);
  });
});

describe('importDxf - hidden count', () => {
  it('counts each hidden entity once, including unsupported ones', async () => {
    const hiddenLine = '0\nLINE\n8\n0\n60\n1\n10\n0\n20\n0\n11\n5\n21\n0';
    const hiddenPoint = '0\nPOINT\n8\n0\n60\n1\n10\n1\n20\n1';
    const r = await importDxf(wrapEntities([hiddenLine, hiddenPoint].join('\n')));
    expect(r.hiddenCount).toBe(2);
  });
});

describe('importDxf - OCS extrusion for 3D polylines, CIRCLE, INSERT', () => {
  it('3D POLYLINE with extrusion z=-1 is not mirrored', async () => {
    const v = (x: number, y: number) => `0\nVERTEX\n8\n0\n10\n${x}\n20\n${y}\n30\n0\n70\n32`;
    const poly = ['0\nPOLYLINE\n8\n0\n66\n1\n70\n9\n210\n0\n220\n0\n230\n-1',
      v(0, 0), v(10, 0), v(10, 10), '0\nSEQEND\n8\n0'].join('\n');
    const r = await importDxf(wrapEntities(poly));
    expect(r.polygons).toHaveLength(1);
    const b = bounds(r.polygons[0]);
    expect(b.x0 + 0).toBeCloseTo(0); expect(b.x1).toBe(10000);
  });

  it('2D POLYLINE with extrusion z=-1 is mirrored', async () => {
    const v = (x: number, y: number) => `0\nVERTEX\n8\n0\n10\n${x}\n20\n${y}\n30\n0`;
    const poly = ['0\nPOLYLINE\n8\n0\n66\n1\n70\n1\n210\n0\n220\n0\n230\n-1',
      v(0, 0), v(10, 0), v(10, 10), '0\nSEQEND\n8\n0'].join('\n');
    const r = await importDxf(wrapEntities(poly));
    const b = bounds(r.polygons[0]);
    expect(b.x0).toBe(-10000); expect(b.x1 + 0).toBeCloseTo(0);
  });

  it('CIRCLE with extrusion z=-1 is mirrored in x', async () => {
    const c = '0\nCIRCLE\n8\n0\n10\n10\n20\n0\n40\n2\n210\n0\n220\n0\n230\n-1';
    const r = await importDxf(wrapEntities(c));
    expect(r.polygons).toHaveLength(1);
    const b = bounds(r.polygons[0]);
    expect((b.x0 + b.x1) / 2).toBeCloseTo(-10000, -1);
  });

  it('CIRCLE without extrusion keeps its position', async () => {
    const r = await importDxf(wrapEntities('0\nCIRCLE\n8\n0\n10\n10\n20\n0\n40\n2'));
    const b = bounds(r.polygons[0]);
    expect((b.x0 + b.x1) / 2).toBeCloseTo(10000, -1);
  });

  it('INSERT with extrusion z=-1 places the block mirrored in x', async () => {
    const blocks = '0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n8\n0\n2\nB\n70\n0\n10\n0\n20\n0\n30\n0\n'
      + '0\nLWPOLYLINE\n8\n0\n70\n1\n90\n3\n10\n0\n20\n0\n10\n4\n20\n0\n10\n4\n20\n4\n0\nENDBLK\n8\n0\n0\nENDSEC';
    const ins = '0\nINSERT\n8\n0\n2\nB\n10\n10\n20\n0\n30\n0\n210\n0\n220\n0\n230\n-1';
    const dxf = ['0\nSECTION\n2\nHEADER\n0\nENDSEC', blocks, '0\nSECTION\n2\nENTITIES', ins, '0\nENDSEC', '0\nEOF'].join('\n');
    const r = await importDxf(dxf);
    expect(r.polygons).toHaveLength(1);
    const b = bounds(r.polygons[0]);
    expect(b.x0).toBe(-14000); expect(b.x1).toBe(-10000);
  });
});

describe('importDxf - extended units', () => {
  const sq = lwpoly([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]);

  it('maps US survey feet as a declared unit', async () => {
    const r = await importDxf(withHeader('9\n$INSUNITS\n70\n21', sq));
    expect(r.unitAssumed).toBe(false);
    expect(r.scale).toBeCloseTo(304800.6096, 3);
  });

  it('maps angstrom and astronomical units as declared', () => {
    for (const code of [11, 17, 18, 19, 20]) expect(resolveUnitScale(code).assumed).toBe(false);
    expect(resolveUnitScale(11).scale).toBe(0.0001);
  });

  it('distinguishes an unsupported code from a missing one', async () => {
    const bad = await importDxf(withHeader('9\n$INSUNITS\n70\n99', sq));
    expect(bad.unitAssumed).toBe(true);
    expect(bad.unitUnsupportedCode).toBe(99);
    const none = await importDxf(withHeader('9\n$INSUNITS\n70\n0', sq));
    expect(none.unitAssumed).toBe(true);
    expect(none.unitUnsupportedCode).toBeUndefined();
  });

  it('an explicit scale option is not reported as assumed', async () => {
    const r = await importDxf(wrapEntities(sq), { scale: 1000 });
    expect(r.unitAssumed).toBe(false);
  });
});

describe('importDxf: spline-fitted POLYLINE', () => {
  it('leaves the frame control points out of the outline', async () => {
    const vertex = (flag: number) => ([x, y]: number[]) => `0\nVERTEX\n8\n0\n10\n${x}\n20\n${y}\n70\n${flag}`;
    const dxf = [
      '0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES',
      '0\nPOLYLINE\n8\n0\n66\n1\n70\n5',
      ...[[-5, -5], [15, -5], [15, 15]].map(vertex(16)),
      ...[[0, 0], [10, 0], [10, 10], [0, 10]].map(vertex(8)),
      '0\nSEQEND\n0\nENDSEC\n0\nEOF',
    ].join('\n');
    const result = await importDxf(dxf);
    expect(result.polygons).toHaveLength(1);
    expect(result.polygons[0].outer).toHaveLength(4);
  });
});
