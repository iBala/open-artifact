/**
 * The dashboard's own settings: title, description, export, and its theme
 * tokens (set_theme merges, so each control changes one token). There is no
 * CSS here on purpose (PRD §1 Theme).
 */

import type { DashboardOp, DashboardStructure, ThemeOverride } from '@open-artifact/dashboard';
import { dashboardTheme } from '../theme';
import { CommitInput, humanize } from './SchemaForm';

const CHOICES = {
  mode: ['auto', 'light', 'dark'],
  font_family: ['system', 'inter', 'serif', 'mono', 'rounded'],
  scale: ['sm', 'md', 'lg'],
  radius: ['none', 'sm', 'md', 'lg'],
  density: ['compact', 'comfortable', 'spacious'],
  chart_style: ['flat', 'soft', 'outlined'],
} as const;

const COLORS = ['accent', 'positive', 'negative', 'warning'] as const;

export interface ThemePanelProps {
  structure: DashboardStructure;
  submit: (ops: DashboardOp[]) => boolean;
  appTheme: 'light' | 'dark';
}

export function ThemePanel({ structure, submit, appTheme }: ThemePanelProps) {
  const theme = structure.theme;
  const resolved = dashboardTheme(theme, undefined, appTheme).tokens;
  const setTheme = (patch: ThemeOverride) => submit([{ op: 'set_theme', theme: patch }]);

  return (
    <div className="oa-dash-panel" aria-label="Dashboard settings">
      <div className="oa-dash-panel-head">
        <strong>Dashboard</strong>
      </div>
      <div className="oa-dash-form">
        <div className="oa-dash-form-row">
          <label className="oa-dash-form-label" htmlFor="oa-d-title">
            Title
          </label>
          <CommitInput id="oa-d-title" value={structure.title} onCommit={(t) => t.trim() && submit([{ op: 'rename', title: t }])} />
        </div>
        <div className="oa-dash-form-row">
          <label className="oa-dash-form-label" htmlFor="oa-d-desc">
            Description
          </label>
          <CommitInput id="oa-d-desc" multiline value={structure.meta.description} onCommit={(t) => submit([{ op: 'set_meta', description: t }])} />
        </div>
        <div className="oa-dash-form-row is-inline">
          <input
            id="oa-d-export"
            type="checkbox"
            checked={structure.settings.export_allowed}
            onChange={(e) => submit([{ op: 'set_settings', export_allowed: e.target.checked }])}
          />
          <label className="oa-dash-form-label" htmlFor="oa-d-export">
            Viewers may export data as CSV
          </label>
        </div>
      </div>

      <details className="oa-dash-panel-group" open>
        <summary>Theme</summary>
        <div className="oa-dash-form">
          {(Object.keys(CHOICES) as Array<keyof typeof CHOICES>).map((key) => (
            <div key={key} className="oa-dash-form-row">
              <label className="oa-dash-form-label" htmlFor={`oa-t-${key}`}>
                {humanize(key)}
              </label>
              <select
                id={`oa-t-${key}`}
                className="oa-dash-input"
                value={(theme[key] as string | undefined) ?? ''}
                onChange={(e) => {
                  if (e.target.value) return setTheme({ [key]: e.target.value } as ThemeOverride);
                  // Back to the default: the token has to leave the overrides.
                  const rest: ThemeOverride = { ...theme };
                  delete rest[key];
                  submit([{ op: 'set_theme', theme: rest, replace: true }]);
                }}
              >
                <option value="">Default ({key === 'mode' ? 'auto' : String(resolved[key])})</option>
                {CHOICES[key].map((v) => (
                  <option key={v} value={v}>
                    {humanize(v)}
                  </option>
                ))}
              </select>
            </div>
          ))}
          {COLORS.map((key) => {
            const own = theme.colors?.[key];
            const shown = own && own.startsWith('#') ? own.slice(0, 7) : resolved.colors[key].slice(0, 7);
            return (
              <div key={key} className="oa-dash-form-row is-inline">
                <input
                  id={`oa-t-${key}`}
                  type="color"
                  value={shown}
                  onChange={(e) => setTheme({ colors: { [key]: e.target.value } })}
                />
                <label className="oa-dash-form-label" htmlFor={`oa-t-${key}`}>
                  {humanize(key)} colour{own ? '' : ' (default)'}
                </label>
                {own && (
                  <button
                    type="button"
                    className="oa-dash-link"
                    onClick={() => {
                      const colors = { ...theme.colors };
                      delete colors[key];
                      submit([{ op: 'set_theme', theme: { ...theme, colors }, replace: true }]);
                    }}
                  >
                    Reset
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </details>
    </div>
  );
}
