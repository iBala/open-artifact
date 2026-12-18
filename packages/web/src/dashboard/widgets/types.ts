import type { ReactNode } from 'react';
import type { Column, FilterValue, FilterValues, Row, WidgetValue } from '@open-artifact/dashboard/engine';
import type { DashboardStructure, Scalar, StoredFilter, Widget } from '@open-artifact/dashboard';

/** The rows a chart or table draws. */
export type RowsValue = Extract<WidgetValue, { kind: 'rows' }>;

/** What the whole view shares with each widget. */
export interface ViewContext {
  structure: DashboardStructure;
  /** Whether viewers may export data (the dashboard's settings). */
  exportAllowed: boolean;
  filterValues: FilterValues;
  setFilter: (filterId: string, value: FilterValue | null | undefined) => void;
  /** The choices of a select filter: its fixed options, else the data's distinct values. */
  filterChoices: (filter: StoredFilter) => Scalar[];
  /** Draws an embedded artifact. Without it, an embed shows a placeholder card. */
  renderEmbed?: (artifactId: string, widget: Widget) => ReactNode;
  /**
   * Markdown to HTML for text and callout widgets. Default: the doc package,
   * loaded lazily (large; see the lane report). A page may pass HTML the server
   * rendered with the same package instead.
   */
  renderMarkdown?: (source: string) => string | Promise<string>;
  /** Called with the rows a table exports, instead of downloading a file. For tests and hosts. */
  onExportCsv?: (widget: Widget, csv: string) => void;
}

export interface WidgetProps<V extends WidgetValue = WidgetValue> {
  widget: Widget;
  value: V;
  context: ViewContext;
}

export type { Column, Row };
