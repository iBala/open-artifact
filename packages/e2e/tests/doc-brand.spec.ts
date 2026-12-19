import { test, expect, type Page } from '@playwright/test';
import { startServer, type RunningServer } from '../src/server.js';

/**
 * Brands and page design on a doc, and deciding a suggestion where it sits.
 *
 * The server tests check what is stored and exported. These check the part
 * only a browser shows: that applying a brand draws a letterhead on the page,
 * that the footer and watermark appear and go, and that clicking a suggested
 * change in the text offers Accept and Reject right there.
 */

// A 1×1 PNG, enough for a logo the server will sniff as an image.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const LETTER = `# Offer of employment

Dear Priya,

We are delighted to offer you the role of Senior Analyst, starting on the first of March.
`;

let server: RunningServer;

test.beforeEach(async () => {
  server = await startServer();
});

test.afterEach(async () => {
  await server.stop();
});

async function makeBrand(): Promise<string> {
  const made = await server.as('/api/brands', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Northwind Labs',
      tagline: 'Forecasting for retail',
      address: '12 Harbour Street, Bristol BS1 4RN',
      contact: 'hello@northwind.example',
      website: 'northwind.example',
      color: '#0F766E',
      font: 'serif',
      headerStyle: 'classic',
      footerText: 'Northwind Labs Ltd · Registered in England 0912 3456',
      watermarkText: 'Confidential',
    }),
  });
  expect(made.status).toBe(201);
  const brand = (await made.json()) as { id: string };
  const logo = await server.as(`/api/brands/${brand.id}/logo`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: PNG,
  });
  expect(logo.ok).toBe(true);
  return brand.id;
}

async function openDoc(page: Page, slug: string): Promise<void> {
  await server.signInBrowser(page.context());
  await page.goto(`${server.baseUrl}/a/${slug}`);
  await expect(page.locator('.oa-doc .ProseMirror')).toBeVisible();
}

test('applying a brand puts its letterhead, footer and watermark on the page', async ({ page }) => {
  await makeBrand();
  const doc = await server.publish({ type: 'doc', content: LETTER, title: 'Offer of employment' });
  await openDoc(page, doc.slug);

  await page.getByRole('button', { name: 'Page settings' }).click();
  await page.getByRole('menuitem', { name: /brand and page design/i }).click();
  const panel = page.getByRole('dialog', { name: 'Page design' });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Apply' }).click();

  const letterhead = page.locator('.oa-doc .oa-lh');
  await expect(letterhead).toBeVisible();
  await expect(letterhead).toHaveClass(/oa-lh-classic/);
  await expect(letterhead).toContainText('Northwind Labs');
  await expect(letterhead).toContainText('12 Harbour Street');
  await expect(letterhead.locator('img.oa-lh-logo')).toBeVisible();
  await expect(page.locator('.oa-doc')).toHaveClass(/is-sheet/);
  await expect(page.locator('.oa-page-footer')).toContainText('Registered in England');
  await expect(page.locator('.oa-watermark')).toBeAttached();
  await page.screenshot({ path: 'test-results/doc-brand-applied.png', fullPage: true });

  // Switched off in the panel, the watermark leaves the page.
  await panel.getByRole('switch', { name: /watermark/i }).click();
  await expect(page.locator('.oa-watermark')).toHaveCount(0);

  // A reload shows what was saved, not just what was drawn.
  await page.reload();
  await expect(page.locator('.oa-doc .oa-lh')).toContainText('Northwind Labs');
  await expect(page.locator('.oa-watermark')).toHaveCount(0);
});

test('a suggestion clicked in the text can be accepted there', async ({ page }) => {
  const doc = await server.publish({ type: 'doc', content: LETTER, title: 'Offer letter' });
  type Node = { attrs?: { blockId?: string }; content?: Node[]; text?: string };
  const read = await server.as(`/api/artifacts/${doc.id}/doc?format=json`);
  const { doc: tree } = (await read.json()) as { doc: Node };
  const textOf = (node: Node): string => node.text ?? (node.content ?? []).map(textOf).join('');
  const paragraph = (tree.content ?? []).find((block) => textOf(block).includes('Senior Analyst'));
  expect(paragraph?.attrs?.blockId).toBeTruthy();
  const suggested = await server.as(`/api/artifacts/${doc.id}/ops`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'suggest',
      ops: [{ op: 'setText', id: paragraph!.attrs!.blockId, find: 'Senior Analyst', text: 'Lead Analyst' }],
    }),
  });
  expect(suggested.ok).toBe(true);

  await openDoc(page, doc.slug);
  await expect(page.getByRole('button', { name: /1 suggestion/ })).toBeVisible();
  await page.locator('.oa-doc ins[data-suggestion]').first().click();
  const card = page.getByRole('dialog', { name: 'Suggestion' });
  await expect(card).toContainText('Senior Analyst');
  await expect(card).toContainText('Lead Analyst');
  await page.screenshot({ path: 'test-results/doc-suggestion-card.png' });
  await card.getByRole('button', { name: 'Accept' }).click();

  await expect(card).toHaveCount(0);
  await expect(page.locator('.oa-doc [data-suggestion]')).toHaveCount(0);
  await expect(page.locator('.oa-doc .ProseMirror')).toContainText('role of Lead Analyst');
});
