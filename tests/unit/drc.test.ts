import { describe, it, expect } from 'vitest';
import type { Polygon, Layer } from '../../src/types';
import { runDrc, DEFAULT_DRC_CONFIG } from '../../src/core/drc';
import { circleToPolygon } from '../../src/core/geometry';
import { roundAllCorners } from '../../src/core/fillet';
import { normalize } from '../../src/normalize';

const apertureLayer: Layer = {
  name: '0', color: '#4a9eff', linetype: 'CONTINUOUS', lineweight: -1,
  visible: true, locked: false, plot: true, isAperture: true,
};

function rect(x1: number, y1: number, x2: number, y2: number, id = 'r'): Polygon {
  return {
    id,
    outer: [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }],
    holes: [],
    layer: '0',
  };
}

function lShape(id = 'l'): Polygon {
  // L-shape: 300×300 bounding box, arm width = 100µm
  // bbox would pass 200µm aperture check; narrowest passage (100µm) should fail
  return {
    id,
    outer: [
      { x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 100 },
      { x: 100, y: 100 }, { x: 100, y: 300 }, { x: 0, y: 300 },
    ],
    holes: [],
    layer: '0',
  };
}

// Explicit thresholds so tests are independent of DEFAULT_DRC_CONFIG changes
const cfg = { minApertureUm: 200, minSpacingUm: 150, minAreaUm2: 0, minCornerAngleDeg: 0 };

describe('DRC aperture check', () => {
  it('passes for a rectangle larger than min aperture', () => {
    const errors = runDrc([rect(0, 0, 300, 300)], [apertureLayer], cfg);
    expect(errors.filter((e) => e.shapeId === 'r' && e.message.includes('Aperture'))).toHaveLength(0);
  });

  it('fails for a rectangle smaller than min aperture', () => {
    const errors = runDrc([rect(0, 0, 100, 500)], [apertureLayer], cfg);
    const apertureErrors = errors.filter((e) => e.message.includes('Aperture'));
    expect(apertureErrors.length).toBeGreaterThan(0);
    expect(apertureErrors[0].severity).toBe('error');
  });

  it('detects thin arm in L-shape that bbox would miss', () => {
    const errors = runDrc([lShape()], [apertureLayer], cfg);
    const apertureErrors = errors.filter((e) => e.message.includes('Aperture'));
    // bbox is 300×300 → old DRC would pass; new DRC detects 100µm arm
    expect(apertureErrors.length).toBeGreaterThan(0);
    expect(apertureErrors[0].severity).toBe('error');
  });

  it('includes loc in aperture error', () => {
    const errors = runDrc([rect(0, 0, 100, 500)], [apertureLayer], cfg);
    const apertureErrors = errors.filter((e) => e.message.includes('Aperture'));
    expect(apertureErrors[0].loc).toBeDefined();
  });
});

describe('DRC spacing check', () => {
  it('no error when shapes are far apart', () => {
    const errors = runDrc([rect(0, 0, 200, 200, 'a'), rect(400, 0, 600, 200, 'b')], [apertureLayer], cfg);
    expect(errors.filter((e) => e.message.includes('Spacing') || e.message.includes('overlap'))).toHaveLength(0);
  });

  it('warning when shapes are too close', () => {
    const errors = runDrc([rect(0, 0, 200, 200, 'a'), rect(300, 0, 500, 200, 'b')], [apertureLayer], cfg);
    // gap = 100µm < 150µm
    const spacingWarnings = errors.filter((e) => e.message.includes('Spacing'));
    expect(spacingWarnings.length).toBeGreaterThan(0);
    expect(spacingWarnings[0].severity).toBe('warning');
    expect(spacingWarnings[0].shapeId2).toBeDefined();
  });

  it('warns to union shapes that overlap', () => {
    const errors = runDrc([rect(0, 0, 200, 200, 'a'), rect(100, 100, 300, 300, 'b')], [apertureLayer], cfg);
    const overlapErrors = errors.filter((e) => e.message.includes('overlap'));
    expect(overlapErrors.length).toBeGreaterThan(0);
    expect(overlapErrors[0].severity).toBe('warning');
    expect(overlapErrors[0].message).toContain('union');
  });

  it('no false overlap for L-shape with rectangle in concave area', () => {
    // Rect B fits inside the concave cutout of L-shape A — bboxes overlap, geometry does not
    const a = lShape('a');
    const b = rect(110, 110, 290, 290, 'b');
    const errors = runDrc([a, b], [apertureLayer], cfg);
    const overlapErrors = errors.filter((e) => e.message.includes('overlap'));
    expect(overlapErrors).toHaveLength(0);
  });

  it('spacing error includes loc', () => {
    const errors = runDrc([rect(0, 0, 200, 200, 'a'), rect(300, 0, 500, 200, 'b')], [apertureLayer], cfg);
    const spacingErrors = errors.filter((e) => e.message.includes('Spacing'));
    expect(spacingErrors[0].loc).toBeDefined();
  });
});

describe('DRC emulsion inside one shape', () => {
  it('a narrow notch is reported as spacing, not as aperture', () => {
    // 1000x1000 opening with a 100µm wide, 800µm deep notch of emulsion cut from the top.
    const notched: Polygon = {
      id: 'u', layer: '0', holes: [],
      outer: [
        { x: 0, y: 0 }, { x: 450, y: 0 }, { x: 450, y: 800 }, { x: 550, y: 800 },
        { x: 550, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 },
      ],
    };
    const errors = runDrc([normalize(notched)], [apertureLayer], cfg);
    expect(errors.filter((e) => e.message.includes('Aperture'))).toHaveLength(0);
    const spacing = errors.filter((e) => e.message.startsWith('Spacing'));
    expect(spacing).toHaveLength(1);
    expect(spacing[0].severity).toBe('warning');
    expect(spacing[0].shapeId).toBe('u');
  });

  it('a thin emulsion line held in a hole is reported as spacing', () => {
    const lined: Polygon = {
      id: 'h', layer: '0',
      outer: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }],
      holes: [[{ x: 450, y: 300 }, { x: 450, y: 700 }, { x: 550, y: 700 }, { x: 550, y: 300 }]],
    };
    const errors = runDrc([normalize(lined)], [apertureLayer], cfg);
    expect(errors.filter((e) => e.message.includes('Aperture'))).toHaveLength(0);
    expect(errors.filter((e) => e.message.startsWith('Spacing'))).toHaveLength(1);
  });

  it('a few-µm step in the outline is not a narrow passage', () => {
    // Merged font contours leave jogs like this one: a 7µm step on the top edge.
    const stepped: Polygon = {
      id: 's', layer: '0', holes: [],
      outer: [
        { x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 7 }, { x: 1000, y: 7 },
        { x: 1000, y: 1000 }, { x: 0, y: 1000 },
      ],
    };
    const errors = runDrc([normalize(stepped)], [apertureLayer], cfg);
    expect(errors).toHaveLength(0);
  });

  it('an acute emulsion wedge is still measured', () => {
    // A 30° notch, 600µm deep, cut into the top edge; it narrows below 150µm near its tip.
    const wedge: Polygon = {
      id: 'w', layer: '0', holes: [],
      outer: [
        { x: 0, y: 0 }, { x: 420, y: 0 }, { x: 500, y: 600 }, { x: 501, y: 600 },
        { x: 580, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 },
      ],
    };
    const errors = runDrc([normalize(wedge)], [apertureLayer], cfg);
    expect(errors.filter((e) => e.message.includes('Aperture'))).toHaveLength(0);
    const spacing = errors.filter((e) => e.message.startsWith('Spacing'));
    expect(spacing).toHaveLength(1);
    // The marker sits at the narrow spot near the tip, not halfway along the edges.
    expect(spacing[0].loc!.y).toBeGreaterThan(400);
  });

  it('a narrow opening beside a hole is still an aperture error', () => {
    const ring: Polygon = {
      id: 'f', layer: '0',
      outer: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }],
      holes: [[{ x: 100, y: 300 }, { x: 100, y: 700 }, { x: 700, y: 700 }, { x: 700, y: 300 }]],
    };
    const errors = runDrc([normalize(ring)], [apertureLayer], cfg);
    expect(errors.filter((e) => e.message.includes('Aperture'))).toHaveLength(1);
  });
});

describe('DRC edge cases', () => {
  it('empty shapes list returns no errors', () => {
    expect(runDrc([], [apertureLayer], cfg)).toHaveLength(0);
  });

  it('single shape with no aperture issues returns no errors', () => {
    expect(runDrc([rect(0, 0, 1000, 1000)], [apertureLayer], cfg)).toHaveLength(0);
  });

  it('caps findings per category (aperture 10, spacing/overlap 20)', () => {
    const shapes = Array.from({ length: 30 }, (_, i) =>
      rect(i * 50, 0, i * 50 + 40, 40, `s${i}`)  // tiny 40µm shapes, all close together
    );
    const errors = runDrc(shapes, [apertureLayer], cfg);
    expect(errors.filter((e) => e.message.startsWith('Aperture')).length).toBeLessThanOrEqual(10);
    expect(errors.filter((e) => e.shapeId2 !== undefined).length).toBeLessThanOrEqual(20);
    expect(errors.length).toBeLessThanOrEqual(30);
  });
});

function holed(id = 'h'): Polygon {
  return {
    id,
    outer: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }],
    holes: [
      [{ x: 100, y: 100 }, { x: 100, y: 300 }, { x: 300, y: 300 }, { x: 300, y: 100 }],
      [{ x: 500, y: 500 }, { x: 500, y: 700 }, { x: 700, y: 700 }, { x: 700, y: 500 }],
    ],
    layer: '0',
  };
}

describe('DRC minimum area', () => {
  it('flags small shapes with mm\u00b2 formatting', () => {
    const errs = runDrc([rect(0, 0, 500, 500)], [apertureLayer], { ...cfg, minAreaUm2: 1_000_000 }, 'mm');
    expect(errs.map((e) => e.message)).toContain('Area 0.2500 mm\u00b2 < 1.0000 mm\u00b2');
  });
  it('uses \u00b5m\u00b2 formatting in um mode', () => {
    const errs = runDrc([rect(0, 0, 500, 500)], [apertureLayer], { ...cfg, minAreaUm2: 300000 }, 'um');
    expect(errs.map((e) => e.message)).toContain('Area 250000\u00b5m\u00b2 < 300000\u00b5m\u00b2');
  });
  it('subtracts holes and passes large shapes; 0 disables', () => {
    expect(runDrc([rect(0, 0, 500, 500)], [apertureLayer], { ...cfg, minAreaUm2: 250000 })).toHaveLength(0);
    expect(runDrc([rect(0, 0, 500, 500)], [apertureLayer], cfg)).toHaveLength(0);
    const errs = runDrc([holed()], [apertureLayer], { ...cfg, minAreaUm2: 930000 });
    // 1e6 - 2 * 4e4 = 920000 um2 after subtracting both holes
    expect(errs.some((e) => e.message.startsWith('Area'))).toBe(true);
    expect(runDrc([holed()], [apertureLayer], { ...cfg, minAreaUm2: 910000 }).filter((e) => e.message.startsWith('Area'))).toHaveLength(0);
  });
});

describe('DRC minimum area location', () => {
  it('places the marker on the outline of a concave C-shape', () => {
    const c: Polygon = {
      id: 'c',
      outer: [
        { x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 100 }, { x: 100, y: 100 },
        { x: 100, y: 200 }, { x: 300, y: 200 }, { x: 300, y: 300 }, { x: 0, y: 300 },
      ],
      holes: [],
      layer: '0',
    };
    const errs = runDrc([c], [apertureLayer], { ...cfg, minAreaUm2: 1_000_000 }).filter((e) => e.message.startsWith('Area'));
    expect(errs).toHaveLength(1);
    expect(c.outer.some((p) => p.x === errs[0].loc.x && p.y === errs[0].loc.y)).toBe(true);
  });
  it('shows 1 um2 resolution and round-trips the input', async () => {
    const { UnitConverter } = await import('../../src/core/format');
    expect(UnitConverter.formatArea(1460, 'mm')).toBe('0.00146');
    expect(UnitConverter.formatArea(1500, 'mm')).toBe('0.0015');
    expect(UnitConverter.parseArea('0.00146', 'mm')).toBe(1460);
    expect(UnitConverter.parseArea(UnitConverter.formatArea(1460, 'mm'), 'mm')).toBe(1460);
  });
});

describe('DRC sharp corners', () => {
  const sharp = { ...cfg, minCornerAngleDeg: 30 };
  const tri: Polygon = {
    id: 't',
    outer: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 200 }],
    holes: [],
    layer: '0',
  };
  it('flags the acute vertex of a thin triangle', () => {
    const errs = runDrc([tri], [apertureLayer], sharp).filter((e) => e.message.startsWith('Sharp corner'));
    expect(errs).toHaveLength(1);
    expect(errs[0].message).toBe('Sharp corner 11\u00b0 < 30\u00b0');
    expect(errs[0].loc).toEqual({ x: 0, y: 0 });
  });
  it('is orientation independent', () => {
    const rev = { ...tri, outer: [...tri.outer].reverse() };
    expect(runDrc([rev], [apertureLayer], sharp).filter((e) => e.message.startsWith('Sharp'))).toHaveLength(1);
  });
  it('does not flag rectangles, circles or fillets', () => {
    const c = circleToPolygon(500, 500, 400);
    const r = rect(0, 0, 1000, 1000);
    const f = { ...r, outer: roundAllCorners(r.outer, 100).ring };
    for (const s of [r, c, f]) {
      expect(runDrc([s], [apertureLayer], sharp).filter((e) => e.message.startsWith('Sharp'))).toHaveLength(0);
    }
  });
  it('uses the opening angle at hole vertices', () => {
    // A square hole's opening has 270 degree corners: not sharp.
    expect(runDrc([holed()], [apertureLayer], sharp).filter((e) => e.message.startsWith('Sharp'))).toHaveLength(0);
  });
  it('threshold 0 disables', () => {
    expect(runDrc([tri], [apertureLayer], cfg).filter((e) => e.message.startsWith('Sharp'))).toHaveLength(0);
  });
});

describe('DRC error budget', () => {
  it('many sharp-corner findings do not suppress spacing findings', () => {
    const shapes: Polygon[] = [];
    for (let i = 0; i < 40; i++) {
      const dx = i * 5000;
      shapes.push({
        id: 't' + i,
        outer: [{ x: dx, y: 0 }, { x: dx + 1000, y: 0 }, { x: dx + 1000, y: 200 }],
        holes: [],
        layer: '0',
      });
    }
    shapes.push(rect(-2000, 0, -1900, 1000, 'a'), rect(-1800, 0, -1700, 1000, 'b'));
    const errs = runDrc(shapes, [apertureLayer], { ...cfg, minApertureUm: 10, minCornerAngleDeg: 30 });
    expect(errs.filter((e) => e.message.startsWith('Sharp')).length).toBeLessThanOrEqual(10);
    expect(errs.some((e) => e.message.startsWith('Spacing'))).toBe(true);
  });
});
