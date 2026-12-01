import { describe, it, expect } from 'vitest';
import { decodeMtext } from '../../src/dxf/mtext';
import { exportDxf } from '../../src/dxf/exporter';
import { importDxf } from '../../src/dxf/importer';
import { defaultLayers } from '../../src/types';
import type { Annotation } from '../../src/types';

describe('MTEXT percent codes', () => {
  it('decodes %%d typed in a file as a degree sign', () => {
    expect(decodeMtext('45%%d')).toBe('45°');
  });

  it('keeps percent signs that were written as escapes', () => {
    expect(decodeMtext('\\U+0025\\U+0025d')).toBe('%%d');
  });

  it('keeps a literal %%d in a note through a DXF export and import', async () => {
    const note = {
      id: 'a', layer: '0', text: 'angle %%d', heightUm: 3000, origin: { x: 0, y: 0 },
    } as unknown as Annotation;
    const dxf = exportDxf([], defaultLayers(), [note], []);
    const result = await importDxf(dxf);
    expect(result.annotations.map((a) => a.text)).toEqual(['angle %%d']);
  });
});

describe('aperture flag', () => {
  it('survives a DXF export and import', async () => {
    const layers = defaultLayers().map((l) => ({ ...l }));
    layers.push({ ...layers[0], name: 'MyLayer', isAperture: true });
    layers.push({ ...layers[0], name: 'PASTE_X', isAperture: false });
    const result = await importDxf(exportDxf([], layers, [], []));
    const flag = (n: string) => result.layers.find((l) => l.name === n)?.isAperture;
    expect(flag('MyLayer')).toBe(true);
    expect(flag('PASTE_X')).toBe(false);
  });
});
