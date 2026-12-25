/**
 * Cell value display formatting: numbers, currency (USD, INR with Indian grouping
 * & Lakh/Crore compact, EUR, GBP), percent, accounting, and Excel 1900 serial dates.
 */

import type { NumberFormat } from './schema.js';

const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);
const MS_PER_DAY = 86_400_000;

/** Convert an Excel 1900-system serial number to a UTC Date (timezone-neutral). */
export function serialToUtcDate(serial: number): Date {
  // Excel's Lotus 1-2-3 leap-year bug treats serial 60 as 1900-02-29; serials >= 61 are offset by 1 day from 1899-12-31.
  const ms = EXCEL_EPOCH_MS + Math.round(serial * MS_PER_DAY);
  return new Date(ms);
}

/** Convert a YYYY-MM-DD calendar date to an Excel 1900-system serial number. */
export function isoDateToSerial(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Math.round((ms - EXCEL_EPOCH_MS) / MS_PER_DAY);
}

const CURRENCY_SYMBOL: Record<NonNullable<NumberFormat['currency']>, string> = {
  USD: '$',
  INR: '₹',
  EUR: '€',
  GBP: '£',
};

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatCellValue(
  value: string | number | boolean | null | undefined,
  numFmt?: NumberFormat,
  locale: 'en-US' | 'en-IN' | 'en-GB' = 'en-US',
): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'string') return value;
  if (!Number.isFinite(value)) return '#NUM!';

  const fmt = numFmt ?? { kind: 'general' as const };
  if (fmt.kind === 'text') return String(value);

  if (fmt.kind === 'date' || fmt.kind === 'datetime') {
    const d = serialToUtcDate(value);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const datePart =
      fmt.dateStyle === 'medium'
        ? `${dd} ${MONTHS_SHORT[d.getUTCMonth()]} ${yyyy}`
        : fmt.dateStyle === 'short'
          ? `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${String(yyyy).slice(-2)}`
          : `${yyyy}-${mm}-${dd}`;
    if (fmt.kind === 'date') return datePart;
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const min = String(d.getUTCMinutes()).padStart(2, '0');
    return `${datePart} ${hh}:${min}`;
  }

  if (fmt.kind === 'percent') {
    const dec = fmt.decimals ?? 1;
    return `${(value * 100).toFixed(dec)}%`;
  }

  if (fmt.kind === 'currency' || fmt.kind === 'accounting') {
    const cur = fmt.currency ?? (locale === 'en-IN' ? 'INR' : 'USD');
    const sym = CURRENCY_SYMBOL[cur];
    const dec = fmt.decimals ?? (cur === 'INR' ? 0 : 2);
    const numLocale = cur === 'INR' ? 'en-IN' : locale;
    const abs = Math.abs(value);

    if (fmt.compact) {
      const compactText = cur === 'INR' ? formatIndianCompact(abs) : formatShortCompact(abs);
      return value < 0 ? (fmt.kind === 'accounting' ? `(${sym}${compactText})` : `-${sym}${compactText}`) : `${sym}${compactText}`;
    }

    const formatted = abs.toLocaleString(numLocale, {
      minimumFractionDigits: dec,
      maximumFractionDigits: dec,
    });
    if (value < 0) {
      return fmt.kind === 'accounting' ? `(${sym}${formatted})` : `-${sym}${formatted}`;
    }
    return `${sym}${formatted}`;
  }

  if (fmt.kind === 'number') {
    const dec = fmt.decimals ?? 2;
    return value.toLocaleString(locale, {
      minimumFractionDigits: dec,
      maximumFractionDigits: dec,
    });
  }

  // General
  if (Number.isInteger(value)) {
    return Math.abs(value) >= 10_000 ? value.toLocaleString(locale) : String(value);
  }
  return Number(value.toFixed(6)).toString();
}

function formatIndianCompact(abs: number): string {
  if (abs >= 1e7) return `${(abs / 1e7).toFixed(2).replace(/\.?0+$/, '')} Cr`;
  if (abs >= 1e5) return `${(abs / 1e5).toFixed(2).replace(/\.?0+$/, '')} L`;
  if (abs >= 1e3) return `${(abs / 1e3).toFixed(1).replace(/\.?0+$/, '')} K`;
  return abs.toFixed(0);
}

function formatShortCompact(abs: number): string {
  if (abs >= 1e9) return `${(abs / 1e9).toFixed(2).replace(/\.?0+$/, '')}B`;
  if (abs >= 1e6) return `${(abs / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (abs >= 1e3) return `${(abs / 1e3).toFixed(1).replace(/\.?0+$/, '')}K`;
  return abs.toFixed(0);
}
