/** Pieces every chart draws: the legend, the tooltip and the value axis. */

import type { ReactNode } from 'react';
import { formatValue, type Format } from '@open-artifact/dashboard/engine';
import { textWidth } from './common';

export function Legend({ items }: { items: Array<{ label: string; color: string }> }) {
  if (items.length < 2) return null;
  return (
    <ul className="oa-dash-legend" aria-label="Legend">
      {items.map((item) => (
        <li key={item.label}>
          <span className="oa-dash-swatch" style={{ background: item.color }} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

export interface TooltipState {
  x: number;
  y: number;
  title: string;
  rows: Array<{ label: string; value: string; color?: string }>;
}

export function Tooltip({ tip, width }: { tip: TooltipState | null; width: number }) {
  if (!tip) return null;
  // Flip to the left of the pointer near the right edge.
  const left = tip.x > width - 180 ? Math.max(0, tip.x - 172) : tip.x + 12;
  return (
    <div className="oa-dash-tooltip" role="status" style={{ left, top: Math.max(0, tip.y - 8) }}>
      <div className="oa-dash-tooltip-title">{tip.title}</div>
      {tip.rows.map((row) => (
        <div key={row.label} className="oa-dash-tooltip-row">
          {row.color && <span className="oa-dash-swatch" style={{ background: row.color }} />}
          <span className="oa-dash-tooltip-label">{row.label}</span>
          <span className="oa-dash-tooltip-value">{row.value}</span>
        </div>
      ))}
    </div>
  );
}

/** The width the value-axis labels need. */
export function axisWidth(ticks: number[], format: Format): number {
  return Math.ceil(Math.max(...ticks.map((t) => textWidth(formatValue(t, format))), 16)) + 10;
}

export function ChartBox({ children, legend, label }: { children: ReactNode; legend?: ReactNode; label: string }) {
  return (
    <figure className="oa-dash-chart" aria-label={label}>
      {children}
      {legend}
    </figure>
  );
}
