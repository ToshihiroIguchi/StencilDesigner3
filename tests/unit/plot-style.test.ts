import { describe, it, expect } from 'vitest';
import { contrastOnWhite, fillTint, isLayerShown, paperColor } from '../../src/core/plot-style';
import { defaultLayers } from '../../src/types';

describe('paperColor', () => {
  it.each(['#ffffff', '#aabbdd', '#ffff00', '#00ff00'])('makes %s readable on white paper', (color) => {
    expect(contrastOnWhite(paperColor(color))).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps colours that are already readable', () => {
    expect(paperColor('#0000ff')).toBe('#0000ff');
  });

  it('keeps the hue when darkening', () => {
    expect(paperColor('#ffff00')).toMatch(/^#([0-9a-f]{2})\1(00)$/);
  });

  it('prints everything black in monochrome', () => {
    expect(paperColor('#ff0000', 'mono')).toBe('#000000');
  });
});

describe('fillTint', () => {
  it('is much paler than the line colour', () => {
    expect(contrastOnWhite(fillTint('#0000ff'))).toBeLessThan(1.5);
    expect(contrastOnWhite(fillTint('#ffffff'))).toBeGreaterThan(1);
  });

  it('is grey in monochrome', () => {
    expect(fillTint('#ff0000', 'mono')).toBe('#d9d9d9');
  });
});

describe('isLayerShown', () => {
  const layers = new Map(defaultLayers().map((l) => [l.name, l]));

  it('treats a layer missing from the table as shown', () => {
    expect(isLayerShown(layers, 'MISSING')).toBe(true);
    expect(isLayerShown(layers, '0')).toBe(true);
    expect(isLayerShown(new Map([['0', { ...layers.get('0')!, visible: false }]]), '0')).toBe(false);
  });
});
