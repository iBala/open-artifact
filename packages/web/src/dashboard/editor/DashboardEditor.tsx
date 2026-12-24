/**
 * Editing a dashboard: the same view, plus moving and resizing widgets on the
 * grid, an "Add widget" menu, a settings panel generated from each widget's
 * schema, the filter editor and the theme panel.
 *
 * Everything the person does becomes DashboardOp[] passed to `onOps`; this
 * component makes no network calls. Each batch is checked first with the
 * package's planOps (a dry run, instant and local), and its teaching errors
 * show inline instead of being sent. The caller applies the ops (to the
 * Y.Doc, or through the REST kernel) and passes the new structure back.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  newFilterId,
  newSectionId,
  newWidgetId,
  planOps,
  validateDashboard,
  type DashboardOp,
  type OpAuthor,
  type OpError,
  type Rect,
  type Widget,
  type WidgetType,
} from '@open-artifact/dashboard';
import { DashboardView, type DashboardViewProps } from '../DashboardView';
import { EditorBridgeContext, type EditorBridge, type ResizeEdge } from '../editor-bridge';
import { choicesFor } from '../filters/choices';
import { currentAppTheme } from '../theme';
import { AddWidgetMenu } from './AddWidgetMenu';
import { defaultWidget } from './defaults';
import { FilterEditor } from './FilterEditor';
import { gridMetrics, moveRect, placeWithPush, resizeRect } from './grid-math';
import { ThemePanel } from './ThemePanel';
import { WidgetSettings } from './WidgetSettings';
import './editor.css';

export interface DashboardEditorProps extends DashboardViewProps {
  /**
   * Called with each batch that passed local validation. Apply it and pass the
   * new structure back. A promise that rejects with `errors` (OpError-like)
   * shows them inline, as the server's teaching errors.
   */
  onOps: (ops: DashboardOp[]) => void | Promise<unknown>;
  /** Who is editing, for planOps (suggestions record it). */
  author: OpAuthor;
  /** A row under the toolbar (the page's Ask AI bar), told which widget is selected. */
  belowToolbar?: (context: { selectedId: string | null }) => ReactNode;
}

type Panel = 'widget' | 'filters' | 'dashboard' | null;

interface Drag {
  id: string;
  kind: 'move' | ResizeEdge;
  start: Rect;
  x0: number;
  y0: number;
  colStep: number;
  rowStep: number;
  current: Rect;
}

const isTyping = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

export function DashboardEditor(props: DashboardEditorProps) {
  const { structure, onOps, author } = props;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [errors, setErrors] = useState<OpError[]>([]);
  const [preview, setPreview] = useState<Record<string, Rect>>({});
  const drag = useRef<Drag | null>(null);
  const latest = useRef(structure);
  latest.current = structure;

  /** Validates a batch locally; sends it only when it would apply. */
  const submit = useCallback(
    (ops: DashboardOp[]): boolean => {
      const result = planOps(latest.current, ops, { mode: 'direct', author, dry_run: true });
      if (!result.ok) {
        setErrors(result.errors);
        return false;
      }
      setErrors([]);
      const sent = onOps(ops);
      if (sent && typeof (sent as Promise<unknown>).catch === 'function') {
        (sent as Promise<unknown>).catch((error: unknown) => {
          const listed = (error as { errors?: unknown } | null)?.errors;
          setErrors(
            Array.isArray(listed) && listed.length
              ? (listed as OpError[])
              : [{ index: -1, rule: 'server', message: error instanceof Error ? error.message : 'The change was not saved.' }],
          );
        });
      }
      return true;
    },
    [author, onOps],
  );

  const select = useCallback((id: string | null) => {
    setSelectedId(id);
    if (id) setPanel('widget');
  }, []);

  // A widget deleted elsewhere (another editor, an agent) drops its selection.
  useEffect(() => {
    if (selectedId && !structure.widgets.some((w) => w.id === selectedId)) {
      setSelectedId(null);
      setPanel((p) => (p === 'widget' ? null : p));
    }
  }, [structure.widgets, selectedId]);

  const commitLayout = useCallback(
    (widget: Widget, rect: Rect) => {
      const changes = placeWithPush(latest.current.widgets, widget.id, rect);
      if (changes.length === 0) return;
      if (changes.length === 1) {
        submit([{ op: 'move_widget', id: widget.id, layout: rect }]);
      } else {
        submit([{ op: 'set_layout', items: changes.map((c) => ({ id: c.id, ...c.rect })) }]);
      }
    },
    [submit],
  );

  const finishDrag = useCallback(() => {
    const d = drag.current;
    drag.current = null;
    document.documentElement.classList.remove('oa-dash-dragging');
    setPreview({});
    if (!d) return;
    const widget = latest.current.widgets.find((w) => w.id === d.id);
    if (!widget) return;
    const r = d.current;
    if (r.x === d.start.x && r.y === d.start.y && r.w === d.start.w && r.h === d.start.h) return;
    commitLayout(widget, r);
  }, [commitLayout]);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const dCols = Math.round((e.clientX - d.x0) / d.colStep);
      const dRows = Math.round((e.clientY - d.y0) / d.rowStep);
      const next = d.kind === 'move' ? moveRect(d.start, dCols, dRows) : resizeRect(d.start, d.kind, dCols, dRows);
      if (next.x !== d.current.x || next.y !== d.current.y || next.w !== d.current.w || next.h !== d.current.h) {
        d.current = next;
        setPreview({ [d.id]: next });
      }
    };
    const onUp = () => {
      if (drag.current) finishDrag();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [finishDrag]);

  const begin = useCallback((event: ReactPointerEvent, widget: Widget, kind: Drag['kind'], grid: HTMLElement) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const m = gridMetrics(grid);
    drag.current = { id: widget.id, kind, start: widget.layout, current: widget.layout, x0: event.clientX, y0: event.clientY, colStep: m.colStep, rowStep: m.rowStep };
    document.documentElement.classList.add('oa-dash-dragging');
    setSelectedId(widget.id);
    setPanel('widget');
  }, []);

  // Arrow keys move the selected widget by one cell; with Shift they resize it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!selectedId || isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
      const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
      if (e.key === 'Escape') {
        setSelectedId(null);
        return;
      }
      if (!dx && !dy) return;
      const widget = latest.current.widgets.find((w) => w.id === selectedId);
      if (!widget) return;
      e.preventDefault();
      const next = e.shiftKey ? resizeRect(widget.layout, 'se', dx, dy) : moveRect(widget.layout, dx, dy);
      if (next.x === widget.layout.x && next.y === widget.layout.y && next.w === widget.layout.w && next.h === widget.layout.h) return;
      commitLayout(widget, next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId, commitLayout]);

  const touched = useMemo(() => new Set(structure.suggestions.flatMap((s) => s.touches)), [structure.suggestions]);

  const bridge: EditorBridge = useMemo(
    () => ({
      selectedId,
      select,
      preview,
      startMove: (event, widget, grid) => begin(event, widget, 'move', grid),
      startResize: (event, widget, edge, grid) => begin(event, widget, edge, grid),
      touched,
      rename: (title: string) => {
        if (submit([{ op: 'rename', title }])) {
          window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
        }
      },
    }),
    [selectedId, select, preview, begin, touched, submit],
  );

  const issues = useMemo(() => validateDashboard(structure, { checkMarkdown: false }), [structure]);
  const selected = structure.widgets.find((w) => w.id === selectedId) ?? null;
  const selectedSection = selected?.section_id ?? null;

  const addWidget = (type: WidgetType, extra?: { artifactId?: string }) => {
    const id = newWidgetId();
    const op = defaultWidget(structure, { id, type, sectionId: selectedSection, artifactId: extra?.artifactId, rows: structure.datasets[0] ? props.data[structure.datasets[0].id] : undefined });
    if ('error' in op) {
      setErrors([{ index: -1, rule: 'cannot_add', message: op.error }]);
      return;
    }
    if (submit([op])) select(id);
  };

  const [appTheme] = useState(() => props.appTheme ?? currentAppTheme());
  const filterChoices = useCallback((f: Parameters<typeof choicesFor>[0]) => choicesFor(f, structure.datasets, props.data), [structure.datasets, props.data]);

  return (
    <div className="oa-dash-editor">
      <div className="oa-dash-toolbar" role="toolbar" aria-label="Dashboard editor">
        <AddWidgetMenu onAdd={addWidget} />
        <button type="button" className="oa-dash-button" onClick={() => submit([{ op: 'add_section', id: newSectionId(), title: 'New section', kind: 'section' }])}>
          Add section
        </button>
        <button type="button" className="oa-dash-button" onClick={() => submit([{ op: 'add_section', id: newSectionId(), title: 'New tab', kind: 'tab' }])}>
          Add tab
        </button>
        <span className="oa-dash-toolbar-gap" />
        <button type="button" className="oa-dash-button" aria-pressed={panel === 'filters'} onClick={() => setPanel((p) => (p === 'filters' ? null : 'filters'))}>
          Filters{structure.filters.length ? ` (${structure.filters.length})` : ''}
        </button>
        <button type="button" className="oa-dash-button" aria-pressed={panel === 'dashboard'} onClick={() => setPanel((p) => (p === 'dashboard' ? null : 'dashboard'))}>
          Theme and settings
        </button>
      </div>

      {props.belowToolbar?.({ selectedId })}

      {errors.length > 0 && (
        <div className="oa-dash-errors" role="alert">
          <ul>
            {errors.map((e, i) => (
              <li key={i}>{e.message}</li>
            ))}
          </ul>
          <button type="button" className="oa-dash-link" onClick={() => setErrors([])}>
            Dismiss
          </button>
        </div>
      )}

      {structure.suggestions.length > 0 && (
        <div className="oa-dash-suggestions" aria-label="Suggestions">
          {structure.suggestions.map((s) => (
            <div key={s.id} className="oa-dash-suggestion">
              <span>
                <strong>{s.author.name}</strong> suggests: {s.summary.join('; ')}
              </span>
              <button type="button" className="oa-dash-button is-primary" onClick={() => submit([{ op: 'accept_suggestion', id: s.id }])}>
                Accept
              </button>
              <button type="button" className="oa-dash-button" onClick={() => submit([{ op: 'reject_suggestion', id: s.id }])}>
                Reject
              </button>
            </div>
          ))}
        </div>
      )}

      <div className={`oa-dash-editor-body${panel ? ' has-panel' : ''}`}>
        <div
          className="oa-dash-editor-canvas"
          onPointerDown={(e) => {
            // A click on empty canvas clears the selection.
            if (!(e.target as HTMLElement).closest('[data-oa-widget-id]')) setSelectedId(null);
          }}
        >
          <EditorBridgeContext.Provider value={bridge}>
            <DashboardView {...props} className={`oa-dash-editing ${props.className ?? ''}`} />
          </EditorBridgeContext.Provider>
          {structure.widgets.length === 0 && <div className="oa-dash-empty">Add a widget to start. Widgets show the dashboard’s datasets, and agents can add them too.</div>}
        </div>
        {panel && (
          <aside className="oa-dash-side">
            {panel === 'widget' && selected && (
              <WidgetSettings
                key={selected.id}
                structure={structure}
                widget={selected}
                submit={submit}
                issues={issues.filter((i) => i.id === selected.id)}
                onClose={() => {
                  setSelectedId(null);
                  setPanel(null);
                }}
              />
            )}
            {panel === 'widget' && !selected && <p className="oa-dash-muted oa-dash-panel">Select a widget to change it.</p>}
            {panel === 'filters' && <FilterEditor structure={structure} submit={submit} filterChoices={filterChoices} newFilterId={newFilterId} />}
            {panel === 'dashboard' && <ThemePanel structure={structure} submit={submit} appTheme={props.appTheme ?? appTheme} />}
          </aside>
        )}
      </div>
    </div>
  );
}
