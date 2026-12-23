import { mkdirSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { startServer, type RunningServer } from '../src/server.js';

/**
 * Decks in a browser: building one by hand, an agent's edits arriving live,
 * suggesting, commenting on an object, presenting, a viewer who never receives
 * the notes, PowerPoint out and in, and a deck inside a doc.
 *
 * Set DECK_SHOTS to a folder to keep pictures of the screens.
 */

let server: RunningServer;

test.beforeEach(async () => {
  server = await startServer();
});
test.afterEach(async ({ context }) => {
  // A live deck holds a WebSocket, which server.close() would wait on for ever.
  await context.close();
  await server.stop();
});
test.use({ viewport: { width: 1440, height: 900 } });

async function shot(page: Page, name: string) {
  if (!process.env.DECK_SHOTS) return;
  mkdirSync(process.env.DECK_SHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${process.env.DECK_SHOTS}/${name}.png` });
}

async function rest(path: string, body?: unknown, cookie?: string) {
  const init: RequestInit = body === undefined ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } };
  const response = cookie
    ? await fetch(`${server.baseUrl}${path}`, { ...init, headers: { ...init.headers, Cookie: cookie } })
    : await server.as(path, init);
  const text = await response.text();
  return { status: response.status, text, json: text.startsWith('{') ? JSON.parse(text) : null };
}

async function makeDeck(extra: Record<string, unknown> = {}) {
  const made = await rest('/api/v1/decks', {
    title: 'Q3 review',
    slides: [
      { id: 's:cover', layout: 'title', content: { title: 'Q3 review', subtitle: 'Operations, October 2026' }, notes: 'Thank the warehouse team' },
      { id: 's:growth', layout: 'title_content', content: { title: 'Orders grew 18% on repeat customers', body: '- North led with 42% of new orders\n- Returns fell to **3.1%**\n- South recovered in September' }, notes: 'Pause on returns' },
      { id: 's:chart', layout: 'visual', content: { title: 'North pulled ahead in August', visual: { type: 'chart', props: { kind: 'bar', categories: ['Jul', 'Aug', 'Sep'], series: [{ name: 'North', values: [120, 168, 190] }, { name: 'South', values: [90, 84, 118] }] } } } },
    ],
    ...extra,
  });
  expect(made.status, made.text).toBe(201);
  return { id: made.json.id as string, slug: /\/a\/([\w-]+)/.exec(made.json.url as string)![1]! };
}
const read = async (id: string) => (await rest(`/api/v1/decks/${id}/state`)).json as { deck: { title: string; slides: Array<{ id: string; notes: string; elements: Array<{ id: string; type: string; role?: string; frame: { x: number; y: number }; props: Record<string, unknown> }> }> }; revision: string };
const canvas = (page: Page) => page.locator('[data-oa-canvas]');
const open = async (page: Page, slug: string) => {
  await server.signInBrowser(page.context());
  await page.goto(`${server.baseUrl}/a/${slug}`);
  await expect(canvas(page)).toBeVisible();
};

test('build a deck by hand: type, add, move, undo', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  await server.signInBrowser(context);
  await page.goto(server.baseUrl);
  await page.getByRole('button', { name: 'New deck' }).first().click();
  const gallery = page.getByRole('dialog', { name: 'Start a new deck' });
  await expect(gallery.getByRole('button', { name: /^Use / }).first()).toBeVisible();
  await shot(page, '01-new-deck');
  await gallery.getByRole('button', { name: /Blank deck/ }).click();
  await expect(page).toHaveURL(/\/a\/[\w-]+$/);
  await expect(page.locator('[data-oa-deck]')).toBeVisible();
  await shot(page, '02-empty');
  const start = page.locator('.oa-deck-empty');
  if (await start.isVisible()) await start.getByRole('button', { name: /^Title and text/ }).click();
  await expect(canvas(page)).toBeVisible();
  const slug = new URL(page.url()).pathname.split('/').pop()!;
  const { json: found } = await rest(`/api/artifacts/by-slug/${slug}`);

  const title = canvas(page).locator('[data-el]').first();
  await title.dblclick({ force: true });
  await page.keyboard.type('Orders grew 18%');
  await page.keyboard.press('Escape');
  await expect.poll(async () => JSON.stringify((await read(found.id)).deck)).toContain('Orders grew 18%');

  await page.getByRole('button', { name: 'Shape', exact: true }).click();
  await page.getByRole('button', { name: 'ellipse' }).click();
  await expect(canvas(page).locator('.oa-deck-outline.is-selected')).toHaveCount(1);
  const shape = async () => (await read(found.id)).deck.slides.flatMap((s) => s.elements).find((el) => el.type === 'shape');
  await expect.poll(async () => Boolean(await shape())).toBe(true);
  const before = (await shape())!.frame.x;
  const box = (await canvas(page).locator('.oa-deck-outline.is-selected').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 10, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await shape())!.frame.x).toBeGreaterThan(before + 80);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await shape())!.frame.x).toBe(before);
  await canvas(page).focus();
  await page.keyboard.press('Delete');
  expect(errors).toEqual([]);
});

test("the editor, and an agent's change arriving live", async ({ page }) => {
  const { id, slug } = await makeDeck();
  await open(page, slug);
  await expect(page.getByRole('heading', { name: 'Theme' }).or(page.getByText('Theme', { exact: true })).first()).toBeVisible();
  await shot(page, '03-editor');
  await page.locator('.oa-deck-thumb').nth(1).click();
  await canvas(page).getByText('Returns fell to').click({ force: true });
  await shot(page, '04-text-selected');
  await canvas(page).getByText('Returns fell to').dblclick({ force: true });
  await expect(page.locator('.oa-deck-typing')).toBeVisible();
  await shot(page, '05-typing');
  await page.keyboard.press('Escape');
  await page.locator('.oa-deck-thumb').nth(2).click();
  await canvas(page).locator('svg').first().click({ force: true });
  await shot(page, '06-chart');

  const edited = await rest(`/api/v1/decks/${id}/ops`, { mode: 'direct', ops: [{ op: 'add_slide', id: 's:agent', layout: 'title_content', content: { title: 'Written by an agent', body: 'Live' } }] });
  expect(edited.status, edited.text).toBe(200);
  await expect(page.locator('.oa-deck-thumb')).toHaveCount(4);

  const cover = (await read(id)).deck.slides[0]!.elements.find((el) => el.role === 'title')!;
  const proposed = await rest(`/api/v1/decks/${id}/ops`, { ops: [{ op: 'rename', title: 'Q3 in review' }, { op: 'set_text', id: cover.id, text: 'Q3 in review' }] });
  expect(proposed.status, proposed.text).toBe(200);
  await page.getByRole('button', { name: '1 suggestion' }).click();
  await shot(page, '07-suggestion');
  await page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect.poll(async () => (await read(id)).deck.title).toBe('Q3 in review');
});

test('suggest as a commenter, comment on an object', async ({ page, context, browser }) => {
  const { id, slug } = await makeDeck();
  const cookie = await server.signInAs('casey@example.com');
  const shared = await rest(`/api/artifacts/${id}/sharing/people`, { email: 'casey@example.com', role: 'commenter' });
  expect(shared.status, shared.text).toBeLessThan(300);
  const theirs = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const [name, ...value] = cookie.split('=');
  await theirs.addCookies([{ name: name!, value: value.join('='), url: server.origin }]);
  const casey = await theirs.newPage();
  await casey.goto(`${server.baseUrl}/a/${slug}`);
  await expect(canvas(casey)).toBeVisible();
  await expect(casey.getByRole('radio', { name: 'Editing' })).toHaveCount(0);
  await casey.getByRole('radio', { name: 'Suggesting' }).click();
  await canvas(casey).getByText('Q3 review').dblclick({ force: true });
  await casey.keyboard.press('ControlOrMeta+a');
  await casey.keyboard.type('Third quarter');
  await casey.keyboard.press('Escape');
  await expect(casey.getByText('1 change only you can see')).toBeVisible();
  await shot(casey, '08-suggesting');
  expect((await read(id)).deck.slides[0]!.elements.some((el) => el.props.text === 'Third quarter')).toBe(false);
  await casey.getByRole('button', { name: 'Send as a suggestion' }).click();

  await canvas(casey).getByText('Operations, October 2026').click({ force: true });
  await casey.getByRole('button', { name: 'Comment on this object' }).click();
  const box = casey.getByRole('dialog', { name: 'Comment' });
  await box.getByRole('textbox').fill('Name the region here');
  await box.getByRole('button', { name: 'Send' }).click();
  await expect(casey.getByText('Name the region here').first()).toBeVisible();
  await theirs.close();

  await open(page, slug);
  await page.getByRole('button', { name: '1 suggestion' }).click();
  await page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect.poll(async () => (await read(id)).deck.slides[0]!.elements.some((el) => el.props.text === 'Third quarter')).toBe(true);
  const threads = await rest(`/api/artifacts/${id}/comments`);
  expect(threads.json.threads[0].anchor).toMatchObject({ kind: 'slide', slideId: 's:cover' });
  await shot(page, '09-commented');
  void context;
});

test('present, with a presenter window', async ({ page, context }) => {
  const { slug } = await makeDeck();
  await open(page, slug);
  await page.getByRole('button', { name: 'Present', exact: true }).click();
  const show = page.locator('.oa-deck-present');
  await expect(show.getByText('Operations, October 2026')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(show.locator('.oa-deck-slide').getByText('Orders grew 18%')).toBeVisible();
  await shot(page, '10-present');
  const [presenter] = await Promise.all([context.waitForEvent('page'), page.keyboard.press('s')]);
  await expect(presenter.getByText('Pause on returns')).toBeVisible();
  await shot(presenter, '11-presenter');
  await presenter.close();
  await page.keyboard.press('Escape');
  await expect(show).toHaveCount(0);
  // It comes back to the slide it stopped on.
  await expect(canvas(page).getByText('Orders grew 18%')).toBeVisible();
});

test('a viewer reads and presents, and is never sent notes, suggestions or skipped slides', async ({ page, browser }) => {
  const { id, slug } = await makeDeck();
  await rest(`/api/v1/decks/${id}/ops`, { mode: 'direct', ops: [{ op: 'update_slide', id: 's:chart', hidden: true }] });
  await rest(`/api/v1/decks/${id}/ops`, { ops: [{ op: 'rename', title: 'Secret proposal' }] });
  const opened = await server.as(`/api/artifacts/${id}/sharing/public`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isPublic: true }) });
  expect(opened.status, await opened.text()).toBeLessThan(300);
  const signedOut = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const reader = await signedOut.newPage();
  const bodies: Promise<string>[] = [];
  const sockets: string[] = [];
  reader.on('response', (response) => { if (response.url().includes('/api/')) bodies.push(response.text().catch(() => '')); });
  reader.on('websocket', (socket) => sockets.push(socket.url()));
  await reader.goto(`${server.baseUrl}/a/${slug}`);
  await expect(reader.getByText('Orders grew 18%')).toBeVisible();
  await shot(reader, '12-reader');
  await expect(reader.locator('[data-slide]')).toHaveCount(2);
  const sent = (await Promise.all(bodies)).join('\n');
  expect(sent).toContain('Orders grew 18%');
  for (const secret of ['Pause on returns', 'Secret proposal', 'North pulled ahead']) expect(sent).not.toContain(secret);
  expect(sockets).toEqual([]);
  await reader.getByRole('button', { name: 'Present' }).click();
  await expect(reader.locator('.oa-deck-present')).toBeVisible();
  await signedOut.close();
  void page;
});

test('download as PowerPoint, and bring it back in', async ({ page }) => {
  const { slug } = await makeDeck();
  await open(page, slug);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Export' }).click();
  await shot(page, '13-export');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /PowerPoint/ }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.pptx$/);
  const path = await download.path();
  await page.goto(server.baseUrl);
  await page.getByRole('button', { name: 'New', exact: true }).first().click();
  await page.getByRole('menuitem', { name: 'Import', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Import' });
  await shot(page, '14-import');
  await dialog.locator('input[type=file]').setInputFiles({ name: 'review.pptx', mimeType: 'application/octet-stream', buffer: (await import('node:fs')).readFileSync(path) });
  await expect(dialog.getByText('Import complete')).toBeVisible();
  await shot(page, '15-imported');
  await dialog.getByRole('button', { name: 'Open deck' }).click();
  await expect(page.locator('.oa-deck-thumb')).toHaveCount(3);
});

test('printing a deck lays out one slide to a page', async ({ page }) => {
  const { slug } = await makeDeck();
  // Headless print() finishes at once and the frame would be gone: keep it to look at.
  await page.addInitScript(() => {
    HTMLIFrameElement.prototype.remove = function () { this.dataset.printed = 'yes'; };
  });
  await open(page, slug);
  // This server has no Chromium of its own configured, so the browser prints.
  await page.route('**/api/export/formats', (route) => route.fulfill({ json: { formats: ['pptx', 'html', 'md'], pdf: false } }));
  await page.reload();
  await expect(canvas(page)).toBeVisible();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Export' }).click();
  await expect(page.getByText('Opens your browser’s print dialog')).toBeVisible();
  await page.getByRole('menuitem', { name: /^PDF/ }).click();
  const frame = page.frameLocator('iframe[aria-hidden]');
  await expect(frame.locator('section')).toHaveCount(3);
  await expect(page.locator('iframe[aria-hidden]')).toHaveAttribute('data-printed', 'yes');
  expect(await frame.locator('section').first().evaluate((el) => getComputedStyle(el).position)).toBe('relative');
});

test('a deck inside a doc', async ({ page, context }) => {
  const { id } = await makeDeck();
  const doc = await server.publish({ type: 'doc', title: 'Notes', content: `# Notes\n\n::artifact{id=${id}}\n` });
  await server.signInBrowser(context);
  await page.goto(doc.url);
  const embed = page.locator(`[data-oa-embedded-deck="${id}"]`);
  await expect(embed.getByText('Operations, October 2026')).toBeVisible();
  await embed.getByRole('button', { name: 'Next slide' }).click();
  await expect(embed.getByText('Orders grew 18%')).toBeVisible();
  await shot(page, '16-in-a-doc');
});

test('copy a picture into another deck, and restore an earlier version', async ({ page }) => {
  const from = await makeDeck({ title: 'Source' });
  const to = await makeDeck({ title: 'Target' });
  // A 2x2 PNG.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGP4z8DwHwyBNBgAAEnFB/kfJZ1oAAAAAElFTkSuQmCC', 'base64');
  const stored = await server.as(`/api/v1/decks/${from.id}/images?filename=dot.png`, { method: 'POST', body: png, headers: { 'Content-Type': 'application/octet-stream' } });
  const { src } = (await stored.json()) as { src: string };
  const added = await rest(`/api/v1/decks/${from.id}/ops`, { mode: 'direct', ops: [{ op: 'add_element', slide: 's:cover', element: { type: 'image', frame: { x: 1300, y: 100, w: 400, h: 400 }, props: { src, alt: 'Dot' } } }] });
  expect(added.status, added.text).toBe(200);

  await open(page, from.slug);
  await canvas(page).locator('img').first().click({ force: true });
  await expect(page.locator('.oa-deck-outline.is-selected')).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+c');
  await page.goto(`${server.baseUrl}/a/${to.slug}`);
  await canvas(page).focus();
  await page.keyboard.press('ControlOrMeta+v');
  const picture = async () => (await read(to.id)).deck.slides[0]!.elements.find((el) => el.type === 'image')?.props.src as string | undefined;
  await expect.poll(async () => Boolean(await picture())).toBe(true);
  expect(await picture()).not.toBe(src);
  expect((await server.as((await picture())!)).status).toBe(200);

  const labelled = await rest(`/api/v1/decks/${to.id}/versions/label`, { label: 'With the dot' });
  expect(labelled.status, labelled.text).toBe(200);
  await page.keyboard.press('Delete');
  await expect.poll(picture).toBe(undefined);
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('button', { name: /With the dot/ }).click();
  await expect(page.locator('.oa-deck-version .oa-deck-slide')).toHaveCount(3);
  await shot(page, '17-history');
  await page.getByRole('button', { name: /Restore/ }).click();
  await expect.poll(async () => Boolean(await picture())).toBe(true);
});

test('dark, and on a phone', async ({ page }) => {
  const { slug } = await makeDeck();
  await page.emulateMedia({ colorScheme: 'dark' });
  await open(page, slug);
  await canvas(page).getByText('Q3 review').click({ force: true });
  await shot(page, '18-dark');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.oa-deck-reader')).toBeVisible();
  await expect(canvas(page)).toHaveCount(0);
  await shot(page, '19-phone');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
