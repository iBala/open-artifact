/**
 * A dashboard for viewing: the title, the as-of badge, the filter bar, then
 * the widgets on a 12-column grid, in sections and tabs. It never fetches:
 * the page passes the structure and the rows loaded for this viewer (see
 * useDatasetLoader), so per-viewer datasets work the same as shared ones.
 *
 * Widget values are computed in a Web Worker (compute/client.ts) from the
 * rows and the filters, and recomputed whenever either changes.
 */

import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { formatValue, readingOrder, type DataMap, type FilterValue, type FilterValues } from '@open-artifact/dashboard/engine';
import type { DashboardStructure, Scalar, Section, StoredFilter, ThemeOverride, Widget } from '@open-artifact/dashboard';
import type { ComputeClient } from './compute/client';
import { useComputeClient, useWidgetValues, type WidgetValuesState } from './compute/useWidgetValues';
import type { DatasetStatus } from './data';
import { useEditorBridge } from './editor-bridge';
import { choicesFor } from './filters/choices';
import { FilterBar } from './filters/FilterBar';
import { useDashboardFilters } from './filters/useDashboardFilters';
import { currentAppStyle, currentAppTheme, dashboardTheme } from './theme';
import { WidgetFrame } from './WidgetFrame';
import type { ViewContext } from './widgets/types';
import './dashboard.css';

export interface DashboardFiltersProp {
  values: FilterValues;
  setValue: (filterId: string, value: FilterValue | null | undefined) => void;
  reset?: () => void;
}

export interface DashboardViewProps {
  structure: DashboardStructure;
  /** Rows for each dataset, as loaded for this viewer. A dataset left out is still loading (or not loaded). */
  data: DataMap;
  datasetStatus?: Record<string, DatasetStatus>;
  /**
   * The filter state, usually useDashboardFilters (kept in the address).
   * Left out: the view keeps its own, not in the address.
   */
  filters?: DashboardFiltersProp;
  /** The workspace's theme defaults (a host's brand). */
  workspaceTheme?: ThemeOverride;
  /** What the app shows now; decides "auto". Default: read from the page. */
  appTheme?: 'light' | 'dark';
  /** Where values are computed. Default: a Web Worker, else the main thread. */
  computeClient?: ComputeClient;
  /** "Now" for relative date presets. Default: the clock. */
  now?: Date;
  /** Show the title and description at the top. Default true; an embed may hide them. */
  showHeader?: boolean;
  /** Controls beside the title: refresh, share, edit. */
  headerActions?: ReactNode;
  renderEmbed?: ViewContext['renderEmbed'];
  renderMarkdown?: ViewContext['renderMarkdown'];
  onExportCsv?: ViewContext['onExportCsv'];
  /** Extra controls in each widget's header, e.g. the comment button and count. */
  renderWidgetChrome?: (widget: Widget) => ReactNode;
  /** Told each time values are recomputed, with the time it took. */
  onValues?: (state: WidgetValuesState) => void;
  className?: string;
}

/**
 * Shows the freshest as-of among datasets used by widgets, and explicitly calls
 * out if any dataset is older so one static/skipped dataset never hides newer refreshes.
 */
function asOfOf(structure: DashboardStructure): { text: string; detail: string } | null {
  const used = new Set(structure.widgets.map((w) => w.query?.dataset).filter(Boolean));
  const dated = structure.datasets.filter((d) => used.has(d.id) && d.as_of);
  if (dated.length === 0) return null;
  const newest = dated.reduce((a, b) => (String(a.as_of) > String(b.as_of) ? a : b));
  const oldest = dated.reduce((a, b) => (String(a.as_of) < String(b.as_of) ? a : b));
  const newestMs = Date.parse(String(newest.as_of));
  const olderCount = dated.filter((d) => {
    const ms = Date.parse(String(d.as_of));
    return Number.isFinite(newestMs) && Number.isFinite(ms) && newestMs - ms > 3_600_000;
  }).length;
  const detail = dated.map((d) => `${d.name}: ${formatValue(d.as_of, { style: 'datetime' })}`).join('\n');
  const newestLabel = `Data as of ${formatValue(newest.as_of, { style: 'datetime' })}`;
  const text =
    olderCount > 0
      ? `${newestLabel} · ${olderCount} ${olderCount === 1 ? 'dataset' : 'datasets'} older (${formatValue(oldest.as_of, { style: 'date' })})`
      : newestLabel;
  return { text, detail };
}

/** Top-level widgets first, then each section; consecutive tab sections form one strip. */
type Block = { kind: 'top'; widgets: Widget[] } | { kind: 'section'; section: Section; widgets: Widget[] } | { kind: 'tabs'; tabs: Array<{ section: Section; widgets: Widget[] }> };

export function blocksOf(structure: DashboardStructure): Block[] {
  const ordered = readingOrder(structure);
  const known = new Set(structure.sections.map((s) => s.id));
  const inSection = (id: string | null) => ordered.filter((w) => (id === null ? !w.section_id || !known.has(w.section_id) : w.section_id === id));
  const blocks: Block[] = [];
  const top = inSection(null);
  if (top.length) blocks.push({ kind: 'top', widgets: top });
  for (const section of structure.sections) {
    const widgets = inSection(section.id);
    const last = blocks[blocks.length - 1];
    if (section.kind === 'tab') {
      if (last?.kind === 'tabs') last.tabs.push({ section, widgets });
      else blocks.push({ kind: 'tabs', tabs: [{ section, widgets }] });
    } else {
      blocks.push({ kind: 'section', section, widgets });
    }
  }
  return blocks;
}

function Grid({ widgets, render, sectionId }: { widgets: Widget[]; render: (w: Widget) => ReactNode; sectionId: string | null }) {
  const rows = widgets.reduce((m, w) => Math.max(m, w.layout.y + w.layout.h), 0);
  return (
    <div className="oa-dash-grid" data-oa-section={sectionId ?? undefined} style={{ '--oa-rows': Math.max(rows, 1) } as CSSProperties}>
      {widgets.map(render)}
    </div>
  );
}

function SectionBlock({ section, widgets, render }: { section: Section; widgets: Widget[]; render: (w: Widget) => ReactNode }) {
  const [collapsed, setCollapsed] = useState(Boolean(section.collapsed));
  return (
    <section className="oa-dash-section" data-oa-section-id={section.id}>
      <header className="oa-dash-section-head">
        <button type="button" className="oa-dash-section-toggle" aria-expanded={!collapsed} onClick={() => setCollapsed((c) => !c)}>
          <span aria-hidden="true" className="oa-dash-caret">
            {collapsed ? '▸' : '▾'}
          </span>
          <h2 className="oa-dash-section-title">{section.title}</h2>
        </button>
        {section.description && <p className="oa-dash-section-desc">{section.description}</p>}
      </header>
      {!collapsed && <Grid widgets={widgets} render={render} sectionId={section.id} />}
    </section>
  );
}

function TabsBlock({ tabs, render }: { tabs: Array<{ section: Section; widgets: Widget[] }>; render: (w: Widget) => ReactNode }) {
  const [active, setActive] = useState(tabs[0]?.section.id ?? null);
  const editor = useEditorBridge();
  // Selecting a widget in another tab (from the settings panel) shows that tab.
  useEffect(() => {
    const owner = tabs.find((t) => t.widgets.some((w) => w.id === editor?.selectedId));
    if (owner) setActive(owner.section.id);
  }, [editor?.selectedId, tabs]);
  const current = tabs.find((t) => t.section.id === active) ?? tabs[0];
  if (!current) return null;
  return (
    <section className="oa-dash-tabs">
      <div className="oa-dash-tablist" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.section.id}
            type="button"
            role="tab"
            id={`tab-${t.section.id}`}
            aria-selected={t.section.id === current.section.id}
            aria-controls={`panel-${t.section.id}`}
            className="oa-dash-tab"
            data-oa-section-id={t.section.id}
            onClick={() => setActive(t.section.id)}
          >
            {t.section.title}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${current.section.id}`} aria-labelledby={`tab-${current.section.id}`}>
        {current.section.description && <p className="oa-dash-section-desc">{current.section.description}</p>}
        <Grid widgets={current.widgets} render={render} sectionId={current.section.id} />
      </div>
    </section>
  );
}

export function DashboardView(props: DashboardViewProps) {
  const { structure, data } = props;
  const own = useDashboardFilters(structure.filters, { syncUrl: false });
  const filters = props.filters ?? own;
  const client = useComputeClient(props.computeClient);
  const state = useWidgetValues(structure, data, filters.values, client, props.now);
  const editor = useEditorBridge();
  const [appTheme, setAppTheme] = useState<'light' | 'dark'>(() => props.appTheme ?? currentAppTheme());
  const [appStyle, setAppStyle] = useState(() => currentAppStyle());

  // Follow the app's light/dark and style switches when the page does not fix them.
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      if (!props.appTheme) setAppTheme(currentAppTheme());
      setAppStyle(currentAppStyle());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-style'],
    });
    return () => observer.disconnect();
  }, [props.appTheme]);

  const { onValues } = props;
  useEffect(() => {
    if (!state.pending) onValues?.(state);
  }, [state, onValues]);

  const theme = useMemo(
    () => dashboardTheme(structure.theme, props.workspaceTheme, appTheme, appStyle),
    [structure.theme, props.workspaceTheme, appTheme, appStyle],
  );

  const choicesByFilterId = useMemo(() => {
    const map = new Map<string, Scalar[]>();
    for (const filter of structure.filters) {
      map.set(filter.id, choicesFor(filter, structure.datasets, data));
    }
    return map;
  }, [structure.filters, structure.datasets, data]);

  const filterChoices = useCallback(
    (filter: StoredFilter) => choicesByFilterId.get(filter.id) ?? choicesFor(filter, structure.datasets, data),
    [choicesByFilterId, structure.datasets, data],
  );

  const context: ViewContext = useMemo(
    () => ({
      structure,
      exportAllowed: structure.settings.export_allowed,
      filterValues: filters.values,
      setFilter: filters.setValue,
      filterChoices,
      renderEmbed: props.renderEmbed,
      renderMarkdown: props.renderMarkdown,
      onExportCsv: props.onExportCsv,
    }),
    [structure, filters.values, filters.setValue, filterChoices, props.renderEmbed, props.renderMarkdown, props.onExportCsv],
  );

  const statusOf = (w: Widget) => (w.query ? props.datasetStatus?.[w.query.dataset] : undefined);
  const { renderWidgetChrome } = props;
  const render = (w: Widget) => (
    <WidgetFrame
      key={w.id}
      widget={w}
      value={state.values[w.id]}
      status={statusOf(w)}
      context={context}
      layout={editor?.preview[w.id] ?? w.layout}
      mobile={structure.mobile_layout?.[w.id]}
      chrome={renderWidgetChrome?.(w)}
    />
  );

  const blocks = blocksOf(structure);
  const asOf = asOfOf(structure);
  const showHeader = props.showHeader !== false;

  return (
    <div
      className={`oa-dash is-${theme.mode} density-${theme.tokens.density} chart-${theme.tokens.chart_style}${structure.mobile_layout ? ' has-mobile-layout' : ''} ${props.className ?? ''}`}
      style={theme.vars as CSSProperties}
      data-oa-dashboard=""
      aria-busy={state.pending || undefined}
    >
      {showHeader && (
        <header className="oa-dash-head">
          <div className="oa-dash-head-text">
            {editor?.rename ? (
              <EditableDashboardTitle title={structure.title} onRename={editor.rename} />
            ) : (
              <h1 className="oa-dash-title">{structure.title}</h1>
            )}
            {structure.meta.description && <p className="oa-dash-desc">{structure.meta.description}</p>}
          </div>
          <div className="oa-dash-head-side">
            {asOf && (
              <span className="oa-dash-asof" title={asOf.detail}>
                {asOf.text}
              </span>
            )}
            {props.headerActions}
          </div>
        </header>
      )}
      <FilterBar filters={structure.filters} values={filters.values} context={context} onReset={filters.reset} />
      {structure.widgets.length === 0 && !editor && <div className="oa-dash-empty">This dashboard has no widgets yet.</div>}
      {blocks.map((block) =>
        block.kind === 'top' ? (
          <Grid key="top" widgets={block.widgets} render={render} sectionId={null} />
        ) : block.kind === 'section' ? (
          <SectionBlock key={block.section.id} section={block.section} widgets={block.widgets} render={render} />
        ) : (
          <TabsBlock key={block.tabs[0]!.section.id} tabs={block.tabs} render={render} />
        ),
      )}
    </div>
  );
}

function EditableDashboardTitle({ title, onRename }: { title: string; onRename: (title: string) => void }) {
  const [draft, setDraft] = useState(title);

  useEffect(() => {
    setDraft(title);
  }, [title]);

  const commit = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraft(title);
      return;
    }
    if (trimmed !== title) {
      onRename(trimmed);
    }
  };

  return (
    <input
      type="text"
      className="oa-dash-title oa-dash-title-input"
      aria-label="Dashboard title"
      placeholder="Untitled dashboard"
      value={draft}
      maxLength={200}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          setDraft(title);
          e.currentTarget.blur();
        }
      }}
    />
  );
}
