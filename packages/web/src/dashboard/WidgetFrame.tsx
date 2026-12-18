/**
 * One widget on the grid: its card, title, state (loading, error, no data,
 * not supported) and the renderer for its type. The root carries
 * data-oa-widget-id, which comment anchors use (F6 kind "widget").
 */

import { stripBase, withBase } from '../base-path';
import { Component, useRef, type CSSProperties, type ErrorInfo, type ReactNode } from 'react';
import { colorToCss, effectiveFilterValue, isCoreWidgetType, type WidgetValue } from '@open-artifact/dashboard/engine';
import type { Rect, Widget } from '@open-artifact/dashboard';
import type { DatasetStatus } from './data';
import { useEditorBridge } from './editor-bridge';
import { FilterControl } from './filters/FilterControl';
import { BarChart } from './widgets/BarChart';
import { CalloutWidget, DividerWidget, EmbedWidget, HeadingWidget, TextWidget, UnsupportedWidget } from './widgets/Content';
import { DonutChart } from './widgets/DonutChart';
import { Kpi, KpiRow } from './widgets/Kpi';
import { LineChart } from './widgets/LineChart';
import { Table } from './widgets/Table';
import type { RowsValue, ViewContext } from './widgets/types';

/** Types drawn without a card or title: they are part of the page's flow. */
const BARE = new Set(['heading', 'divider', 'filter']);

class WidgetBoundary extends Component<{ children: ReactNode; label: string }, { error: string | null }> {
  override state = { error: null as string | null };
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`${this.props.label} failed to draw`, error, info.componentStack);
  }
  override render() {
    if (this.state.error) return <StateCard tone="error" title="This widget could not be drawn" detail={this.state.error} />;
    return this.props.children;
  }
}

export function StateCard({ tone, title, detail, action }: { tone: 'error' | 'empty' | 'loading'; title: string; detail?: string; action?: ReactNode }) {
  return (
    <div className={`oa-dash-state is-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <div className="oa-dash-state-title">{title}</div>
      {detail && <div className="oa-dash-state-detail">{detail}</div>}
      {action}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="oa-dash-skeleton" aria-busy="true" aria-label="Loading">
      <div />
      <div />
      <div />
    </div>
  );
}

function body(widget: Widget, value: WidgetValue | undefined, status: DatasetStatus | undefined, context: ViewContext): ReactNode {
  if (!isCoreWidgetType(widget.type)) return <UnsupportedWidget widget={widget} />;
  switch (widget.type) {
    case 'text':
      return <TextWidget widget={widget} context={context} />;
    case 'callout':
      return <CalloutWidget widget={widget} context={context} />;
    case 'heading':
      return <HeadingWidget widget={widget} />;
    case 'divider':
      return <DividerWidget />;
    case 'embed':
      return <EmbedWidget widget={widget} context={context} />;
    case 'filter': {
      const filter = context.structure.filters.find((f) => f.id === widget.props.filter_id);
      if (!filter) return <StateCard tone="error" title="Filter not found" detail={`${String(widget.props.filter_id)} is not a filter of this dashboard.`} />;
      return (
        <FilterControl
          filter={filter}
          value={effectiveFilterValue(filter, context.filterValues)}
          choices={filter.type === 'select' || filter.type === 'multi_select' ? context.filterChoices(filter) : []}
          onChange={(v) => context.setFilter(filter.id, v)}
        />
      );
    }
  }
  if (status?.state === 'error' && status.kind === 'per_viewer') {
    // Not a failure: these rows differ by viewer and are fetched for each person (§5).
    return <StateCard tone="empty" title={status.message} detail="This data is personal to each viewer and is never stored in the dashboard." />;
  }
  if (status?.state === 'error' && status.kind === 'denied') {
    return <StateCard tone="empty" title="This data isn't available to you" detail={status.message} />;
  }
  if (status?.state === 'error' && status.kind === 'signin') {
    const back = typeof window === 'undefined' ? '/' : `${stripBase(window.location.pathname)}${window.location.search}`;
    return (
      <StateCard
        tone="empty"
        title="Sign in to see this data"
        detail={status.message}
        action={
          <a className="oa-dash-button" href={withBase(`/login?redirectTo=${encodeURIComponent(back)}`)}>
            Sign in
          </a>
        }
      />
    );
  }
  if (status?.state === 'error' && status.kind === 'expired') {
    return <StateCard tone="empty" title="This data has expired" detail={status.message} />;
  }
  if (status?.state === 'error') {
    return <StateCard tone="error" title="The data could not be loaded" detail={status.message} action={status.retry ? <button type="button" className="oa-dash-button" onClick={status.retry}>Try again</button> : undefined} />;
  }
  if (!value || (status?.state === 'loading' && value.kind === 'no_data')) return <Skeleton />;
  switch (value.kind) {
    case 'error':
      return <StateCard tone="error" title="This widget can't show its data" detail={value.message} />;
    case 'no_data':
      return <StateCard tone="empty" title="No data yet" detail={value.message} />;
    case 'static':
      return null;
    case 'kpi':
      return <Kpi widget={widget} value={value} context={context} />;
    case 'kpi_row':
      return <KpiRow widget={widget} value={value} context={context} />;
    case 'progress':
      return <UnsupportedWidget widget={widget} />;
    case 'rows':
      return rowsBody(widget, value, context);
  }
}

function rowsBody(widget: Widget, value: RowsValue, context: ViewContext): ReactNode {
  if (value.rows.length === 0 && widget.type !== 'table') {
    return <StateCard tone="empty" title="No data" detail={Object.keys(context.filterValues).length ? 'Nothing matches the current filters.' : 'The query returned no rows.'} />;
  }
  switch (widget.type) {
    case 'bar':
      return <BarChart widget={widget} value={value} context={context} />;
    case 'line':
    case 'area':
      return <LineChart widget={widget} value={value} context={context} />;
    case 'donut':
      return <DonutChart widget={widget} value={value} context={context} />;
    case 'table':
      return <Table widget={widget} value={value} context={context} />;
    default:
      return <UnsupportedWidget widget={widget} />;
  }
}

export interface WidgetFrameProps {
  widget: Widget;
  value: WidgetValue | undefined;
  status: DatasetStatus | undefined;
  context: ViewContext;
  layout: Rect;
  mobile?: { x: number; y: number; w: number; h: number };
  /** Extra controls in the widget's header, such as a comment button. */
  chrome?: ReactNode;
}

export function WidgetFrame({ widget, value, status, context, layout, mobile, chrome }: WidgetFrameProps) {
  const editor = useEditorBridge();
  const root = useRef<HTMLElement>(null);
  const bare = BARE.has(widget.type);
  const style = widget.style ?? {};
  const showTitle = !bare && !style.hide_title && Boolean(widget.title);
  const selected = editor?.selectedId === widget.id;
  const css = {
    '--oa-x': layout.x + 1,
    '--oa-y': layout.y + 1,
    '--oa-w': layout.w,
    '--oa-h': layout.h,
    ...(mobile ? { '--oa-mx': mobile.x + 1, '--oa-my': mobile.y + 1, '--oa-mw': mobile.w, '--oa-mh': mobile.h } : {}),
    ...(style.color ? { '--oa-widget-color': colorToCss(style.color) } : {}),
  } as CSSProperties;
  const classes = [
    'oa-dash-widget',
    `is-${widget.type}`,
    bare ? 'is-bare' : '',
    mobile ? 'has-mobile' : '',
    style.emphasis ? `is-${style.emphasis}` : '',
    style.background ? `bg-${style.background}` : '',
    selected ? 'is-selected' : '',
    editor?.touched?.has(widget.id) ? 'is-suggested' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section
      ref={root}
      className={classes}
      style={css}
      data-oa-widget-id={widget.id}
      aria-label={widget.title ?? widget.type}
      onPointerDown={editor ? () => editor.select(widget.id) : undefined}
    >
      {editor && (
        <div
          className="oa-dash-drag"
          title="Drag to move"
          aria-label={`Move ${widget.title ?? widget.type}`}
          onPointerDown={(e) => {
            const grid = root.current?.parentElement;
            if (grid) editor.startMove(e, widget, grid);
          }}
        >
          ⠿
        </div>
      )}
      {(showTitle || chrome) && (
        <header className="oa-dash-widget-head">
          {showTitle && (
            <h3 className="oa-dash-widget-title" title={widget.description}>
              {widget.title}
            </h3>
          )}
          {chrome && <div className="oa-dash-widget-chrome">{chrome}</div>}
        </header>
      )}
      <div className="oa-dash-widget-body">
        <WidgetBoundary label={`${widget.id} (${widget.type})`}>{body(widget, value, status, context)}</WidgetBoundary>
      </div>
      {editor &&
        (['e', 's', 'se'] as const).map((edge) => (
          <div
            key={edge}
            className={`oa-dash-resize is-${edge}`}
            aria-hidden="true"
            onPointerDown={(e) => {
              const grid = root.current?.parentElement;
              if (grid) editor.startResize(e, widget, edge, grid);
            }}
          />
        ))}
    </section>
  );
}
