/**
 * Shapes with sides of only a few µm, such as the L-shaped cells of a gravure plate, must
 * survive import, checking, editing and export unchanged.
 */
import { describe, it, expect } from 'vitest';
import { importDxf } from '../../src/dxf/importer';
import { exportDxf } from '../../src/dxf/exporter';
import { ringToArcVertices } from '../../src/dxf/arc-fit';
import { circleToPolygon, polygonNarrowestWidths, snapToGrid, subGridSize } from '../../src/core/geometry';
import { roundAllCorners } from '../../src/core/fillet';
import { runDrc } from '../../src/core/drc';
import { vertex } from '../../src/core/vertex';
import { normalize } from '../../src/normalize';
import { createDefaultState, type Polygon } from '../../src/types';
import { formatBarLabel, pickScaleBarWorldMm } from '../../src/pdf/exporter';

type Pt = [number, number]; // µm
type Pair = [number, number | string];

const outline = (size: number, arm: number, x = 0, y = 0): Pt[] =>
  ([[0, 0], [size, 0], [size, arm], [arm, arm], [arm, size], [0, size]] as Pt[]).map(([px, py]) => [px + x, py + y]);
const lShape = (size: number, arm: number): Polygon =>
  normalize({ id: `L${size}-${arm}`, layer: '0', holes: [], outer: outline(size, arm).map(([x, y]) => vertex(x, y)) });
const line = ([ax, ay]: Pt, [bx, by]: Pt): Pair[] => [
  [0, 'LINE'], [8, 'A'], [10, ax / 1000], [20, ay / 1000], [11, bx / 1000], [21, by / 1000],
];
const dxf = (...entities: Pair[][]): string => ([
  [0, 'SECTION'], [2, 'HEADER'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC'],
  [0, 'SECTION'], [2, 'ENTITIES'], ...entities.flat(), [0, 'ENDSEC'], [0, 'EOF'],
] as Pair[]).map(([code, value]) => `${code}\n${value}`).join('\n');
/** Corners in any order; the import turns y over. */
const key = (points: Pt[]): string => points.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`).sort().join(' ');
const importedKeys = (polygons: Polygon[], flip: 1 | -1): string[] =>
  polygons.map((p) => key(p.outer.map((v): Pt => [v.x, flip * v.y + 0]))).sort();

const sizes: Array<[number, number]> = [];
// Below 4 µm an L cannot be told from a circle rounded to whole µm.
for (let size = 4; size <= 16; size++) for (let arm = 1; arm < size; arm++) sizes.push([size, arm]);

describe('import of L-shapes a few µm in size', () => {
  const cells = (size: number, arm: number, gap: number): Pt[][] =>
    [0, 1, 2].flatMap((i) => [0, 1, 2].map((k) => outline(size, arm, i * (size + gap), k * (size + gap))));
  const edges = (cell: Pt[]) => cell.map((p, i) => line(p, cell[(i + 1) % cell.length]));

  it.each([[5, 2], [6, 3], [12, 5], [12, 6], [100, 6]])('keeps cells of %i µm with %i µm arms', async (size, arm) => {
    for (const gap of [5, 8, 1000]) {
      const drawn = cells(size, arm, gap);
      const { polygons, openPaths } = await importDxf(dxf(...drawn.flatMap(edges).reverse()));
      expect(importedKeys(polygons, -1)).toEqual(drawn.map(key).sort());
      expect(openPaths ?? []).toEqual([]);
    }
  });

  it.each([[5, 2], [6, 3], [12, 5], [30, 5]])('keeps a cell of %i µm when an unrelated line ends beside it', async (size, arm) => {
    const drawn = cells(size, arm, 8);
    const stray = line([size + 3, -2], [size + 3, -500]);
    for (const entities of [[stray, ...drawn.flatMap(edges)], [...drawn.flatMap(edges), stray]]) {
      const { polygons, openPaths } = await importDxf(dxf(...entities));
      expect(importedKeys(polygons, -1)).toEqual(drawn.map(key).sort());
      expect(openPaths).toHaveLength(1);
    }
  });

  it('keeps a short open line beside a cell', async () => {
    const { polygons, openPaths } = await importDxf(dxf(...edges(outline(5, 2)), line([0, -4], [5, -4])));
    expect(polygons).toHaveLength(1);
    expect(openPaths).toHaveLength(1);
  });

  it('drops the second copy of a side of 12 µm drawn up to 7 µm away', async () => {
    const square: Pt[] = [[0, 0], [12, 0], [12, 12], [0, 12]];
    for (const offset of [2, 4, 6, 7]) {
      const { polygons, openPaths } = await importDxf(dxf(...edges(square), line([0, -offset], [12, -offset])));
      expect(importedKeys(polygons, -1), `${offset}`).toEqual([key(square)]);
      expect(openPaths ?? [], `${offset}`).toEqual([]);
    }
  });

  it('drops a second copy that has both long and short sides', async () => {
    const cell = outline(30, 5);
    // The end of one arm with the two long sides next to it, 7 µm to the left.
    const copy = ([[30, 0], [30, 5], [5, 5], [5, 30]] as Pt[]).map(([x, y]): Pt => [x - 7, y]);
    const { polygons, openPaths } = await importDxf(
      dxf(...edges(cell), ...copy.slice(1).map((p, i) => line(copy[i], p))),
    );
    expect(importedKeys(polygons, -1)).toEqual([key(cell)]);
    expect(openPaths ?? []).toEqual([]);
  });
});

describe('DXF export of shapes a few µm in size', () => {
  it('writes the corners of an L as corners, not as arcs', () => {
    for (const [size, arm] of sizes) {
      const vertices = ringToArcVertices(lShape(size, arm).outer);
      expect(vertices.map((v) => v.bulge), `${size}/${arm}`).toEqual([0, 0, 0, 0, 0, 0]);
    }
  });

  it('gives the same L back after export and import', async () => {
    const shapes = [lShape(5, 2), lShape(6, 3), lShape(12, 5)];
    for (const shape of shapes) {
      const { polygons } = await importDxf(exportDxf([shape], createDefaultState().layers));
      const corners = key(shape.outer.map((v): Pt => [v.x, v.y]));
      expect(importedKeys(polygons, 1)).toEqual([corners]);
    }
  });

  it('still writes small circles as arcs', () => {
    for (const r of [3, 10, 50]) {
      const vertices = ringToArcVertices(circleToPolygon(0, 0, r).outer);
      expect(vertices.length, `r ${r}`).toBe(2);
    }
  });

  it('still writes the 5 µm round corners of a square as arcs', () => {
    const square = ([[0, 0], [20, 0], [20, 20], [0, 20]] as Pt[]).map(([x, y]) => vertex(x, y));
    const rounded = normalize({ id: 'r', layer: '0', holes: [], outer: roundAllCorners(square, 5).ring });
    expect(ringToArcVertices(rounded.outer).filter((v) => v.bulge !== 0)).toHaveLength(4);
  });
});

describe('DRC of L-shapes with narrow arms', () => {
  it('measures the arm and finds no gap in the open corner', () => {
    for (const [size, arm] of [...sizes, [30, 5], [100, 5], [100, 6]]) {
      if (arm > size / 2) continue; // the ends are then closer than the arm is wide
      const { aperture, emulsion } = polygonNarrowestWidths(lShape(size, arm), 1000, 1000);
      expect(aperture.width, `${size}/${arm}`).toBeCloseTo(arm);
      expect(emulsion.width, `${size}/${arm}`).toBe(1000);
    }
  });

  it('reports no spacing for an L of 30 µm with 5 µm arms', () => {
    const config = { minApertureUm: 5, minSpacingUm: 30, minAreaUm2: 0, minCornerAngleDeg: 0 };
    expect(runDrc([lShape(30, 5)], createDefaultState().layers, config)).toEqual([]);
  });
});

describe('working at high zoom', () => {
  it('snaps to whole µm on the finest grids', () => {
    expect([1, 2, 5, 10, 1000].map(subGridSize)).toEqual([1, 1, 1, 2, 200]);
    for (const grid of [1, 2, 5, 10]) {
      for (let x = -7; x <= 7; x++) {
        expect(Number.isInteger(snapToGrid({ x, y: x }, subGridSize(grid)).x)).toBe(true);
      }
    }
  });

  it('has a scale bar for drawings of a few µm', () => {
    const scale = 20_000;
    const bar = pickScaleBarWorldMm(scale);
    expect(bar * scale).toBeLessThanOrEqual(30);
    expect(formatBarLabel(bar, 'mm')).toBe('0.001 mm');
    expect(formatBarLabel(bar, 'um')).toBe('1 µm');
  });
});
