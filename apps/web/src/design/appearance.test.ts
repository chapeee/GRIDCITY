import { describe, expect, it } from 'vitest';
import {
  BACKGROUND_SWATCHES,
  DEFAULT_APPEARANCE,
  inkFor,
  isLight,
  luminance,
  mix,
  resolvePalette,
  sanitizeAppearance,
  THEMES,
  type Appearance,
} from './appearance';
import { neutrals } from './tokens';

const with_ = (patch: Partial<Appearance>): Appearance => ({ ...DEFAULT_APPEARANCE, ...patch });

describe('appearance', () => {
  it('uses the system font and the original colours by default', () => {
    expect(DEFAULT_APPEARANCE.font).toBe('system');
    const palette = resolvePalette(DEFAULT_APPEARANCE);
    expect(palette.base).toBe(neutrals.base);
    expect(palette.gridSection).toBe(neutrals.gridSection);
    expect(palette.line).toBe(neutrals.line);
  });

  it('has three extra themes besides the default, all dark', () => {
    expect(Object.keys(THEMES)).toEqual(['default', 'sun', 'galaxy', 'aurora']);
    for (const { palette } of Object.values(THEMES)) expect(isLight(palette)).toBe(false);
    for (const colour of BACKGROUND_SWATCHES) expect(luminance(colour)).toBeLessThan(0.05);
  });

  it('switches to dark text when a light colour is picked by hand', () => {
    const dark = inkFor(THEMES.default.palette);
    expect(dark.text).toBe(neutrals.text);
    const picked = resolvePalette(with_({ background: '#f1ede6' }));
    expect(isLight(picked)).toBe(true);
    const light = inkFor(picked);
    expect(luminance(light.text)).toBeLessThan(0.05);
    // The same three status hues, deeper so they read on the light background.
    expect(luminance(light.online)).toBeLessThan(luminance(dark.online));
    // Lines that show on it, and no black fog behind a light floor.
    expect(luminance(picked.gridSection)).toBeGreaterThan(0.2);
    expect(luminance(picked.void)).toBeGreaterThan(0.4);
  });

  it('derives the related colours from a chosen background and line colour', () => {
    const palette = resolvePalette(
      with_({ theme: 'galaxy', background: '#202020', lines: '#406080' }),
    );
    expect(palette.base).toBe('#202020');
    expect(palette.void).toBe('#101010');
    expect(palette.gridSection).toBe('#406080');
    expect(palette.grid).toBe(mix('#406080', '#202020', 0.45));
    expect(palette.line).toMatch(/^rgba\(\d+, \d+, \d+, 0\.3\)$/);
  });

  it('falls back field by field on a damaged stored value', () => {
    expect(
      sanitizeAppearance({ theme: 'neon', font: 'comic', background: 'red', lines: '#123456' }),
    ).toEqual({ theme: 'default', font: 'system', background: null, lines: '#123456' });
    expect(sanitizeAppearance(null)).toEqual(DEFAULT_APPEARANCE);
  });

  it('mixes colours', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mix('#102030', '#102030', 0.7)).toBe('#102030');
  });
});
