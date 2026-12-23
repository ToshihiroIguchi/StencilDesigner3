/**
 * An L-shaped opening must keep its corners, whatever entity the source CAD used to write it.
 */
import { describe, it, expect } from 'vitest';
import { importDxf, type ImportResult } from '../../src/dxf/importer';
import { convertDwgDatabase } from '../../src/dwg/importer';

type Pair = [number, number | string];
const L: Array<[number, number]> = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 12], [0, 12]];
const L_AREA_UM2 = 72_000_000; // 10 x 4 + 4 x 8 mm

function dxf(...entities: Pair[][]): string {
  const groups: Pair[] = [
    [0, 'SECTION'], [2, 'HEADER'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'ENTITIES'], ...entities.flat(), [0, 'ENDSEC'], [0, 'EOF'],
  ];
  return groups.map(([code, value]) => `${code}\n${value}`).join('\n');
}

function ringArea(ring: Array<{ x: number; y: number }>): number {
  return Math.abs(ring.reduce((sum, p, i) => {
    const q = ring[(i + 1) % ring.length];
    return sum + p.x * q.y - q.x * p.y;
  }, 0)) / 2;
}

function expectL(result: ImportResult): void {
  expect(result.polygons).toHaveLength(1);
  const corners = result.polygons[0].outer.map((p) => `${p.x},${p.y}`).sort();
  expect(corners).toEqual(L.map(([x, y]) => `${x * 1000},${y === 0 ? 0 : -y * 1000}`).sort());
}

const line = (a: [number, number], b: [number, number]): Pair[] => [
  [0, 'LINE'], [8, 'A'], [10, a[0]], [20, a[1]], [11, b[0]], [21, b[1]],
];
/** Clamped knots of a degree 1 spline with n control points. */
const linearKnots = (n: number): number[] => [0, ...Array.from({ length: n }, (_, i) => i), n - 1];
const spline = (flag: number, degree: number, knots: number[], extra: Pair[]): Pair[] => [
  [0, 'SPLINE'], [8, 'A'], [70, flag], [71, degree], ...knots.map((k): Pair => [40, k]), ...extra,
];
const points = (code: number, pts: Array<[number, number]>): Pair[] =>
  pts.flatMap(([x, y]): Pair[] => [[code, x], [code + 10, y], [code + 20, 0]]);

describe('L-shape from a DXF LWPOLYLINE', () => {
  const head = (extra: Pair[] = []): Pair[] => [
    [0, 'LWPOLYLINE'], [8, 'A'], [90, 6], [70, 1], ...extra,
  ];

  it('keeps every vertex when vertices carry identifiers (group 91)', async () => {
    const verts = L.flatMap(([x, y], i): Pair[] => [[10, x], [20, y], [40, 0], [41, 0], [42, 0], [91, i]]);
    expectL(await importDxf(dxf([...head([[43, 0]]), ...verts, [210, 0], [220, 0], [230, 1]])));
  });

  it('keeps bulges on their own vertex next to identifiers', async () => {
    // The inner corner is rounded with a 2 mm radius.
    const bulge = -Math.tan(Math.PI / 8);
    const rounded: Array<[number, number, number]> = [
      [0, 0, 0], [10, 0, 0], [10, 4, 0], [6, 4, bulge], [4, 6, 0], [4, 12, 0], [0, 12, 0],
    ];
    const verts = rounded.flatMap(([x, y, b], i): Pair[] => [[10, x], [20, y], [91, i], [42, b]]);
    const { polygons } = await importDxf(dxf([[0, 'LWPOLYLINE'], [8, 'A'], [90, 7], [70, 1], ...verts]));
    expect(polygons).toHaveLength(1);
    const expected = L_AREA_UM2 + (4 - Math.PI) * 1e6;
    expect(Math.abs(ringArea(polygons[0].outer) - expected)).toBeLessThan(20_000);
  });

  it('does not take points of an embedded object as vertices', async () => {
    const verts = L.flatMap(([x, y]): Pair[] => [[10, x], [20, y]]);
    const embedded: Pair[] = [[101, 'Embedded Object'], [10, 99], [20, 99]];
    expectL(await importDxf(dxf([...head(), ...verts, ...embedded])));
  });
});

describe('L-shape from a DXF SPLINE', () => {
  it('keeps the last corner of a closed spline that does not repeat its start', async () => {
    expectL(await importDxf(dxf(spline(9, 1, linearKnots(6), points(10, L)))));
  });

  it('adds no corner when the closed spline repeats its start', async () => {
    expectL(await importDxf(dxf(spline(9, 1, linearKnots(7), points(10, [...L, L[0]])))));
  });

  it('keeps edges straight for a degree 1 spline given by fit points', async () => {
    expectL(await importDxf(dxf(spline(9, 1, [], points(11, L)))));
    expectL(await importDxf(dxf(spline(8, 1, [], points(11, [...L, L[0]])))));
  });

  // Ends 1 um apart after rounding in the source file.
  const nearly: Array<[number, number]> = [...L, [0.001, 0.001]];

  it('merges ends that differ only by file rounding', async () => {
    expectL(await importDxf(dxf(spline(9, 1, linearKnots(7), points(10, nearly)))));
    expectL(await importDxf(dxf(spline(9, 1, [], points(11, nearly)))));
  });

  it('merges rounded ends of a smooth closed spline', async () => {
    const at = (p: [number, number]) => importDxf(dxf(spline(9, 3, [], points(11, [...L, p]))));
    const exact = await at(L[0]);
    expect(exact.polygons).toHaveLength(1);
    expect((await at([0.001, 0.001])).polygons[0].outer.map(({ x, y }) => [x, y]))
      .toEqual(exact.polygons[0].outer.map(({ x, y }) => [x, y]));
  });

  it('measures the end distance after the unit scale of the file', async () => {
    // The same drawing in inches: 0.001 in is 25 um, a real edge; 0.00004 in is 1 um.
    const inches = (last: [number, number]) => dxf(spline(9, 1, linearKnots(7), points(10, [...L, last])))
      .replace('$INSUNITS\n70\n4', '$INSUNITS\n70\n1');
    expect((await importDxf(inches([0.00004, 0.00004]))).polygons[0].outer).toHaveLength(6);
    expect((await importDxf(inches([0.001, 0.002]))).polygons[0].outer).toHaveLength(7);
  });

  it.each([[0], [-1], ['x']])('ignores unusable weights (%s)', async (w) => {
    const weights = L.map((): Pair => [41, w]);
    expectL(await importDxf(dxf(spline(9, 1, linearKnots(6), [...weights, ...points(10, L)]))));
  });

  it('applies the weights of a rational spline', async () => {
    // A quarter circle of radius 2 mm rounds the inner corner.
    const arc = spline(4, 2, [0, 0, 0, 1, 1, 1], [
      [41, 1], [41, Math.SQRT1_2], [41, 1], ...points(10, [[6, 4], [4, 4], [4, 6]]),
    ]);
    const { polygons } = await importDxf(dxf(
      line([0, 0], [10, 0]), line([10, 0], [10, 4]), line([10, 4], [6, 4]), arc,
      line([4, 6], [4, 12]), line([4, 12], [0, 12]), line([0, 12], [0, 0]),
    ));
    expect(polygons).toHaveLength(1);
    const expected = L_AREA_UM2 + (4 - Math.PI) * 1e6;
    expect(Math.abs(ringArea(polygons[0].outer) - expected)).toBeLessThan(20_000);
  });
});

describe('L-shape with an elliptical corner', () => {
  it('draws the arc on the right side when its normal points down', async () => {
    // Centre (6, 6), radius 2, from (4, 6) to (6, 4); seen from below the sweep is 180 to 270 degrees mirrored.
    const arc: Pair[] = [
      [0, 'ELLIPSE'], [8, 'A'], [10, 6], [20, 6], [30, 0], [11, 2], [21, 0], [31, 0],
      [210, 0], [220, 0], [230, -1], [40, 1], [41, Math.PI / 2], [42, Math.PI],
    ];
    const { polygons } = await importDxf(dxf(
      line([0, 0], [10, 0]), line([10, 0], [10, 4]), line([10, 4], [6, 4]), arc,
      line([4, 6], [4, 12]), line([4, 12], [0, 12]), line([0, 12], [0, 0]),
    ));
    expect(polygons).toHaveLength(1);
    const expected = L_AREA_UM2 + (4 - Math.PI) * 1e6;
    expect(Math.abs(ringArea(polygons[0].outer) - expected)).toBeLessThan(20_000);
  });
});

describe('L-shape from a DWG SPLINE', () => {
  const convert = (entity: object): ImportResult => convertDwgDatabase({
    header: { insunits: 4 },
    tables: { BLOCK_RECORD: { entries: [] }, LAYER: { entries: [] } },
    entities: [{ type: 'SPLINE', layer: 'A', controlPoints: [], knots: [], fitPoints: [], weights: [], ...entity }],
  } as unknown as Parameters<typeof convertDwgDatabase>[0]);
  const xyz = (pts: Array<[number, number]>) => pts.map(([x, y]) => ({ x, y, z: 0 }));

  it('keeps the last corner of a closed spline that does not repeat its start', () => {
    expectL(convert({ flag: 12, degree: 1, controlPoints: xyz(L), knots: linearKnots(6) }));
  });

  it('keeps edges straight for a degree 1 spline given by fit points', () => {
    expectL(convert({ flag: 13, degree: 1, fitPoints: xyz(L) }));
    expectL(convert({ flag: 9, degree: 1, fitPoints: xyz([...L, L[0]]) }));
  });

  it('merges ends that differ only by file rounding', () => {
    const nearly = xyz([...L, [0.001, 0.001]]);
    expectL(convert({ flag: 12, degree: 1, controlPoints: nearly, knots: linearKnots(7) }));
    expectL(convert({ flag: 13, degree: 1, fitPoints: nearly }));
  });

  it('ignores weights that are all zero', () => {
    expectL(convert({
      flag: 12, degree: 1, controlPoints: xyz(L), knots: linearKnots(6), weights: L.map(() => 0),
    }));
  });
});
