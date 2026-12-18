// @vitest-environment jsdom
/**
 * Ask AI in the dashboard editor: a dry-run preview from the composer
 * (POST .../compose), applied as ordinary ops against the revision it was
 * planned on; a 409 offers to ask again; refusals are shown as they come;
 * nothing shows when the server's AI is off.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetAiStatus } from '../../src/doc/collab/useAiStatus';
import { AskAiBar } from '../../src/dashboard/page/AskAiBar';

type Call = { url: string; method: string; body: Record<string, unknown> | undefined };
let calls: Call[];
let aiAvailable: boolean;
let composeAnswer: () => Response;
let opsAnswer: () => Response;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const PREVIEW = {
  dry_run: true,
  dashboard: 'art1',
  url: 'http://x/a/s',
  title: 'Sales',
  mode: 'direct',
  revision: 'rev42',
  ops: [{ op: 'add_widget', type: 'kpi' }],
  summary: ['Added a KPI "Revenue"'],
  explanation: 'A headline number first.',
  warnings: ['d:sales has no date column'],
  broken_widgets: [{ id: 'w:old', message: 'w:old (bar): x_key "month" is not a column' }],
  headline_summary: 'Revenue ₹4.2 Cr',
  attempts: 1,
};

beforeEach(() => {
  forgetAiStatus();
  calls = [];
  aiAvailable = true;
  composeAnswer = () => json(PREVIEW);
  opsAnswer = () => json({ ok: true, revision: 'rev43', applied: 1, created: [], summary: [], broken_widgets: [], warnings: [] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = init.method ?? 'GET';
      calls.push({ url, method, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      if (url === '/api/ai/status') return json({ available: aiAvailable, usedToday: 0, dailyLimit: 50, admin: false });
      if (url.endsWith('/compose')) return composeAnswer();
      if (url.endsWith('/ops')) return opsAnswer();
      return json({ error: { code: 'not_found', message: 'no' } }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function ask(text: string) {
  const field = await screen.findByRole('textbox', { name: 'Ask AI' });
  fireEvent.change(field, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
}

describe('Ask AI bar', () => {
  it('previews the composer’s plan, then applies its ops against the planned revision', async () => {
    render(<AskAiBar artifactId="art1" selectedId={null} />);
    await ask('Add a revenue KPI');
    expect(await screen.findByText('Added a KPI "Revenue"')).toBeTruthy();
    expect(screen.getByText('A headline number first.')).toBeTruthy();
    expect(screen.getByText('d:sales has no date column')).toBeTruthy();
    expect(screen.getByText(/x_key "month" is not a column/)).toBeTruthy();
    expect(screen.getByText('Headline after: Revenue ₹4.2 Cr')).toBeTruthy();
    const compose = calls.find((c) => c.url === '/api/v1/dashboards/art1/compose')!;
    expect(compose.body).toEqual({ intent: 'Add a revenue KPI' });

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/ops'))).toBe(true));
    expect(calls.find((c) => c.url.endsWith('/ops'))!.body).toEqual({ ops: PREVIEW.ops, mode: 'direct', base_revision: 'rev42' });
    expect(await screen.findByText('Applied.')).toBeTruthy();
  });

  it('passes the selected widget, and a suggest-mode plan is added as a suggestion', async () => {
    composeAnswer = () => json({ ...PREVIEW, mode: 'suggest' });
    render(<AskAiBar artifactId="art1" selectedId="w:rev" selectedLabel="Revenue" />);
    expect(await screen.findByPlaceholderText('Ask AI to change Revenue…')).toBeTruthy();
    await ask('Make it monthly');
    await screen.findByText('Added a KPI "Revenue"');
    expect(calls.find((c) => c.url.endsWith('/compose'))!.body).toEqual({ intent: 'Make it monthly', widget_id: 'w:rev' });
    fireEvent.click(screen.getByRole('button', { name: 'Add as suggestion' }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/ops'))?.body).toMatchObject({ mode: 'suggest', base_revision: 'rev42' }));
  });

  it('offers to ask again when the dashboard changed before applying (409)', async () => {
    opsAnswer = () => json({ error: { code: 'version_conflict', message: 'changed' } }, 409);
    render(<AskAiBar artifactId="art1" selectedId={null} />);
    await ask('Add a revenue KPI');
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }));
    expect(await screen.findByText(/The dashboard changed since this was planned/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/compose')).length).toBe(2));
  });

  it('shows the server’s refusal: a daily limit, a refused batch, AI off for this dashboard', async () => {
    composeAnswer = () => json({ error: { code: 'validation_failed', message: 'You have used today’s AI requests.' } }, 400);
    render(<AskAiBar artifactId="art1" selectedId={null} />);
    await ask('Anything');
    expect((await screen.findByRole('alert')).textContent).toBe('You have used today’s AI requests.');

    composeAnswer = () => json({ error: { code: 'validation_failed', message: 'Nothing was changed.', details: { errors: [{ index: 0, rule: 'x', message: 'w:k (bar): y_keys[0] is not a column' }] } } }, 400);
    await ask('Again');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('w:k (bar): y_keys[0] is not a column'));

    composeAnswer = () => json({ error: { code: 'forbidden', message: 'AI is off for this dashboard.' } }, 403);
    await ask('Again');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('AI is off for this dashboard.'));
  });

  it('is not there when the server’s AI is off', async () => {
    aiAvailable = false;
    const { container } = render(<AskAiBar artifactId="art1" selectedId={null} />);
    await waitFor(() => expect(calls.some((c) => c.url === '/api/ai/status')).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.innerHTML).toBe('');
  });
});
