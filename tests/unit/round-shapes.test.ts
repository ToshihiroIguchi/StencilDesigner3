import { describe, it, expect } from 'vitest';
import type { Layer, Polygon, Ring } from '../../src/types';
import { circleToPolygon, getCircleSegments, polygonNarrowestWidths } from '../../src/core/geometry';
import { runDrc } from '../../src/core/drc';
import { normalize } from '../../src/normalize';
import { importDxf } from '../../src/dxf/importer';
import { convertDwgDatabase } from '../../src/dwg/importer';
import { ringToArcVertices } from '../../src/dxf/arc-fit';

const layer: Layer = {
  name: '0', color: '#4a9eff', linetype: 'CONTINUOUS', lineweight: -1,
  visible: true, locked: false, plot: true, isAperture: true,
};

const UNITS = [
  { name: 'µm', code: 13, um: 1 },
  { name: 'mm', code: 4, um: 1000 },
  { name: 'in', code: 1, um: 25400 },
  { name: 'm', code: 6, um: 1_000_000 },
];
const R_UM = 5000;

/** Largest distance of the ring's vertices and edge midpoints from a circle around the origin. */
function circleError(ring: Ring, r: number): number {
  return Math.max(...ring.flatMap((p, i) => {
    const q = ring[(i + 1) % ring.length];
    return [Math.hypot(p.x, p.y), Math.hypot((p.x + q.x) / 2, (p.y + q.y) / 2)].map((d) => Math.abs(d - r));
  }));
}

function dxf(unit: number, entities: Array<string | number>, blocks: Array<string | number> = []): string {
  return [
    0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, unit, 0, 'ENDSEC',
    ...(blocks.length ? [0, 'SECTION', 2, 'BLOCKS', ...blocks, 0, 'ENDSEC'] : []),
    0, 'SECTION', 2, 'ENTITIES', ...entities, 0, 'ENDSEC', 0, 'EOF',
  ].join('\n');
}

/** The same circle drawn as each kind of curve, with radius r in drawing units. */
const CURVES: Record<string, (r: number) => Array<string | number>> = {
  CIRCLE: (r) => [0, 'CIRCLE', 8, '0', 10, 0, 20, 0, 40, r],
  ARC: (r) => [[0, 180], [180, 360]].flatMap(([a, b]) => [0, 'ARC', 8, '0', 10, 0, 20, 0, 40, r, 50, a, 51, b]),
  LWPOLYLINE: (r) => [0, 'LWPOLYLINE', 8, '0', 90, 2, 70, 1, 10, r, 20, 0, 42, 1, 10, -r, 20, 0, 42, 1],
  ELLIPSE: (r) => [0, 'ELLIPSE', 8, '0', 10, 0, 20, 0, 11, r, 21, 0, 40, 1, 41, 0, 42, 2 * Math.PI],
};

describe('curve accuracy on import does not depend on the drawing unit', () => {
  for (const unit of UNITS) {
    for (const [type, entity] of Object.entries(CURVES)) {
      it(`DXF ${type} in ${unit.name}`, async () => {
        const { polygons } = await importDxf(dxf(unit.code, entity(R_UM / unit.um)));
        expect(polygons).toHaveLength(1);
        const ring = polygons[0].outer;
        expect(circleError(ring, R_UM)).toBeLessThan(1.5);
        expect(ring.length).toBeLessThanOrEqual(getCircleSegments(R_UM) + 2);
        // Fine enough to be written as arcs again.
        expect(ringToArcVertices(ring).length).toBeLessThanOrEqual(4);
      });
    }

    it(`DWG CIRCLE in ${unit.name}`, () => {
      const { polygons } = convertDwgDatabase({
        header: { insunits: unit.code },
        tables: { BLOCK_RECORD: { entries: [] }, LAYER: { entries: [] } },
        entities: [{ type: 'CIRCLE', layer: '0', center: { x: 0, y: 0, z: 0 }, radius: R_UM / unit.um }],
      } as unknown as Parameters<typeof convertDwgDatabase>[0]);
      expect(polygons[0].outer).toHaveLength(getCircleSegments(R_UM));
      expect(circleError(polygons[0].outer, R_UM)).toBeLessThan(1.5);
    });
  }

  it.each([0.01, 1, 100])('circle in a block scaled by %d', async (k) => {
    const insert = [0, 'INSERT', 8, '0', 2, 'B', 10, 0, 20, 0, 41, k, 42, k];
    const block = [
      0, 'BLOCK', 8, '0', 2, 'B', 70, 0, 10, 0, 20, 0, 3, 'B', ...CURVES.CIRCLE(R_UM / 1000 / k), 0, 'ENDBLK', 8, '0',
    ];
    const { polygons } = await importDxf(dxf(4, insert, block));
    expect(polygons[0].outer).toHaveLength(getCircleSegments(R_UM));
    expect(circleError(polygons[0].outer, R_UM)).toBeLessThan(1.5);
  });

  it('keeps a small circle of a metre drawing round', async () => {
    const { polygons } = await importDxf(dxf(6, CURVES.CIRCLE(0.0001)));
    expect(polygons[0].outer.length).toBeGreaterThanOrEqual(28);
  });

  it('divides splines equally in every unit', async () => {
    const counts = await Promise.all(UNITS.map(async ({ code, um }) => {
      const at = (x: number, y: number) => [10, (x * 50) / um, 20, (y * 50) / um, 30, 0];
      const spline = [
        0, 'SPLINE', 8, '0', 70, 8, 71, 3, 72, 8, 73, 4, ...[0, 0, 0, 0, 1, 1, 1, 1].flatMap((k) => [40, k]),
        ...at(0, 0), ...at(0, 1), ...at(1, 1), ...at(1, 0),
      ];
      const { openPaths } = await importDxf(dxf(code, spline));
      return openPaths[0].points.length;
    }));
    expect(new Set(counts).size).toBe(1);
  });
});

/** Points of an arc, divided as finely as the drawing tools do. */
function arc(cx: number, cy: number, r: number, from: number, to: number): number[][] {
  const steps = Math.max(2, Math.ceil((Math.abs(to - from) / 360) * getCircleSegments(r)));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = ((from + ((to - from) * i) / steps) * Math.PI) / 180;
    return [cx + r * Math.cos(t), cy + r * Math.sin(t)];
  });
}
function polygon(points: number[][]): Polygon {
  return normalize({
    id: 'p', layer: '0', holes: [],
    outer: points.map(([x, y], i) => ({ id: `v${i}`, x: Math.round(x), y: Math.round(y) })),
  } as Polygon);
}
function check(shape: Polygon, minApertureUm: number, minSpacingUm = 1): string[] {
  return runDrc([shape], [layer], { minApertureUm, minSpacingUm, minAreaUm2: 0, minCornerAngleDeg: 0 })
    .map((e) => e.message);
}

describe('DRC width of round shapes', () => {
  it('accepts every circle as wide as the minimum and flags narrower ones', () => {
    for (let d = 12; d <= 600; d += 2) {
      const circle = circleToPolygon(0, 0, d / 2);
      expect(check(circle, d), `diameter ${d}`).toEqual([]);
      expect(check(circle, d + 4), `diameter ${d}`).toHaveLength(1);
    }
  });

  it('reports the diameter, with the marker inside the circle', () => {
    const { aperture } = polygonNarrowestWidths(circleToPolygon(1000, 2000, 50));
    expect(Math.abs(aperture.width - 100)).toBeLessThan(2.4);
    expect(Math.hypot(aperture.loc.x - 1000, aperture.loc.y - 2000)).toBeLessThan(10);
  });

  it('measures a round hole as emulsion of its diameter', () => {
    const holed: Polygon = {
      id: 'h', layer: '0', holes: [[...circleToPolygon(1000, 1000, 50).outer].reverse()],
      outer: polygon([[0, 0], [2000, 0], [2000, 2000], [0, 2000]]).outer,
    };
    expect(check(holed, 30, 100)).toEqual([]);
    expect(check(holed, 30, 104)).toEqual([expect.stringMatching(/^Spacing/)]);
  });

  const width = (points: number[][]) => polygonNarrowestWidths(polygon(points)).aperture.width;

  it('measures slots and ellipses across their narrow side', () => {
    expect(width([...arc(1000, 0, 50, -90, 90), ...arc(0, 0, 50, 90, 270)])).toBe(100);
    expect(width([...arc(1000, 0, 50, -90, 90), [0, 50], [0, -50]])).toBe(100);
    const ellipse = Array.from({ length: 60 }, (_, i) => [65 * Math.cos((i * Math.PI) / 30), 50 * Math.sin((i * Math.PI) / 30)]);
    expect(width(ellipse)).toBe(100);
  });

  it('still finds narrow parts of shapes with round ends', () => {
    // Slot tapered from 40 to 20.
    expect(width([...arc(1000, 0, 10, -90, 90), ...arc(0, 0, 20, 90, 270)])).toBeCloseTo(20, 0);
    // Two discs joined by a neck, and a disc with a narrow slot.
    expect(width([...arc(300, 0, 50, -168, 168), ...arc(0, 0, 50, 12, 348)])).toBeCloseTo(20, 0);
    expect(width([...arc(0, 0, 50, 12, 348), [300, -10], [300, 10]])).toBeCloseTo(20, 0);
    // Flat tip of a wedge.
    expect(width([[0, 0], [10, 0], [60, 300], [-50, 300]])).toBeCloseTo(10, 6);
  });

  it('finds necks that concave arcs blend into the outline', () => {
    for (const [lobe, blend, neck] of [[100, 60, 20], [100, 100, 20], [50, 50, 20], [40, 30, 20], [30, 20, 10], [60, 10, 20]]) {
      const y = neck / 2 + blend;
      const x = Math.sqrt((lobe + blend) ** 2 - y ** 2);
      const g = (Math.atan2(y, x) * 180) / Math.PI;
      const shape = polygon([
        ...arc(x, 0, lobe, g - 180, 180 - g), ...arc(0, y, blend, -g, g - 180),
        ...arc(-x, 0, lobe, g, 360 - g), ...arc(0, -y, blend, 180 - g, g),
      ]);
      const label = `lobe ${lobe}, blend ${blend}`;
      expect(Math.abs(polygonNarrowestWidths(shape).aperture.width - neck), label).toBeLessThan(1.5);
      expect(check(shape, neck + 10), label).toHaveLength(1);
    }
  });

  it('allows no tolerance between straight sides', () => {
    const square = (size: number, r: number) => polygon([
      ...arc(size - r, size - r, r, 0, 90), ...arc(r, size - r, r, 90, 180),
      ...arc(r, r, r, 180, 270), ...arc(size - r, r, r, 270, 360),
    ]);
    for (const [size, r] of [[28, 8], [98, 20], [98, 30], [500, 100]]) {
      expect(check(square(size, r), size), `size ${size}, R ${r}`).toEqual([]);
      expect(check(square(size, r), size + 1), `size ${size}, R ${r}`).toHaveLength(1);
    }
    const octagon = polygon([[29, 0], [70, 0], [99, 29], [99, 70], [70, 99], [29, 99], [0, 70], [0, 29]]);
    // Its diagonal sides are 98.995 apart.
    expect(check(octagon, 98)).toEqual([]);
    expect(check(octagon, 100)).toHaveLength(1);
  });
});
