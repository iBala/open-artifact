/**
 * Appearance settings: color mode (System / Light / Dark) and visual theme
 * (Linear, Pure Mono, Cupertino, Classic). Changes apply immediately across
 * the workspace, docs, decks, and dashboards, and persist in localStorage.
 */

import { THEME_STYLES, useTheme, type ThemePreference } from '../theme.jsx';

const MODE_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export function AppearanceSettings() {
  const { preference, setPreference, style, setStyle } = useTheme();

  return (
    <section className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3">
            Appearance
          </h2>
          <p className="mt-1 text-[12.5px] text-ink-3">
            Choose a theme and color mode for your workspace, docs, and dashboards.
          </p>
        </div>

        <div
          role="radiogroup"
          aria-label="Color mode"
          className="inline-flex rounded-[--radius-sm] border border-line bg-sunken p-[2px]"
        >
          {MODE_OPTIONS.map((opt) => {
            const active = preference === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setPreference(opt.value)}
                className={[
                  'rounded-[4px] px-2.5 py-1 text-[12px] font-medium transition-colors',
                  active
                    ? 'bg-surface text-ink shadow-[0_1px_2px_rgb(0_0_0_/_0.06)] ring-1 ring-line'
                    : 'text-ink-2 hover:text-ink',
                ].join(' ')}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div
        role="radiogroup"
        aria-label="Interface theme"
        className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2"
      >
        {THEME_STYLES.map((option) => {
          const selected = style === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => setStyle(option.id)}
              className={[
                'group flex flex-col rounded-[--radius] border p-3 text-left transition-colors',
                selected
                  ? 'border-accent bg-surface ring-1 ring-accent'
                  : 'border-line bg-surface hover:border-ink-3',
              ].join(' ')}
            >
              {/* Miniature workspace + artifact preview */}
              <div
                className="flex h-14 w-full overflow-hidden rounded-[6px] border"
                style={{
                  background: option.preview.canvas,
                  borderColor: option.preview.line,
                }}
              >
                <div
                  className="flex w-[30%] flex-col gap-1.5 border-r p-2"
                  style={{
                    background: option.preview.sidebar,
                    borderColor: option.preview.line,
                  }}
                >
                  <span
                    className="h-1.5 w-8 rounded-sm opacity-75"
                    style={{ background: option.preview.ink }}
                  />
                  <span
                    className="h-1.5 w-10 rounded-sm opacity-20"
                    style={{ background: option.preview.ink }}
                  />
                  <span
                    className="h-1.5 w-7 rounded-sm opacity-20"
                    style={{ background: option.preview.ink }}
                  />
                </div>
                <div className="flex flex-1 flex-col justify-between p-2">
                  <div className="flex items-center justify-between">
                    <span
                      className="h-2 w-16 rounded-sm"
                      style={{ background: option.preview.ink }}
                    />
                    <span
                      className="h-3 w-8 rounded-[3px]"
                      style={{ background: option.preview.accent }}
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span
                      className="h-1.5 flex-1 rounded-sm opacity-15"
                      style={{ background: option.preview.ink }}
                    />
                    <span
                      className="h-1.5 w-10 rounded-sm opacity-35"
                      style={{ background: option.preview.accent }}
                    />
                  </div>
                </div>
              </div>

              <div className="mt-2.5 flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-ink">{option.name}</span>
                {selected && (
                  <span className="rounded-full bg-accent-wash px-2 py-0.5 text-[11px] font-medium text-accent">
                    Active
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-[12px] leading-snug text-ink-3">{option.description}</p>
            </button>
          );
        })}
      </div>
    </section>
  );
}
