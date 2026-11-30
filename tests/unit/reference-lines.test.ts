import { describe, it, expect } from 'vitest';
import { buildImportResult, rechainImport } from '../../src/dxf/importer';
import { exportDxf } from '../../src/dxf/exporter';
import { findSnap, findSelectionSnap } from '../../src/core/snap';
import { ReferenceIndex } from '../../src/core/reference';
import {
  ImportBatchCommand, DeleteLayerCommand, RenameLayerCommand, RemoveReferencesCommand,
} from '../../src/state/commands';
import { createDefaultState, OUTLINE_LAYER, type AppState, type ReferenceLine, type Polygon } from '../../src/types';
import { vertex } from '../../src/core/vertex';

const line = (id: string, layer = '0'): ReferenceLine => ({
  id, layer, points: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }],
});

const stateWith = (...references: ReferenceLine[]): AppState => ({
  ...createDefaultState(),
  layers: [...createDefaultState().layers, { ...OUTLINE_LAYER }],
  references,
});

describe('open paths of an import', () => {
  const segments = [
    { seg: [vertex(0, 0), vertex(1000, 0)] as [ReturnType<typeof vertex>, ReturnType<typeof vertex>], layer: '0' },
    { seg: [vertex(1000, 0), vertex(1000, 1000)] as [ReturnType<typeof vertex>, ReturnType<typeof vertex>], layer: '0' },
  ];

  it('returns each open chain as one polyline without vertex ids', () => {
    const result = buildImportResult(segments, [], []);

    expect(result.polygons).toEqual([]);
    expect(result.openPaths).toEqual([
      { layer: '0', points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }] },
    ]);
  });

  it('drops the path once a wider gap tolerance closes it', () => {
    const rebuilt = rechainImport(buildImportResult(segments, [], []), 2000);

    expect(rebuilt.polygons).toHaveLength(1);
    expect(rebuilt.openPaths).toEqual([]);
  });
});

describe('snapping to reference lines', () => {
  const refs = { index: new ReferenceIndex([line('r')]), hiddenLayers: new Set<string>() };

  it.each([
    ['vertex', { x: 9_990, y: 20 }, { x: 10_000, y: 0 }],
    ['midpoint', { x: 5_010, y: 20 }, { x: 5_000, y: 0 }],
    ['edge', { x: 2_000, y: 20 }, { x: 2_000, y: 0 }],
  ])('snaps to a %s without a shape reference', (kind, at, expected) => {
    const result = findSnap(at, [], 1000, 100, undefined, undefined, refs);

    expect(result).toEqual({ kind, point: expected });
  });

  it('prefers a shape over a reference line at the same distance', () => {
    const shape: Polygon = {
      id: 's', layer: '0', holes: [],
      outer: [vertex(0, 0), vertex(0, -5000), vertex(-5000, -5000)],
    };

    const result = findSnap({ x: 10, y: 10 }, [shape], 1000, 100, undefined, undefined, refs);

    expect(result.ref?.kind).toBe('vertex');
  });

  it('snaps a dragged shape onto a reference line', () => {
    const moving: Polygon = {
      id: 'm', layer: '0', holes: [],
      outer: [vertex(0, 3000), vertex(1000, 3000), vertex(1000, 4000)],
    };

    const result = findSelectionSnap([moving], { x: 0, y: 3000 }, { x: 0, y: 20 }, [], 1000, 100, undefined, refs);

    expect(result.delta).toEqual({ x: 0, y: -3000 });
  });
});

describe('commands and reference lines', () => {
  it('imports them in one undo step', () => {
    const command = new ImportBatchCommand([], [], [], [line('new')]);
    const before = stateWith(line('old'));

    const after = command.do(before);

    expect(after.references.map((r) => r.id)).toEqual(['old', 'new']);
    expect(command.undo(after).references.map((r) => r.id)).toEqual(['old']);
  });

  it.each([
    ['delete', []],
    ['move', ['0']],
  ] as const)('follows a deleted layer (%s)', (mode, layers) => {
    const command = new DeleteLayerCommand('OUTLINE', mode, '0');
    const before = stateWith(line('r', 'OUTLINE'));

    const after = command.do(before);

    expect(after.references.map((r) => r.layer)).toEqual(layers);
    expect(command.undo(after).references).toEqual(before.references);
  });

  it('follows a renamed layer', () => {
    const command = new RenameLayerCommand('OUTLINE', 'GUIDE');

    const after = command.do(stateWith(line('r', 'OUTLINE')));

    expect(after.references[0].layer).toBe('GUIDE');
    expect(command.undo(after).references[0].layer).toBe('OUTLINE');
  });

  it('removes all of them and restores them on undo', () => {
    const command = new RemoveReferencesCommand();
    const before = stateWith(line('a'), line('b'));

    const after = command.do(before);

    expect(after.references).toEqual([]);
    expect(command.undo(after).references).toEqual(before.references);
  });

  it('are never written to DXF', () => {
    const state = stateWith(line('r'));

    const dxf = exportDxf([], state.layers, [], [], {});

    expect(dxf).not.toContain('LWPOLYLINE');
    expect(dxf).not.toContain('\n0\nLINE\n');
  });
});
