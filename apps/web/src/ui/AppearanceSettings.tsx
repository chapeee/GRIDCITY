import {
  BACKGROUND_SWATCHES,
  FONTS,
  LINE_SWATCHES,
  resolvePalette,
  THEMES,
  useAppearance,
  type FontId,
  type ThemeId,
} from '../design/appearance';
import { useEffect, useRef } from 'react';

/**
 * Settings → Appearance: a theme, the font, and the two global colours
 * (background, lines). Saved in this browser; status colours never change.
 */
export function AppearanceSettings() {
  const appearance = useAppearance();
  const palette = resolvePalette(appearance);
  const custom = appearance.background !== null || appearance.lines !== null;

  return (
    <fieldset className="settings-form appearance">
      <legend>Appearance</legend>

      <div className="appearance-row">
        <span className="appearance-label">Theme</span>
        <div className="appearance-themes">
          {(Object.keys(THEMES) as ThemeId[]).map((id) => {
            const theme = THEMES[id].palette;
            const selected = appearance.theme === id && !custom;
            return (
              <button
                key={id}
                type="button"
                className="appearance-theme"
                aria-pressed={selected}
                onClick={() => appearance.setTheme(id)}
              >
                <span
                  className="appearance-preview"
                  aria-hidden="true"
                  style={{
                    background: theme.base,
                    backgroundImage: `linear-gradient(${theme.gridSection} 1px, transparent 1px), linear-gradient(90deg, ${theme.gridSection} 1px, transparent 1px)`,
                    backgroundSize: '10px 10px',
                    borderColor: theme.line,
                  }}
                >
                  <span className="appearance-preview-dot" />
                </span>
                <span>{THEMES[id].label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="appearance-row">
        <span className="appearance-label">Font</span>
        <span className="segmented">
          {(Object.keys(FONTS) as FontId[]).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={appearance.font === id}
              style={{ fontFamily: FONTS[id].stack }}
              onClick={() => appearance.setFont(id)}
            >
              {FONTS[id].label}
            </button>
          ))}
        </span>
      </div>

      <Swatches
        label="Background"
        colours={BACKGROUND_SWATCHES}
        current={palette.base}
        onPick={appearance.setBackground}
      />
      <Swatches
        label="Lines"
        colours={LINE_SWATCHES}
        current={palette.gridSection}
        onPick={appearance.setLines}
      />

      <p className="settings-help">
        Saved in this browser. Status colours (healthy, warning, alert) stay the same in every
        theme.{' '}
        {custom && (
          <button
            type="button"
            className="link-button"
            onClick={() => appearance.setTheme(appearance.theme)}
          >
            Back to the {THEMES[appearance.theme].label} theme&apos;s colours
          </button>
        )}
      </p>
    </fieldset>
  );
}

/** Colour swatches only, no names; the last one picks any colour. */
function Swatches({
  label,
  colours,
  current,
  onPick,
}: {
  label: string;
  colours: readonly string[];
  current: string;
  onPick(colour: string): void;
}) {
  const known = colours.some((c) => c.toLowerCase() === current.toLowerCase());
  return (
    <div className="appearance-row" role="group" aria-label={label}>
      <span className="appearance-label">{label}</span>
      <div className="appearance-swatches">
        {colours.map((colour) => (
          <button
            key={colour}
            type="button"
            className="appearance-swatch"
            aria-label={colour}
            aria-pressed={colour.toLowerCase() === current.toLowerCase()}
            style={{ background: colour }}
            onClick={() => onPick(colour)}
          />
        ))}
        <CustomSwatch label={label} current={current} known={known} onPick={onPick} />
      </div>
    </div>
  );
}

/**
 * Any colour, with the browser's picker. Applied when the picker closes
 * (the change event), not on every drag step: each change rebuilds the city.
 */
function CustomSwatch({
  label,
  current,
  known,
  onPick,
}: {
  label: string;
  current: string;
  known: boolean;
  onPick(colour: string): void;
}) {
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    const commit = () => onPick(element.value);
    element.addEventListener('change', commit);
    return () => element.removeEventListener('change', commit);
  }, [current, onPick]);
  const chosen = !known && current.startsWith('#');
  return (
    <label
      className="appearance-swatch appearance-swatch-custom"
      data-selected={chosen || undefined}
      style={chosen ? { background: current } : undefined}
    >
      <input
        key={current}
        ref={input}
        type="color"
        aria-label={`${label}: any colour`}
        defaultValue={current.startsWith('#') ? current : '#000000'}
      />
    </label>
  );
}
