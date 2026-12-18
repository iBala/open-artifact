/**
 * Lines (and filled, optionally stacked, areas) over an ordered axis. Long
 * series are thinned to about one point per two pixels for drawing; the
 * tooltip still reads the real rows.
 */

import { useMemo, useState, type MouseEvent } from 'react';
import { formatFor, formatValue } from '@open-artifact/dashboard/engine';
import { axisFormat, downsample, niceTicks, seriesColor, toSeries, truncate, useSize } from '../charts/common';
import { axisWidth, ChartBox, Legend, Tooltip, type TooltipState } from '../charts/parts';
import type { RowsValue, WidgetProps } from './types';

interface LineProps {
  x_key: string;
  y_keys: string[];
  series_key?: string;
  curve?: 'linear' | 'smooth' | 'step';
  show_points?: boolean;
  stacked?: boolean;
  show_legend?: boolean;
}

type Pt = [number, number];

/** An SVG path through points; gaps (null) break the line. */
export function linePath(points: Array<Pt | null>, curve: 'linear' | 'smooth' | 'step'): string {
  const runs: Pt[][] = [];
  let run: Pt[] = [];
  for (const p of points) {
    if (p) run.push(p);
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  }
  if (run.length) runs.push(run);
  return runs
    .map((r) => {
      let d = `M${r[0]![0].toFixed(1)},${r[0]![1].toFixed(1)}`;
      for (let i = 1; i < r.length; i++) {
        const [x, y] = r[i]!;
        const [px, py] = r[i - 1]!;
        if (curve === 'step') {
          const mx = (px + x) / 2;
          d += `H${mx.toFixed(1)}V${y.toFixed(1)}H${x.toFixed(1)}`;
        } else if (curve === 'smooth') {
          // Catmull-Rom to Bézier, tension 0.5, clamped so it does not overshoot much.
          const p0 = r[i - 2] ?? r[i - 1]!;
          const p3 = r[i + 1] ?? r[i]!;
          const c1x = px + (x - p0[0]) / 6;
          const c1y = py + (y - p0[1]) / 6;
          const c2x = x - (p3[0] - px) / 6;
          const c2y = y - (p3[1] - py) / 6;
          d += `C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${x.toFixed(1)},${y.toFixed(1)}`;
        } else {
          d += `L${x.toFixed(1)},${y.toFixed(1)}`;
        }
      }
      return d;
    })
    .join('');
}

export function LineChart({ widget, value }: WidgetProps<RowsValue>) {
  const p = widget.props as unknown as LineProps;
  const area = widget.type === 'area';
  const stacked = area && p.stacked !== false;
  const curve = p.curve ?? 'linear';
  const [ref, size] = useSize<HTMLDivElement>();
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [tip, setTip] = useState<TooltipState | null>(null);
  const data = useMemo(() => toSeries(value.rows, value.columns, p.x_key, p.y_keys, p.series_key), [value, p.x_key, p.y_keys, p.series_key]);
  const palette = widget.style?.palette;
  const yColumn = value.columns.find((c) => c.key === p.y_keys[0]);
  const valueFormat = formatFor(yColumn, widget.style?.number_format) ?? { style: 'number' as const };
  const tickFormat = axisFormat(valueFormat);
  const n = data.categories.length;

  // Stacked areas draw cumulative values.
  const drawn = useMemo(() => {
    if (!stacked) return data.series.map((s) => s.values);
    const acc = new Array<number>(n).fill(0);
    return data.series.map((s) =>
      s.values.map((v, i) => {
        acc[i]! += v ?? 0;
        return acc[i]!;
      }),
    );
  }, [data, stacked, n]);

  let lo = area ? 0 : Infinity;
  let hi = area ? 0 : -Infinity;
  for (const values of drawn) {
    for (const v of values) {
      if (v === null) continue;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  if (!Number.isFinite(lo)) {
    lo = 0;
    hi = 1;
  }
  const ticks = niceTicks(Math.min(lo, area ? 0 : lo), hi, 5);
  const t0 = ticks[0]!;
  const t1 = ticks[ticks.length - 1]!;

  const width = size.width;
  const height = size.height;
  const margin = { top: 8, right: 12, bottom: 26, left: axisWidth(ticks, tickFormat) };
  const plotW = Math.max(10, width - margin.left - margin.right);
  const plotH = Math.max(10, height - margin.top - margin.bottom);
  const xAt = (i: number) => margin.left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const yAt = (v: number) => margin.top + plotH - ((v - t0) / (t1 - t0 || 1)) * plotH;
  const keep = useMemo(() => downsample(drawn[0] ?? [], Math.max(3, Math.floor(plotW / 2))), [drawn, plotW]);

  const labelEvery = Math.max(1, Math.ceil((n * 64) / plotW));

  const onMove = (e: MouseEvent<SVGSVGElement>) => {
    if (!n) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - box.left;
    const i = Math.max(0, Math.min(n - 1, Math.round(((x - margin.left) / plotW) * (n - 1))));
    setHoverIndex(i);
    setTip({
      x,
      y: e.clientY - box.top,
      title: data.categories[i]!,
      rows: data.series.map((s, si) => ({ label: s.label, color: seriesColor(si, palette), value: formatValue(s.values[i], valueFormat) })),
    });
  };

  return (
    <ChartBox
      label={widget.title ?? (area ? 'Area chart' : 'Line chart')}
      legend={p.show_legend !== false ? <Legend items={data.series.map((s, i) => ({ label: s.label, color: seriesColor(i, palette) }))} /> : null}
    >
      <div ref={ref} className="oa-dash-plot" onMouseLeave={() => (setTip(null), setHoverIndex(null))}>
        <svg width={width} height={height} role="img" aria-label={`${widget.title ?? 'Chart'}: ${data.series.length} series, ${n} points`} onMouseMove={onMove}>
          {ticks.map((t) => (
            <g key={t}>
              <line className="oa-dash-gridline" x1={margin.left} x2={margin.left + plotW} y1={yAt(t)} y2={yAt(t)} />
              <text className="oa-dash-axis" x={margin.left - 6} y={yAt(t) + 4} textAnchor="end">
                {formatValue(t, tickFormat)}
              </text>
            </g>
          ))}
          {data.categories.map((cat, i) =>
            i % labelEvery === 0 ? (
              <text key={`${cat}-${i}`} className="oa-dash-axis" x={xAt(i)} y={height - 8} textAnchor={i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle'}>
                {truncate(cat, labelEvery * (plotW / Math.max(1, n - 1)) - 6)}
              </text>
            ) : null,
          )}
          {/* areas first, back to front, so lines sit on top */}
          {area &&
            drawn
              .map((values, si) => {
                const below = stacked && si > 0 ? drawn[si - 1]! : null;
                const top = keep.map((i) => (values[i] === null ? null : ([xAt(i), yAt(values[i]!)] as Pt)));
                const bottom = keep
                  .slice()
                  .reverse()
                  .map((i) => [xAt(i), yAt(below ? (below[i] ?? 0) : Math.max(t0, 0))] as Pt);
                const d = `${linePath(top, curve)}${linePath(bottom, curve).replace(/^M/, 'L')}Z`;
                return <path key={`a-${si}`} className="oa-dash-area" d={d} style={{ fill: seriesColor(si, palette) }} />;
              })
              .reverse()}
          {drawn.map((values, si) => (
            <path
              key={`l-${si}`}
              className="oa-dash-line"
              d={linePath(
                keep.map((i) => (values[i] === null ? null : [xAt(i), yAt(values[i]!)])),
                curve,
              )}
              style={{ stroke: seriesColor(si, palette) }}
            />
          ))}
          {p.show_points &&
            drawn.map((values, si) =>
              keep.map((i) =>
                values[i] === null ? null : <circle key={`p-${si}-${i}`} className="oa-dash-point" cx={xAt(i)} cy={yAt(values[i]!)} r={2.5} style={{ fill: seriesColor(si, palette) }} />,
              ),
            )}
          {hoverIndex !== null && (
            <g data-oa-datum-key={String(data.rawCategories[hoverIndex] ?? '')}>
              <line className="oa-dash-guide" x1={xAt(hoverIndex)} x2={xAt(hoverIndex)} y1={margin.top} y2={margin.top + plotH} />
              {drawn.map((values, si) =>
                values[hoverIndex] === null ? null : <circle key={si} className="oa-dash-point is-active" cx={xAt(hoverIndex)} cy={yAt(values[hoverIndex]!)} r={3.5} style={{ fill: seriesColor(si, palette) }} />,
              )}
            </g>
          )}
        </svg>
        <Tooltip tip={tip} width={width} />
      </div>
    </ChartBox>
  );
}
