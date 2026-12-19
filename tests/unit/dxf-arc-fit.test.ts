import { describe, it, expect } from 'vitest';
import { ringToArcVertices, ARC_TOLERANCE_UM } from '../../src/dxf/arc-fit';
import { exportDxf } from '../../src/dxf/exporter';
import { importDxf } from '../../src/dxf/importer';
import { circleToPolygon, rectToPolygon, polygonArea } from '../../src/core/geometry';
import { roundAllCorners } from '../../src/core/fillet';
import { defaultLayers } from '../../src/types';
import type { Polygon, Ring } from '../../src/types';

const layers = defaultLayers();
/** The ENTITIES section only (the header also contains group 42 values). */
const entities = (dxf: string): string => {
  const start = dxf.indexOf('2\nENTITIES');
  return dxf.slice(start, dxf.indexOf('ENDSEC', start));
};

function pt(x: number, y: number) { return { x, y } as unknown as Ring[number]; }

/** Expands DXF-space bulge vertices back to points (sampled per arc) for deviation checks. */
function expand(verts: Array<{ x: number; y: number; bulge: number }>): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i], b = verts[(i + 1) % verts.length];
    out.push({ x: a.x, y: a.y });
    if (a.bulge === 0) continue;
    const theta = 4 * Math.atan(a.bulge);
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    const h = Math.sign(theta) * r * Math.cos(theta / 2); // signed offset from chord midpoint to center
    // Left normal of a->b in Y-up space; a CCW (positive) arc has its center on the left.
    const nx = -(b.y - a.y) / chord, ny = (b.x - a.x) / chord;
    const cx = mx + nx * h, cy = my + ny * h;
    const a0 = Math.atan2(a.y - cy, a.x - cx);
    for (let k = 1; k < 8; k++) {
      const ang = a0 + (theta * k) / 8;
      out.push({ x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) });
    }
  }
  return out;
}

describe('ringToArcVertices', () => {
  it('turns a circle polygon into bulge vertices matching the radius', () => {
    const poly = circleToPolygon(5000, 7000, 10000);
    const verts = ringToArcVertices(poly.outer);
    expect(verts.length).toBeLessThanOrEqual(4);
    expect(verts.length).toBeGreaterThanOrEqual(2);
    for (const p of expand(verts)) {
      expect(Math.abs(Math.hypot(p.x - 5000, p.y + 7000) - 10000)).toBeLessThanOrEqual(ARC_TOLERANCE_UM);
    }
    // World outer is CCW in Y-down; after the flip it is CW in DXF, so bulges are negative.
    for (const v of verts) expect(v.bulge).toBeLessThan(0);
    for (const v of verts) expect(Math.abs(v.bulge)).toBeLessThanOrEqual(1.02);
  });

  it('handles clockwise hole rings with opposite bulge sign', () => {
    const poly = circleToPolygon(0, 0, 5000);
    const hole = [...poly.outer].reverse();
    const verts = ringToArcVertices(hole);
    expect(verts.length).toBeLessThanOrEqual(4);
    for (const v of verts) expect(v.bulge).toBeGreaterThan(0);
  });

  it('keeps an arc whole when vertex 0 lies in the middle of a fillet', () => {
    const rect = rectToPolygon(0, 0, 20000, 10000);
    const { ring } = roundAllCorners(rect.outer, 2000);
    // Find a vertex strictly inside a fillet: both neighbours are close and the turn is gentle.
    const mid = Math.floor(ring.length / 8);
    const rotated = [...ring.slice(mid), ...ring.slice(0, mid)];
    const verts = ringToArcVertices(rotated);
    expect(verts.filter((v) => v.bulge !== 0).length).toBe(4);
    expect(verts.length).toBe(8);
  });

  it('rounded rectangle becomes 4 lines and 4 arcs', () => {
    const rect = rectToPolygon(0, 0, 20000, 10000);
    const { ring } = roundAllCorners(rect.outer, 2000);
    const verts = ringToArcVertices(ring);
    const arcs = verts.filter((v) => v.bulge !== 0);
    expect(arcs.length).toBe(4);
    expect(verts.length).toBe(8);
    for (const a of arcs) expect(a.bulge).toBeCloseTo(-Math.tan(Math.PI / 8), 2);
  });

  it('leaves rectangle, triangle and star unchanged', () => {
    const rect = rectToPolygon(0, 0, 1000, 500).outer;
    const tri = [pt(0, 0), pt(1000, 0), pt(500, 800)];
    const star: Ring = [];
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 400 : 1000, a = (Math.PI * i) / 5;
      star.push(pt(Math.round(r * Math.cos(a)), Math.round(r * Math.sin(a))));
    }
    for (const ring of [rect, tri, star]) {
      const verts = ringToArcVertices(ring);
      expect(verts.length).toBe(ring.length);
      expect(verts.every((v) => v.bulge === 0)).toBe(true);
    }
  });

  it('does not read a straight chain or a coarse polygon as an arc', () => {
    const chain: Ring = [pt(0, 0)];
    for (let i = 1; i <= 20; i++) chain.push(pt(i * 1000, i % 2)); // collinear within 1 µm
    chain.push(pt(20000, 5000));
    const verts = ringToArcVertices(chain);
    expect(verts.every((v) => v.bulge === 0)).toBe(true);
    // 12-gon with 10 mm radius: sagitta far above tolerance
    const coarse: Ring = [];
    for (let i = 0; i < 12; i++) {
      const a = (2 * Math.PI * i) / 12;
      coarse.push(pt(Math.round(10000 * Math.cos(a)), Math.round(10000 * Math.sin(a))));
    }
    expect(ringToArcVertices(coarse).every((v) => v.bulge === 0)).toBe(true);
  });
});

describe('exportDxf arcs', () => {
  const circle = circleToPolygon(0, 0, 10000);
  const rounded: Polygon = {
    ...rectToPolygon(0, 0, 30000, 15000),
    outer: roundAllCorners(rectToPolygon(0, 0, 30000, 15000).outer, 3000).ring,
  };

  it('writes group 42 for arcs and omits it for plain polygons', () => {
    expect(entities(exportDxf([circle], layers))).toContain('\n42\n');
    expect(entities(exportDxf([rectToPolygon(0, 0, 1000, 1000)], layers))).not.toContain('\n42\n');
  });

  it('arcs: false reproduces straight-segment output', () => {
    const dxf = exportDxf([circle], layers, [], { arcs: false });
    expect(entities(dxf)).not.toContain('\n42\n');
    expect(dxf).toContain(`90\n${circle.outer.length}\n`);
  });

  it('is much smaller than the segment output', () => {
    expect(entities(exportDxf([circle], layers)).length)
      .toBeLessThan(entities(exportDxf([circle], layers, [], { arcs: false })).length / 10);
  });

  it('round-trips through the importer with area within tolerance', async () => {
    for (const poly of [circle, rounded]) {
      const res = await importDxf(exportDxf([poly], layers));
      expect(res.polygons.length).toBe(1);
      const a0 = polygonArea(poly), a1 = polygonArea(res.polygons[0]);
      expect(Math.abs(a1 - a0) / a0).toBeLessThan(0.002);
    }
  });

  it('round-trips a circle with a hole', async () => {
    const ring = circleToPolygon(0, 0, 4000).outer;
    const poly: Polygon = { ...circle, holes: [[...ring].reverse()] };
    const res = await importDxf(exportDxf([poly], layers));
    const a0 = polygonArea(poly);
    const total = res.polygons.reduce((s, p) => s + polygonArea(p), 0);
    expect(Math.abs(total - a0) / a0).toBeLessThan(0.002);
  });
});
