// @vitest-environment jsdom
/**
 * DashboardView: every v1 core widget renders from the fixture, plus the
 * states (loading, error, no data, not supported), sections and tabs, theme
 * variables, the as-of badge and the comment anchor on every widget.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { planOps, type DashboardStructure } from '@open-artifact/dashboard';
import { createSyncClient } from '../../src/dashboard/compute/client';
import { DashboardView, type DashboardViewProps } from '../../src/dashboard/DashboardView';
import { purchaseOrderDashboard } from '../../src/dashboard/dev/fixture';

afterEach(cleanup);

const NOW = new Date('2026-12-17T10:00:00Z');
const { structure, rows } = purchaseOrderDashboard(600);
const author = { id: 'u:t', kind: 'user' as const, name: 'T' };

function edit(s: DashboardStructure, ops: unknown[]): DashboardStructure {
  const r = planOps(s, ops, { mode: 'direct', author });
  if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '));
  return r.structure;
}

async function show(props: Partial<DashboardViewProps> = {}) {
  const utils = render(<DashboardView structure={structure} data={{ 'd:po': rows }} computeClient={createSyncClient()} now={NOW} appTheme="light" {...props} />);
  // Values arrive asynchronously (the compute client returns a promise).
  await waitFor(() => expect(document.querySelector('[data-oa-dashboard]')?.getAttribute('aria-busy')).toBeNull());
  return utils;
}

const widget = (id: string) => document.querySelector<HTMLElement>(`[data-oa-widget-id="${id}"]`)!;

describe('DashboardView', () => {
  beforeAll(() => {
    // jsdom has no layout; charts fall back to a fixed size.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('puts data-oa-widget-id on every widget it shows, and theme variables on the root', async () => {
    await show();
    const root = document.querySelector<HTMLElement>('[data-oa-dashboard]')!;
    expect(root.style.getPropertyValue('--oa-accent')).toBe('#3141f5');
    expect(root.style.getPropertyValue('--oa-palette-1')).toBeTruthy();
    // Tabs show one panel at a time: the first tab's widgets, plus everything outside tabs.
    const shown = [...document.querySelectorAll('[data-oa-widget-id]')].map((e) => e.getAttribute('data-oa-widget-id'));
    const hiddenTab = structure.widgets.filter((w) => w.section_id === 's:trend').map((w) => w.id);
    expect(shown.sort()).toEqual(structure.widgets.map((w) => w.id).filter((id) => !hiddenTab.includes(id)).sort());
  });

  it('kpi: value, change and sparkline', async () => {
    await show();
    expect(within(widget('w:open_value')).getByTestId('kpi-value').textContent).toMatch(/^₹[\d.]+ (Cr|L)$/);
    const monthly = widget('w:monthly_kpi');
    expect(monthly.querySelector('.oa-dash-change')?.textContent).toMatch(/%$/);
    expect(monthly.querySelector('.oa-dash-sparkline path')?.getAttribute('d')).toMatch(/^M/);
  });

  it('kpi_row: one item per entry', async () => {
    await show();
    const items = widget('w:totals').querySelectorAll('.oa-dash-kpi-item');
    expect(items).toHaveLength(3);
    expect(items[0]!.textContent).toContain('Orders');
    expect(items[0]!.querySelector('.oa-dash-kpi-value')!.textContent).toBe('600');
  });

  it('bar: stacked series per category, with datum anchors', async () => {
    await show();
    const bar = widget('w:by_month');
    const categories = bar.querySelectorAll('[data-oa-datum-key]');
    expect(categories.length).toBeGreaterThan(12);
    expect(categories[0]!.getAttribute('data-oa-datum-key')).toMatch(/^\d{4}-\d{2}$/);
    expect(categories[0]!.querySelectorAll('.oa-dash-bar').length).toBe(4); // four regions stacked
    expect(within(bar).getByLabelText('Legend').textContent).toContain('North');
  });

  it('bar: horizontal with values, and grouped', async () => {
    await show();
    const top = widget('w:top_suppliers');
    expect(top.querySelectorAll('[data-oa-datum-key]')).toHaveLength(10);
    expect(top.querySelectorAll('.oa-dash-value').length).toBe(10);
    const grouped = widget('w:supplier_lines');
    expect(grouped.querySelectorAll('[data-oa-datum-key]')[0]!.querySelectorAll('.oa-dash-bar')).toHaveLength(2);
  });

  it('bar: a hover shows a tooltip with every series', async () => {
    await show();
    const first = widget('w:by_month').querySelector('[data-oa-datum-key]')!;
    fireEvent.mouseMove(first, { clientX: 40, clientY: 40 });
    const tip = widget('w:by_month').querySelector('.oa-dash-tooltip')!;
    expect(tip.querySelectorAll('.oa-dash-tooltip-row')).toHaveLength(4);
  });

  it('line and area: drawn in the Trend tab', async () => {
    await show();
    fireEvent.click(screen.getByRole('tab', { name: 'Trend' }));
    expect(widget('w:trend').querySelector('.oa-dash-line')!.getAttribute('d')).toContain('C'); // smooth curve
    expect(widget('w:area').querySelectorAll('.oa-dash-area')).toHaveLength(4);
    expect(widget('w:top_suppliers')).toBeNull();
  });

  it('donut: one slice per status and the total', async () => {
    await show();
    const donut = widget('w:status');
    expect(donut.querySelectorAll('.oa-dash-slice')).toHaveLength(5);
    expect(donut.querySelector('.oa-dash-donut-value')!.textContent).toBe('600');
  });

  it('table: pages, link and badge columns, conditional formats', async () => {
    await show();
    const table = widget('w:orders');
    const bodyRows = table.querySelectorAll('tbody tr');
    expect(bodyRows).toHaveLength(50);
    const link = bodyRows[0]!.querySelector('a')!;
    expect(link.getAttribute('href')).toMatch(/^https:\/\/erp\.example\.com\/po\//);
    expect(link.textContent).toMatch(/^PO-/);
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(table.querySelector('.oa-dash-badge')).not.toBeNull();
    // Sorted by value desc: the first rows are over ₹10 L and tinted.
    expect((bodyRows[0]!.querySelectorAll('td')[4] as HTMLElement).style.background).toContain('color-mix');
    expect(within(table).getByText('1–50 of 600')).toBeTruthy();
    fireEvent.click(within(table).getByLabelText('Next page'));
    expect(within(table).getByText('51–100 of 600')).toBeTruthy();
  });

  it('table: sorts by a column and searches rows', async () => {
    await show();
    const table = widget('w:orders');
    fireEvent.click(within(table).getByRole('button', { name: /supplier/ }));
    const first = table.querySelectorAll('tbody tr')[0]!.querySelectorAll('td')[1]!.textContent;
    expect(first).toBe('Acme Metals');
    fireEvent.change(within(table).getByLabelText('Search Orders'), { target: { value: 'ganga' } });
    const all = [...table.querySelectorAll('tbody tr')].map((r) => r.querySelectorAll('td')[1]!.textContent);
    expect(all.every((s) => s === 'Ganga Paper')).toBe(true);
    expect(within(table).getByText(/of 600 rows/)).toBeTruthy();
  });

  it('table: exports the sorted, searched rows as CSV', async () => {
    const onExportCsv = vi.fn();
    await show({ onExportCsv });
    const table = widget('w:orders');
    fireEvent.change(within(table).getByLabelText('Search Orders'), { target: { value: 'ganga' } });
    fireEvent.click(within(table).getByRole('button', { name: 'Export CSV' }));
    const csv = onExportCsv.mock.calls[0]![1] as string;
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('PO,supplier,region,Ordered,Value,status');
    expect(lines.slice(1).every((l) => l.includes('Ganga Paper'))).toBe(true);
  });

  it('table: no export when the dashboard does not allow it', async () => {
    await show({ structure: edit(structure, [{ op: 'set_settings', export_allowed: false }]) });
    expect(within(widget('w:orders')).queryByRole('button', { name: 'Export CSV' })).toBeNull();
  });

  it('table: a page of more than 200 rows scrolls virtually', async () => {
    await show({ structure: edit(structure, [{ op: 'update_widget', id: 'w:orders', props: { page_size: 500 } }]) });
    const table = widget('w:orders');
    expect(table.querySelector('[data-virtual]')).not.toBeNull();
    const drawn = table.querySelectorAll('tbody tr:not([aria-hidden])').length;
    expect(drawn).toBeLessThan(60);
    expect(within(table).getByText('1–500 of 600')).toBeTruthy();
  });

  it('text and callout: Markdown rendered by the doc package', async () => {
    await show();
    await waitFor(() => expect(widget('w:notes').querySelector('ul li strong')?.textContent).toBe('Open'), { timeout: 5000 });
    expect(widget('w:notes').querySelector('a')!.getAttribute('href')).toBe('https://example.com/policy');
    await waitFor(() => expect(widget('w:note').querySelector('strong')?.textContent).toBe('before tax'));
    expect(widget('w:note').querySelector('[role="note"]')!.className).toContain('is-warning');
  });

  it('text: a page can supply its own renderer (for server-rendered HTML)', async () => {
    await show({ renderMarkdown: (md) => `<p data-test="own">${md.length}</p>` });
    await waitFor(() => expect(widget('w:notes').querySelector('[data-test="own"]')).not.toBeNull());
  });

  it('heading, divider and embed (placeholder, or the page’s renderer)', async () => {
    await show();
    expect(widget('w:heading').querySelector('h3')!.textContent).toBe('Orders');
    expect(widget('w:divider').querySelector('hr')).not.toBeNull();
    expect(widget('w:embed').textContent).toContain('art_policy01');
    cleanup();
    await show({ renderEmbed: (id) => <iframe title={`embed ${id}`} /> });
    expect(screen.getByTitle('embed art_policy01')).toBeTruthy();
  });

  it('v1.1 types show "not supported yet"', async () => {
    await show();
    expect(widget('w:funnel').textContent).toContain('not supported yet');
  });

  it('a grid filter widget and the filter bar both narrow every widget', async () => {
    const values: Record<string, unknown> = {};
    const setValue = vi.fn((id: string, v: unknown) => (values[id] = v));
    const { rerender } = await show({ filters: { values: {}, setValue } });
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: '0' } });
    expect(setValue).toHaveBeenCalledWith('f:status', expect.any(String));
    const status = setValue.mock.calls[0]![1] as string;
    rerender(<DashboardView structure={structure} data={{ 'd:po': rows }} computeClient={createSyncClient()} now={NOW} appTheme="light" filters={{ values: { 'f:status': status }, setValue }} />);
    const expected = rows.filter((r) => r.status === status).length;
    await waitFor(() => expect(widget('w:totals').querySelector('.oa-dash-kpi-value')!.textContent).toBe(String(expected)));
    // The number range sits in the grid as a filter widget.
    const min = within(widget('w:value_filter')).getByLabelText('Value minimum');
    fireEvent.change(min, { target: { value: '100000' } });
    fireEvent.blur(min);
    expect(setValue).toHaveBeenLastCalledWith('f:value', { min: 100000 });
  });

  it('shows the as-of badge from the datasets', async () => {
    await show();
    expect(screen.getByText(/^Data as of 17 Dec 2026, 09:30$/)).toBeTruthy();
  });

  it('dark: the app’s dark register, unless the dashboard fixes a mode', async () => {
    await show({ appTheme: 'dark' });
    const root = document.querySelector<HTMLElement>('[data-oa-dashboard]')!;
    expect(root.className).toContain('is-dark');
    expect(root.style.getPropertyValue('--oa-surface')).toBe('#171a21');
    cleanup();
    await show({ appTheme: 'dark', structure: edit(structure, [{ op: 'set_theme', theme: { mode: 'light', colors: { accent: '#ff0066' } } }]) });
    const light = document.querySelector<HTMLElement>('[data-oa-dashboard]')!;
    expect(light.className).toContain('is-light');
    expect(light.style.getPropertyValue('--oa-accent')).toBe('#ff0066');
  });

  it('a workspace theme sits under the dashboard’s', async () => {
    await show({ workspaceTheme: { colors: { accent: '#00aa00', positive: '#123456' } }, structure: edit(structure, [{ op: 'set_theme', theme: { colors: { accent: '#ff0066' } } }]) });
    const root = document.querySelector<HTMLElement>('[data-oa-dashboard]')!;
    expect(root.style.getPropertyValue('--oa-accent')).toBe('#ff0066');
    expect(root.style.getPropertyValue('--oa-positive')).toBe('#123456');
  });

  it('sections collapse', async () => {
    await show();
    fireEvent.click(screen.getByRole('button', { name: /Detail/ }));
    expect(widget('w:orders')).toBeNull();
  });

  it('states: loading, load error with retry, no data, and a widget error', async () => {
    const retry = vi.fn();
    await show({ data: {}, datasetStatus: { 'd:po': { state: 'loading' } } });
    expect(widget('w:open_value').querySelector('[aria-busy="true"]')).not.toBeNull();
    cleanup();
    await show({ data: {}, datasetStatus: { 'd:po': { state: 'error', message: 'host timed out', retry } } });
    expect(widget('w:open_value').textContent).toContain('host timed out');
    fireEvent.click(within(widget('w:open_value')).getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
    cleanup();
    await show({ data: {} });
    expect(widget('w:open_value').textContent).toContain('No data yet');
    cleanup();
    // A schema change dropped a column the widget used: it says so, the rest still draws.
    const broken = { ...structure, widgets: structure.widgets.map((w) => (w.id === 'w:open_value' ? { ...w, query: { ...w.query!, measures: [{ key: 'gone', agg: 'sum' as const }] } } : w)) };
    await show({ structure: broken });
    expect(widget('w:open_value').querySelector('[role="alert"]')!.textContent).toContain('gone');
    expect(widget('w:totals').querySelector('.oa-dash-kpi-value')).not.toBeNull();
  });

  it('charts say so when the filters leave nothing', async () => {
    await show({ filters: { values: { 'f:supplier': 'no such supplier' }, setValue: () => undefined } });
    expect(widget('w:by_month').textContent).toContain('Nothing matches the current filters.');
    expect(widget('w:orders').textContent).toContain('No rows.');
  });

  it('a widget that throws while drawing is contained', async () => {
    await show({
      renderEmbed: () => {
        throw new Error('boom');
      },
    });
    expect(widget('w:embed').textContent).toContain('This widget could not be drawn');
    expect(widget('w:embed').textContent).toContain('boom');
    expect(widget('w:totals').querySelector('.oa-dash-kpi-value')).not.toBeNull();
  });
});
