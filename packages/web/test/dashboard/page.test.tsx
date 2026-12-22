// @vitest-environment jsdom
/**
 * The dashboard page as the app opens it (the registry's Editor): the live
 * Y.Doc drawn and redrawn on remote changes, Reading/Editing by role, rows
 * through the rows endpoint, comments on widgets and data points, the
 * versions drawer, the share policy for sensitive dashboards, the per-viewer
 * placeholder, and editor ops posted with the live revision.
 *
 * The live connection is replaced by a plain Y.Doc the test writes to, the
 * way the server's writes arrive.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Y from 'yjs';
import { dashboardRevision, planOps, structureToYDoc, writeStructure, type DashboardStructure } from '@open-artifact/dashboard';
import type { CommentThread } from '@open-artifact/shared';
import type { SharedArtifact } from '../../src/api';
import { Router } from '../../src/router';
import { purchaseOrderDashboard } from '../../src/dashboard/dev/fixture';
import { clearRowsCache } from '../../src/dashboard/page/rows';
import type { LiveEditorProps } from '../../src/types/registry';

const live = vi.hoisted(() => ({ current: null as null | { ydoc: unknown } }));

vi.mock('../../src/doc/live', () => ({
  caretColorFor: () => '#3141F5',
  useLiveDoc: () =>
    live.current && {
      ydoc: live.current.ydoc,
      provider: { awareness: null, setAwarenessField: () => undefined },
      status: 'saved',
      synced: true,
      writable: true,
    },
}));

const { default: DashboardPage, SENSITIVE_REASON } = await import('../../src/dashboard/page/DashboardPage');

const author = { id: 'u:t', kind: 'user' as const, name: 'T' };
const { structure: fixture, rows } = purchaseOrderDashboard(120);

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let restoreAnswer: Record<string, unknown>;
let viewerAnswer: () => Response;
let pullAnswer: () => Response;

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  calls = [];
  clearRowsCache();
  restoreAnswer = { restored_from: 1, version: 3, revision: 'x', expired_datasets: [] };
  viewerAnswer = () => respond({ rows });
  pullAnswer = () => respond({ dataset: 'd:po', access: 'per_viewer', as_of: '', row_count: 0 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? 'GET';
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (url.endsWith('/viewer')) return viewerAnswer();
      if (url.endsWith('/pull')) return pullAnswer();
      if (url.includes('/datasets/')) return respond({ schema: [], rows });
      if (url.endsWith('/text')) return respond({ revision: 'r', widgets: {} });
      if (url === '/api/ai/status') return respond({ available: false, usedToday: 0, dailyLimit: 0, admin: false });
      if (url.includes('/mention-candidates')) return respond({ candidates: [] });
      if (url.endsWith('/comments') && method === 'POST') {
        return respond({ id: 'th1', artifactId: 'art1', status: 'open', anchor: { kind: 'widget', widgetId: body.position.widgetId, snippet: 'x' }, anchorLost: false, anchorDrifted: false, createdAt: '', resolvedAt: null, comments: [], mentions: { notified: [], shared: [], awaitingAccess: [] } });
      }
      if (url.endsWith('/versions') && method === 'GET') {
        return respond({
          current: 2,
          versions: [
            { version: 2, title: 'Purchase orders', createdAt: '2026-12-17T10:00:00Z', reason: 'agent', label: null, author: null, current: true },
            { version: 1, title: 'Purchase orders', createdAt: '2026-12-16T10:00:00Z', reason: 'publish', label: 'First', author: null, current: false },
          ],
        });
      }
      if (url.includes('/restore')) return respond(restoreAnswer);
      if (url.endsWith('/ops')) return respond({ ok: true, revision: 'r9', applied: 1, created: [], summary: [], broken_widgets: [], warnings: [] });
      return respond({ error: { code: 'not_found', message: 'No such thing' } }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  live.current = null;
});

function artifact(youMay: SharedArtifact['youMay']): SharedArtifact {
  return { id: 'art1', slug: 'dash1', title: 'Purchase orders', type: 'dashboard', youMay } as unknown as SharedArtifact;
}

function show(options: { structure?: DashboardStructure; edit?: boolean; threads?: CommentThread[]; activeThreadId?: string | null; revealCount?: number; onSharePolicy?: LiveEditorProps['onSharePolicy'] } = {}) {
  const ydoc = structureToYDoc(options.structure ?? fixture);
  live.current = { ydoc };
  const props: LiveEditorProps = {
    artifact: artifact({ comment: true, edit: options.edit ?? false, manage: false }),
    person: { id: 'u:t', name: 'T' },
    threads: options.threads ?? [],
    activeThreadId: options.activeThreadId ?? null,
    revealCount: options.revealCount ?? 0,
    canComment: true,
    commenting: false,
    isOwner: false,
    onFocusThread: vi.fn(),
    onRevealThread: vi.fn(),
    onThreadsChanged: vi.fn(),
    onSharePolicy: options.onSharePolicy,
  };
  const utils = render(
    <Router>
      <DashboardPage {...props} />
    </Router>,
  );
  return { ydoc: ydoc as Y.Doc, props, ...utils };
}

const widget = (id: string) => document.querySelector<HTMLElement>(`[data-oa-widget-id="${id}"]`)!;

async function ready() {
  await waitFor(() => expect(widget('w:status')?.querySelector('[data-oa-datum-key]')).toBeTruthy());
}

describe('the dashboard page', () => {
  it('draws the live structure, loads rows by version, and redraws when an agent’s change lands', async () => {
    const { ydoc } = show();
    await ready();
    expect(calls.some((c) => c.url === '/api/v1/dashboards/art1/datasets/d%3Apo?version=1')).toBe(true);
    expect(screen.queryByRole('radiogroup', { name: 'Mode' })).toBeNull();

    const next = planOps(fixture, [{ op: 'add_widget', id: 'w:agent', type: 'heading', layout: { x: 0, y: 40, w: 12, h: 1 }, props: { text: 'Added by an agent' } }], { mode: 'direct', author });
    act(() => writeStructure(ydoc, next.structure, 'server'));
    expect(await screen.findByText('Added by an agent')).toBeTruthy();
  });

  it('offers Reading and Editing to an editor; Editing loads the editor and sends ops with the live revision', async () => {
    const { ydoc } = show({ edit: true });
    await ready();
    const modes = screen.getByRole('radiogroup', { name: 'Mode' });
    expect(within(modes).getByRole('radio', { name: 'Reading' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(modes).getByRole('radio', { name: 'Editing' }));
    const addSection = await screen.findByRole('button', { name: 'Add section' }, { timeout: 5000 });
    fireEvent.click(addSection);
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/ops'))).toBeTruthy());
    const sent = calls.find((c) => c.url.endsWith('/ops'))!;
    expect(sent.url).toBe('/api/v1/dashboards/art1/ops');
    expect(sent.body).toMatchObject({ mode: 'direct', base_revision: dashboardRevision(ydoc), ops: [{ op: 'add_section', title: 'New section' }] });
  });

  it('comments on a whole widget from the button in its header', async () => {
    const { props } = show();
    await ready();
    fireEvent.click(within(widget('w:status')).getByRole('button', { name: 'Comment on Orders by status' }));
    const dialog = await screen.findByRole('dialog', { name: 'Comment' });
    expect(within(dialog).getByText('Orders by status')).toBeTruthy();
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Why so many open?' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/artifacts/art1/comments' && c.method === 'POST')).toBeTruthy());
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/comments'))!.body).toMatchObject({ body: 'Why so many open?', position: { widgetId: 'w:status' } });
    await waitFor(() => expect(props.onRevealThread).toHaveBeenCalledWith('th1'));
    expect(props.onThreadsChanged).toHaveBeenCalled();
  });

  it('comments on one data point when it is clicked', async () => {
    show();
    await ready();
    const datum = widget('w:status').querySelector<HTMLElement>('[data-oa-datum-key]')!;
    const key = datum.getAttribute('data-oa-datum-key')!;
    fireEvent.click(datum);
    fireEvent.click(await screen.findByRole('button', { name: `Comment on ${key}` }));
    const dialog = await screen.findByRole('dialog', { name: 'Comment' });
    expect(within(dialog).getByText(`Orders by status: ${key}`)).toBeTruthy();
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Check this one' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/comments'))?.body).toMatchObject({ position: { widgetId: 'w:status', key } }));
  });

  it('lights up the widget a thread is about, and shows how many are open on it', async () => {
    const thread = { id: 'th9', artifactId: 'art1', status: 'open', anchor: { kind: 'widget', widgetId: 'w:status', snippet: 'Orders by status' }, anchorLost: false, anchorDrifted: false, createdAt: '', resolvedAt: null, comments: [] } as CommentThread;
    const { props } = show({ threads: [thread], activeThreadId: 'th9' });
    await ready();
    await waitFor(() => expect(widget('w:status').classList.contains('is-comment-active')).toBe(true));
    const count = within(widget('w:status')).getByRole('button', { name: 'Show comments on Orders by status' });
    expect(count.textContent).toContain('1');
    fireEvent.click(count);
    expect(props.onRevealThread).toHaveBeenCalledWith('th9');
  });

  it('tells the share dialog a sensitive dashboard cannot be public', async () => {
    const onSharePolicy = vi.fn();
    const sensitive = planOps(fixture, [{ op: 'set_meta', sensitive: true }], { mode: 'direct', author }).structure;
    show({ structure: sensitive, onSharePolicy });
    await ready();
    expect(onSharePolicy).toHaveBeenLastCalledWith({ publicBlocked: SENSITIVE_REASON });
  });

  it('loads per-viewer rows for this person, notes a failed refresh, and Refresh fetches them again', async () => {
    const perViewer = planOps(fixture, [{ op: 'set_data_source', dataset: 'd:po', source: { host_id: 'erp', dataset: 'po' } }, { op: 'set_dataset_access', dataset: 'd:po', access: 'per_viewer' }], { mode: 'direct', author });
    expect(perViewer.errors).toEqual([]);
    viewerAnswer = () => respond({ dataset: 'd:po', access: 'per_viewer', schema: [], rows, row_count: rows.length, as_of: '2026-12-18T08:00:00Z', fetched_at: '', cached: true, stale: true, refresh_error: { code: 'refresh_failed', message: "Couldn't refresh: ERP did not answer." } });
    show({ structure: perViewer.structure });
    await ready();
    expect(screen.getByText("Couldn't refresh: ERP did not answer.")).toBeTruthy();
    expect(calls.filter((c) => c.url.endsWith('/viewer'))).toHaveLength(1);

    viewerAnswer = () => respond({ dataset: 'd:po', access: 'per_viewer', schema: [], rows, row_count: rows.length, as_of: '2026-12-18T09:00:00Z', fetched_at: '', cached: true });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/viewer'))).toHaveLength(2));
    expect(calls.find((c) => c.url.endsWith('/pull'))).toMatchObject({ method: 'POST', url: '/api/v1/dashboards/art1/datasets/d%3Apo/pull' });
    await waitFor(() => expect(screen.queryByText("Couldn't refresh: ERP did not answer.")).toBeNull());
  });

  it('keeps the data and says so when Refresh fails', async () => {
    const sourced = planOps(fixture, [{ op: 'set_data_source', dataset: 'd:po', source: { host_id: 'erp', dataset: 'po' } }], { mode: 'direct', author });
    pullAnswer = () => respond({ error: { code: 'rate_limited', message: "Couldn't refresh: too many refreshes; try again in a minute." } }, 429);
    show({ structure: sourced.structure });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText("Couldn't refresh: too many refreshes; try again in a minute.")).toBeTruthy();
    expect(widget('w:status').querySelector('[data-oa-datum-key]')).toBeTruthy();
  });

  it('shows the host’s refusal in the widget for a viewer it does not know', async () => {
    const perViewer = planOps(fixture, [{ op: 'set_data_source', dataset: 'd:po', source: { host_id: 'erp', dataset: 'po' } }, { op: 'set_dataset_access', dataset: 'd:po', access: 'per_viewer' }], { mode: 'direct', author });
    viewerAnswer = () => respond({ error: { code: 'forbidden', message: 'Open this dashboard from ERP to see your orders.', details: { reason: 'viewer_not_from_host' } } }, 403);
    show({ structure: perViewer.structure });
    expect((await screen.findAllByText('Open this dashboard from ERP to see your orders.')).length).toBeGreaterThan(0);
  });

  it('asks somebody signed out of the data to sign in (401)', async () => {
    const perViewer = planOps(fixture, [{ op: 'set_data_source', dataset: 'd:po', source: { host_id: 'erp', dataset: 'po' } }, { op: 'set_dataset_access', dataset: 'd:po', access: 'per_viewer' }], { mode: 'direct', author });
    viewerAnswer = () => respond({ error: { code: 'unauthenticated', message: 'Sign in' } }, 401);
    show({ structure: perViewer.structure });
    expect((await screen.findAllByRole('link', { name: 'Sign in' })).length).toBeGreaterThan(0);
  });

  it('lists versions, and restoring says when the data it showed has expired', async () => {
    restoreAnswer = { ...restoreAnswer, expired_datasets: ['d:po'], message: "This version's data has expired. Refresh to load current data." };
    show({ edit: true });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    const drawer = await screen.findByRole('dialog', { name: 'Version history' });
    expect(await within(drawer).findByText('First')).toBeTruthy();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Restore version 1' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Restore for everybody' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/v1/dashboards/art1/versions/1/restore' && c.method === 'POST')).toBe(true));
    expect((await screen.findAllByText("This version's data has expired. Refresh to load current data.")).length).toBeGreaterThan(0);
  });

  it('never offers restoring to somebody who may only read', async () => {
    show({ edit: false });
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    const drawer = await screen.findByRole('dialog', { name: 'Version history' });
    await within(drawer).findByText('First');
    expect(within(drawer).queryByRole('button', { name: /Restore/ })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Save version' })).toBeNull();
  });
});
