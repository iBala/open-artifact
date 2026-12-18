/**
 * The data a widget shows: which dataset, grouped by what, measuring what,
 * sorted and limited how. Every change sends the whole new query
 * (update_widget replaces it), so the result is always one consistent query.
 */

import { analyzeQuery } from '@open-artifact/dashboard/engine';
import type { DashboardStructure, Query } from '@open-artifact/dashboard';
import { CommitInput } from './SchemaForm';

const AGGS = ['sum', 'avg', 'min', 'max', 'count', 'count_distinct', 'first', 'last'] as const;
const GRAINS = ['', 'day', 'week', 'month', 'quarter', 'year'] as const;

type Measure = NonNullable<Query['measures']>[number];

export interface QueryEditorProps {
  structure: DashboardStructure;
  query: Query | undefined;
  onChange: (query: Query) => void;
}

export function QueryEditor({ structure, query, onChange }: QueryEditorProps) {
  const dataset = structure.datasets.find((d) => d.id === query?.dataset) ?? null;
  if (structure.datasets.length === 0) {
    return <p className="oa-dash-muted">This dashboard has no datasets yet. An agent or the API adds one with put_dataset.</p>;
  }
  const q: Query = query ?? { dataset: structure.datasets[0]!.id };
  const columns = dataset?.schema ?? [];
  const resultColumns = dataset ? analyzeQuery(q, dataset.schema).columns.map((c) => c.key) : [];
  const set = (patch: Partial<Query>) => {
    const next: Query = { ...q, ...patch };
    for (const k of Object.keys(next) as Array<keyof Query>) {
      const v = next[k];
      if (v === undefined || (Array.isArray(v) && v.length === 0)) delete next[k];
    }
    onChange(next);
  };
  const groups = q.groupBy ?? [];
  const measures = q.measures ?? [];
  const sort = q.sort?.[0];

  return (
    <div className="oa-dash-form">
      <div className="oa-dash-form-row">
        <label className="oa-dash-form-label" htmlFor="oa-q-dataset">
          Dataset
        </label>
        <select id="oa-q-dataset" className="oa-dash-input" value={q.dataset} onChange={(e) => onChange({ dataset: e.target.value })}>
          {!dataset && <option value={q.dataset}>{q.dataset} (missing)</option>}
          {structure.datasets.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} ({d.row_count.toLocaleString()} rows)
            </option>
          ))}
        </select>
      </div>

      <fieldset className="oa-dash-form-group">
        <legend className="oa-dash-form-label">Group by</legend>
        {groups.map((g, i) => {
          const [key, grain = ''] = g.split(':');
          const col = columns.find((c) => c.key === key);
          const dated = col?.type === 'date' || col?.type === 'datetime';
          const update = (k: string, gr: string) => set({ groupBy: groups.map((x, j) => (j === i ? (gr ? `${k}:${gr}` : k) : x)) });
          return (
            <div key={i} className="oa-dash-form-inline">
              <select className="oa-dash-input" aria-label={`Group ${i + 1} field`} value={key} onChange={(e) => update(e.target.value, '')}>
                {columns.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label ?? c.key}
                  </option>
                ))}
              </select>
              {dated && (
                <select className="oa-dash-input" aria-label={`Group ${i + 1} grain`} value={grain} onChange={(e) => update(key!, e.target.value)}>
                  {GRAINS.map((gr) => (
                    <option key={gr} value={gr}>
                      {gr ? `by ${gr}` : 'exact'}
                    </option>
                  ))}
                </select>
              )}
              <button type="button" className="oa-dash-link" onClick={() => set({ groupBy: groups.filter((_, j) => j !== i) })}>
                Remove
              </button>
            </div>
          );
        })}
        {columns.length > 0 && (
          <button type="button" className="oa-dash-button" onClick={() => set({ groupBy: [...groups, columns[0]!.key] })}>
            Add group
          </button>
        )}
      </fieldset>

      <fieldset className="oa-dash-form-group">
        <legend className="oa-dash-form-label">Measures</legend>
        {measures.map((m, i) => {
          const update = (patch: Partial<Measure>) => set({ measures: measures.map((x, j) => (j === i ? ({ ...x, ...patch } as Measure) : x)) });
          return (
            <div key={i} className="oa-dash-form-inline">
              <select className="oa-dash-input" aria-label={`Measure ${i + 1} aggregation`} value={m.agg} onChange={(e) => update({ agg: e.target.value as Measure['agg'] })}>
                {AGGS.map((a) => (
                  <option key={a} value={a}>
                    {a.replace('_', ' ')}
                  </option>
                ))}
              </select>
              <select className="oa-dash-input" aria-label={`Measure ${i + 1} field`} value={m.key} onChange={(e) => update({ key: e.target.value })}>
                <option value="*">rows (*)</option>
                {columns.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label ?? c.key}
                  </option>
                ))}
              </select>
              <CommitInput value={m.as ?? ''} onCommit={(t) => update({ as: t.trim() || undefined })} />
              <button type="button" className="oa-dash-link" onClick={() => set({ measures: measures.filter((_, j) => j !== i) })}>
                Remove
              </button>
            </div>
          );
        })}
        <button
          type="button"
          className="oa-dash-button"
          onClick={() => {
            const n = columns.find((c) => c.type === 'number' || c.type === 'integer');
            set({ measures: [...measures, n ? { key: n.key, agg: 'sum' } : { key: '*', agg: 'count' }] });
          }}
        >
          Add measure
        </button>
      </fieldset>

      <div className="oa-dash-form-inline">
        <label className="oa-dash-form-label" htmlFor="oa-q-sort">
          Sort
        </label>
        <select
          id="oa-q-sort"
          className="oa-dash-input"
          value={sort?.key ?? ''}
          onChange={(e) => set({ sort: e.target.value ? [{ key: e.target.value, dir: sort?.dir ?? 'asc' }] : undefined })}
        >
          <option value="">None</option>
          {resultColumns.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        {sort && (
          <select className="oa-dash-input" aria-label="Sort direction" value={sort.dir ?? 'asc'} onChange={(e) => set({ sort: [{ key: sort.key, dir: e.target.value as 'asc' | 'desc' }] })}>
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
        )}
      </div>
      <div className="oa-dash-form-inline">
        <label className="oa-dash-form-label" htmlFor="oa-q-limit">
          Limit
        </label>
        <CommitInput id="oa-q-limit" type="number" value={q.limit === undefined ? '' : String(q.limit)} onCommit={(t) => set({ limit: t.trim() ? Number(t) : undefined })} />
      </div>
    </div>
  );
}
