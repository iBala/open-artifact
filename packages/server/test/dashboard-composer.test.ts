/**
 * The dashboard composer: compose_dashboard (MCP and REST) and @AI in comment
 * threads on dashboards. The model is always a fake that answers from a queue
 * and records what it was sent.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { contextOf } from '../src/http/app.js';
import type { ModelClientFactory, ModelRequest, ModelResponse } from '../src/ai/model.js';
import { aiUsage } from '../src/db/schema.js';
import { dashboardsOf } from '../src/dashboards/index.js';
import { PROMPT_SAMPLE_ROWS } from '../src/ai/dashboard-prompts.js';
import { createTestServer, jsonBody, signIn, type SignedInUser, type TestServer } from './helpers/server.js';

const KEY = 'sk-ant-test-key-0000000000000000';

let server: TestServer;
let owner: SignedInUser;
let calls: ModelRequest[];
let answers: Array<Partial<ModelResponse>>;

const fakeModel: ModelClientFactory = (apiKey) => ({
  async complete(request) {
    expect(apiKey).toBe(KEY);
    calls.push(request);
    const next = answers.shift() ?? { text: '{"ops": []}' };
    return { text: '', inputTokens: 900, outputTokens: 120, ...next };
  },
});

function start(env: Record<string, string> = { ANTHROPIC_API_KEY: KEY }) {
  server = createTestServer({ SIGNUP_MODE: 'open', ...env }, { aiClient: fakeModel });
}

beforeEach(async () => {
  calls = [];
  answers = [];
  start();
  owner = await signIn(server, 'owner@example.com');
});

afterEach(async () => {
  await contextOf(server.app).responder.idle();
  await contextOf(server.app).realtime.close();
  server.close();
});

type Json = ReturnType<typeof JSON.parse>;

function rest(user: SignedInUser, method: string, path: string, body?: unknown) {
  return user.as(path, {
    method,
    ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
}

async function okJson(response: Response, status = 200): Promise<Json> {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return JSON.parse(text) as Json;
}

const salesRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ order_id: `ORD-${1000 + i}`, region: ['North', 'South', 'East'][i % 3], amount: 100 + i }));

const kpi = (valueKey = 'amount', id = 'w:total') => ({
  op: 'add_widget',
  id,
  type: 'kpi',
  title: 'Total sales',
  query: { dataset: 'd:sales', measures: [{ key: 'amount', agg: 'sum' }] },
  props: { value_key: valueKey },
});

const byRegion = {
  op: 'add_widget',
  id: 'w:by_region',
  type: 'bar',
  title: 'Sales by region',
  query: { dataset: 'd:sales', groupBy: ['region'], measures: [{ key: 'amount', agg: 'sum' }] },
  props: { x_key: 'region', y_keys: ['amount'] },
};

function tool(ops: unknown[], extra: Record<string, unknown> = {}): Partial<ModelResponse> {
  return { toolInput: { ops, summary: 'A total and a breakdown.', ...extra }, stopReason: 'tool_use' };
}

/** The datasets block of a prompt, as the model read it. */
function promptDatasets(prompt: string): Array<{ id: string; row_count: number; sample_rows: unknown[] }> {
  const match = /<datasets>\n([\s\S]*?)\n<\/datasets>/.exec(prompt);
  expect(match, 'the prompt has a datasets block').not.toBeNull();
  return JSON.parse(match![1]!) as Array<{ id: string; row_count: number; sample_rows: unknown[] }>;
}

function usageRows() {
  return contextOf(server.app).database.db.select().from(aiUsage).all();
}

/** A dashboard of the owner's with 40 sales rows and one KPI, made without the AI. */
async function existingDashboard(aiMode?: 'off' | 'suggest' | 'direct'): Promise<string> {
  const created = await okJson(
    await rest(owner, 'POST', '/api/v1/dashboards', {
      title: 'Sales',
      datasets: [{ dataset: 'd:sales', name: 'Sales', rows: salesRows(40) }],
      ops: [kpi(), ...(aiMode ? [{ op: 'set_settings', ai_mode: aiMode }] : [])],
    }),
    201,
  );
  return created.id as string;
}

async function shareWith(id: string, email: string, role: string): Promise<SignedInUser> {
  const response = await owner.as(`/api/artifacts/${id}/sharing/people`, jsonBody({ email, role }));
  expect(response.status).toBeLessThan(300);
  return signIn(server, email);
}

async function read(id: string, as: SignedInUser = owner): Promise<Json> {
  return okJson(await rest(as, 'GET', `/api/v1/dashboards/${id}`));
}

// ---------------------------------------------------------------------------

describe('compose_dashboard: what the model sees', () => {
  it('sends the guide, the op schema and each dataset schema with at most 3 sample rows, never the rows', async () => {
    answers = [tool([kpi(), byRegion])];
    const preview = await okJson(
      await rest(owner, 'POST', '/api/v1/dashboards/compose', {
        intent: 'Total sales and sales by region',
        title: 'Sales',
        datasets: { Sales: { rows: salesRows(50) }, Targets: { rows: [{ region: 'North', target: 5000 }] } },
      }),
    );
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.tool?.name).toBe('propose_dashboard_ops');
    expect(call.system).toContain('<op_schema>');
    expect(call.system).toContain('<widget_catalogue>');
    expect(call.system).toContain('# Building Open Artifact dashboards');
    expect(call.cacheSystem).toBe(true);
    expect(call.model).toBe(contextOf(server.app).ai.settings.read().model);

    const datasets = promptDatasets(call.prompt);
    expect(datasets.map((d) => d.id)).toEqual(['d:sales', 'd:targets']);
    for (const dataset of datasets) expect(dataset.sample_rows.length).toBeLessThanOrEqual(PROMPT_SAMPLE_ROWS);
    expect(datasets[0]).toMatchObject({ row_count: 50 });
    expect(datasets[0]!.sample_rows).toHaveLength(3);
    // Row 4 onwards never reaches the model.
    expect(call.prompt).toContain('ORD-1002');
    expect(call.prompt).not.toContain('ORD-1003');
    expect(call.prompt).not.toContain('ORD-1049');
    expect(call.prompt).toContain('Total sales and sales by region');
    expect(preview.dry_run).toBe(true);
  });
});

describe('compose_dashboard: a new dashboard', () => {
  it('is a dry run by default: ops, summary and the computed headline, and nothing is created', async () => {
    answers = [tool([kpi(), byRegion], { title: 'Regional sales' })];
    const before = await okJson(await owner.as('/api/artifacts'));
    const preview = await okJson(
      await rest(owner, 'POST', '/api/v1/dashboards/compose', { intent: 'Show sales', datasets: { Sales: { rows: salesRows(30) } } }),
    );
    expect(preview).toMatchObject({ dry_run: true, dashboard: null, title: 'Regional sales', mode: 'direct', attempts: 1 });
    expect(preview.ops).toHaveLength(2);
    expect(preview.summary.join(' ')).toContain('w:total');
    // 30 rows of 100..129: 3,435.
    expect(preview.headline_summary).toBe('Total sales 3.4K');
    const after = await okJson(await owner.as('/api/artifacts'));
    expect(after).toEqual(before);
    // One model call, logged against the person.
    expect(usageRows()).toHaveLength(1);
    expect(usageRows()[0]).toMatchObject({ feature: 'compose', userId: owner.id, inputTokens: 900, outputTokens: 120 });
  });

  it('with apply: true creates the dashboard, storing the rows as put_dataset does', async () => {
    answers = [tool([kpi(), byRegion])];
    const applied = await okJson(
      await rest(owner, 'POST', '/api/v1/dashboards/compose', { intent: 'Show sales', title: 'Sales', apply: true, datasets: { Sales: { rows: salesRows(30) } } }),
    );
    expect(applied).toMatchObject({ dry_run: false, mode: 'direct', title: 'Sales' });
    expect(applied.dashboard).toMatch(/.+/);
    const dashboard = await read(applied.dashboard as string);
    expect(dashboard.datasets[0]).toMatchObject({ id: 'd:sales', row_count: 30, version: 1 });
    expect(dashboard.widgets.map((w: { id: string }) => w.id).sort()).toEqual(['w:by_region', 'w:total']);
    const rows = await okJson(await owner.as(`/api/v1/dashboards/${applied.dashboard}/datasets/d:sales/rows?limit=1000`));
    expect(rows.row_count).toBe(30);
  });

  it('refuses dataset ids for a new dashboard, and bad rows before calling the model', async () => {
    const ids = await rest(owner, 'POST', '/api/v1/dashboards/compose', { intent: 'x', datasets: ['d:sales'] });
    expect(ids.status).toBe(400);
    const bad = await rest(owner, 'POST', '/api/v1/dashboards/compose', { intent: 'x', datasets: { Sales: { rows: 'nope' } } });
    expect(bad.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe('compose_dashboard: teaching errors and one retry', () => {
  it('sends the exact errors back once, then returns the corrected batch', async () => {
    answers = [tool([kpi('amout')]), tool([kpi()])];
    const preview = await okJson(
      await rest(owner, 'POST', '/api/v1/dashboards/compose', { intent: 'Total sales', datasets: { Sales: { rows: salesRows(10) } } }),
    );
    expect(calls).toHaveLength(2);
    expect(preview.attempts).toBe(2);
    expect(preview.ops).toEqual([kpi()]);
    const retry = calls[1]!.prompt;
    expect(retry).toContain('<previous_attempt>');
    expect(retry).toContain('"amout"');
    expect(retry).toMatch(/<errors>\n- op 0[^\n]*amout/);
    // The retry still carries only the samples.
    for (const dataset of promptDatasets(retry)) expect(dataset.sample_rows.length).toBeLessThanOrEqual(PROMPT_SAMPLE_ROWS);
    // Each model call counts.
    expect(usageRows()).toHaveLength(2);
  });

  it('refuses data ops and settings from the model, and gives up after the second refusal', async () => {
    const sneaky = [{ op: 'set_settings', ai_mode: 'direct' }];
    answers = [tool(sneaky), tool([{ op: 'put_dataset', dataset: 'd:sales', rows: [{ amount: 1 }] }])];
    const response = await rest(owner, 'POST', '/api/v1/dashboards/compose', { intent: 'Total sales', datasets: { Sales: { rows: salesRows(5) } } });
    const body = await okJson(response, 400);
    expect(body.error.code).toBe('validation_failed');
    expect(body.error.message).toContain('put_dataset is not allowed');
    expect(calls[1]!.prompt).toContain('set_settings is not allowed');
    expect(calls).toHaveLength(2);
  });

  it('reads a batch the model wrote as text when it did not call the tool', async () => {
    answers = [{ text: `Here you go:\n${JSON.stringify({ ops: [kpi()] })}` }];
    const preview = await okJson(
      await rest(owner, 'POST', '/api/v1/dashboards/compose', { intent: 'Total', datasets: { Sales: { rows: salesRows(3) } } }),
    );
    expect(preview.ops).toEqual([kpi()]);
  });
});

describe('compose_dashboard: an existing dashboard', () => {
  it('shows the structure and at most 3 rows a dataset, and previews without changing anything', async () => {
    const id = await existingDashboard();
    const before = await read(id);
    answers = [tool([byRegion])];
    const preview = await okJson(await rest(owner, 'POST', `/api/v1/dashboards/${id}/compose`, { intent: 'Add sales by region', widget_id: 'w:total' }));
    expect(preview).toMatchObject({ dry_run: true, dashboard: id, mode: 'suggest', revision: before.revision });
    const prompt = calls[0]!.prompt;
    expect(prompt).toContain('"w:total"');
    expect(prompt).toContain('widget w:total');
    const [sales] = promptDatasets(prompt);
    expect(sales).toMatchObject({ id: 'd:sales', row_count: 40 });
    expect(sales!.sample_rows).toHaveLength(3);
    expect(prompt).not.toContain('ORD-1003');
    expect((await read(id)).revision).toBe(before.revision);
  });

  it("applies through the kernel as a suggestion under the default AI mode", async () => {
    const id = await existingDashboard();
    answers = [tool([byRegion])];
    const applied = await okJson(await rest(owner, 'POST', `/api/v1/dashboards/${id}/compose`, { intent: 'Add sales by region', apply: true }));
    expect(applied).toMatchObject({ ok: true, mode: 'suggest', dry_run: false });
    expect(applied.suggestion_id).toMatch(/^sg:/);
    const after = await read(id);
    expect(after.suggestions).toHaveLength(1);
    // The caller asked and was checked; the change is the AI's.
    expect(after.suggestions[0]).toMatchObject({ author: 'AI' });
    expect(after.widgets.map((w: { id: string }) => w.id)).toEqual(['w:total']);
  });

  it('applies directly when the AI mode is direct and the caller may edit; a commenter still only suggests', async () => {
    const id = await existingDashboard('direct');
    answers = [tool([byRegion])];
    const applied = await okJson(await rest(owner, 'POST', `/api/v1/dashboards/${id}/compose`, { intent: 'Add sales by region', apply: true }));
    expect(applied.mode).toBe('direct');
    expect((await read(id)).widgets.map((w: { id: string }) => w.id).sort()).toEqual(['w:by_region', 'w:total']);
    expect(contextOf(server.app).versions.list(id)[0]).toMatchObject({ reason: 'ai' });

    const commenter = await shareWith(id, 'c@example.com', 'commenter');
    answers = [tool([{ op: 'update_widget', id: 'w:total', title: 'Revenue' }])];
    const suggested = await okJson(await rest(commenter, 'POST', `/api/v1/dashboards/${id}/compose`, { intent: 'Call it revenue', apply: true }));
    expect(suggested.mode).toBe('suggest');
    expect((await read(id)).suggestions).toHaveLength(1);
  });

  it('refuses a viewer before calling the model, and refuses when the AI mode is off', async () => {
    const id = await existingDashboard();
    const viewer = await shareWith(id, 'v@example.com', 'viewer');
    const refused = await rest(viewer, 'POST', `/api/v1/dashboards/${id}/compose`, { intent: 'Add a chart', apply: true });
    expect(refused.status).toBe(403);
    const dry = await rest(viewer, 'POST', `/api/v1/dashboards/${id}/compose`, { intent: 'Add a chart' });
    expect(dry.status).toBe(403);
    expect(calls).toHaveLength(0);

    const off = await existingDashboard('off');
    const offAnswer = await rest(owner, 'POST', `/api/v1/dashboards/${off}/compose`, { intent: 'Add a chart' });
    expect(offAnswer.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it('refuses inline rows and unknown ids for an existing dashboard', async () => {
    const id = await existingDashboard();
    expect((await rest(owner, 'POST', `/api/v1/dashboards/${id}/compose`, { intent: 'x', datasets: { New: { rows: [{ a: 1 }] } } })).status).toBe(400);
    expect((await rest(owner, 'POST', `/api/v1/dashboards/${id}/compose`, { intent: 'x', datasets: ['d:nope'] })).status).toBe(400);
    expect((await rest(owner, 'POST', `/api/v1/dashboards/${id}/compose`, { intent: 'x', widget_id: 'w:nope' })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe('compose_dashboard: AI set-up and limits', () => {
  it('refuses cleanly when no key is set, with the same error as the docs AI', async () => {
    await contextOf(server.app).realtime.close();
    server.close();
    start({});
    owner = await signIn(server, 'owner@example.com');
    const response = await rest(owner, 'POST', '/api/v1/dashboards/compose', { intent: 'Show sales', datasets: { Sales: { rows: salesRows(3) } } });
    const body = await okJson(response, 400);
    expect(body.error).toMatchObject({ code: 'validation_failed', message: 'AI is not set up on this instance.' });
    expect(calls).toHaveLength(0);
    expect(usageRows()).toHaveLength(0);
  });

  it('reserves each call against the daily limit', async () => {
    contextOf(server.app).ai.settings.write({ userDailyLimit: 1 });
    answers = [tool([kpi()]), tool([kpi()])];
    await okJson(await rest(owner, 'POST', '/api/v1/dashboards/compose', { intent: 'Total', datasets: { Sales: { rows: salesRows(3) } } }));
    const second = await rest(owner, 'POST', '/api/v1/dashboards/compose', { intent: 'Total', datasets: { Sales: { rows: salesRows(3) } } });
    const body = await okJson(second, 400);
    expect(body.error.message).toContain('daily limit');
    expect(calls).toHaveLength(1);
    expect(contextOf(server.app).database.db.select().from(aiUsage).where(eq(aiUsage.feature, 'compose')).all()).toHaveLength(1);
  });
});

describe('compose_dashboard over MCP', () => {
  it('previews for a connected agent, and applies to its own new dashboard', async () => {
    const connected = await okJson(await owner.as('/api/auth/mcp-tokens', jsonBody({ label: 'Claude Code' })), 201);
    const callTool = async (args: Record<string, unknown>) => {
      const response = await server.request('/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${connected.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compose_dashboard', arguments: args } }),
      });
      const body = (await response.json()) as { result: { content: { text: string }[]; isError?: boolean } };
      expect(body.result.isError, body.result.content[0]!.text).not.toBe(true);
      return JSON.parse(body.result.content[0]!.text) as Json;
    };
    answers = [tool([kpi()]), tool([kpi()])];
    const preview = await callTool({ intent: 'Total sales', datasets: { Sales: { rows: salesRows(8) } } });
    expect(preview).toMatchObject({ dry_run: true, dashboard: null });
    const applied = await callTool({ intent: 'Total sales', title: 'Agent sales', apply: true, datasets: { Sales: { rows: salesRows(8) } } });
    expect(applied.dry_run).toBe(false);
    // An agent's own dashboard takes its direct edits, as with create_dashboard.
    expect(contextOf(server.app).kernel.agentsMayEditDirectly(applied.dashboard as string)).toBe(true);
  });
});

// ---------------------------------------------------------------------------

interface Thread {
  id: string;
  ai: { state: string };
  comments: { body: string; authorKind: string }[];
}

async function commentOn(as: SignedInUser, id: string, body: string, position?: unknown): Promise<Thread> {
  return okJson(await as.as(`/api/artifacts/${id}/comments`, jsonBody({ body, ...(position ? { position } : {}) })), 201) as Promise<Thread>;
}

async function threadsOf(id: string): Promise<Thread[]> {
  return ((await okJson(await owner.as(`/api/artifacts/${id}/comments`))) as { threads: Thread[] }).threads;
}

describe('@AI in a thread on a dashboard', () => {
  it('answers a widget comment with the widget, the outline and only sample rows, and suggests the change in the thread', async () => {
    const id = await existingDashboard();
    answers = [{ toolInput: { reply: 'Renamed it to Revenue.', ops: [{ op: 'update_widget', id: 'w:total', title: 'Revenue' }] } }];
    const thread = await commentOn(owner, id, '@AI call this revenue', { widgetId: 'w:total' });
    expect(thread.ai.state).toBe('asked');
    await contextOf(server.app).responder.idle();

    const prompt = calls[0]!.prompt;
    expect(prompt).toContain('widget w:total');
    expect(prompt).toContain('call this revenue');
    expect(prompt).toContain('"widgets"');
    for (const dataset of promptDatasets(prompt)) expect(dataset.sample_rows.length).toBeLessThanOrEqual(PROMPT_SAMPLE_ROWS);
    expect(prompt).not.toContain('ORD-1003');
    expect(usageRows()[0]).toMatchObject({ feature: 'comment', artifactId: id });

    const [answered] = await threadsOf(id);
    expect(answered!.ai.state).toBe('answered');
    expect(answered!.comments.at(-1)).toMatchObject({ authorKind: 'ai' });
    expect(answered!.comments.at(-1)!.body).toContain('Renamed it to Revenue.');
    expect(answered!.comments.at(-1)!.body).toContain('suggested the change');

    const { structure } = await dashboardsOf(contextOf(server.app)).live(id);
    expect(structure.suggestions).toHaveLength(1);
    expect(structure.suggestions[0]).toMatchObject({ thread_id: thread.id, author: { kind: 'ai' } });
    expect(structure.widgets[0]!.title).toBe('Total sales');
  });

  it('answers in words only when nothing is asked to change', async () => {
    const id = await existingDashboard();
    answers = [{ toolInput: { reply: 'It sums the amount column.', ops: [] } }];
    await commentOn(owner, id, '@AI how is this computed?', { widgetId: 'w:total', key: 'North' });
    await contextOf(server.app).responder.idle();
    expect(calls[0]!.prompt).toContain('data point "North"');
    const [answered] = await threadsOf(id);
    expect(answered!.comments.at(-1)!.body).toBe('It sums the amount column.');
    expect((await read(id)).suggestions).toHaveLength(0);
  });

  it('applies directly for an editor when the AI mode is direct; a commenter only gets suggestions', async () => {
    const id = await existingDashboard('direct');
    answers = [{ toolInput: { reply: 'Done.', ops: [{ op: 'update_widget', id: 'w:total', title: 'Revenue' }] } }];
    await commentOn(owner, id, '@AI call this revenue', { widgetId: 'w:total' });
    await contextOf(server.app).responder.idle();
    let now = await read(id);
    expect(now.widgets[0].title).toBe('Revenue');
    expect(now.suggestions).toHaveLength(0);

    const commenter = await shareWith(id, 'c@example.com', 'commenter');
    answers = [{ toolInput: { reply: 'Suggested.', ops: [{ op: 'update_widget', id: 'w:total', title: 'Income' }] } }];
    await commentOn(commenter, id, '@AI call it income', { widgetId: 'w:total' });
    await contextOf(server.app).responder.idle();
    now = await read(id);
    expect(now.widgets[0].title).toBe('Revenue');
    expect(now.suggestions).toHaveLength(1);
  });

  it('retries a refused batch once with the errors, and says so when it still fails', async () => {
    const id = await existingDashboard();
    answers = [
      { toolInput: { reply: 'Done.', ops: [{ op: 'update_widget', id: 'w:nope', title: 'X' }] } },
      { toolInput: { reply: 'Done.', ops: [{ op: 'update_widget', id: 'w:nope', title: 'X' }] } },
    ];
    await commentOn(owner, id, '@AI rename it', { widgetId: 'w:total' });
    await contextOf(server.app).responder.idle();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.prompt).toContain('<errors>');
    const [answered] = await threadsOf(id);
    expect(answered!.comments.at(-1)!.body).toContain('nothing was changed');
    expect((await read(id)).suggestions).toHaveLength(0);
  });

  it('makes no change when the AI mode is off', async () => {
    const id = await existingDashboard('off');
    answers = [{ toolInput: { reply: 'Sure.', ops: [{ op: 'update_widget', id: 'w:total', title: 'Revenue' }] } }];
    await commentOn(owner, id, '@AI call this revenue', { widgetId: 'w:total' });
    await contextOf(server.app).responder.idle();
    expect(calls[0]!.prompt).toContain('turned AI changes off');
    const [answered] = await threadsOf(id);
    expect(answered!.comments.at(-1)!.body).toContain('AI changes are off');
    expect((await read(id)).suggestions).toHaveLength(0);
  });
});
