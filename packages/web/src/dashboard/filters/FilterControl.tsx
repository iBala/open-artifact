/**
 * One filter's control: select, multi-select, date range (with presets),
 * search and number range. Used in the filter bar and, for filters placed in
 * the grid, inside a filter widget.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { DateRangeValue, FilterValue, NumberRangeValue, Scalar, StoredFilter } from '@open-artifact/dashboard';

export const DATE_PRESET_LABELS: Record<string, string> = {
  today: 'Today',
  last_7_days: 'Last 7 days',
  last_30_days: 'Last 30 days',
  last_90_days: 'Last 90 days',
  this_month: 'This month',
  last_month: 'Last month',
  this_quarter: 'This quarter',
  last_quarter: 'Last quarter',
  this_year: 'This year',
  last_year: 'Last year',
  year_to_date: 'Year to date',
};

export interface FilterControlProps {
  filter: StoredFilter;
  /** What is in force: the viewer's choice, else the default. null: no filter. */
  value: FilterValue | null;
  choices: Scalar[];
  onChange: (value: FilterValue | null) => void;
}

const label = (v: Scalar) => (v === null ? '(empty)' : String(v));

export function FilterControl(props: FilterControlProps) {
  switch (props.filter.type) {
    case 'select':
      return <SelectFilter {...props} />;
    case 'multi_select':
      return <MultiSelectFilter {...props} />;
    case 'date_range':
      return <DateRangeFilter {...props} />;
    case 'search':
      return <SearchFilter {...props} />;
    case 'number_range':
      return <NumberRangeFilter {...props} />;
  }
}

function Labelled({ id, text, children }: { id: string; text: string; children: ReactNode }) {
  return (
    <div className="oa-dash-filter">
      <label className="oa-dash-filter-label" htmlFor={id}>
        {text}
      </label>
      {children}
    </div>
  );
}

function SelectFilter({ filter, value, choices, onChange }: FilterControlProps) {
  const id = useId();
  const index = value === null ? -1 : choices.findIndex((c) => String(c) === String(value));
  return (
    <Labelled id={id} text={filter.label}>
      <select
        id={id}
        className="oa-dash-input"
        value={index === -1 ? (value === null ? '' : `v:${String(value)}`) : String(index)}
        onChange={(e) => onChange(e.target.value === '' ? null : e.target.value.startsWith('v:') ? (value as Scalar) : choices[Number(e.target.value)]!)}
      >
        <option value="">All</option>
        {/* A value from the address that the data no longer has still shows. */}
        {index === -1 && value !== null && <option value={`v:${String(value)}`}>{String(value)}</option>}
        {choices.map((c, i) => (
          <option key={`${typeof c}:${String(c)}`} value={String(i)}>
            {label(c)}
          </option>
        ))}
      </select>
    </Labelled>
  );
}

function MultiSelectFilter({ filter, value, choices, onChange }: FilterControlProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const chosen = (Array.isArray(value) ? value : value === null ? [] : [value]) as Scalar[];
  const has = (c: Scalar) => chosen.some((v) => String(v) === String(c));

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const toggle = (c: Scalar) => {
    const next = has(c) ? chosen.filter((v) => String(v) !== String(c)) : [...chosen, c];
    onChange(next.length ? next : null);
  };
  const shown = query ? choices.filter((c) => label(c).toLowerCase().includes(query.toLowerCase())) : choices;
  const summary = chosen.length === 0 ? 'All' : chosen.length <= 2 ? chosen.map(label).join(', ') : `${chosen.length} selected`;

  return (
    <div className="oa-dash-filter" ref={box}>
      <span className="oa-dash-filter-label" id={`${id}-label`}>
        {filter.label}
      </span>
      <button
        type="button"
        className="oa-dash-input oa-dash-multi-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${id}-label`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
      >
        {summary}
      </button>
      {open && (
        <div className="oa-dash-popover" role="listbox" aria-multiselectable="true" aria-labelledby={`${id}-label`} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
          {choices.length > 8 && <input className="oa-dash-input" type="search" placeholder="Find" aria-label={`Find ${filter.label}`} value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />}
          <div className="oa-dash-options">
            {shown.map((c) => (
              <label key={`${typeof c}:${String(c)}`} className="oa-dash-option" role="option" aria-selected={has(c)}>
                <input type="checkbox" checked={has(c)} onChange={() => toggle(c)} />
                {label(c)}
              </label>
            ))}
            {shown.length === 0 && <div className="oa-dash-muted">No matches</div>}
          </div>
          {chosen.length > 0 && (
            <button type="button" className="oa-dash-link" onClick={() => onChange(null)}>
              Clear
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function DateRangeFilter({ filter, value, onChange }: FilterControlProps) {
  const id = useId();
  const v = (value ?? null) as (DateRangeValue & { preset?: string; from?: string; to?: string }) | null;
  const [custom, setCustom] = useState(Boolean(v && !v.preset));
  const mode = v?.preset ?? (custom || (v && !v.preset) ? 'custom' : '');
  return (
    <Labelled id={id} text={filter.label}>
      <div className="oa-dash-range">
        <select
          id={id}
          className="oa-dash-input"
          value={mode}
          onChange={(e) => {
            const next = e.target.value;
            if (next === 'custom') {
              setCustom(true);
              return;
            }
            setCustom(false);
            onChange(next === '' ? null : ({ preset: next } as DateRangeValue));
          }}
        >
          <option value="">Any time</option>
          {Object.entries(DATE_PRESET_LABELS).map(([k, text]) => (
            <option key={k} value={k}>
              {text}
            </option>
          ))}
          <option value="custom">Custom range…</option>
        </select>
        {mode === 'custom' && (
          <>
            <input
              type="date"
              className="oa-dash-input"
              aria-label={`${filter.label} from`}
              value={v?.from ?? ''}
              onChange={(e) => {
                const next = { ...(v?.preset ? {} : v), from: e.target.value || undefined };
                onChange(next.from || next.to ? (next as DateRangeValue) : null);
              }}
            />
            <span className="oa-dash-muted">to</span>
            <input
              type="date"
              className="oa-dash-input"
              aria-label={`${filter.label} to`}
              value={v?.to ?? ''}
              onChange={(e) => {
                const next = { ...(v?.preset ? {} : v), to: e.target.value || undefined };
                onChange(next.from || next.to ? (next as DateRangeValue) : null);
              }}
            />
          </>
        )}
      </div>
    </Labelled>
  );
}

function SearchFilter({ filter, value, onChange }: FilterControlProps) {
  const id = useId();
  const [text, setText] = useState(typeof value === 'string' ? value : '');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Follow outside changes (Back, reset) without fighting the typing.
  useEffect(() => {
    setText(typeof value === 'string' ? value : '');
  }, [value]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return (
    <Labelled id={id} text={filter.label}>
      <input
        id={id}
        type="search"
        className="oa-dash-input"
        placeholder="Search"
        value={text}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => onChange(next.trim() ? next : null), 150);
        }}
      />
    </Labelled>
  );
}

function NumberRangeFilter({ filter, value, onChange }: FilterControlProps) {
  const id = useId();
  const v = (value ?? {}) as NumberRangeValue;
  const [min, setMin] = useState(v.min === undefined ? '' : String(v.min));
  const [max, setMax] = useState(v.max === undefined ? '' : String(v.max));
  useEffect(() => {
    setMin(v.min === undefined ? '' : String(v.min));
    setMax(v.max === undefined ? '' : String(v.max));
  }, [v.min, v.max]);
  const commit = () => {
    const next: NumberRangeValue = {};
    if (min.trim() !== '' && Number.isFinite(Number(min))) next.min = Number(min);
    if (max.trim() !== '' && Number.isFinite(Number(max))) next.max = Number(max);
    if (next.min === v.min && next.max === v.max) return;
    onChange(next.min === undefined && next.max === undefined ? null : next);
  };
  return (
    <Labelled id={id} text={filter.label}>
      <div className="oa-dash-range">
        <input id={id} type="number" className="oa-dash-input is-number" placeholder="Min" aria-label={`${filter.label} minimum`} value={min} onChange={(e) => setMin(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
        <span className="oa-dash-muted">–</span>
        <input type="number" className="oa-dash-input is-number" placeholder="Max" aria-label={`${filter.label} maximum`} value={max} onChange={(e) => setMax(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
      </div>
    </Labelled>
  );
}
