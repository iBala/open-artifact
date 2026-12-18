import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { generateKeyPairSync } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { GUIDE_EXAMPLE } from '@open-artifact/dashboard';
import { contextOf } from '../src/http/app.js';
import { dashboardsOf } from '../src/dashboards/index.js';
import { DATA_EXPIRED_MESSAGE } from '../src/dashboards/datasets.js';
import { blobRefs, datasetVersions } from '../src/db/schema.js';
import { createTestServer, jsonBody, signIn, type TestServer, type SignedInUser } from './helpers/server.js';

/**
 * Dashboards end to end: every MCP tool and its REST twin, the dataset store
 * (blobs, retention, expiry, per_viewer), find ranking, and the permission
 * rules (an agent never does more than its user; the consumer MCP cannot
 * delete or make anything public).
 */

let server: TestServer;
let owner: SignedInUser;
let agent: { token: string; connectionId: string };

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open' });
  owner = await signIn(server, 'owner@example.com');
  agent = await connect(owner, 'Claude Code');
});

afterEach(async () => {
  await contextOf(server.app).realtime.close();
  server.close();
});

async function connect(user: SignedInUser, label: string) {
  const response = await user.as('/api/auth/mcp-tokens', jsonBody({ label }));
  if (response.status !== 201) throw new Error(`could not connect: ${await response.text()}`);
  return (await response.json()) as { token: string; connectionId: string };
}

/** A tool's JSON answer, read loosely by the assertions (whatever JSON.parse gives). */
type Answer = ReturnType<typeof JSON.parse>;

async function call(token: string, name: string, args: Record<string, unknown>) {
  const response = await server.request('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const body = (await response.json()) as { result?: { content: { text: string }[]; isError?: boolean } };
  if (!body.result) throw new Error(`not a result: ${JSON.stringify(body)}`);
  const text = body.result.content.map((part) => part.text).join('\n');
  let json: Answer | null = null;
  try {
    json = JSON.parse(text) as Answer;
  } catch {
    json = null;
  }
  return { text, json, isError: body.result.isError === true };
}

async function ok(token: string, name: string, args: Record<string, unknown>) {
  const result = await call(token, name, args);
  expect(result.isError, result.text).toBe(false);
  return result.json!;
}

function rest(user: SignedInUser, method: string, path: string, body?: unknown) {
  return user.as(path, {
    method,
    ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
}

async function createExample(): Promise<{ id: string; revision: string }> {
  const created = await ok(agent.token, 'create_dashboard', { title: 'Purchasing', ops: GUIDE_EXAMPLE });
  return { id: created.id as string, revision: created.revision as string };
}

async function shareWith(id: string, email: string, role: string): Promise<SignedInUser> {
  const response = await owner.as(`/api/artifacts/${id}/sharing/people`, jsonBody({ email, role }));
  expect(response.status).toBeLessThan(300);
  return signIn(server, email);
}

const rowsOf = (n: number, offset = 0) =>
  Array.from({ length: n }, (_, i) => ({ po_id: `PO-${offset + i}`, supplier: 'Acme', region: 'North', order_date: '2026-11-03', total_value: 1000 * (i + 1), status: 'open' }));

// ---------------------------------------------------------------------------

describe('dashboard_guide', () => {
  it('returns the catalogue, schemas, limits and the worked example, over MCP and REST', async () => {
    const guide = await ok(agent.token, 'dashboard_guide', {});
    expect(Object.keys(guide.widgets)).toContain('kpi');
    expect(guide.limits.query_budget_ms).toBe(50);
    expect(guide.limits.query_groups).toBe(5000);
    expect(guide.example).toHaveLength(GUIDE_EXAMPLE.length);
    const response = await server.request('/api/v1/dashboards/guide');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(guide);
  });
});

describe('create_dashboard and read_dashboard', () => {
  it('creates from ops, with values computed on the server and a headline from the KPIs', async () => {
    const created = await ok(agent.token, 'create_dashboard', { title: 'Purchasing', ops: GUIDE_EXAMPLE });
    expect(created.url).toMatch(/\/a\//);
    expect(created.revision).toMatch(/^[0-9a-z]{10}$/);
    expect(created.headline_summary).toContain('Open PO value');
    expect(created.headline_summary).toContain('₹');
    expect(created.broken_widgets).toEqual([]);

    const read = await ok(agent.token, 'read_dashboard', { dashboard: created.id });
    expect(read.title).toBe('Purchasing');
    expect(read.revision).toBe(created.revision);
    const kpi = read.widgets.find((w: { id: string }) => w.id === 'w:open_value');
    expect(kpi.value).toMatchObject({ kind: 'kpi', value: 165000 });
    expect(read.datasets[0]).toMatchObject({ id: 'd:po', version: 1, row_count: 3 });
    expect(read.datasets[0].sample).toHaveLength(3);
    expect(read.your_access).toBe('owner');
    // An agent's own dashboard takes direct edits.
    expect(read.agents_may_edit_directly).toBe(true);

    // Filters change the computed values.
    const filtered = await ok(agent.token, 'read_dashboard', { dashboard: created.id, filters: { 'f:region': ['South'] } });
    expect(filtered.widgets.find((w: { id: string }) => w.id === 'w:open_value').value.value).toBe(45000);
  });

  it('creates over REST with datasets, and reads the same thing back', async () => {
    const response = await rest(owner, 'POST', '/api/v1/dashboards', {
      title: 'Sales',
      datasets: [{ dataset: 'd:sales', name: 'Sales', rows: [{ region: 'North', amount: 5 }, { region: 'South', amount: 7 }] }],
      ops: [{ op: 'add_widget', id: 'w:total', type: 'kpi', title: 'Total', query: { dataset: 'd:sales', measures: [{ key: 'amount', agg: 'sum' }] }, props: { value_key: 'amount' } }],
    });
    expect(response.status).toBe(201);
    const created = (await response.json()) as { id: string; headline_summary: string };
    expect(created.headline_summary).toBe('Total 12');
    const read = (await (await rest(owner, 'GET', `/api/v1/dashboards/${created.id}`)).json()) as { widgets: { value: { value: number } }[] };
    expect(read.widgets[0]!.value.value).toBe(12);
    // A person's own dashboard keeps the default: agents suggest.
    expect(contextOf(server.app).kernel.agentsMayEditDirectly(created.id)).toBe(false);
  });

  it('refuses a bad batch with teaching errors and creates nothing', async () => {
    const result = await call(agent.token, 'create_dashboard', {
      title: 'Broken',
      ops: [GUIDE_EXAMPLE[0], { op: 'add_widget', type: 'bar', query: { dataset: 'd:po' }, props: { x_key: 'supplier', y_keys: ['total_valu'] } }],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('total_value');
    const list = (await (await owner.as('/api/artifacts')).json()) as { artifacts?: unknown[] } | unknown[];
    const items = Array.isArray(list) ? list : (list.artifacts ?? []);
    expect(items).toHaveLength(0);
  });

  it('files into a folder only of your own', async () => {
    const result = await call(agent.token, 'create_dashboard', { title: 'X', folder_id: 'fld_nope' });
    expect(result.isError).toBe(true);
  });

  it('says a doc is not a dashboard, and hides what you cannot see', async () => {
    const doc = await call(agent.token, 'create_doc', { markdown: '# Notes' });
    const docId = /doc_id: (\S+)/.exec(doc.text)![1]!;
    expect((await call(agent.token, 'read_dashboard', { dashboard: docId })).text).toContain('not a dashboard');

    const { id } = await createExample();
    const stranger = await signIn(server, 'stranger@example.com');
    expect((await rest(stranger, 'GET', `/api/v1/dashboards/${id}`)).status).toBe(404);
    expect((await server.request(`/api/v1/dashboards/${id}`)).status).toBe(404);
  });
});

describe('edit_dashboard', () => {
  it('applies directly, checks base_revision, replays an idempotency key, and dry-runs without changing anything', async () => {
    const { id, revision } = await createExample();
    const dry = await ok(agent.token, 'edit_dashboard', { dashboard: id, mode: 'direct', dry_run: true, ops: [{ op: 'rename', title: 'Buying' }] });
    expect(dry.dry_run).toBe(true);
    expect((await ok(agent.token, 'read_dashboard', { dashboard: id })).title).toBe('Purchasing');

    const first = await ok(agent.token, 'edit_dashboard', {
      dashboard: id,
      mode: 'direct',
      base_revision: revision,
      idempotency_key: 'k1',
      ops: [{ op: 'rename', title: 'Buying' }],
    });
    expect(first.revision).not.toBe(revision);
    expect(first.summary[0]).toContain('Buying');
    const again = await ok(agent.token, 'edit_dashboard', {
      dashboard: id,
      mode: 'direct',
      base_revision: revision,
      idempotency_key: 'k1',
      ops: [{ op: 'rename', title: 'Buying' }],
    });
    expect(again.replayed).toBe(true);
    expect(again.revision).toBe(first.revision);

    const stale = await call(agent.token, 'edit_dashboard', { dashboard: id, mode: 'direct', base_revision: revision, ops: [{ op: 'rename', title: 'Other' }] });
    expect(stale.isError).toBe(true);
    expect(stale.text).toContain('stale_revision');

    const artifact = contextOf(server.app).artifacts.get(id);
    expect(artifact.title).toBe('Buying');
  });

  it('holds a batch as a suggestion by default', async () => {
    const { id } = await createExample();
    const result = await ok(agent.token, 'edit_dashboard', { dashboard: id, ops: [{ op: 'delete_widget', id: 'w:orders' }] });
    expect(result.mode).toBe('suggest');
    expect(result.suggestion_id).toMatch(/^sg:/);
    const read = await ok(agent.token, 'read_dashboard', { dashboard: id });
    expect(read.widgets).toHaveLength(3);
    expect(read.suggestions).toHaveLength(1);
  });

  it('is the same over REST, with the same errors', async () => {
    const { id } = await createExample();
    const bad = await rest(owner, 'POST', `/api/v1/dashboards/${id}/ops`, { mode: 'direct', ops: [{ op: 'delete_widget', id: 'w:nope' }] });
    expect(bad.status).toBe(400);
    const body = (await bad.json()) as { error: { code: string; details: { errors: { message: string }[] } } };
    expect(body.error.code).toBe('validation_failed');
    expect(body.error.details.errors[0]!.message).toContain('w:nope');

    const good = await rest(owner, 'POST', `/api/v1/dashboards/${id}/ops`, { mode: 'direct', ops: [{ op: 'delete_widget', id: 'w:orders' }] });
    expect(good.status).toBe(200);
    expect(((await good.json()) as { applied: number }).applied).toBe(1);
  });

  it('lets a viewer read but not edit; a commenter may only suggest', async () => {
    const { id } = await createExample();
    const viewer = await shareWith(id, 'viewer@example.com', 'viewer');
    expect((await rest(viewer, 'GET', `/api/v1/dashboards/${id}`)).status).toBe(200);
    expect((await rest(viewer, 'POST', `/api/v1/dashboards/${id}/ops`, { ops: [{ op: 'rename', title: 'x' }] })).status).toBe(403);
    expect((await rest(viewer, 'POST', `/api/v1/dashboards/${id}/versions/label`, { label: 'x' })).status).toBe(403);

    const commenter = await shareWith(id, 'commenter@example.com', 'commenter');
    expect((await rest(commenter, 'POST', `/api/v1/dashboards/${id}/ops`, { mode: 'direct', ops: [{ op: 'rename', title: 'x' }] })).status).toBe(403);
    expect((await rest(commenter, 'POST', `/api/v1/dashboards/${id}/ops`, { ops: [{ op: 'rename', title: 'x' }] })).status).toBe(200);
  });
});

describe('put_dataset, refresh and the rows endpoint', () => {
  it('refreshes several datasets at once, without a new version when the shape stays, and reports broken widgets', async () => {
    const { id } = await createExample();
    const versionBefore = contextOf(server.app).artifacts.get(id).version;
    const refreshed = await ok(agent.token, 'refresh', { dashboard: id, datasets: [{ dataset: 'd:po', rows: rowsOf(4) }] });
    expect(refreshed.datasets[0]).toMatchObject({ id: 'd:po', version: 2, row_count: 4, schema_changed: false });
    expect(refreshed.headline_summary).toContain('Open PO value');
    expect(contextOf(server.app).artifacts.get(id).version).toBe(versionBefore);

    // Dropping a column the widgets use does not fail; the widgets are listed.
    const broken = await ok(agent.token, 'refresh', { dashboard: id, datasets: [{ dataset: 'd:po', rows: [{ po_id: 'PO-1', supplier: 'Acme' }] }] });
    expect(broken.broken_widgets.map((w: { id: string }) => w.id)).toContain('w:open_value');
    expect(contextOf(server.app).artifacts.get(id).version).toBe(versionBefore + 1);
  });

  it('put_dataset adds a dataset, and its rows stream gzipped with an immutable ETag', async () => {
    const { id } = await createExample();
    const put = await ok(agent.token, 'put_dataset', { dashboard: id, name: 'Suppliers', rows: [{ supplier: 'Acme', city: 'Pune' }] });
    expect(put.dataset).toMatch(/^d:/);
    const datasetId = put.dataset as string;

    const path = `/api/v1/dashboards/${id}/datasets/${encodeURIComponent(datasetId)}?version=1`;
    const response = await owner.as(path, { headers: { 'Accept-Encoding': 'gzip' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-encoding')).toBe('gzip');
    expect(response.headers.get('cache-control')).toContain('immutable');
    const etag = response.headers.get('etag')!;
    const body = JSON.parse(gunzipSync(Buffer.from(await response.arrayBuffer())).toString('utf8')) as { rows: unknown[]; schema: unknown[] };
    expect(body.rows).toEqual([{ supplier: 'Acme', city: 'Pune' }]);
    expect(body.schema).toHaveLength(2);

    const again = await owner.as(path, { headers: { 'If-None-Match': etag } });
    expect(again.status).toBe(304);

    const plain = await owner.as(`/api/v1/dashboards/${id}/datasets/${encodeURIComponent(datasetId)}`);
    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(((await plain.json()) as { rows: unknown[] }).rows).toHaveLength(1);

    const stranger = await signIn(server, 'stranger@example.com');
    expect((await stranger.as(path)).status).toBe(404);
  });

  it('append_rows and patch_rows work on the stored rows', async () => {
    const { id } = await createExample();
    await ok(agent.token, 'edit_dashboard', { dashboard: id, mode: 'direct', ops: [{ op: 'append_rows', dataset: 'd:po', rows: rowsOf(2, 10) }] });
    await ok(agent.token, 'edit_dashboard', { dashboard: id, mode: 'direct', ops: [{ op: 'patch_rows', dataset: 'd:po', rows: [{ po_id: 'PO-1', status: 'closed' }] }] });
    const page = await ok(agent.token, 'read_dataset', { dashboard: id, dataset: 'd:po', limit: 2 });
    expect(page.row_count).toBe(5);
    expect(page.rows).toHaveLength(2);
    expect(page.next_offset).toBe(2);
    const all = await ok(agent.token, 'read_dataset', { dashboard: id, dataset: 'd:po', offset: 0, limit: 100 });
    expect(all.rows.find((r: { po_id: string }) => r.po_id === 'PO-1').status).toBe('closed');
    // The first version is still there to read.
    const v1 = await ok(agent.token, 'read_dataset', { dashboard: id, dataset: 'd:po', version: 1 });
    expect(v1.row_count).toBe(3);
  });

  it('an agent may push data even where it may only suggest structure', async () => {
    const created = (await (await rest(owner, 'POST', '/api/v1/dashboards', { title: 'Mine', datasets: [{ dataset: 'd:a', rows: [{ n: 1 }] }] })).json()) as { id: string };
    // The owner's dashboard: agents suggest. Data cannot be suggested, so it goes in directly.
    const refreshed = await call(agent.token, 'refresh', { dashboard: created.id, datasets: [{ dataset: 'd:a', rows: [{ n: 2 }] }] });
    expect(refreshed.isError, refreshed.text).toBe(false);
    const direct = await call(agent.token, 'edit_dashboard', { dashboard: created.id, mode: 'direct', ops: [{ op: 'rename', title: 'x' }] });
    expect(direct.isError).toBe(true);
    expect(direct.text).toContain('suggest');
  });

  it('records data.refreshed for each dataset written', async () => {
    const seen: unknown[] = [];
    contextOf(server.app).events.on('data.refreshed', (event) => seen.push(event.data));
    const { id } = await createExample();
    await ok(agent.token, 'refresh', { dashboard: id, datasets: [{ dataset: 'd:po', rows: rowsOf(2) }] });
    expect(seen).toContainEqual({ artifactId: id, datasetId: 'd:po', version: 2 });
  });
});

describe('dataset limits', () => {
  it('refuses more rows than the operator allows', async () => {
    await contextOf(server.app).realtime.close();
    server.close();
    server = createTestServer({ SIGNUP_MODE: 'open', DASHBOARD_DATASET_MAX_ROWS: '5' });
    owner = await signIn(server, 'owner@example.com');
    agent = await connect(owner, 'Claude Code');
    const { id } = await createExample();
    const refused = await call(agent.token, 'refresh', { dashboard: id, datasets: [{ dataset: 'd:po', rows: rowsOf(6) }] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/5/);
    const read = await ok(agent.token, 'read_dashboard', { dashboard: id });
    expect(read.datasets[0].row_count).toBe(3);
  });
});

describe('per_viewer datasets', () => {
  const source = { host_id: 'erp', dataset: 'purchase_orders' };

  // A source must name a registered host's catalogued dataset. This one refuses
  // connections at once, so nothing here waits on a network (pulls: dashboard-pull.test.ts).
  beforeEach(() => {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    contextOf(server.app).hosts.create({
      hostId: 'erp',
      name: 'ERP',
      publicKey: JSON.stringify(publicKey.export({ format: 'jwk' })),
      allowedWorkspaces: ['wsp_default'],
      dataEndpoint: 'http://127.0.0.1:9/data',
      datasets: { purchase_orders: {} },
    });
  });

  it('never store rows, not even the creator’s, and refuse rows', async () => {
    const created = await ok(agent.token, 'create_dashboard', {
      title: 'Masked',
      datasets: [{ dataset: 'd:pv', access: 'per_viewer', source, schema: [{ key: 'price', type: 'number' }] }],
    });
    const db = contextOf(server.app).database.db;
    const versions = db.select().from(datasetVersions).where(eq(datasetVersions.artifactId, created.id)).all();
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ state: 'per_viewer', blobSha256: null, rowCount: 0 });
    expect(db.select().from(blobRefs).where(eq(blobRefs.artifactId, created.id)).all()).toHaveLength(0);

    const withRows = await call(agent.token, 'put_dataset', { dashboard: created.id, dataset: 'd:pv', rows: [{ price: 1 }] });
    expect(withRows.isError).toBe(true);
    expect(withRows.text).toContain('per_viewer');

    const rows = await owner.as(`/api/v1/dashboards/${created.id}/datasets/${encodeURIComponent('d:pv')}`);
    expect(rows.status).toBe(409);
    expect(((await rows.json()) as { error: { code: string } }).error.code).toBe('per_viewer_dataset');
    const page = await call(agent.token, 'read_dataset', { dashboard: created.id, dataset: 'd:pv' });
    expect(page.isError).toBe(true);
  });

  it('computes through the viewer hook when one is registered', async () => {
    const created = await ok(agent.token, 'create_dashboard', {
      title: 'Masked',
      datasets: [{ dataset: 'd:pv', access: 'per_viewer', source, schema: [{ key: 'price', type: 'number' }] }],
      ops: [{ op: 'add_widget', id: 'w:p', type: 'kpi', title: 'Price', query: { dataset: 'd:pv', measures: [{ key: 'price', agg: 'sum' }] }, props: { value_key: 'price' } }],
    });
    dashboardsOf(contextOf(server.app)).viewerRows = async ({ caller }) => ({ rows: [{ price: caller.user?.email === 'owner@example.com' ? 10 : 1 }] });
    const read = await ok(agent.token, 'read_dashboard', { dashboard: created.id });
    expect(read.headline_summary).toBe('Price 10');
  });

  it('switching to per_viewer drops the rows of every retained version', async () => {
    const { id } = await createExample();
    await ok(agent.token, 'refresh', { dashboard: id, datasets: [{ dataset: 'd:po', rows: rowsOf(2) }] });
    await ok(agent.token, 'edit_dashboard', {
      dashboard: id,
      mode: 'direct',
      ops: [
        { op: 'set_data_source', dataset: 'd:po', source },
        { op: 'set_dataset_access', dataset: 'd:po', access: 'per_viewer' },
      ],
    });
    const db = contextOf(server.app).database.db;
    const rows = db.select().from(datasetVersions).where(and(eq(datasetVersions.artifactId, id), eq(datasetVersions.datasetId, 'd:po'))).all();
    expect(rows.every((row) => row.blobSha256 === null)).toBe(true);
    expect(rows.filter((row) => row.state === 'dropped')).toHaveLength(2);
    const old = await owner.as(`/api/v1/dashboards/${id}/datasets/${encodeURIComponent('d:po')}?version=1`);
    expect(old.status).toBe(409);
  });
});

describe('versions: list, label, restore, expiry', () => {
  it('restores an earlier structure with the data it showed', async () => {
    const { id } = await createExample();
    await ok(agent.token, 'edit_dashboard', { dashboard: id, mode: 'direct', ops: [{ op: 'delete_widget', id: 'w:orders' }] });
    const listed = await ok(agent.token, 'list_dashboard_versions', { dashboard: id });
    expect(listed.versions.length).toBeGreaterThanOrEqual(2);
    const restored = await ok(agent.token, 'restore_dashboard_version', { dashboard: id, version: 1 });
    expect(restored.expired_datasets).toEqual([]);
    const read = await ok(agent.token, 'read_dashboard', { dashboard: id });
    expect(read.widgets).toHaveLength(3);
    expect(read.datasets[0].row_count).toBe(3);
    const versions = await ok(agent.token, 'list_dashboard_versions', { dashboard: id });
    expect(versions.versions[0].label).toBe('Restored version 1');
  });

  it('expires old unlabelled data, restores the structure, and says the data expired', async () => {
    const { id } = await createExample();
    const ctx = contextOf(server.app);
    await ok(agent.token, 'edit_dashboard', { dashboard: id, mode: 'direct', ops: [{ op: 'rename', title: 'v2' }] });
    for (let i = 0; i < 10; i += 1) {
      await ok(agent.token, 'refresh', { dashboard: id, datasets: [{ dataset: 'd:po', rows: rowsOf(3, i * 10) }] });
    }
    await ok(agent.token, 'edit_dashboard', { dashboard: id, mode: 'direct', ops: [{ op: 'rename', title: 'v3' }] });
    const swept = await ctx.assets.blobs.sweep({ graceMs: 0 });
    expect(swept.expired).toBeGreaterThan(0);
    const kept = ctx.database.db.select().from(blobRefs).where(eq(blobRefs.artifactId, id)).all().map((ref) => ref.refId);
    expect(kept).not.toContain('d:po@1');
    expect(kept).toContain('d:po@2');

    const restored = await ok(agent.token, 'restore_dashboard_version', { dashboard: id, version: 1 });
    expect(restored.expired_datasets).toEqual(['d:po']);
    expect(restored.message).toBe(DATA_EXPIRED_MESSAGE);
    const read = await ok(agent.token, 'read_dashboard', { dashboard: id });
    expect(read.title).toBe('Purchasing');
    expect(read.datasets[0].note).toBe(DATA_EXPIRED_MESSAGE);
    const rows = await owner.as(`/api/v1/dashboards/${id}/datasets/${encodeURIComponent('d:po')}`);
    expect(rows.status).toBe(410);
    expect(((await rows.json()) as { error: { code: string } }).error.code).toBe('dataset_expired');

    // Version 2's data (the last refresh while it was current) is among the last 10: it comes back.
    const back = await ok(agent.token, 'restore_dashboard_version', { dashboard: id, version: 2 });
    expect(back.expired_datasets).toEqual([]);
    // A refresh brings data back.
    await ok(agent.token, 'restore_dashboard_version', { dashboard: id, version: 1 });
    await ok(agent.token, 'refresh', { dashboard: id, datasets: [{ dataset: 'd:po', rows: rowsOf(1) }] });
    expect((await owner.as(`/api/v1/dashboards/${id}/datasets/${encodeURIComponent('d:po')}`)).status).toBe(200);
  });

  it('a labelled version keeps its data', async () => {
    const { id } = await createExample();
    const labelled = await ok(agent.token, 'label_dashboard_version', { dashboard: id, label: 'Launch' });
    expect(labelled.version.label).toBe('Launch');
    await ok(agent.token, 'edit_dashboard', { dashboard: id, mode: 'direct', ops: [{ op: 'rename', title: 'v2' }] });
    for (let i = 0; i < 11; i += 1) {
      await ok(agent.token, 'refresh', { dashboard: id, datasets: [{ dataset: 'd:po', rows: rowsOf(2, i * 10) }] });
    }
    await ok(agent.token, 'edit_dashboard', { dashboard: id, mode: 'direct', ops: [{ op: 'rename', title: 'v3' }] });
    await contextOf(server.app).assets.blobs.sweep({ graceMs: 0 });
    const restored = await ok(agent.token, 'restore_dashboard_version', { dashboard: id, version: labelled.version.version });
    expect(restored.expired_datasets).toEqual([]);
    const read = await ok(agent.token, 'read_dashboard', { dashboard: id });
    expect(read.datasets[0].row_count).toBe(3);
  });

  it('REST twins: list, label and restore', async () => {
    const { id } = await createExample();
    expect((await rest(owner, 'GET', `/api/v1/dashboards/${id}/versions`)).status).toBe(200);
    expect((await rest(owner, 'POST', `/api/v1/dashboards/${id}/versions/label`, { version: 1, label: 'First' })).status).toBe(200);
    expect((await rest(owner, 'POST', `/api/v1/dashboards/${id}/versions/1/restore`)).status).toBe(200);
    expect((await rest(owner, 'POST', `/api/v1/dashboards/${id}/versions/99/restore`)).status).toBe(404);
  });
});

describe('find_dashboards', () => {
  it('ranks by text and metric overlap, explains the score, and shows only what you can open', async () => {
    const a = await ok(agent.token, 'create_dashboard', {
      title: 'Purchase orders',
      ops: [{ op: 'set_meta', description: 'Open purchase orders by supplier', metrics: ['open_po_value'], dimensions: ['supplier'], tags: ['procurement'] }],
    });
    const b = await ok(agent.token, 'create_dashboard', {
      title: 'Sales pipeline',
      ops: [{ op: 'set_meta', description: 'Deals by stage', metrics: ['pipeline_value'], dimensions: ['supplier'] }],
    });
    const stranger = await signIn(server, 'stranger@example.com');
    await rest(stranger, 'POST', '/api/v1/dashboards', { title: 'Purchase secrets', ops: [{ op: 'set_meta', metrics: ['open_po_value'] }] });

    const found = await ok(agent.token, 'find_dashboards', { query: 'purchase', metrics: ['Open PO value'] });
    expect(found.dashboards.map((d: { id: string }) => d.id)).toEqual([a.id]);
    expect(found.dashboards[0].score_parts).toMatchObject({ metrics: 1, matched_metrics: ['open_po_value'] });
    expect(found.dashboards[0].match_score).toBeGreaterThan(0.9);

    const byDimension = await ok(agent.token, 'find_dashboards', { dimensions: ['supplier'], metrics: ['pipeline_value'] });
    expect(byDimension.dashboards.map((d: { id: string }) => d.id)).toEqual([b.id, a.id]);

    const response = await rest(owner, 'POST', '/api/v1/dashboards/find', { query: 'purchase' });
    const viaRest = (await response.json()) as { dashboards: { id: string }[] };
    expect(viaRest.dashboards.map((d) => d.id)).toEqual([a.id]);

    // Renames reach the index; deletes leave it.
    await ok(agent.token, 'edit_dashboard', { dashboard: b.id, mode: 'direct', ops: [{ op: 'rename', title: 'Purchase pipeline' }] });
    expect((await ok(agent.token, 'find_dashboards', { query: 'pipeline purchase' })).dashboards).toHaveLength(2);
  });
});

describe('duplicate and delete', () => {
  it('duplicates with the current data, and a viewer may copy only where exports are allowed', async () => {
    const { id } = await createExample();
    const copy = await ok(agent.token, 'duplicate_dashboard', { dashboard: id });
    expect(copy.title).toBe('Copy of Purchasing');
    const read = await ok(agent.token, 'read_dashboard', { dashboard: copy.id });
    expect(read.datasets[0].row_count).toBe(3);
    expect(read.widgets.find((w: { id: string }) => w.id === 'w:open_value').value.value).toBe(165000);

    await ok(agent.token, 'edit_dashboard', { dashboard: id, mode: 'direct', ops: [{ op: 'set_settings', export_allowed: false }] });
    const viewer = await shareWith(id, 'viewer@example.com', 'viewer');
    expect((await rest(viewer, 'POST', `/api/v1/dashboards/${id}/duplicate`, {})).status).toBe(403);
    expect((await rest(viewer, 'GET', `/api/v1/dashboards/${id}/datasets/${encodeURIComponent('d:po')}/csv`)).status).toBe(403);
    expect((await rest(owner, 'POST', `/api/v1/dashboards/${id}/duplicate`, { title: 'Mine' })).status).toBe(201);
  });

  it('the consumer MCP cannot delete or make anything public; the owner can delete over REST', async () => {
    const { id } = await createExample();
    const refused = await call(agent.token, 'delete_dashboard', { dashboard: id, confirm: true });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('artifacts:delete');
    const list = await server.request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${agent.token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    const names = ((await list.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(names.some((name) => /public/.test(name))).toBe(false);
    expect(contextOf(server.app).artifacts.get(id).isPublic).toBe(0);

    const editor = await shareWith(id, 'editor@example.com', 'editor');
    expect((await rest(editor, 'DELETE', `/api/v1/dashboards/${id}?confirm=true`)).status).toBe(403);
    expect((await rest(owner, 'DELETE', `/api/v1/dashboards/${id}`)).status).toBe(400);
    expect((await rest(owner, 'DELETE', `/api/v1/dashboards/${id}?confirm=true`)).status).toBe(200);
    expect((await rest(owner, 'GET', `/api/v1/dashboards/${id}`)).status).toBe(404);
  });
});

describe('exports', () => {
  it('exports a dataset and a widget as CSV, and the spec as JSON', async () => {
    const { id } = await createExample();
    const dataset = await rest(owner, 'GET', `/api/v1/dashboards/${id}/datasets/${encodeURIComponent('d:po')}/csv`);
    expect(dataset.status).toBe(200);
    const text = await dataset.text();
    expect(text.split('\r\n')[0]).toContain('po_id');
    expect(text).toContain('PO-3');
    const widget = await rest(owner, 'GET', `/api/v1/dashboards/${id}/widgets/${encodeURIComponent('w:orders')}/csv`);
    expect(widget.status).toBe(200);
    expect((await widget.text()).split('\r\n')).toHaveLength(5);
    const spec = (await (await rest(owner, 'GET', `/api/v1/dashboards/${id}/export`)).json()) as { structure: { widgets: unknown[] } };
    expect(spec.structure.widgets).toHaveLength(3);
    const versions = (await (await rest(owner, 'GET', `/api/v1/dashboards/${id}/datasets/${encodeURIComponent('d:po')}/versions`)).json()) as { versions: { available: boolean }[] };
    expect(versions.versions[0]!.available).toBe(true);
  });
});

describe('comments on widgets', () => {
  it('anchors to a widget or a data point, and the MCP comment tools read them', async () => {
    const { id } = await createExample();
    const onWidget = await rest(owner, 'POST', `/api/artifacts/${id}/comments`, { body: 'Why so high?', position: { widgetId: 'w:open_value' } });
    expect(onWidget.status).toBe(201);
    expect(((await onWidget.json()) as { anchor: unknown }).anchor).toMatchObject({ kind: 'widget', widgetId: 'w:open_value', snippet: 'Open PO value' });
    const onDatum = await rest(owner, 'POST', `/api/artifacts/${id}/comments`, { body: 'Check North', position: { widgetId: 'w:by_month', key: 'North' } });
    expect(((await onDatum.json()) as { anchor: unknown }).anchor).toMatchObject({ kind: 'datum', widgetId: 'w:by_month', key: 'North' });
    const missing = await rest(owner, 'POST', `/api/artifacts/${id}/comments`, { body: 'x', position: { widgetId: 'w:gone' } });
    expect(missing.status).toBe(400);

    const listed = await call(agent.token, 'list_comments', { artifact_id: id });
    expect(listed.isError, listed.text).toBe(false);
    expect(listed.text).toContain('widget w:open_value');
    expect(listed.text).toContain('the data point "North" of widget w:by_month');
  });
});
