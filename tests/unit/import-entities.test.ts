import { describe, it, expect } from 'vitest';
import { convertDwgDatabase, hatchOutlines } from '../../src/dwg/importer';
import { importDxf, rechainImport } from '../../src/dxf/importer';

type Db = Parameters<typeof convertDwgDatabase>[0];
type Hatch = Parameters<typeof hatchOutlines>[0];

/** A millimetre drawing with the given model space entities and blocks. */
function db(entities: unknown[], blocks: unknown[] = []): Db {
  return {
    header: { insunits: 4 },
    tables: { BLOCK_RECORD: { entries: blocks }, LAYER: { entries: [] } },
    entities,
  } as unknown as Db;
}

const text = (value: string, extra: object = {}) => ({
  text: value, startPoint: { x: 10, y: 20 }, endPoint: { x: 0, y: 0 }, textHeight: 2, halign: 0, valign: 0, ...extra,
});
const square = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }];
const block = (name: string, entities: unknown[]) => ({ name, basePoint: { x: 0, y: 0, z: 0 }, entities });
const insert = (name: string, extra: object = {}) => ({
  type: 'INSERT', layer: 'A', name, insertionPoint: { x: 0, y: 0, z: 0 }, xScale: 1, yScale: 1, rotation: 0, ...extra,
});

describe('DWG text', () => {
  it('imports TEXT and MTEXT as notes on their layers', () => {
    const result = convertDwgDatabase(db([
      { type: 'TEXT', layer: 'T', ...text('%%c5') },
      { type: 'MTEXT', layer: 'M', text: 'one\\Ptwo', insertionPoint: { x: 1, y: 2, z: 0 }, textHeight: 3, attachmentPoint: 1 },
    ]));

    expect(result.annotations).toEqual([
      expect.objectContaining({ text: '⌀5', layer: 'T', heightUm: 2000 }),
      expect.objectContaining({ text: 'one\ntwo', layer: 'M', origin: { x: 1000, y: -2000 } }),
    ]);
    expect(result.layers.map((l) => l.name).sort()).toEqual(['M', 'T']);
    expect(result.ignoredCounts).toEqual({});
  });

  it('imports each visible block attribute once', () => {
    const attrib = { type: 'ATTRIB', handle: '9', layer: '0', flags: 0, text: text('value') };
    const hiddenAttrib = { type: 'ATTRIB', handle: '10', layer: '0', flags: 1, text: text('secret') };

    const result = convertDwgDatabase(db(
      [insert('B', { attribs: [attrib, hiddenAttrib] }), attrib],
      [block('B', [{ type: 'ATTDEF', layer: '0' }])],
    ));

    expect(result.annotations?.map((a) => [a.text, a.layer])).toEqual([['value', 'A']]);
    expect(result.ignoredCounts).toEqual({});
  });
});

describe('DWG outlines that are only references', () => {
  it('draws a dimension block without creating shapes', () => {
    const result = convertDwgDatabase(db(
      [{ type: 'DIMENSION', layer: 'D', name: '*D1' }],
      [block('*D1', [
        { type: 'LWPOLYLINE', layer: '0', flag: 512, vertices: square },
        { type: 'LINE', layer: '0', startPoint: { x: 0, y: 0 }, endPoint: { x: 9, y: 0 } },
        { type: 'MTEXT', layer: '0', text: '9', insertionPoint: { x: 4, y: 1, z: 0 }, textHeight: 1, attachmentPoint: 5 },
        { type: 'POINT', layer: '0' },
      ])],
    ));

    expect(result.polygons).toEqual([]);
    expect(result.openPaths?.map((p) => [p.layer, p.points.length])).toEqual([['D', 5], ['D', 2]]);
    expect(result.annotations).toHaveLength(1);
    expect(result.ignoredCounts).toEqual({ REFERENCE_ONLY: 2 });
  });

  it('imports solids, leaders and hatch boundaries as reference paths', () => {
    const result = convertDwgDatabase(db([
      { type: 'SOLID', layer: 'S', corner1: square[0], corner2: square[1], corner3: square[3], corner4: square[2] },
      { type: 'LEADER', layer: 'L', vertices: square.slice(0, 3) },
      { type: 'HATCH', layer: 'H', boundaryPaths: [{ isClosed: 1, vertices: square }] },
    ]));

    expect(result.polygons).toEqual([]);
    const outline = [{ x: 0, y: -0 }, { x: 4000, y: -0 }, { x: 4000, y: -4000 }, { x: 0, y: -4000 }, { x: 0, y: -0 }];
    expect(result.openPaths?.find((p) => p.layer === 'S')?.points).toEqual(outline);
    expect(result.openPaths?.find((p) => p.layer === 'H')?.points).toEqual(outline);
    expect(result.openPaths?.find((p) => p.layer === 'L')?.points).toHaveLength(3);
  });

  it.each([
    [true, { x: 0, y: 5 }],
    [false, { x: 0, y: -5 }],
  ])('follows the direction of a hatch arc edge (counterclockwise: %s)', (isCCW, expected) => {
    const hatch = {
      boundaryPaths: [{ edges: [{ type: 2, center: { x: 0, y: 0 }, radius: 5, startAngle: 0, endAngle: Math.PI / 2, isCCW }] }],
    } as unknown as Hatch;

    const [points] = hatchOutlines(hatch);
    const ends = [points[0], points[points.length - 1]];

    expect(ends.some((p) => Math.hypot(p.x - expected.x, p.y - expected.y) < 1e-6)).toBe(true);
  });

  it('keeps the reference paths when the gap tolerance changes', () => {
    const result = convertDwgDatabase(db([
      { type: 'LINE', layer: 'A', startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 0 } },
      { type: 'LEADER', layer: 'L', vertices: square.slice(0, 3) },
    ]));

    const rebuilt = rechainImport(result, 500);

    expect(rebuilt.openPaths).toHaveLength(2);
    expect(rebuilt.ignoredCounts.REFERENCE_ONLY).toBe(1);
  });
});

describe('hidden objects', () => {
  const line = (x: number, extra: object = {}) => ({
    type: 'LINE', layer: 'A', startPoint: { x, y: 0 }, endPoint: { x: x + 1, y: 1 }, ...extra,
  });
  const drawing = () => db(
    [
      line(0),
      line(10, { isVisible: false }),
      insert('B', { isVisible: false }),
      { type: 'ATTRIB', handle: '1', layer: 'A', flags: 1, text: text('secret') },
    ],
    [block('B', [
      { type: 'LWPOLYLINE', layer: '0', flag: 512, vertices: square },
      { type: 'VIEWPORT', layer: '0' },
      insert('missing'),
    ])],
  );

  it('are left out and counted', () => {
    const result = convertDwgDatabase(drawing());

    expect(result.polygons).toEqual([]);
    expect(result.openPaths).toHaveLength(1);
    expect(result.annotations).toBeUndefined();
    expect(result.ignoredCounts).toEqual({ OPEN_PATHS: 1 });
    expect(result.hiddenCount).toBe(5);
  });

  it('are imported on request, and left out again', () => {
    const parsed = convertDwgDatabase(drawing());

    const all = rechainImport(parsed, 10, true);

    expect(all.polygons).toHaveLength(1);
    expect(all.openPaths).toHaveLength(2);
    expect(all.annotations).toEqual([expect.not.objectContaining({ hidden: true })]);
    expect(all.ignoredCounts).toEqual({ OPEN_PATHS: 2, VIEWPORT: 1, MISSING_BLOCK: 1 });
    expect(rechainImport(all, 10, false).polygons).toEqual([]);
  });

  it('are recognised in DXF files', async () => {
    const g = (...a: (string | number)[]) => a.join('\n');
    const dxf = g(
      0, 'SECTION', 2, 'ENTITIES',
      0, 'CIRCLE', 8, '0', 10, 0, 20, 0, 40, 1,
      0, 'CIRCLE', 8, '0', 60, 1, 10, 5, 20, 0, 40, 1,
      0, 'ENDSEC', 0, 'EOF',
    );

    const result = await importDxf(dxf);

    expect(result.polygons).toHaveLength(1);
    expect(result.hiddenCount).toBe(1);
    expect(rechainImport(result, 10, true).polygons).toHaveLength(2);
  });
});

describe('blocks that cannot be expanded', () => {
  it('are counted', () => {
    const result = convertDwgDatabase(db(
      [insert('missing'), insert('loop')],
      [block('loop', [insert('loop')])],
    ));

    expect(result.ignoredCounts).toEqual({ MISSING_BLOCK: 1, NESTED_TOO_DEEP: 1 });
  });
});

describe('DXF solids and dimensions', () => {
  it('become reference paths, with the dimension value as a note', async () => {
    const g = (...a: (string | number)[]) => a.join('\n');
    const dxf = g(
      0, 'SECTION', 2, 'BLOCKS',
      0, 'BLOCK', 8, '0', 2, '*D1', 70, 1, 10, 0, 20, 0,
      0, 'LINE', 8, '0', 10, 0, 20, 0, 11, 9, 21, 0,
      0, 'MTEXT', 8, '0', 10, 4, 20, 1, 40, 1, 71, 5, 1, '9',
      0, 'ENDBLK', 8, '0',
      0, 'ENDSEC',
      0, 'SECTION', 2, 'ENTITIES',
      0, 'DIMENSION', 8, 'D', 2, '*D1', 10, 0, 20, 0,
      0, 'SOLID', 8, 'S', 10, 0, 20, 0, 11, 4, 21, 0, 12, 0, 22, 4, 13, 4, 23, 4,
      0, 'INSERT', 8, '0', 2, 'nowhere', 10, 0, 20, 0,
      0, 'ENDSEC', 0, 'EOF',
    );

    const result = await importDxf(dxf);

    expect(result.polygons).toEqual([]);
    expect(result.openPaths?.map((p) => p.layer).sort()).toEqual(['D', 'S']);
    expect(result.annotations?.map((a) => [a.text, a.layer])).toEqual([['9', 'D']]);
    expect(result.ignoredCounts).toEqual({ MISSING_BLOCK: 1, REFERENCE_ONLY: 2 });
  });
});
