/** The dashboard's filters: add, rename, retype, move between the bar and the grid, set defaults, delete. */

import { useState } from 'react';
import type { DashboardOp, DashboardStructure, FilterType } from '@open-artifact/dashboard';
import { FilterControl } from '../filters/FilterControl';
import type { ViewContext } from '../widgets/types';
import { CommitInput, humanize } from './SchemaForm';

const TYPES: FilterType[] = ['select', 'multi_select', 'date_range', 'search', 'number_range'];

/** The filter type that suits a column. */
function typeFor(columnType: string | undefined): FilterType {
  if (columnType === 'date' || columnType === 'datetime') return 'date_range';
  if (columnType === 'number' || columnType === 'integer') return 'number_range';
  return 'multi_select';
}

export interface FilterEditorProps {
  structure: DashboardStructure;
  submit: (ops: DashboardOp[]) => boolean;
  filterChoices: ViewContext['filterChoices'];
  newFilterId: () => string;
}

export function FilterEditor({ structure, submit, filterChoices, newFilterId }: FilterEditorProps) {
  const columns = new Map<string, string>();
  for (const d of structure.datasets) for (const c of d.schema) if (!columns.has(c.key)) columns.set(c.key, c.type);
  const [column, setColumn] = useState('');

  return (
    <div className="oa-dash-panel" aria-label="Filters">
      <div className="oa-dash-panel-head">
        <strong>Filters</strong>
      </div>
      {structure.filters.length === 0 && <p className="oa-dash-muted">No filters yet. A filter narrows every dataset that has its column.</p>}
      {structure.filters.map((f) => (
        <fieldset key={f.id} className="oa-dash-form-group" data-oa-filter-id={f.id}>
          <legend className="oa-dash-form-label">{f.label}</legend>
          <div className="oa-dash-form-row">
            <label className="oa-dash-form-label" htmlFor={`${f.id}-label`}>
              Label
            </label>
            <CommitInput id={`${f.id}-label`} value={f.label} onCommit={(t) => t.trim() && submit([{ op: 'update_filter', id: f.id, label: t }])} />
          </div>
          <div className="oa-dash-form-inline">
            <select className="oa-dash-input" aria-label={`${f.label} type`} value={f.type} onChange={(e) => submit([{ op: 'update_filter', id: f.id, type: e.target.value as FilterType, default: null }])}>
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {humanize(t)}
                </option>
              ))}
            </select>
            <select className="oa-dash-input" aria-label={`${f.label} column`} value={f.column} onChange={(e) => submit([{ op: 'update_filter', id: f.id, column: e.target.value }])}>
              {!columns.has(f.column) && <option value={f.column}>{f.column} (missing)</option>}
              {[...columns.keys()].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select
              className="oa-dash-input"
              aria-label={`${f.label} placement`}
              value={f.placement ?? 'top'}
              onChange={(e) => submit([{ op: 'update_filter', id: f.id, placement: e.target.value as 'top' | 'grid' }])}
            >
              <option value="top">In the filter bar</option>
              <option value="grid">In the grid</option>
            </select>
          </div>
          <div className="oa-dash-form-row">
            <span className="oa-dash-form-label">Default</span>
            <FilterControl
              filter={{ ...f, label: `${f.label} default` }}
              value={(f.default ?? null) as never}
              choices={f.type === 'select' || f.type === 'multi_select' ? filterChoices(f) : []}
              onChange={(value) => submit([{ op: 'set_default_filters', values: { [f.id]: value } }])}
            />
          </div>
          <button type="button" className="oa-dash-link is-danger" onClick={() => submit([{ op: 'delete_filter', id: f.id }])}>
            Delete filter
          </button>
        </fieldset>
      ))}
      <div className="oa-dash-form-inline">
        <select className="oa-dash-input" aria-label="New filter column" value={column} onChange={(e) => setColumn(e.target.value)}>
          <option value="">Choose a column…</option>
          {[...columns.keys()].map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="oa-dash-button"
          disabled={!column}
          onClick={() => {
            if (submit([{ op: 'add_filter', id: newFilterId(), type: typeFor(columns.get(column)), label: humanize(column), column }])) setColumn('');
          }}
        >
          Add filter
        </button>
      </div>
    </div>
  );
}
