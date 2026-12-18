/**
 * Bars per category: grouped, stacked or percent, vertical or horizontal.
 * Each category carries data-oa-datum-key, so a comment can anchor to it
 * ({widgetId, key}, PRD §2 Comments).
 */

import { useMemo, useState } from 'react';
import { formatFor, formatValue } from '@open-artifact/dashboard/engine';
import { axisFormat, niceTicks, seriesColor, toSeries, truncate, useSize } from '../charts/common';
import { axisWidth, ChartBox, Legend, Tooltip, type TooltipState } from '../charts/parts';
import type { RowsValue, WidgetProps } from './types';

interface BarProps {
  x_key: string;
  y_keys: string[];
  series_key?: string;
  orientation?: 'vertical' | 'horizontal';
  mode?: 'grouped' | 'stacked' | 'percent';
  show_values?: boolean;
  show_legend?: boolean;
}

export function BarChart({ widget, value }: WidgetProps<RowsValue>) {
  const p = widget.props as unknown as BarProps;
  const [ref, size] = useSize<HTMLDivElement>();
  const [tip, setTip] = useState<TooltipState | null>(null);
  const data = useMemo(() => toSeries(value.rows, value.columns, p.x_key, p.y_keys, p.series_key), [value, p.x_key, p.y_keys, p.series_key]);
  const palette = widget.style?.palette;
  const mode = p.mode ?? 'grouped';
  const horizontal = p.orientation === 'horizontal';
  const yColumn = value.columns.find((c) => c.key === p.y_keys[0]);
  const valueFormat = mode === 'percent' ? { style: 'percent' as const } : (formatFor(yColumn, widget.style?.number_format) ?? { style: 'number' as const });
  const tickFormat = axisFormat(valueFormat);

  const n = data.categories.length;
  const totals = data.categories.map((_, i) => data.series.reduce((sum, s) => sum + Math.abs(s.values[i] ?? 0), 0));
  const shown = (si: number, i: number) => {
    const v = data.series[si]!.values[i] ?? 0;
    return mode === 'percent' ? (totals[i] ? v / totals[i]! : 0) : v;
  };

  // Extent of the value axis.
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < n; i++) {
    if (mode === 'grouped') {
      for (let s = 0; s < data.series.length; s++) {
        const v = shown(s, i);
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
    } else {
      let pos = 0;
      let neg = 0;
      for (let s = 0; s < data.series.length; s++) {
        const v = shown(s, i);
        if (v >= 0) pos += v;
        else neg += v;
      }
      lo = Math.min(lo, neg);
      hi = Math.max(hi, pos);
    }
  }
  if (mode === 'percent') hi = Math.max(hi, 1);
  const ticks = niceTicks(lo, hi, horizontal ? 4 : 5);
  const t0 = ticks[0]!;
  const t1 = ticks[ticks.length - 1]!;

  const width = size.width;
  const height = size.height;
  const catLabelWidth = horizontal ? Math.min(width * 0.35, Math.max(40, ...data.categories.map((c) => c.length * 6.6))) + 8 : 0;
  const margin = horizontal
    ? { top: 6, right: p.show_values ? 48 : 16, bottom: 22, left: catLabelWidth }
    : { top: p.show_values ? 18 : 8, right: 8, bottom: 26, left: axisWidth(ticks, tickFormat) };
  const plotW = Math.max(10, width - margin.left - margin.right);
  const plotH = Math.max(10, height - margin.top - margin.bottom);
  const valueLen = horizontal ? plotW : plotH;
  const catLen = horizontal ? plotH : plotW;
  const scale = (v: number) => ((v - t0) / (t1 - t0 || 1)) * valueLen;
  const band = catLen / Math.max(1, n);
  const inner = band * 0.72;
  const groups = mode === 'grouped' ? data.series.length : 1;
  const barThick = Math.max(1, inner / groups);
  const zero = scale(0);
  // Show every k-th category label so they don't collide.
  const labelWidth = Math.max(...data.categories.map((c) => Math.min(c.length, 14) * 6.6), 20);
  const every = horizontal ? Math.max(1, Math.ceil(14 / band)) : Math.max(1, Math.ceil((labelWidth + 8) / band));

  const rect = (cat: number, offset: number, from: number, to: number) => {
    const a = Math.min(from, to);
    const len = Math.abs(to - from);
    const c = cat * band + (band - inner) / 2 + offset;
    return horizontal
      ? { x: margin.left + a, y: margin.top + c, width: len, height: barThick }
      : { x: margin.left + c, y: margin.top + plotH - a - len, width: barThick, height: len };
  };

  const hover = (i: number, clientX: number, clientY: number, el: SVGElement) => {
    const box = el.ownerSVGElement?.getBoundingClientRect() ?? el.getBoundingClientRect();
    setTip({
      x: clientX - box.left,
      y: clientY - box.top,
      title: data.categories[i]!,
      rows: data.series.map((s, si) => ({
        label: s.label,
        color: seriesColor(si, palette),
        value: formatValue(mode === 'percent' ? shown(si, i) : s.values[i], valueFormat),
      })),
    });
  };

  return (
    <ChartBox
      label={widget.title ?? 'Bar chart'}
      legend={p.show_legend !== false ? <Legend items={data.series.map((s, i) => ({ label: s.label, color: seriesColor(i, palette) }))} /> : null}
    >
      <div ref={ref} className="oa-dash-plot" onMouseLeave={() => setTip(null)}>
        <svg width={width} height={height} role="img" aria-label={`${widget.title ?? 'Bar chart'}: ${n} categories`}>
          {/* grid and value axis */}
          {ticks.map((t) => {
            const at = scale(t);
            return horizontal ? (
              <g key={t}>
                <line className="oa-dash-gridline" x1={margin.left + at} x2={margin.left + at} y1={margin.top} y2={margin.top + plotH} />
                <text className="oa-dash-axis" x={margin.left + at} y={height - 6} textAnchor="middle">
                  {formatValue(t, tickFormat)}
                </text>
              </g>
            ) : (
              <g key={t}>
                <line className="oa-dash-gridline" x1={margin.left} x2={margin.left + plotW} y1={margin.top + plotH - at} y2={margin.top + plotH - at} />
                <text className="oa-dash-axis" x={margin.left - 6} y={margin.top + plotH - at + 4} textAnchor="end">
                  {formatValue(t, tickFormat)}
                </text>
              </g>
            );
          })}
          {data.categories.map((cat, i) => {
            let pos = 0;
            let neg = 0;
            return (
              <g
                key={`${cat}-${i}`}
                className="oa-dash-datum"
                data-oa-datum-key={String(data.rawCategories[i] ?? cat)}
                onMouseMove={(e) => hover(i, e.clientX, e.clientY, e.currentTarget)}
              >
                {/* a full-band target so thin bars are easy to hover */}
                <rect
                  className="oa-dash-hit"
                  {...(horizontal ? { x: margin.left, y: margin.top + i * band, width: plotW, height: band } : { x: margin.left + i * band, y: margin.top, width: band, height: plotH })}
                />
                {data.series.map((s, si) => {
                  const v = shown(si, i);
                  if (!v && v !== 0) return null;
                  let from: number;
                  let to: number;
                  let offset = 0;
                  if (mode === 'grouped') {
                    from = zero;
                    to = scale(v);
                    offset = si * barThick;
                  } else if (v >= 0) {
                    from = scale(pos);
                    pos += v;
                    to = scale(pos);
                  } else {
                    from = scale(neg);
                    neg += v;
                    to = scale(neg);
                  }
                  const r = rect(i, offset, from, to);
                  return <rect key={s.key} className="oa-dash-bar" {...r} rx={Math.min(3, barThick / 4)} style={{ fill: seriesColor(si, palette) }} />;
                })}
                {p.show_values && (mode === 'grouped' ? data.series : data.series.slice(-1)).map((s, si) => {
                  const total = mode === 'grouped' ? shown(si, i) : data.series.reduce((sum, _, k) => sum + shown(k, i), 0);
                  const end = scale(total);
                  const text = formatValue(total, tickFormat);
                  const c = i * band + (band - inner) / 2 + (mode === 'grouped' ? si * barThick : 0) + (mode === 'grouped' ? barThick : inner) / 2;
                  return horizontal ? (
                    <text key={s.key} className="oa-dash-value" x={margin.left + end + 4} y={margin.top + c + 4}>
                      {text}
                    </text>
                  ) : (
                    <text key={s.key} className="oa-dash-value" x={margin.left + c} y={margin.top + plotH - end - 4} textAnchor="middle">
                      {text}
                    </text>
                  );
                })}
                {i % every === 0 &&
                  (horizontal ? (
                    <text className="oa-dash-axis" x={margin.left - 6} y={margin.top + i * band + band / 2 + 4} textAnchor="end">
                      {truncate(cat, catLabelWidth - 10)}
                    </text>
                  ) : (
                    <text className="oa-dash-axis" x={margin.left + i * band + band / 2} y={height - 8} textAnchor="middle">
                      {truncate(cat, band * every - 2)}
                    </text>
                  ))}
              </g>
            );
          })}
          <line
            className="oa-dash-baseline"
            {...(horizontal ? { x1: margin.left + zero, x2: margin.left + zero, y1: margin.top, y2: margin.top + plotH } : { x1: margin.left, x2: margin.left + plotW, y1: margin.top + plotH - zero, y2: margin.top + plotH - zero })}
          />
        </svg>
        <Tooltip tip={tip} width={width} />
      </div>
    </ChartBox>
  );
}
