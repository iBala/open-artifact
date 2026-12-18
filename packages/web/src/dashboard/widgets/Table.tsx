/**
 * Detail rows: sort, search, pagination, conditional formats, link, badge and
 * bar columns, and CSV export. A page of more than 200 rows scrolls
 * virtually, drawing only the rows in view.
 */

import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { colorToCss, formatFor, formatValue, safeLink, type Column, type Format, type Row } from '@open-artifact/dashboard/engine';
import { csvFileName, downloadCsv, toCsv } from '../csv';
import type { RowsValue, WidgetProps } from './types';

type Kind = 'auto' | 'text' | 'number' | 'date' | 'link' | 'badge' | 'bar';

interface ColumnSpec {
  key: string;
  label?: string;
  kind?: Kind;
  format?: Format;
  link_label_key?: string;
  badge_colors?: Record<string, string>;
  align?: 'left' | 'center' | 'right';
  width?: number;
  hidden?: boolean;
}

interface ConditionalFormat {
  key: string;
  op: string;
  value?: unknown;
  color: string;
  target?: 'cell' | 'row';
}

interface TableProps {
  columns?: ColumnSpec[];
  page_size?: number;
  searchable?: boolean;
  sortable?: boolean;
  conditional_formats?: ConditionalFormat[];
  csv_export?: boolean;
}

/** Rows drawn at once above which the page scrolls virtually. */
export const VIRTUAL_THRESHOLD = 200;
const ROW_HEIGHT = 32;
const OVERSCAN = 8;

const toNum = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
};

function compare(a: unknown, b: unknown): number {
  if (a === null || a === undefined || a === '') return b === null || b === undefined || b === '' ? 0 : 1;
  if (b === null || b === undefined || b === '') return -1;
  const na = toNum(a);
  const nb = toNum(b);
  if (na !== null && nb !== null) return na - nb;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** Whether a value meets a conditional format's test (same operators as query conditions). */
export function meets(op: string, cell: unknown, value: unknown): boolean {
  const empty = cell === null || cell === undefined || cell === '';
  switch (op) {
    case 'is_null':
      return empty;
    case 'not_null':
      return !empty;
    case 'eq':
      return compare(cell, value) === 0 && !empty;
    case 'ne':
      return compare(cell, value) !== 0;
    case 'gt':
      return !empty && compare(cell, value) > 0;
    case 'gte':
      return !empty && compare(cell, value) >= 0;
    case 'lt':
      return !empty && compare(cell, value) < 0;
    case 'lte':
      return !empty && compare(cell, value) <= 0;
    case 'in':
      return Array.isArray(value) && value.some((v) => compare(cell, v) === 0);
    case 'not_in':
      return Array.isArray(value) && !value.some((v) => compare(cell, v) === 0);
    case 'contains':
      return !empty && String(cell).toLowerCase().includes(String(value ?? '').toLowerCase());
    case 'starts_with':
      return !empty && String(cell).toLowerCase().startsWith(String(value ?? '').toLowerCase());
    case 'between':
      return !empty && Array.isArray(value) && compare(cell, value[0]) >= 0 && compare(cell, value[1]) <= 0;
    default:
      return false;
  }
}

const tint = (color: string) => `color-mix(in srgb, ${colorToCss(color)} 18%, transparent)`;

interface ResolvedColumn {
  key: string;
  label: string;
  kind: Exclude<Kind, 'auto'>;
  format?: Format;
  spec: ColumnSpec;
  align: 'left' | 'center' | 'right';
  max: number;
}

function resolveColumns(props: TableProps, columns: Column[], rows: Row[], styleFormat?: Format): ResolvedColumn[] {
  const specs: ColumnSpec[] = props.columns?.length ? props.columns.filter((c) => !c.hidden) : columns.map((c) => ({ key: c.key }));
  return specs.map((spec) => {
    const column = columns.find((c) => c.key === spec.key);
    const numeric = column?.type === 'number' || column?.type === 'integer';
    const kind: Exclude<Kind, 'auto'> =
      spec.kind && spec.kind !== 'auto' ? spec.kind : numeric ? 'number' : column?.type === 'date' || column?.type === 'datetime' ? 'date' : 'text';
    const format = spec.format ?? formatFor(column, numeric ? styleFormat : undefined);
    let max = 0;
    if (kind === 'bar') for (const r of rows) max = Math.max(max, Math.abs(toNum(r[spec.key]) ?? 0));
    return {
      key: spec.key,
      label: spec.label ?? column?.label ?? spec.key,
      kind,
      format,
      spec,
      align: spec.align ?? (kind === 'number' || kind === 'bar' ? 'right' : 'left'),
      max,
    };
  });
}

function Cell({ column, row }: { column: ResolvedColumn; row: Row }): ReactNode {
  const v = row[column.key];
  switch (column.kind) {
    case 'link': {
      const href = safeLink(v);
      const label = column.spec.link_label_key ? row[column.spec.link_label_key] : v;
      const text = label === null || label === undefined || label === '' ? formatValue(v) : String(label);
      return href ? (
        <a href={href} target="_blank" rel="noopener noreferrer nofollow">
          {text}
        </a>
      ) : (
        text
      );
    }
    case 'badge': {
      if (v === null || v === undefined || v === '') return formatValue(v);
      const color = column.spec.badge_colors?.[String(v)];
      return (
        <span className="oa-dash-badge" style={color ? ({ '--oa-badge': colorToCss(color) } as CSSProperties) : undefined}>
          {String(v)}
        </span>
      );
    }
    case 'bar': {
      const n = toNum(v);
      const pct = n === null || !column.max ? 0 : (Math.abs(n) / column.max) * 100;
      return (
        <span className="oa-dash-cellbar">
          <span className="oa-dash-cellbar-fill" style={{ width: `${pct}%` }} />
          <span className="oa-dash-cellbar-text">{formatValue(v, column.format)}</span>
        </span>
      );
    }
    default:
      return formatValue(v, column.format);
  }
}

export function Table({ widget, value, context }: WidgetProps<RowsValue>) {
  const p = widget.props as TableProps;
  const pageSize = p.page_size ?? 25;
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);

  const columns = useMemo(() => resolveColumns(p, value.columns, value.rows, widget.style?.number_format), [p, value, widget.style?.number_format]);

  const rows = useMemo(() => {
    let out = value.rows;
    const q = search.trim().toLowerCase();
    if (q) out = out.filter((r) => columns.some((c) => String(r[c.key] ?? '').toLowerCase().includes(q)));
    if (sort) {
      const dir = sort.dir === 'asc' ? 1 : -1;
      out = [...out].sort((a, b) => compare(a[sort.key], b[sort.key]) * dir);
    }
    return out;
  }, [value.rows, search, sort, columns]);

  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages - 1);
  const pageRows = rows.slice(current * pageSize, current * pageSize + pageSize);
  const virtual = pageRows.length > VIRTUAL_THRESHOLD;
  const viewport = scroller.current?.clientHeight || 480;
  const first = virtual ? Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN) : 0;
  const last = virtual ? Math.min(pageRows.length, Math.ceil((scrollTop + viewport) / ROW_HEIGHT) + OVERSCAN) : pageRows.length;
  const drawn = pageRows.slice(first, last);

  const formats = p.conditional_formats ?? [];
  const styleFor = (row: Row) => {
    const rowStyle: CSSProperties = {};
    const cells: Record<string, CSSProperties> = {};
    for (const f of formats) {
      if (!meets(f.op, row[f.key], f.value)) continue;
      if (f.target === 'row') rowStyle.background = tint(f.color);
      else cells[f.key] = { background: tint(f.color), boxShadow: `inset 2px 0 0 ${colorToCss(f.color)}` };
    }
    return { rowStyle, cells };
  };

  const onSort = (key: string) => {
    if (p.sortable === false) return;
    setSort((s) => (!s || s.key !== key ? { key, dir: 'asc' } : s.dir === 'asc' ? { key, dir: 'desc' } : null));
    setPage(0);
  };

  const canExport = context.exportAllowed && p.csv_export !== false;
  const exportCsv = () => {
    const csv = toCsv(
      columns.map((c) => ({ key: c.key, label: c.label })),
      rows,
    );
    if (context.onExportCsv) context.onExportCsv(widget, csv);
    else downloadCsv(csvFileName(widget.title), csv);
  };

  return (
    <div className="oa-dash-table-wrap">
      {(p.searchable !== false || canExport) && (
        <div className="oa-dash-table-tools">
          {p.searchable !== false && (
            <input
              className="oa-dash-input oa-dash-table-search"
              type="search"
              placeholder="Search rows"
              aria-label={`Search ${widget.title ?? 'table'}`}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
            />
          )}
          <span className="oa-dash-table-count">
            {rows.length === value.rows.length ? `${value.rows.length.toLocaleString()} rows` : `${rows.length.toLocaleString()} of ${value.rows.length.toLocaleString()} rows`}
          </span>
          {canExport && (
            <button type="button" className="oa-dash-button" onClick={exportCsv}>
              Export CSV
            </button>
          )}
        </div>
      )}
      <div
        ref={scroller}
        className={`oa-dash-table-scroll${virtual ? ' is-virtual' : ''}`}
        onScroll={virtual ? (e) => setScrollTop(e.currentTarget.scrollTop) : undefined}
        data-virtual={virtual || undefined}
      >
        <table className="oa-dash-table">
          <thead>
            <tr>
              {columns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  style={{ textAlign: c.align, width: c.spec.width }}
                  aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                >
                  {p.sortable !== false ? (
                    <button type="button" className="oa-dash-th" onClick={() => onSort(c.key)}>
                      {c.label}
                      <span className="oa-dash-sort" aria-hidden="true">
                        {sort?.key === c.key ? (sort.dir === 'asc' ? '↑' : '↓') : ''}
                      </span>
                    </button>
                  ) : (
                    c.label
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {virtual && first > 0 && (
              <tr aria-hidden="true" style={{ height: first * ROW_HEIGHT }}>
                <td colSpan={columns.length} />
              </tr>
            )}
            {drawn.map((row, i) => {
              const { rowStyle, cells } = styleFor(row);
              return (
                <tr key={first + i} style={rowStyle}>
                  {columns.map((c) => (
                    <td key={c.key} style={{ textAlign: c.align, ...cells[c.key] }}>
                      <Cell column={c} row={row} />
                    </td>
                  ))}
                </tr>
              );
            })}
            {virtual && last < pageRows.length && (
              <tr aria-hidden="true" style={{ height: (pageRows.length - last) * ROW_HEIGHT }}>
                <td colSpan={columns.length} />
              </tr>
            )}
            {rows.length === 0 && (
              <tr>
                <td colSpan={columns.length} className="oa-dash-empty-cell">
                  {search ? 'No rows match your search.' : 'No rows.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {(pages > 1 || value.truncated) && (
        <div className="oa-dash-table-pager">
          {value.truncated && <span className="oa-dash-muted">Showing the first {value.rows.length.toLocaleString()} of {value.row_count.toLocaleString()}.</span>}
          {pages > 1 && (
            <>
              <span>
                {(current * pageSize + 1).toLocaleString()}–{Math.min(rows.length, (current + 1) * pageSize).toLocaleString()} of {rows.length.toLocaleString()}
              </span>
              <button type="button" className="oa-dash-button" disabled={current === 0} onClick={() => setPage(current - 1)} aria-label="Previous page">
                ‹
              </button>
              <button type="button" className="oa-dash-button" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} aria-label="Next page">
                ›
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
