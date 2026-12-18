// @vitest-environment jsdom
/**
 * DashboardEditor turns what a person does into DashboardOp[] (no network),
 * checks each batch locally with planOps first, and shows its teaching errors
 * inline instead of sending a batch that would fail.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { planOps, type DashboardOp, type DashboardStructure } from '@open-artifact/dashboard';
import { createSyncClient } from '../../src/dashboard/compute/client';
import { purchaseOrderDashboard } from '../../src/dashboard/dev/fixture';
import { DashboardEditor } from '../../src/dashboard/editor/DashboardEditor';

afterEach(cleanup);

const author = { id: 'u:t', kind: 'user' as const, name: 'T' };
const { structure: initial, rows } = purchaseOrderDashboard(300);

/** The editor with a caller that applies each batch, as the page will (to the Y.Doc). */
function setup(start: DashboardStructure = initial) {
  const sent: DashboardOp[][] = [];
  let current = start;
  function Harness() {
    const [structure, setStructure] = useState(start);
    return (
      <DashboardEditor
        structure={structure}
        data={{ 'd:po': rows }}
        computeClient={createSyncClient()}
        appTheme="light"
        author={author}
        onOps={(ops) => {
          sent.push(ops);
          const r = planOps(current, ops, { mode: 'direct', author });
          if (!r.ok) throw new Error(`editor sent a failing batch: ${r.errors[0]!.message}`);
          current = r.structure;
          setStructure(r.structure);
        }}
      />
    );
  }
  render(<Harness />);
  return { sent, structure: () => current };
}

const widget = (id: string) => document.querySelector<HTMLElement>(`[data-oa-widget-id="${id}"]`)!;
const panel = () => screen.getByLabelText('Widget settings');

describe('DashboardEditor', () => {
  it('adds a widget from the menu as add_widget with a sensible query, and selects it', async () => {
    const { sent, structure } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add widget' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Bar/ }));
    const op = sent[0]![0] as Extract<DashboardOp, { op: 'add_widget' }>;
    expect(op).toMatchObject({ op: 'add_widget', type: 'bar', query: { dataset: 'd:po', groupBy: ['region'] }, props: { x_key: 'region', y_keys: ['total_value'] } });
    expect(structure().widgets.some((w) => w.id === op.id)).toBe(true);
    await waitFor(() => expect(widget(op.id!).className).toContain('is-selected'));
    expect(within(panel()).getByLabelText('Title')).toHaveProperty('value', 'New bar chart');
  });

  it('v1.1 types are listed but not offered', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add widget' }));
    expect(screen.getByRole('menuitem', { name: /^Funnel/ })).toHaveProperty('disabled', true);
  });

  it('shows planOps’ teaching error inline and sends nothing when a batch would fail', () => {
    const { sent } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add widget' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Embed/ }));
    fireEvent.change(screen.getByLabelText('Artifact id to embed'), { target: { value: 'not-an-id' } });
    fireEvent.click(screen.getByRole('button', { name: 'Embed' }));
    expect(sent).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toMatch(/artifact id looks like "art_abc123"/);
  });

  it('settings: title, a prop from the schema form, style and type change become ops', () => {
    const { sent } = setup();
    fireEvent.pointerDown(widget('w:top_suppliers'));
    const p = panel();
    const title = within(p).getByLabelText('Title');
    fireEvent.change(title, { target: { value: 'Biggest suppliers' } });
    fireEvent.blur(title);
    expect(sent.at(-1)).toEqual([{ op: 'update_widget', id: 'w:top_suppliers', title: 'Biggest suppliers' }]);
    fireEvent.change(within(p).getByLabelText('Mode'), { target: { value: 'stacked' } });
    expect(sent.at(-1)).toEqual([{ op: 'update_widget', id: 'w:top_suppliers', props: { mode: 'stacked' } }]);
    fireEvent.click(within(p).getByLabelText('Show values'));
    expect(sent.at(-1)).toEqual([{ op: 'update_widget', id: 'w:top_suppliers', props: { show_values: false } }]);
    fireEvent.change(within(p).getByLabelText('Emphasis'), { target: { value: 'strong' } });
    expect(sent.at(-1)).toEqual([{ op: 'update_widget', id: 'w:top_suppliers', style: { emphasis: 'strong' } }]);
    fireEvent.change(within(p).getByLabelText('Type'), { target: { value: 'line' } });
    expect(sent.at(-1)).toEqual([{ op: 'change_widget_type', id: 'w:top_suppliers', type: 'line' }]);
  });

  it('settings: the X key picker offers the fields of the query result', () => {
    setup();
    fireEvent.pointerDown(widget('w:by_month'));
    const options = [...within(panel()).getByLabelText(/X key/).querySelectorAll('option')].map((o) => o.textContent);
    expect(options).toEqual(['order_date', 'region', 'value']);
  });

  it('settings: the query editor sends the whole new query, or explains why it can’t', () => {
    const { sent } = setup();
    fireEvent.pointerDown(widget('w:status'));
    const limit = within(panel()).getByLabelText('Limit');
    fireEvent.change(limit, { target: { value: '3' } });
    fireEvent.blur(limit);
    expect(sent.at(-1)).toEqual([{ op: 'update_widget', id: 'w:status', query: { dataset: 'd:po', groupBy: ['status'], measures: [{ key: '*', agg: 'count', as: 'orders' }], limit: 3 } }]);
    // Grouping by region would leave label_key "status" pointing at nothing: refused, with the reason.
    const before = sent.length;
    fireEvent.change(within(panel()).getByLabelText('Group 1 field'), { target: { value: 'region' } });
    expect(sent).toHaveLength(before);
    expect(screen.getAllByRole('alert').map((a) => a.textContent).join(' ')).toMatch(/status/);
  });

  it('settings: duplicate and delete', () => {
    const { sent, structure } = setup();
    fireEvent.pointerDown(widget('w:status'));
    fireEvent.click(within(panel()).getByRole('button', { name: 'Duplicate' }));
    expect(sent.at(-1)).toEqual([{ op: 'duplicate_widget', id: 'w:status' }]);
    fireEvent.click(within(panel()).getByRole('button', { name: 'Delete' }));
    expect(sent.at(-1)).toEqual([{ op: 'delete_widget', id: 'w:status' }]);
    expect(structure().widgets.some((w) => w.id === 'w:status')).toBe(false);
  });

  it('arrow keys move the selected widget; covered widgets are pushed down with set_layout', () => {
    const { sent, structure } = setup();
    fireEvent.pointerDown(widget('w:value_filter'));
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(sent.at(-1)).toEqual([{ op: 'move_widget', id: 'w:value_filter', layout: { x: 0, y: 8, w: 4, h: 1 } }]);
    // Up into the charts' rows: the charts are pushed below it.
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    const op = sent.at(-1)![0] as Extract<DashboardOp, { op: 'set_layout' }>;
    expect(op.op).toBe('set_layout');
    const by = Object.fromEntries(op.items.map((i) => [i.id, i]));
    expect(by['w:value_filter']).toMatchObject({ x: 0, y: 6 });
    expect(structure().widgets.find((w) => w.id === 'w:by_month')!.layout.y).toBeGreaterThanOrEqual(7);
    // Shift resizes.
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true });
    expect((sent.at(-1)![0] as { op: string }).op).toMatch(/move_widget|set_layout/);
    expect(structure().widgets.find((w) => w.id === 'w:value_filter')!.layout.w).toBe(5);
  });

  it('drags to move and resize on the grid', () => {
    const { sent } = setup();
    const w = widget('w:open_value');
    // jsdom grid: 1200 px wide, 12 columns, 12 px gaps, 60 px rows → 101 px per column, 72 px per row.
    fireEvent.pointerDown(w.querySelector('.oa-dash-drag')!, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 100 + 101 * 9, clientY: 100 });
    expect(w.style.getPropertyValue('--oa-x')).toBe('10'); // previewed live
    fireEvent.pointerUp(window);
    expect(sent.at(-1)![0]).toMatchObject({ op: 'set_layout' });
    const resize = widget('w:open_value').querySelector('.oa-dash-resize.is-s')!;
    fireEvent.pointerDown(resize, { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(window, { clientX: 0, clientY: 72 * 2 });
    fireEvent.pointerUp(window);
    const last = sent.at(-1)![0] as { op: string; layout?: { h: number }; items?: Array<{ id: string; h?: number }> };
    const h = last.op === 'move_widget' ? last.layout!.h : last.items!.find((i) => i.id === 'w:open_value')!.h;
    expect(h).toBe(4);
  });

  it('filter editor: add, retype, place in the grid, default, delete', () => {
    const { sent } = setup();
    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    const filters = screen.getByLabelText('Filters', { selector: '.oa-dash-panel' });
    fireEvent.change(within(filters).getByLabelText('New filter column'), { target: { value: 'lines' } });
    fireEvent.click(within(filters).getByRole('button', { name: 'Add filter' }));
    expect(sent.at(-1)![0]).toMatchObject({ op: 'add_filter', type: 'number_range', label: 'Lines', column: 'lines' });
    fireEvent.change(within(filters).getByLabelText('Status type'), { target: { value: 'multi_select' } });
    expect(sent.at(-1)).toEqual([{ op: 'update_filter', id: 'f:status', type: 'multi_select', default: null }]);
    fireEvent.change(within(filters).getByLabelText('Region placement'), { target: { value: 'grid' } });
    expect(sent.at(-1)).toEqual([{ op: 'update_filter', id: 'f:region', placement: 'grid' }]);
    fireEvent.change(within(filters).getByLabelText('Order date default'), { target: { value: 'last_30_days' } });
    expect(sent.at(-1)).toEqual([{ op: 'set_default_filters', values: { 'f:date': { preset: 'last_30_days' } } }]);
    const supplier = within(filters).getByText('Supplier', { selector: 'legend' }).closest('fieldset')!;
    fireEvent.click(within(supplier as HTMLElement).getByRole('button', { name: 'Delete filter' }));
    expect(sent.at(-1)).toEqual([{ op: 'delete_filter', id: 'f:supplier' }]);
  });

  it('theme and settings panel: tokens, colours, title, export', () => {
    const { sent } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Theme and settings' }));
    const p = screen.getByLabelText('Dashboard settings');
    fireEvent.change(within(p).getByLabelText('Density'), { target: { value: 'compact' } });
    expect(sent.at(-1)).toEqual([{ op: 'set_theme', theme: { density: 'compact' } }]);
    fireEvent.change(within(p).getByLabelText('Mode'), { target: { value: 'dark' } });
    expect(sent.at(-1)).toEqual([{ op: 'set_theme', theme: { mode: 'dark' } }]);
    expect(document.querySelector('[data-oa-dashboard]')!.className).toContain('is-dark');
    fireEvent.change(within(p).getByLabelText('Mode'), { target: { value: '' } });
    expect(sent.at(-1)).toEqual([{ op: 'set_theme', theme: { density: 'compact' }, replace: true }]);
    fireEvent.input(within(p).getByLabelText(/Accent colour/), { target: { value: '#ff0066' } });
    expect(sent.at(-1)).toEqual([{ op: 'set_theme', theme: { colors: { accent: '#ff0066' } } }]);
    const title = within(p).getByLabelText('Title');
    fireEvent.change(title, { target: { value: 'POs' } });
    fireEvent.blur(title);
    expect(sent.at(-1)).toEqual([{ op: 'rename', title: 'POs' }]);
    fireEvent.click(within(p).getByLabelText('Viewers may export data as CSV'));
    expect(sent.at(-1)).toEqual([{ op: 'set_settings', export_allowed: false }]);
  });

  it('adds sections and tabs', () => {
    const { sent } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add tab' }));
    expect(sent.at(-1)![0]).toMatchObject({ op: 'add_section', kind: 'tab', title: 'New tab' });
    expect(screen.getByRole('tab', { name: 'New tab' })).toBeTruthy();
  });

  it('shows the validator’s problems for the selected widget', () => {
    const broken = planOps(initial, [{ op: 'update_widget', id: 'w:status', props: { label_key: 'statuss' } }], { mode: 'direct', author });
    // The core refuses unknown result fields in ops; a stored structure can still carry one after a refresh.
    const structure = broken.ok ? broken.structure : { ...initial, widgets: initial.widgets.map((w) => (w.id === 'w:status' ? { ...w, props: { ...w.props, label_key: 'statuss' } } : w)) };
    setup(structure);
    fireEvent.pointerDown(widget('w:status'));
    expect(within(panel()).getByRole('alert').textContent).toMatch(/"statuss".*did you mean "status"/);
  });

  it('accepts and rejects suggestions', () => {
    const suggested = planOps(initial, [{ op: 'rename', title: 'POs by region' }], { mode: 'suggest', author: { id: 'ai', kind: 'ai', name: 'AI' } });
    expect(suggested.ok).toBe(true);
    const { sent } = setup(suggested.structure);
    expect(screen.getByLabelText('Suggestions').textContent).toContain('AI suggests');
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    expect(sent.at(-1)).toEqual([{ op: 'accept_suggestion', id: suggested.suggestion_id }]);
  });

  it('makes no network calls', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add widget' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Table/ }));
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
