/** One number with its change and a sparkline; and a row of numbers. */

import type { KpiValue, WidgetValue } from '@open-artifact/dashboard/engine';
import { formatValue } from '@open-artifact/dashboard/engine';
import { linePath } from './LineChart';
import type { WidgetProps } from './types';

export function Sparkline({ values, width = 120, height = 32 }: { values: Array<number | null>; width?: number; height?: number }) {
  const present = values.filter((v): v is number => v !== null);
  if (present.length < 2) return null;
  const lo = Math.min(...present);
  const hi = Math.max(...present);
  const x = (i: number) => (i / (values.length - 1)) * (width - 4) + 2;
  const y = (v: number) => height - 3 - ((v - lo) / (hi - lo || 1)) * (height - 6);
  const points = values.map((v, i) => (v === null ? null : ([x(i), y(v)] as [number, number])));
  return (
    <svg className="oa-dash-sparkline" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <path d={linePath(points, 'linear')} />
    </svg>
  );
}

function Change({ text, good }: { text: string | null; good: boolean | null }) {
  if (!text) return null;
  const tone = good === null ? 'is-flat' : good ? 'is-good' : 'is-bad';
  return <span className={`oa-dash-change ${tone}`}>{text}</span>;
}

export function Kpi({ widget, value }: WidgetProps<KpiValue>) {
  const p = widget.props as { sparkline?: boolean; target?: number };
  return (
    <div className="oa-dash-kpi">
      <div className="oa-dash-kpi-value" data-testid="kpi-value">
        {value.text}
      </div>
      <div className="oa-dash-kpi-meta">
        <Change text={value.change_text} good={value.good} />
        {value.previous !== null && <span className="oa-dash-kpi-vs">vs {formatValue(value.previous, { style: 'number', compact: true })}</span>}
        {p.target !== undefined && <span className="oa-dash-kpi-vs">Target {formatValue(p.target, { style: 'number', compact: true })}</span>}
      </div>
      {p.sparkline !== false && value.sparkline.length >= 2 && <Sparkline values={value.sparkline} />}
    </div>
  );
}

export function KpiRow({ value }: WidgetProps<Extract<WidgetValue, { kind: 'kpi_row' }>>) {
  return (
    <div className="oa-dash-kpi-row">
      {value.items.map((item, i) => (
        <div key={`${item.label}-${i}`} className="oa-dash-kpi-item">
          <div className="oa-dash-kpi-label">{item.label}</div>
          <div className="oa-dash-kpi-value is-small">{item.text}</div>
          <Change text={item.change_text} good={item.good} />
        </div>
      ))}
    </div>
  );
}
