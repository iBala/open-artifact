import { test, expect, type Page } from '@playwright/test';
import { startServer, type RunningServer } from '../src/server.js';

/**
 * Dashboards in a browser: making one from the sidebar, building it in the
 * editor, an agent's ops arriving live, filters that survive a reload,
 * commenting on a widget, restoring a version, a viewer who cannot edit, and
 * a dashboard embedded in a doc.
 */

let server: RunningServer;

test.beforeEach(async () => {
  server = await startServer();
});

test.afterEach(async ({ context }) => {
  // A live dashboard holds a WebSocket, which server.close() would wait on
  // for ever: close the browser's side first.
  await context.close();
  await server.stop();
});

const ROWS = [
  { region: 'North', status: 'open', value: 120 },
  { region: 'North', status: 'closed', value: 80 },
  { region: 'South', status: 'open', value: 200 },
  { region: 'East', status: 'open', value: 40 },
];

async function rest(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', cookie?: string) {
  const response = await (cookie
    ? fetch(`${server.baseUrl}${path}`, {
        method,
        headers: { Cookie: cookie, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
    : server.as(path, {
        method,
        ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      }));
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

/** A dashboard with a dataset, a region filter, a bar chart and a table, made the way an agent makes one. */
async function makeDashboard(title = 'Sales') {
  const made = await rest('/api/v1/dashboards', {
    title,
    datasets: [{ dataset: 'd:sales', name: 'Sales', rows: ROWS, as_of: '2026-12-17T09:00:00Z' }],
    ops: [
      { op: 'add_filter', id: 'f:region', type: 'select', label: 'Region', column: 'region' },
      {
        op: 'add_widget',
        id: 'w:by_region',
        type: 'bar',
        title: 'Value by region',
        layout: { x: 0, y: 0, w: 6, h: 4 },
        query: { dataset: 'd:sales', groupBy: ['region'], measures: [{ key: 'value', agg: 'sum', as: 'value' }] },
        props: { x_key: 'region', y_keys: ['value'] },
      },
      {
        op: 'add_widget',
        id: 'w:rows',
        type: 'table',
        title: 'All rows',
        layout: { x: 6, y: 0, w: 6, h: 4 },
        query: { dataset: 'd:sales' },
        props: {},
      },
    ],
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const slug = /\/a\/([A-Za-z0-9_-]+)/.exec(made.json.url as string)![1]!;
  return { id: made.json.id as string, slug };
}

const widget = (page: Page, id: string) => page.locator(`[data-oa-widget-id="${id}"]`);

test('make a dashboard from the sidebar, and add widgets in the editor', async ({ page, context }) => {
  await server.signInBrowser(context);
  await page.goto(server.baseUrl);
  await page.getByRole('button', { name: 'New dashboard' }).first().click();
  await expect(page).toHaveURL(/\/a\/[A-Za-z0-9_-]+$/);
  // An empty dashboard opens ready to build.
  await expect(page.getByRole('radio', { name: 'Editing' })).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('button', { name: 'Add widget' }).click();
  await page.getByRole('menuitem', { name: /^Heading/ }).click();
  await expect(page.locator('[data-oa-dashboard] .is-heading')).toHaveCount(1);
  await page.getByRole('button', { name: 'Add widget' }).click();
  await page.getByRole('menuitem', { name: /^Divider/ }).click();
  await expect(page.locator('[data-oa-dashboard] .is-divider')).toHaveCount(1);

  // The ops went through the server: a fresh read has both widgets.
  const slug = new URL(page.url()).pathname.split('/').pop()!;
  const found = await rest(`/api/artifacts/by-slug/${slug}`);
  const read = await rest(`/api/v1/dashboards/${found.json.id}`);
  expect(JSON.stringify(read.json)).toContain('heading');
  expect(JSON.stringify(read.json)).toContain('divider');
});

test("an agent's ops over REST show up live", async ({ page, context }) => {
  const { id, slug } = await makeDashboard();
  await server.signInBrowser(context);
  await page.goto(`${server.baseUrl}/a/${slug}`);
  await expect(widget(page, 'w:by_region').locator('[data-oa-datum-key="South"]')).toBeVisible();

  const read = await rest(`/api/v1/dashboards/${id}`);
  const edited = await rest(`/api/v1/dashboards/${id}/ops`, {
    mode: 'direct',
    base_revision: read.json.revision,
    ops: [{ op: 'add_widget', id: 'w:agent_note', type: 'heading', layout: { x: 0, y: 6, w: 12, h: 1 }, props: { text: 'Written by an agent' } }],
  });
  expect(edited.status, JSON.stringify(edited.json)).toBe(200);
  await expect(page.getByText('Written by an agent')).toBeVisible();

  // A refresh swaps the data in, live too.
  await rest(`/api/v1/dashboards/${id}/refresh`, { datasets: [{ dataset: 'd:sales', rows: [...ROWS, { region: 'West', status: 'open', value: 999 }] }] });
  await expect(widget(page, 'w:by_region').locator('[data-oa-datum-key="West"]')).toBeVisible();
});

test('a filter lives in the address and survives a reload', async ({ page, context }) => {
  const { slug } = await makeDashboard();
  await server.signInBrowser(context);
  await page.goto(`${server.baseUrl}/a/${slug}`);
  await expect(widget(page, 'w:by_region').locator('[data-oa-datum-key="South"]')).toBeVisible();

  await page.getByRole('combobox', { name: 'Region', exact: true }).selectOption({ label: 'North' });
  await expect(page).toHaveURL(/f\.region=North/);
  await expect(widget(page, 'w:by_region').locator('[data-oa-datum-key="South"]')).toHaveCount(0);

  await page.reload();
  await expect(widget(page, 'w:by_region').locator('[data-oa-datum-key="North"]')).toBeVisible();
  await expect(widget(page, 'w:by_region').locator('[data-oa-datum-key="South"]')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Region', exact: true })).toHaveValue(/.+/);
});

test('comment on a widget, and on one of its data points', async ({ page, context }) => {
  const { id, slug } = await makeDashboard();
  await server.signInBrowser(context);
  await page.goto(`${server.baseUrl}/a/${slug}`);
  const chart = widget(page, 'w:by_region');
  await expect(chart.locator('[data-oa-datum-key="South"]')).toBeVisible();

  await chart.hover();
  await chart.getByRole('button', { name: 'Comment on Value by region' }).click();
  const box = page.getByRole('dialog', { name: 'Comment' });
  await box.getByRole('textbox').fill('Why is South so high?');
  await box.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Why is South so high?')).toBeVisible();

  await chart.locator('[data-oa-datum-key="East"]').click();
  await page.getByRole('button', { name: 'Comment on East' }).click();
  await page.getByRole('dialog', { name: 'Comment' }).getByRole('textbox').fill('East is tiny');
  await page.getByRole('dialog', { name: 'Comment' }).getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('East is tiny')).toBeVisible();

  const threads = await rest(`/api/artifacts/${id}/comments`);
  const anchors = (threads.json.threads as Array<{ anchor: Record<string, unknown> }>).map((t) => t.anchor);
  expect(anchors).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'widget', widgetId: 'w:by_region' }),
      expect.objectContaining({ kind: 'datum', widgetId: 'w:by_region', key: 'East' }),
    ]),
  );
});

test('restore an earlier version from the history', async ({ page, context }) => {
  const { id, slug } = await makeDashboard('First title');
  const read = await rest(`/api/v1/dashboards/${id}`);
  const renamed = await rest(`/api/v1/dashboards/${id}/ops`, { mode: 'direct', base_revision: read.json.revision, ops: [{ op: 'rename', title: 'Second title' }] });
  expect(renamed.status, JSON.stringify(renamed.json)).toBe(200);

  await server.signInBrowser(context);
  await page.goto(`${server.baseUrl}/a/${slug}`);
  await expect(page.locator('.oa-dash-title')).toHaveText('Second title');

  await page.getByRole('button', { name: 'History' }).click();
  const drawer = page.getByRole('dialog', { name: 'Version history' });
  const versions = await rest(`/api/v1/dashboards/${id}/versions`);
  const first = Math.min(...(versions.json.versions as Array<{ version: number }>).map((v) => v.version));
  await drawer.getByRole('button', { name: `Restore version ${first}` }).click();
  await drawer.getByRole('button', { name: 'Restore for everybody' }).click();
  await expect(page.locator('.oa-dash-title')).toHaveText('First title');
});

test('a viewer reads but cannot edit', async ({ page, context }) => {
  const { id, slug } = await makeDashboard();
  const shared = await rest(`/api/artifacts/${id}/sharing/people`, { email: 'viewer@example.com', role: 'viewer' });
  expect(shared.status, JSON.stringify(shared.json)).toBeLessThan(300);
  const cookie = await server.signInAs('viewer@example.com');
  const [name, ...value] = cookie.split('=');
  await context.addCookies([{ name: name!, value: value.join('='), url: server.baseUrl }]);

  await page.goto(`${server.baseUrl}/a/${slug}`);
  await expect(widget(page, 'w:by_region').locator('[data-oa-datum-key="South"]')).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Mode' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add widget' })).toHaveCount(0);

  // And the server agrees.
  const read = await rest(`/api/v1/dashboards/${id}`, undefined, 'GET', cookie);
  const refused = await rest(`/api/v1/dashboards/${id}/ops`, { mode: 'direct', base_revision: read.json.revision, ops: [{ op: 'rename', title: 'Mine now' }] }, 'POST', cookie);
  expect(refused.status).toBe(403);
});

test('a dashboard embedded in a doc draws live', async ({ page, context }) => {
  const { id, slug } = await makeDashboard('Embedded sales');
  const doc = await server.publish({ type: 'doc', content: `# Weekly report\n\nThe numbers:\n\n::artifact{id="${id}" slug="${slug}"}\n` });
  await server.signInBrowser(context);
  await page.goto(`${server.baseUrl}/a/${doc.slug}`);
  const embed = page.locator(`[data-oa-embedded-dashboard="${id}"]`);
  await expect(embed.locator('[data-oa-datum-key="South"]')).toBeVisible();
  await expect(embed.getByText('Embedded sales').first()).toBeVisible();

  const read = await rest(`/api/v1/dashboards/${id}`);
  await rest(`/api/v1/dashboards/${id}/ops`, { mode: 'direct', base_revision: read.json.revision, ops: [{ op: 'rename', title: 'Renamed live' }] });
  await expect(embed.getByText('Renamed live').first()).toBeVisible();
});
