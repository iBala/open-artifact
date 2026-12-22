import { mkdirSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { startServer, type RunningServer } from '../src/server.js';

/**
 * Commenting by pointing, in every type of artifact: turn it on, click a
 * thing, write. What is checked each time is what the comment was stored
 * against, not only that a box appeared.
 *
 * Set CLICK_SHOTS to a folder to keep pictures of the screens.
 */

let server: RunningServer;

test.beforeEach(async () => {
  server = await startServer();
});
test.afterEach(async ({ context }) => {
  // A live document holds a WebSocket, which server.close() would wait on for ever.
  await context.close();
  await server.stop();
});
test.use({ viewport: { width: 1440, height: 900 } });

type Anchor = Record<string, unknown> & { kind: string };

async function shot(page: Page, name: string) {
  if (!process.env.CLICK_SHOTS) return;
  mkdirSync(process.env.CLICK_SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${process.env.CLICK_SHOTS}/${name}.png` });
}

async function rest(path: string, body?: unknown) {
  const response = await server.as(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await response.text();
  expect(response.ok, text).toBe(true);
  return text ? JSON.parse(text) : null;
}

const anchors = async (id: string): Promise<Anchor[]> =>
  ((await rest(`/api/artifacts/${id}/comments`)) as { threads: Array<{ anchor: Anchor }> }).threads.map((thread) => thread.anchor);

const toggle = (page: Page) => page.getByRole('button', { name: 'Click to comment' });
const box = (page: Page) => page.locator('[data-oa-composer]');

async function open(page: Page, slug: string) {
  await server.signInBrowser(page.context());
  await page.goto(`${server.baseUrl}/a/${slug}`);
}

/** Clicks a thing the way a person does, writes, and returns what the newest comment is about. */
async function commentOn(page: Page, id: string, thing: Locator, words: string, name?: string): Promise<Anchor> {
  const count = (await anchors(id)).length;
  await thing.hover({ force: true });
  if (name) await shot(page, `${name}-pointing`);
  await thing.click({ force: true });
  await box(page).locator('textarea').fill(words);
  if (name) await shot(page, `${name}-writing`);
  await box(page).getByRole('button', { name: 'Send' }).click();
  await expect(box(page)).toHaveCount(0);
  await expect.poll(async () => (await anchors(id)).length).toBe(count + 1);
  const threads = ((await rest(`/api/artifacts/${id}/comments`)) as { threads: Array<{ anchor: Anchor; comments: Array<{ body: string }> }> }).threads;
  return threads.find((thread) => thread.comments[0]?.body === words)!.anchor;
}

test('a page: a price, a picture, a button, and what script drew', async ({ page }) => {
  const made = await server.publish({
    type: 'html',
    content: `<!doctype html><html><body style="font-family:sans-serif;padding:40px">
      <h1>Plans</h1>
      <table cellpadding="12"><tbody><tr><td>Team plan</td><td class="price"><b>$49</b></td><td>$99</td></tr></tbody></table>
      <p><img alt="Orders by month" width="120" height="60" src="data:image/gif;base64,R0lGODlhAQABAIAAAMLCwgAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw=="></p>
      <button onclick="document.title='pressed'">Buy</button>
      <div class="chart"></div>
      <script>document.querySelector('.chart').innerHTML = '<ul><li class="drawn">Drawn by script</li></ul>';</script>
    </body></html>`,
  });
  await open(page, made.slug);
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('.drawn')).toBeVisible();
  await toggle(page).click();

  expect(await commentOn(page, made.id, frame.locator('.price b'), 'Too high', 'html')).toMatchObject({ kind: 'element', tag: 'td', snippet: '$49' });
  expect(await commentOn(page, made.id, frame.locator('img'), 'Wrong picture')).toMatchObject({ tag: 'img', snippet: 'Orders by month' });
  expect(await commentOn(page, made.id, frame.locator('button'), 'Say Start')).toMatchObject({ tag: 'button', snippet: 'Buy' });
  expect(await commentOn(page, made.id, frame.locator('.drawn'), 'Label the axis')).toMatchObject({ tag: 'div' });
  // The button was commented on, not pressed.
  expect(await frame.locator('html').evaluate(() => document.title)).not.toBe('pressed');

  // Escape works from inside the frame too, and leaves the page as it was.
  await frame.locator('button').click({ force: true });
  await box(page).getByRole('button', { name: 'Cancel' }).click();
  await frame.locator('body').press('Escape');
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
  await frame.locator('h1').hover();
  expect(await frame.locator('[style*="outline: "]').count()).toBe(0);
  await frame.locator('button').click();
  expect(await frame.locator('html').evaluate(() => document.title)).toBe('pressed');
});

test('a Markdown document: a paragraph, a short heading, a list item, a cell', async ({ page }) => {
  const made = await server.publish({
    type: 'markdown',
    content: '# Goals\n\n**Grow** the team by three people this quarter.\n\n- Hire a designer\n- Hire an engineer\n\n| Plan | Price |\n| --- | --- |\n| Team | $49 |\n',
  });
  await open(page, made.slug);
  const article = page.locator('article');
  await expect(article.getByText('Hire a designer')).toBeVisible();
  await page.keyboard.press('c');
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');

  expect(await commentOn(page, made.id, article.locator('p').first(), 'Which team?', 'markdown')).toMatchObject({ kind: 'text', headingId: 'goals', snippet: 'Grow the team by three people this quarter.' });
  expect(await commentOn(page, made.id, article.locator('h1'), 'Whose?')).toMatchObject({ snippet: 'Goals', occurrence: 0 });
  expect(await commentOn(page, made.id, article.locator('li').nth(1), 'By when?')).toMatchObject({ snippet: 'Hire an engineer' });
  // Too short to be found again by itself, so its row is what is kept.
  expect(await commentOn(page, made.id, article.locator('td').nth(1), 'Too high')).toMatchObject({ snippet: 'Team $49' });
});

test('a doc: a paragraph, one item of a list, a cell, a picture', async ({ page }) => {
  const made = await server.publish({
    type: 'doc',
    title: 'Plan',
    content: '# Plan\n\nWe start in January.\n\n- First thing\n- Second thing\n- Third thing\n\n| Plan | Price |\n| --- | --- |\n| Team | $49 |\n\n---\n\nThe end.\n',
  });
  await open(page, made.slug);
  const prose = page.locator('.oa-doc-prose');
  await expect(prose.getByText('We start in January.')).toBeVisible();
  await toggle(page).click();

  expect(await commentOn(page, made.id, prose.getByText('We start in January.'), 'Which week?', 'doc')).toMatchObject({ kind: 'block', from: null, snippet: 'We start in January.' });
  expect(await commentOn(page, made.id, prose.locator('li').nth(1), 'Why second?')).toMatchObject({ kind: 'block', snippet: 'Second thing' });
  await expect(prose.locator('.oa-commented', { hasText: 'Second thing' })).toBeVisible();
  expect(await commentOn(page, made.id, prose.locator('td', { hasText: '$49' }), 'Too high')).toMatchObject({ snippet: '$49' });
  expect(await commentOn(page, made.id, prose.locator('hr'), 'Not needed')).toMatchObject({ snippet: 'Divider' });
  // Clicking changed nothing, and typing works again afterwards.
  await page.keyboard.press('Escape');
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
  await prose.getByText('The end.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Really');
  await expect(prose.getByText('The end. Really')).toBeVisible();
});

test('a dashboard: a bar and a whole widget, also while editing', async ({ page }) => {
  const made = await rest('/api/v1/dashboards', {
    title: 'Sales',
    datasets: [{ dataset: 'd:sales', name: 'Sales', rows: [{ region: 'North', value: 120 }, { region: 'South', value: 200 }], as_of: '2026-12-17T09:00:00Z' }],
    ops: [
      { op: 'add_widget', id: 'w:bars', type: 'bar', title: 'Value by region', layout: { x: 0, y: 0, w: 6, h: 4 }, query: { dataset: 'd:sales', groupBy: ['region'], measures: [{ key: 'value', agg: 'sum', as: 'value' }] }, props: { x_key: 'region', y_keys: ['value'] } },
      { op: 'add_widget', id: 'w:rows', type: 'table', title: 'All rows', layout: { x: 6, y: 0, w: 6, h: 4 }, query: { dataset: 'd:sales' }, props: {} },
    ],
  });
  await open(page, /\/a\/([\w-]+)/.exec(made.url)![1]!);
  const bar = page.locator('[data-oa-datum-key="South"]').first();
  await expect(bar).toBeVisible();
  await toggle(page).click();

  expect(await commentOn(page, made.id, bar, 'Why so high?', 'dashboard')).toMatchObject({ kind: 'datum', widgetId: 'w:bars', key: 'South' });
  await page.getByRole('radio', { name: 'Editing' }).click();
  expect(await commentOn(page, made.id, page.locator('[data-oa-widget-id="w:rows"] td').first(), 'Sort these')).toMatchObject({ kind: 'widget', widgetId: 'w:rows' });
});

async function makeDeck() {
  const made = await rest('/api/v1/decks', {
    title: 'Q3 review',
    slides: [
      { id: 's:one', layout: 'title_content', content: { title: 'Orders grew 18%', body: '- North led\n- Returns fell' } },
      { id: 's:two', layout: 'title', content: { title: 'Thank you' } },
    ],
  });
  const { deck } = (await rest(`/api/v1/decks/${made.id}/state`)) as { deck: { slides: Array<{ elements: Array<{ id: string; role?: string }> }> } };
  return { id: made.id as string, slug: /\/a\/([\w-]+)/.exec(made.url)![1]!, title: deck.slides[0]!.elements.find((el) => el.role === 'title')!.id };
}

test('a deck: an object and an empty part of the slide, without moving anything', async ({ page }) => {
  const made = await makeDeck();
  await open(page, made.slug);
  const canvas = page.locator('[data-oa-canvas]');
  await expect(canvas).toBeVisible();
  await toggle(page).click();

  expect(await commentOn(page, made.id, canvas.locator(`[data-el="${made.title}"]`), 'Since when?', 'deck')).toMatchObject({ kind: 'slide', slideId: 's:one', elementId: made.title });
  const area = (await canvas.boundingBox())!;
  await page.mouse.click(area.x + 4, area.y + area.height - 4);
  await box(page).locator('textarea').fill('Split this slide');
  // A stray click does not throw away what is being written.
  await page.mouse.click(area.x + area.width / 2, area.y + 90);
  await expect(box(page).locator('textarea')).toHaveValue('Split this slide');
  await box(page).getByRole('button', { name: 'Send' }).click();
  await expect.poll(async () => (await anchors(made.id)).some((anchor) => anchor.kind === 'slide' && anchor.elementId === null)).toBe(true);
});

test('a deck on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const made = await makeDeck();
  await open(page, made.slug);
  const title = page.locator(`[data-el="${made.title}"]`);
  await expect(title).toBeVisible();
  await toggle(page).click();
  expect(await commentOn(page, made.id, title, 'Since when?', 'deck-phone')).toMatchObject({ kind: 'slide', elementId: made.title });
});

test('somebody who may only look is not offered it', async ({ page, browser }) => {
  const made = await server.publish({ type: 'markdown', content: '# Goals\n\nGrow the team by three people.\n' });
  await server.as(`/api/artifacts/${made.id}/sharing/public`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isPublic: true }) });
  await open(page, made.slug);
  await expect(toggle(page)).toBeVisible();

  const visitor = await browser.newContext();
  const theirs = await visitor.newPage();
  await theirs.goto(`${server.baseUrl}/a/${made.slug}`);
  await expect(theirs.getByText('Grow the team')).toBeVisible();
  await theirs.keyboard.press('c');
  await expect(toggle(theirs)).toHaveCount(0);
  await expect(theirs.locator('.oa-pick-hint')).toHaveCount(0);
  await visitor.close();
});
