import { describe, it, expect } from 'vitest';
import { ImportBatchCommand, PasteCommand } from '../../src/state/commands';
import { uniqueDocName, type DocMetadata } from '../../src/state/docStore';
import { createDefaultState, type Polygon } from '../../src/types';
import { vertex } from '../../src/core/vertex';

function square(id: string, x: number): Polygon {
  return {
    id,
    layer: '0',
    outer: [vertex(x, 0), vertex(x + 100, 0), vertex(x + 100, 100), vertex(x, 100)],
    holes: [],
  };
}

describe('batch shape insertion', () => {
  it.each([
    ['ImportBatchCommand', (p: Polygon[]) => new ImportBatchCommand([], p)],
    ['PasteCommand', (p: Polygon[]) => new PasteCommand(p)],
  ])('%s keeps existing shapes untouched and normalizes only the new ones', (_name, make) => {
    const existing = square('a', 0);
    const degenerate: Polygon = { id: 'bad', layer: '0', outer: [vertex(0, 0), vertex(1, 0)], holes: [] };
    const clockwise = { ...square('b', 500), outer: [...square('b', 500).outer].reverse() };
    const state = { ...createDefaultState(), shapes: [existing] };

    const next = make([clockwise, degenerate]).do(state);

    expect(next.shapes.map((s) => s.id)).toEqual(['a', 'b']);
    expect(next.shapes[0]).toBe(existing);
    expect(next.shapes[1].outer).toEqual([...clockwise.outer].reverse());
  });
});

describe('uniqueDocName', () => {
  const docs = (...names: string[]): DocMetadata[] =>
    names.map((name, i) => ({ id: String(i), name, lastModified: 0, sizeBytes: 0 }));

  it('returns the base name when it is free', () => {
    expect(uniqueDocName(docs('Untitled'), 'board')).toBe('board');
  });

  it('appends the first free number when the name is taken', () => {
    expect(uniqueDocName(docs('board', 'board 2'), 'board')).toBe('board 3');
  });
});
