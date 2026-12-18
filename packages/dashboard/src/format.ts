/**
 * Number and date formatting, deterministic and the same on server and
 * browser (no Intl, whose output varies with the ICU build). Used by widgets,
 * read_dashboard and headline_summary.
 */

import type { Column, Format } from './schema.js';

const SYMBOLS: Record<string, string> = { INR: '₹', USD: '$', EUR: '€', GBP: '£', JPY: '¥', CNY: '¥', AUD: 'A$', CAD: 'C$', SGD: 'S$', AED: 'AED ' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const EMPTY_VALUE = '—';

function group(intPart: string, indian: boolean): string {
  if (!indian) return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (intPart.length <= 3) return intPart;
  const last3 = intPart.slice(-3);
  const rest = intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

function fixed(n: number, decimals: number | undefined, trim: boolean): string {
  const d = decimals ?? (Number.isInteger(n) ? 0 : 2);
  let s = n.toFixed(d);
  if (trim && decimals === undefined && s.includes('.')) s = s.replace(/\.?0+$/, '');
  return s;
}

function plainNumber(abs: number, decimals: number | undefined, indian: boolean): string {
  const s = fixed(abs, decimals, true);
  const [i, f] = s.split('.');
  return group(i!, indian) + (f ? `.${f}` : '');
}

function compactNumber(abs: number, decimals: number | undefined, indian: boolean): string {
  const steps = indian
    ? [
        { at: 1e7, suffix: ' Cr' },
        { at: 1e5, suffix: ' L' },
      ]
    : [
        { at: 1e12, suffix: 'T' },
        { at: 1e9, suffix: 'B' },
        { at: 1e6, suffix: 'M' },
        { at: 1e3, suffix: 'K' },
      ];
  for (const step of steps) {
    if (abs >= step.at) {
      const scaled = abs / step.at;
      const d = decimals ?? (scaled >= 100 ? 0 : 1);
      let s = scaled.toFixed(d);
      if (decimals === undefined) s = s.replace(/\.0+$/, '');
      return group(s.split('.')[0]!, indian) + (s.includes('.') ? `.${s.split('.')[1]}` : '') + step.suffix;
    }
  }
  return plainNumber(abs, decimals ?? (Number.isInteger(abs) ? 0 : 2), indian);
}

function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function formatDate(value: unknown, withTime: boolean): string {
  if (typeof value !== 'string' && typeof value !== 'number') return String(value);
  const m = typeof value === 'string' ? value.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?(?:[T ](\d{2}):(\d{2}))?/) : null;
  if (m) {
    const month = MONTHS[Number(m[2]) - 1] ?? m[2];
    if (!m[3]) return `${month} ${m[1]}`;
    const date = `${Number(m[3])} ${month} ${m[1]}`;
    return withTime && m[4] ? `${date}, ${m[4]}:${m[5]}` : date;
  }
  return String(value);
}

/** The format for a value: the widget's, else the column's, else plain. */
export function formatFor(column: Pick<Column, 'type' | 'format' | 'currency' | 'unit'> | undefined, override?: Format): Format | undefined {
  if (override) return override;
  if (!column) return undefined;
  if (column.format) return column.format.currency || !column.currency ? column.format : { ...column.format, currency: column.currency };
  if (column.currency) return { style: 'currency', currency: column.currency };
  if (column.type === 'date') return { style: 'date' };
  if (column.type === 'datetime') return { style: 'datetime' };
  if (column.unit) return { style: 'number', suffix: ` ${column.unit}` };
  return undefined;
}

/** A value as text, e.g. 42000000 with {style:'currency', currency:'INR', compact:true} → "₹4.2 Cr". */
export function formatValue(value: unknown, format?: Format): string {
  if (value === null || value === undefined || value === '') return EMPTY_VALUE;
  const style = format?.style ?? (typeof value === 'number' ? 'number' : 'text');
  const wrap = (s: string) => `${format?.prefix ?? ''}${s}${format?.suffix ?? ''}`;
  if (style === 'date' || style === 'datetime') return wrap(formatDate(value, style === 'datetime'));
  if (style === 'text' || typeof value === 'boolean') return wrap(String(value));
  const n = toNumber(value);
  if (n === null) return wrap(String(value));
  const currency = format?.currency;
  const indian = currency === 'INR';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (style === 'percent') {
    const pct = abs * 100;
    return wrap(`${sign}${fixed(pct, format?.decimals ?? (pct >= 10 || Number.isInteger(pct) ? 0 : 1), false)}%`);
  }
  const body = format?.compact ? compactNumber(abs, format?.decimals, indian) : plainNumber(abs, format?.decimals, indian);
  if (style === 'currency' && currency) {
    const symbol = SYMBOLS[currency] ?? `${currency} `;
    return wrap(`${sign}${symbol}${body}`);
  }
  return wrap(`${sign}${body}`);
}

/** A change as text: "+12%", "-3.4%", or with format for absolute changes, "+1,240". */
export function formatChange(change: number | null, kind: 'percent' | 'absolute', format?: Format): string | null {
  if (change === null || !Number.isFinite(change)) return null;
  const sign = change > 0 ? '+' : change < 0 ? '-' : '';
  if (kind === 'percent') {
    const pct = Math.abs(change * 100);
    const text = pct >= 10 || Number.isInteger(pct) ? pct.toFixed(0) : pct.toFixed(1);
    return `${text === '0' ? '' : sign}${text}%`;
  }
  return `${sign}${formatValue(Math.abs(change), format)}`;
}

/** 12345 → "12,345". */
export function thousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
