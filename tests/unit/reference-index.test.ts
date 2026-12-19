import { describe, it, expect, vi } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('localforage', () => ({
  default: {
    getItem: async (k: string) => store.get(k) ?? null,
    setItem: async (k: string, v: unknown) => { store.set(k, v); },
    removeItem: async (k: string) => { store.delete(k); },
  },
}));

import { ReferenceIndex } from '../../src/core/reference';
import { findSnap, findSelectionSnap } from '../../src/core/snap';
import { dist, midpoint } from '../../src/core/geometry';
import { buildImportResult, normalizeKeepingOutlines } from '../../src/dxf/importer';
import { convertDwgDatabase } from '../../src/dwg/importer';
import { displayColor } from '../../src/core/plot-style';
import { loadDoc } from '../../src/state/docStore';
import { createDefaultState, type Point, type ReferenceLine } from '../../src/types';
import { vertex } from '../../src/core/vertex';

/** Deterministic pseudo random integers, so that failures can be reproduced. */
function randomInts(seed: number): (max: number) => number {
  let s = seed;
  return (max) => {
    s = (s * 48271) % 2147483647;
    return s % max;
  };
}

/** Short random polylines plus a few lines crossing the whole area. */
function randomLines(rand: (max: number) => number): ReferenceLine[] {
  const lines: ReferenceLine[] = Array.from({ length: 200 }, (_, i) => {
    let p = { x: rand(100_000), y: rand(100_000) };
    const points = [p];
    for (let k = 0; k < 1 + rand(5); k++) {
      p = { x: p.x + rand(2000) - 1000, y: p.y + rand(2000) - 1000 };
      points.push(p);
    }
    return { id: `l${i}`, layer: i % 7 === 0 ? 'hidden' : '0', points };
  });
  lines.push({ id: 'long', layer: '0', points: [{ x: 0, y: 0 }, { x: 100_000, y: 100_000 }] });
  return lines;
}

const hidden = new Set(['hidden']);

describe('ReferenceIndex', () => {
  it.each([50, 1_000, 500_000])('returns the same segments as a full scan (radius %i)', (radius) => {
    const rand = randomInts(radius);
    const lines = randomLines(rand);
    const index = new ReferenceIndex(lines);

    for (let n = 0; n < 200; n++) {
      const p = { x: rand(110_000) - 5000, y: rand(110_000) - 5000 };
      const expected: string[] = [];
      for (const line of lines) {
        if (hidden.has(line.layer)) continue;
        for (let i = 0; i < line.points.length - 1; i++) {
          const [a, b] = [line.points[i], line.points[i + 1]];
          if (Math.max(a.x, b.x) >= p.x - radius && Math.min(a.x, b.x) <= p.x + radius
            && Math.max(a.y, b.y) >= p.y - radius && Math.min(a.y, b.y) <= p.y + radius) {
            expected.push(`${line.id}:${i}`);
          }
        }
      }

      expect(index.query(p, radius, hidden).map((s) => `${s.line.id}:${s.start}`)).toEqual(expected);
      expect(index.hasSegmentWithin(p, radius, hidden)).toBe(expected.length > 0);
    }
  });

  it('handles lines that lie on one horizontal row', () => {
    const index = new ReferenceIndex([{ id: 'flat', layer: '0', points: [{ x: 0, y: 5 }, { x: 1_000_000, y: 5 }] }]);

    expect(index.query({ x: 500_000, y: 0 }, 10, new Set())).toHaveLength(1);
  });

  it('finds the nearest vertex or midpoint like a full scan', () => {
    const rand = randomInts(7);
    const lines = randomLines(rand);
    const source = { index: new ReferenceIndex(lines), hiddenLayers: hidden };
    const radius = 3000;
    const targets: Point[] = lines.filter((l) => !hidden.has(l.layer)).flatMap((l) =>
      l.points.flatMap((p, i) => (i === 0 ? [p] : [p, midpoint(l.points[i - 1], p)])));

    for (let n = 0; n < 200; n++) {
      const at = { x: rand(100_000), y: rand(100_000) };
      const nearest = Math.min(...targets.map((t) => dist(at, t)));
      const result = findSnap(at, [], 1000, radius, undefined, undefined, source);

      if (nearest < radius) expect(dist(at, result.point)).toBe(nearest);
      else expect(['edge', 'grid']).toContain(result.kind);
    }
  });
});

describe('dragging a selection over reference lines', () => {
  it.each([300, 3000, 30_000])('snaps like a search of every vertex (radius %i)', (radius) => {
    const rand = randomInts(radius + 1);
    const source = { index: new ReferenceIndex(randomLines(rand)), hiddenLayers: hidden };

    for (let n = 0; n < 50; n++) {
      const x = rand(100_000), y = rand(100_000);
      const outer = Array.from({ length: 12 }, () => vertex(x + rand(8000), y + rand(8000)));
      const moving = { id: 'm', layer: '0', holes: [], outer };
      // The same choice as trying every vertex with the full radius.
      let best = radius;
      let expected: Point | null = null;
      for (const v of outer) {
        const snapped = findSnap(v, [], 1000, radius, undefined, undefined, source);
        if (snapped.kind === 'grid') continue;
        const d = dist(v, snapped.point);
        if (d < best) {
          best = d;
          expected = { x: snapped.point.x - v.x, y: snapped.point.y - v.y };
        }
      }

      const result = findSelectionSnap([moving], { x: 0, y: 0 }, { x: 0, y: 0 }, [], 1000, radius, undefined, source);

      if (expected) expect(result.delta).toEqual(expected);
      else expect(result.kind).toBe('grid');
    }
  });
});

describe('degenerate outlines of an import', () => {
  it('are kept as closed reference paths', () => {
    // A ring without area cannot become a shape.
    const flat = [vertex(0, 0), vertex(1000, 0), vertex(2000, 0)];

    const result = buildImportResult([], [{ ring: flat, layer: '0' }], []);

    expect(result.polygons).toEqual([]);
    expect(result.ignoredCounts.DROPPED_DEGENERATE).toBe(1);
    expect(result.degenerateAsPaths).toBe(1);
    expect(result.openPaths).toEqual([
      { layer: '0', points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 2000, y: 0 }, { x: 0, y: 0 }] },
    ]);
  });

  it('keeps a closed ring of two points as a line', () => {
    const result = buildImportResult([], [{ ring: [vertex(0, 0), vertex(500, 500)], layer: '0' }], []);

    expect(result.openPaths).toEqual([{ layer: '0', points: [{ x: 0, y: 0 }, { x: 500, y: 500 }] }]);
  });
});

describe('degenerate holes and rescaled shapes', () => {
  const square = [vertex(0, 0), vertex(10_000, 0), vertex(10_000, 10_000), vertex(0, 10_000)];
  const flat = [vertex(1000, 5000), vertex(2000, 5000), vertex(3000, 5000)];

  it('keeps a hole without area as a reference path', () => {
    const result = buildImportResult([], [{ ring: square, layer: '0' }, { ring: flat, layer: '0' }], []);

    expect(result.polygons).toHaveLength(1);
    expect(result.polygons[0].holes).toEqual([]);
    expect(result.ignoredCounts.DROPPED_DEGENERATE).toBe(1);
    expect(result.openPaths).toHaveLength(1);
  });

  it('counts a ring of a single point that cannot be drawn', () => {
    const result = normalizeKeepingOutlines([], [{ ring: [vertex(1, 1), vertex(1, 1)], layer: '0' }]);

    expect(result).toMatchObject({ paths: [], degenerateCount: 1, degenerateAsPaths: 0 });
  });

  it('keeps a two-point closed polyline of a DWG drawing', () => {
    const db = {
      header: { INSUNITS: 4 },
      tables: {},
      entities: [{ type: 'LWPOLYLINE', layer: '0', flag: 512, vertices: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }],
    };

    const result = convertDwgDatabase(db as unknown as Parameters<typeof convertDwgDatabase>[0]);

    expect(result.openPaths).toHaveLength(1);
    expect(result.ignoredCounts.DROPPED_DEGENERATE).toBe(1);
  });
});

describe('displayColor', () => {
  it.each([
    ['#ffffff', false, '#202030'],
    ['#E0e0e0', false, '#202030'],
    ['#ffff00', false, '#ffff00'],
    ['#ffffff', true, '#ffffff'],
  ])('shows %s (dark theme: %s) as %s', (color, isDark, expected) => {
    expect(displayColor(color, isDark)).toBe(expected);
  });
});

describe('loading reference lines', () => {
  it('repairs coordinates and drops unusable lines', async () => {
    store.set('doc:broken', {
      ...createDefaultState(),
      references: [
        { id: '', layer: 'missing', points: [{ x: 0.4, y: 0 }, { x: 0, y: 0 }, { x: 'a', y: 1 }, null, { x: 10.6, y: 2 }] },
        { id: 'short', layer: '0', points: [{ x: 1, y: 1 }] },
        { id: 'nopoints', layer: '0' },
        null,
      ],
    });

    const state = await loadDoc('broken');

    expect(state?.references).toEqual([
      { id: expect.stringMatching(/.+/), layer: '0', points: [{ x: 0, y: 0 }, { x: 11, y: 2 }] },
    ]);
  });
});
