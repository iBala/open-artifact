/** Shares of a whole. Slices beyond max_slices are joined into "Other". */

import { useMemo, useState } from 'react';
import { formatFor, formatValue } from '@open-artifact/dashboard/engine';
import { seriesColor, useSize } from '../charts/common';
import { ChartBox, Legend, Tooltip, type TooltipState } from '../charts/parts';
import type { RowsValue, WidgetProps } from './types';

interface DonutProps {
  label_key: string;
  value_key: string;
  show_total?: boolean;
  max_slices?: number;
  show_legend?: boolean;
}

export interface Slice {
  key: string;
  label: string;
  value: number;
}

export function slices(rows: Array<Record<string, unknown>>, labelKey: string, valueKey: string, max: number): Slice[] {
  const sums = new Map<string, number>();
  for (const row of rows) {
    const label = row[labelKey] === null || row[labelKey] === undefined ? '—' : String(row[labelKey]);
    const v = Number(row[valueKey]);
    if (!Number.isFinite(v) || v <= 0) continue;
    sums.set(label, (sums.get(label) ?? 0) + v);
  }
  const sorted = [...sums.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ key: label, label, value }));
  if (sorted.length <= max) return sorted;
  const head = sorted.slice(0, max - 1);
  const other = sorted.slice(max - 1).reduce((s, x) => s + x.value, 0);
  return [...head, { key: '__other__', label: 'Other', value: other }];
}

function arc(cx: number, cy: number, r: number, inner: number, a0: number, a1: number): string {
  // A full circle can't be one arc: split it.
  if (a1 - a0 >= Math.PI * 2 - 1e-6) a1 = a0 + Math.PI * 2 - 1e-4;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const p = (radius: number, a: number) => `${(cx + radius * Math.sin(a)).toFixed(2)},${(cy - radius * Math.cos(a)).toFixed(2)}`;
  return `M${p(r, a0)}A${r},${r} 0 ${large} 1 ${p(r, a1)}L${p(inner, a1)}A${inner},${inner} 0 ${large} 0 ${p(inner, a0)}Z`;
}

export function DonutChart({ widget, value }: WidgetProps<RowsValue>) {
  const p = widget.props as unknown as DonutProps;
  const [ref, size] = useSize<HTMLDivElement>();
  const [tip, setTip] = useState<TooltipState | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const data = useMemo(() => slices(value.rows, p.label_key, p.value_key, p.max_slices ?? 8), [value, p.label_key, p.value_key, p.max_slices]);
  const palette = widget.style?.palette;
  const column = value.columns.find((c) => c.key === p.value_key);
  const format = formatFor(column, widget.style?.number_format) ?? { style: 'number' as const };
  const total = data.reduce((s, x) => s + x.value, 0);
  const width = size.width;
  const height = size.height;
  const r = Math.max(10, Math.min(width, height) / 2 - 6);
  const inner = r * 0.62;
  const cx = width / 2;
  const cy = height / 2;

  let angle = 0;
  return (
    <ChartBox
      label={widget.title ?? 'Donut chart'}
      legend={p.show_legend !== false ? <Legend items={data.map((s, i) => ({ label: s.label, color: seriesColor(i, palette) }))} /> : null}
    >
      <div ref={ref} className="oa-dash-plot" onMouseLeave={() => (setTip(null), setActive(null))}>
        <svg width={width} height={height} role="img" aria-label={`${widget.title ?? 'Donut'}: ${data.length} slices`}>
          {data.map((s, i) => {
            const a0 = angle;
            const a1 = angle + (total ? (s.value / total) * Math.PI * 2 : 0);
            angle = a1;
            return (
              <path
                key={s.key}
                className={`oa-dash-slice${active === s.key ? ' is-active' : ''}`}
                data-oa-datum-key={s.key}
                d={arc(cx, cy, r, inner, a0, a1)}
                style={{ fill: seriesColor(i, palette) }}
                onMouseMove={(e) => {
                  const box = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
                  setActive(s.key);
                  setTip({
                    x: e.clientX - box.left,
                    y: e.clientY - box.top,
                    title: s.label,
                    rows: [
                      { label: 'Value', value: formatValue(s.value, format) },
                      { label: 'Share', value: formatValue(total ? s.value / total : null, { style: 'percent', decimals: 1 }) },
                    ],
                  });
                }}
              />
            );
          })}
          {p.show_total !== false && (
            <g className="oa-dash-donut-total">
              <text x={cx} y={cy + 2} textAnchor="middle" className="oa-dash-donut-value">
                {formatValue(total, format.style === 'number' || format.style === 'currency' ? { ...format, compact: true } : format)}
              </text>
              <text x={cx} y={cy + 18} textAnchor="middle" className="oa-dash-axis">
                Total
              </text>
            </g>
          )}
        </svg>
        <Tooltip tip={tip} width={width} />
      </div>
    </ChartBox>
  );
}
