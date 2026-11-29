import { describe, it, expect } from 'vitest';
import { importDxf } from '../../src/dxf/importer';
import { exportDxf } from '../../src/dxf/exporter';
import { parseDxfLayerTable } from '../../src/dxf/layer-table';
import { decodeDxf } from '../../src/dxf/encoding';
import { vertex } from '../../src/core/vertex';
import type { Layer } from '../../src/types';

const g = (...a: (string | number)[]) => a.join('\n');
const record = (name: string, color: number, flags = 0, ...extra: (string | number)[]) =>
  g(0, 'LAYER', 2, name, 70, flags, 62, color, 6, 'DASHED', ...extra);
const square = (layer: string, x: number, ...extra: (string | number)[]) =>
  g(0, 'LWPOLYLINE', 8, layer, ...extra, 90, 4, 70, 1, 10, x, 20, 0, 10, x + 5, 20, 0, 10, x + 5, 20, 5, 10, x, 20, 5);
const drawing = (records: string[], entities: string[]) =>
  g(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, 4, ...records, 0, 'ENDTAB', 0, 'ENDSEC',
    0, 'SECTION', 2, 'ENTITIES', ...entities, 0, 'ENDSEC', 0, 'EOF');

describe('DXF layer attributes', () => {
  const records = [
    record('OFF', -2),
    record('FROZEN', 3, 1),
    record('VPFROZEN', 3, 2),
    record('LOCKED', 4, 4),
    record('NOPLOT', 5, 0, 290, 0, 370, 50),
    record('パッド', 6, 0, 370, -3),
  ];

  it('reads visibility, lock, plot, linetype and lineweight', async () => {
    const result = await importDxf(drawing(records, [square('OFF', 0)]));
    const by = (n: string) => result.layers.find((l) => l.name === n)!;
    expect(by('OFF').visible).toBe(false);
    expect(by('FROZEN').visible).toBe(false);
    expect(by('VPFROZEN').visible).toBe(true);
    expect(by('LOCKED')).toMatchObject({ locked: true, visible: true, linetype: 'DASHED' });
    expect(by('NOPLOT')).toMatchObject({ plot: false, lineweight: 50, locked: false });
    expect(by('パッド')).toMatchObject({ plot: true, lineweight: -1 });
    expect(result.layers).toHaveLength(records.length);
  });

  it('handles CRLF line endings and padded group codes', () => {
    const text = drawing([record('A', -1, 4)], []).split('\n').map((l) => `  ${l}`).join('\r\n');
    expect(parseDxfLayerTable(text)).toEqual([
      { name: 'A', colorIndex: -1, frozen: false, locked: true, lineType: 'DASHED' },
    ]);
  });

  it('keeps attributes through an export / import round trip', async () => {
    const layers: Layer[] = [
      { name: 'A', color: '#ff0000', linetype: 'CENTER', lineweight: 70, visible: true, locked: true, plot: false, isAperture: true },
      { name: 'B', color: '#00ff00', linetype: 'DASHED', lineweight: 31, visible: false, locked: false, plot: true, isAperture: true },
    ];
    const outer = [vertex(0, 0), vertex(1000, 0), vertex(1000, 1000), vertex(0, 1000)];
    const dxf = exportDxf([{ id: 's', outer, holes: [], layer: 'A' }], layers);
    const result = await importDxf(dxf);
    expect(result.layers.find((l) => l.name === 'A')).toMatchObject(
      { color: '#ff0000', linetype: 'CENTER', lineweight: 70, visible: true, locked: true, plot: false });
    // 31 is not a standard lineweight and must not be written out.
    expect(dxf).not.toContain('370\n31');
    expect(result.layers.find((l) => l.name === 'B')).toMatchObject(
      { linetype: 'DASHED', lineweight: -1, visible: false, locked: false, plot: true });
  });

  it('prefers the true color over the ACI color', async () => {
    const result = await importDxf(drawing([record('RGB', -1, 0, 420, 0x123456)], [square('RGB', 0)]));
    expect(result.layers[0]).toMatchObject({ color: '#123456', visible: false });
  });

  it('decodes \\U+XXXX escapes in layer names consistently', async () => {
    const name = '\\U+5916\\U+5F62';
    const result = await importDxf(drawing([record(name, 1)], [square(name, 0)]));
    expect(result.layers.map((l) => l.name)).toEqual(['外形']);
    expect(result.polygons[0].layer).toBe('外形');
  });

  it('imports paper space only when model space is empty', async () => {
    const mixed = await importDxf(drawing([], [square('0', 0), square('0', 10, 67, 1)]));
    expect(mixed.polygons).toHaveLength(1);
    const paperOnly = await importDxf(drawing([], [square('0', 0, 67, 1), square('0', 10, 67, 1)]));
    expect(paperOnly.polygons).toHaveLength(2);
  });
});

describe('decodeDxf', () => {
  const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const file = (codepage: string, name: number[], extra = '') => new Uint8Array([
    ...ascii(`9\r\n$DWGCODEPAGE\r\n3\r\n${codepage}\r\n${extra}8\r\n`),
    ...name, 13, 10,
  ]);

  it('decodes UTF-8 names even when the code page says 932', () => {
    expect(decodeDxf(file('ANSI_932', [...new TextEncoder().encode('外形')]))).toContain('外形');
  });

  it('decodes legacy Shift-JIS names', () => {
    // "外形" in Shift-JIS
    expect(decodeDxf(file('ANSI_932', [0x8a, 0x4f, 0x8c, 0x60]))).toContain('外形');
  });

  it('uses the declared Western code page', () => {
    expect(decodeDxf(file('ANSI_1252', [0xd8]))).toContain('Ø');
  });

  it('is not misled by "932" elsewhere in the header', () => {
    expect(decodeDxf(file('ANSI_1252', [0xd8], '10\r\n932.0\r\n'))).toContain('Ø');
  });
});
