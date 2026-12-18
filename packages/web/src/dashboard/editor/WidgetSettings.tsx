/**
 * The selected widget's settings: type, title, data, its own props (a form
 * generated from the widget's schema), style, filters it ignores, and
 * duplicate/delete. Every change is an op through `submit`.
 */

import { useEffect, useMemo } from 'react';
import { analyzeQuery, isCoreWidgetType } from '@open-artifact/dashboard/engine';
import { dashboardGuide, WIDGET_INFO, WIDGET_TYPES, type DashboardOp, type DashboardStructure, type Issue, type Widget, type WidgetType } from '@open-artifact/dashboard';
import { QueryEditor } from './QueryEditor';
import { CommitInput, humanize, SchemaForm, type JsonSchema } from './SchemaForm';
import { loadMarkdownParser } from './markdown-check';

export interface WidgetSettingsProps {
  structure: DashboardStructure;
  widget: Widget;
  submit: (ops: DashboardOp[]) => boolean;
  /** Problems the validator finds with this widget now. */
  issues: Issue[];
  onClose: () => void;
}

export function WidgetSettings({ structure, widget, submit, issues, onClose }: WidgetSettingsProps) {
  const guide = useMemo(() => dashboardGuide(), []);
  const info = WIDGET_INFO[widget.type];
  // Markdown is checked with the doc package's parser, loaded once a text widget is being edited.
  const writesMarkdown = widget.type === 'text' || widget.type === 'callout';
  useEffect(() => {
    if (writesMarkdown) void loadMarkdownParser();
  }, [writesMarkdown]);
  const propsSchema = guide.widgets[widget.type].props as JsonSchema;
  const styleSchema = guide.schemas.widget_style as JsonSchema;
  const dataset = structure.datasets.find((d) => d.id === widget.query?.dataset);
  const resultColumns = useMemo(
    () => (widget.query && dataset ? analyzeQuery(widget.query, dataset.schema).columns.map((c) => c.key) : []),
    [widget.query, dataset],
  );
  const update = (patch: Omit<Extract<DashboardOp, { op: 'update_widget' }>, 'op' | 'id'>) => submit([{ op: 'update_widget', id: widget.id, ...patch }]);
  // filter widgets pick a filter, not a column.
  const skip = widget.type === 'filter' ? ['filter_id'] : [];

  return (
    <div className="oa-dash-panel" aria-label="Widget settings">
      <div className="oa-dash-panel-head">
        <strong>{widget.title || humanize(widget.type)}</strong>
        <code className="oa-dash-muted">{widget.id}</code>
        <button type="button" className="oa-dash-link" onClick={onClose} aria-label="Close settings">
          Close
        </button>
      </div>

      {issues.length > 0 && (
        <ul className="oa-dash-issues" role="alert">
          {issues.map((issue, i) => (
            <li key={i} className={`is-${issue.severity}`}>
              {issue.message}
            </li>
          ))}
        </ul>
      )}

      <div className="oa-dash-form">
        <div className="oa-dash-form-row">
          <label className="oa-dash-form-label" htmlFor="oa-w-type">
            Type
          </label>
          <select
            id="oa-w-type"
            className="oa-dash-input"
            value={widget.type}
            onChange={(e) => submit([{ op: 'change_widget_type', id: widget.id, type: e.target.value as WidgetType }])}
          >
            {WIDGET_TYPES.map((t) => (
              <option key={t} value={t} disabled={!isCoreWidgetType(t) && t !== widget.type}>
                {humanize(t)}
                {WIDGET_INFO[t].tier === 'v1.1' ? ' (coming soon)' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="oa-dash-form-row">
          <label className="oa-dash-form-label" htmlFor="oa-w-title">
            Title
          </label>
          <CommitInput id="oa-w-title" value={widget.title ?? ''} onCommit={(t) => update({ title: t.trim() ? t : null })} />
        </div>
        <div className="oa-dash-form-row">
          <label className="oa-dash-form-label" htmlFor="oa-w-desc">
            Description
          </label>
          <CommitInput id="oa-w-desc" value={widget.description ?? ''} onCommit={(t) => update({ description: t.trim() ? t : null })} />
        </div>
        {structure.sections.length > 0 && (
          <div className="oa-dash-form-row">
            <label className="oa-dash-form-label" htmlFor="oa-w-section">
              Section
            </label>
            <select
              id="oa-w-section"
              className="oa-dash-input"
              value={widget.section_id ?? ''}
              onChange={(e) => submit([{ op: 'move_widget', id: widget.id, section_id: e.target.value || null }])}
            >
              <option value="">Top of the dashboard</option>
              {structure.sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                  {s.kind === 'tab' ? ' (tab)' : ''}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {info.data && (
        <details className="oa-dash-panel-group" open>
          <summary>Data</summary>
          <QueryEditor structure={structure} query={widget.query} onChange={(query) => update({ query })} />
        </details>
      )}

      {widget.type === 'filter' && (
        <div className="oa-dash-form-row">
          <label className="oa-dash-form-label" htmlFor="oa-w-filter">
            Filter
          </label>
          <select id="oa-w-filter" className="oa-dash-input" value={String(widget.props.filter_id ?? '')} onChange={(e) => update({ props: { filter_id: e.target.value } })}>
            {structure.filters.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {Object.keys(propsSchema.properties ?? {}).length > skip.length && (
        <details className="oa-dash-panel-group" open>
          <summary>{humanize(widget.type)} settings</summary>
          <SchemaForm
            schema={propsSchema}
            value={widget.props}
            columns={resultColumns}
            skip={skip}
            onField={(name, value) => update({ props: { [name]: value === undefined ? null : value } })}
            idPrefix="oa-p-"
          />
        </details>
      )}

      <details className="oa-dash-panel-group">
        <summary>Style</summary>
        <SchemaForm
          schema={styleSchema}
          value={(widget.style ?? {}) as Record<string, unknown>}
          columns={[]}
          onField={(name, value) => update({ style: { [name]: value === undefined ? null : value } })}
          idPrefix="oa-s-"
        />
      </details>

      {info.data && structure.filters.length > 0 && (
        <details className="oa-dash-panel-group">
          <summary>Filters</summary>
          <p className="oa-dash-muted">Dashboard filters narrow this widget unless you turn them off here.</p>
          {structure.filters.map((f) => {
            const ignored = widget.ignore_filters?.includes(f.id) ?? false;
            return (
              <label key={f.id} className="oa-dash-option">
                <input
                  type="checkbox"
                  checked={!ignored}
                  onChange={() => {
                    const next = ignored ? (widget.ignore_filters ?? []).filter((x) => x !== f.id) : [...(widget.ignore_filters ?? []), f.id];
                    update({ ignore_filters: next.length ? next : null });
                  }}
                />
                {f.label}
              </label>
            );
          })}
        </details>
      )}

      <div className="oa-dash-panel-actions">
        <button type="button" className="oa-dash-button" onClick={() => submit([{ op: 'duplicate_widget', id: widget.id }])}>
          Duplicate
        </button>
        <button type="button" className="oa-dash-button is-danger" onClick={() => submit([{ op: 'delete_widget', id: widget.id }]) && onClose()}>
          Delete
        </button>
      </div>
    </div>
  );
}
