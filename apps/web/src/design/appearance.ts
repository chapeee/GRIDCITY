import { create } from 'zustand';
import { readStoredJson, writeStoredJson } from '../ui/browser-storage';
import { accents, neutrals } from './tokens';

/**
 * Appearance: a theme (the city's background and line colours), the UI font,
 * and optional overrides of the two global colours. Kept per browser. Status
 * colours (online, warning, alert) never change: their meaning is fixed.
 */

/** The colours a theme sets, used by the 2D panels and the 3D city alike. */
export interface ScenePalette {
  /** Fog and far background. */
  void: string;
  /** Page background and scene clear colour. */
  base: string;
  /** Panels. */
  surface: string;
  /** Floor grid lines and dark volumes. */
  grid: string;
  /** Every fourth floor grid line. */
  gridSection: string;
  /** Hairlines and panel borders. */
  line: string;
}

/**
 * Text and status colours for the 2D panels. Dark backgrounds use the design
 * tokens; a light background gets dark text and deeper shades of the same
 * three status colours, so they stay readable and keep their meaning.
 */
export interface Ink {
  text: string;
  textBright: string;
  muted: string;
  online: string;
  degraded: string;
  alert: string;
}

const DARK_INK: Ink = {
  text: neutrals.text,
  textBright: neutrals.textBright,
  muted: neutrals.muted,
  online: accents.online,
  degraded: accents.degraded,
  alert: accents.alert,
};

const LIGHT_INK: Ink = {
  text: '#1b2a33',
  textBright: '#0b1820',
  muted: '#5f6f79',
  online: '#0a7ea8',
  degraded: '#a86a00',
  alert: '#c8261c',
};

/** Relative luminance (0 black, 1 white) of a #rrggbb colour. */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function isLight(palette: ScenePalette): boolean {
  return palette.base.startsWith('#') && luminance(palette.base) > 0.4;
}

export function inkFor(palette: ScenePalette): Ink {
  return isLight(palette) ? LIGHT_INK : DARK_INK;
}

export const THEMES = {
  default: {
    label: 'Default',
    palette: {
      void: neutrals.void,
      base: neutrals.base,
      surface: neutrals.surface,
      grid: neutrals.grid,
      gridSection: neutrals.gridSection,
      line: neutrals.line,
    },
  },
  sun: {
    label: 'Sun',
    palette: {
      void: '#070302',
      base: '#0c0705',
      surface: '#1a100b',
      grid: '#2a160b',
      gridSection: '#5a3214',
      line: 'rgba(255, 190, 120, 0.22)',
    },
  },
  galaxy: {
    label: 'Galaxy',
    palette: {
      void: '#030208',
      base: '#070511',
      surface: '#120d22',
      grid: '#1b1238',
      gridSection: '#36246a',
      line: 'rgba(190, 160, 255, 0.22)',
    },
  },
  aurora: {
    label: 'Aurora',
    palette: {
      void: '#010604',
      base: '#040a08',
      surface: '#0a1713',
      grid: '#0c2a20',
      gridSection: '#145040',
      line: 'rgba(120, 255, 200, 0.2)',
    },
  },
} as const satisfies Record<string, { label: string; palette: ScenePalette }>;
export type ThemeId = keyof typeof THEMES;

export const FONTS = {
  system: {
    label: 'System',
    stack: "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif",
  },
  arial: { label: 'Arial', stack: 'Arial, Helvetica, sans-serif' },
  verdana: { label: 'Verdana', stack: 'Verdana, Geneva, sans-serif' },
  mono: {
    label: 'Mono',
    stack: "'IBM Plex Mono', ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace",
  },
} as const;
export type FontId = keyof typeof FONTS;

/** Background swatches: dark only. A light colour from the picker still gets dark text ({@link inkFor}). */
export const BACKGROUND_SWATCHES = [
  '#050708',
  '#000000',
  '#0c0705',
  '#070511',
  '#040a08',
  '#0a0f1f',
  '#101214',
  '#140a0e',
] as const;

/** Line swatches: the floor grid and the panel borders. */
export const LINE_SWATCHES = [
  '#123544',
  '#5a3214',
  '#36246a',
  '#145040',
  '#2e3338',
  '#1e3a5f',
  '#5a1f2a',
  '#46501c',
] as const;

export interface Appearance {
  theme: ThemeId;
  font: FontId;
  /** Overrides the theme's background, or null. */
  background: string | null;
  /** Overrides the theme's lines, or null. */
  lines: string | null;
}

export const DEFAULT_APPEARANCE: Appearance = {
  theme: 'default',
  font: 'system',
  background: null,
  lines: null,
};

const HEX = /^#[0-9a-f]{6}$/i;

/** Grid and border colours that show on a light background picked with the colour picker. */
const LIGHT_LINES = { grid: '#c3cfd7', gridSection: '#9fb2bf', line: 'rgba(30, 60, 80, 0.18)' };

function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b]
    .map((v) =>
      Math.round(Math.min(255, Math.max(0, v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/** `a` moved toward `b` by `t` (0..1). */
export function mix(a: string, b: string, t: number): string {
  const [x, y] = [rgb(a), rgb(b)];
  return toHex([0, 1, 2].map((i) => x[i]! + (y[i]! - x[i]!) * t) as [number, number, number]);
}

/** The colours in use: the theme, with the background and line overrides applied. */
export function resolvePalette(appearance: Appearance): ScenePalette {
  const palette: ScenePalette = { ...THEMES[appearance.theme].palette };
  if (appearance.background && HEX.test(appearance.background)) {
    const base = appearance.background;
    const light = luminance(base) > 0.4;
    palette.base = base;
    // The far fog is a shade darker than the floor either way; panels a touch lighter.
    palette.void = mix(base, '#000000', light ? 0.07 : 0.5);
    palette.surface = mix(base, '#ffffff', light ? 0.4 : 0.05);
    if (light !== isLight(THEMES[appearance.theme].palette) && !appearance.lines) {
      // Lines made for the other brightness would vanish: use the theme's lines of this brightness.
      const lines = light ? LIGHT_LINES : THEMES.default.palette;
      palette.grid = lines.grid;
      palette.gridSection = lines.gridSection;
      palette.line = lines.line;
    }
  }
  if (appearance.lines && HEX.test(appearance.lines)) {
    const section = appearance.lines;
    palette.gridSection = section;
    palette.grid = mix(section, palette.base, 0.45);
    if (isLight(palette)) {
      const [r, g, b] = rgb(mix(section, '#000000', 0.4));
      palette.line = `rgba(${r}, ${g}, ${b}, 0.35)`;
    } else {
      const [r, g, b] = rgb(mix(section, '#ffffff', 0.45));
      palette.line = `rgba(${r}, ${g}, ${b}, 0.3)`;
    }
  }
  return palette;
}

/** A stored value from an older version, or edited by hand, falls back field by field. */
export function sanitizeAppearance(value: unknown): Appearance {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<Appearance>;
  const colour = (c: unknown) => (typeof c === 'string' && HEX.test(c) ? c : null);
  return {
    theme: typeof v.theme === 'string' && v.theme in THEMES ? v.theme : DEFAULT_APPEARANCE.theme,
    font: typeof v.font === 'string' && v.font in FONTS ? v.font : DEFAULT_APPEARANCE.font,
    background: colour(v.background),
    lines: colour(v.lines),
  };
}

const STORAGE_KEY = 'preferences:appearance';

/**
 * The palette the 3D city reads when it builds its materials. The scene is
 * rebuilt when `version` changes, so plain reads are enough.
 */
export let scenePalette: ScenePalette = { ...THEMES.default.palette };
/** Text colours that read on the current background (3D labels use them too). */
export let sceneInk: Ink = DARK_INK;

/** Publishes the appearance as CSS variables and for the 3D city. */
export function applyAppearance(
  appearance: Appearance,
  root: HTMLElement = document.documentElement,
): void {
  scenePalette = resolvePalette(appearance);
  sceneInk = inkFor(scenePalette);
  root.style.colorScheme = isLight(scenePalette) ? 'light' : 'dark';
  const vars: Record<string, string> = {
    '--color-text': sceneInk.text,
    '--color-text-bright': sceneInk.textBright,
    '--color-muted': sceneInk.muted,
    '--color-online': sceneInk.online,
    '--color-degraded': sceneInk.degraded,
    '--color-alert': sceneInk.alert,
    '--color-void': scenePalette.void,
    '--color-base': scenePalette.base,
    '--color-surface': scenePalette.surface,
    '--color-grid': scenePalette.grid,
    '--color-grid-section': scenePalette.gridSection,
    '--color-line': scenePalette.line,
    '--font-ui': FONTS[appearance.font].stack,
  };
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
}

interface AppearanceStore extends Appearance {
  /** Bumped on every change; the 3D city rebuilds its colours on it. */
  version: number;
  setTheme(theme: ThemeId): void;
  setFont(font: FontId): void;
  setBackground(colour: string | null): void;
  setLines(colour: string | null): void;
}

export const useAppearance = create<AppearanceStore>()((set, get) => {
  const update = (patch: Partial<Appearance>) => {
    const next = sanitizeAppearance({ ...pick(get()), ...patch });
    writeStoredJson(STORAGE_KEY, next);
    applyAppearance(next);
    set({ ...next, version: get().version + 1 });
  };
  return {
    ...sanitizeAppearance(readStoredJson(STORAGE_KEY, DEFAULT_APPEARANCE)),
    version: 0,
    // A theme sets both colours; earlier overrides are dropped.
    setTheme: (theme) => update({ theme, background: null, lines: null }),
    setFont: (font) => update({ font }),
    setBackground: (background) => update({ background }),
    setLines: (lines) => update({ lines }),
  };
});

function pick(s: Appearance): Appearance {
  return { theme: s.theme, font: s.font, background: s.background, lines: s.lines };
}
