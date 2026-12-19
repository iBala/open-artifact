import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestServer, signIn, jsonBody, type TestServer, type SignedInUser } from './helpers/server.js';

/** The smallest valid PNG: one transparent pixel. */
const PNG = Uint8Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'),
);

interface Brand {
  id: string;
  name: string;
  color: string;
  logoUrl: string | null;
  shared: boolean;
  mine: boolean;
  canEdit: boolean;
}

interface Page {
  settings: {
    font: string;
    layout: string;
    header: { style: string; logo: string | null; name: string; tagline: string; details: string; color: string } | null;
    footer: { text: string; pageNumbers: boolean } | null;
    watermark: { text: string } | null;
  };
}

let server: TestServer;
let owner: SignedInUser;

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open', ADMIN_EMAILS: 'admin@example.com' });
  owner = await signIn(server, 'owner@example.com');
});

afterEach(() => server.close());

const send = (method: string, body: unknown): RequestInit => ({ ...jsonBody(body), method });

async function makeBrand(as: SignedInUser, body: Record<string, unknown> = {}): Promise<Brand> {
  const response = await as.as(
    '/api/brands',
    jsonBody({
      name: 'Applied AI Studio',
      tagline: 'Production AI for operations',
      address: '12 Harbour Street, Bristol',
      contact: 'hello@studio.example',
      website: 'studio.example',
      color: '#0f766e',
      font: 'serif',
      headerStyle: 'classic',
      footerText: 'Applied AI Studio Ltd · Registered in England',
      watermarkText: 'Confidential',
      ...body,
    }),
  );
  expect(response.status).toBe(201);
  return (await response.json()) as Brand;
}

async function pageOf(as: SignedInUser, id: string): Promise<Page> {
  return (await (await as.as(`/api/artifacts/${id}/page`)).json()) as Page;
}

describe('brands', () => {
  it('belong to whoever made them, and nobody else sees them', async () => {
    const brand = await makeBrand(owner);
    expect(brand).toMatchObject({ name: 'Applied AI Studio', color: '#0F766E', mine: true, canEdit: true, shared: false });

    const stranger = await signIn(server, 'stranger@example.com');
    expect(((await (await stranger.as('/api/brands')).json()) as { brands: Brand[] }).brands).toEqual([]);
    expect((await stranger.as(`/api/brands/${brand.id}`, send('PATCH', { name: 'Mine now' }))).status).toBe(404);
    expect((await stranger.as(`/api/brands/${brand.id}/logo`)).status).toBe(404);
  });

  it('refuses what it cannot draw, and says why', async () => {
    const bad = async (body: Record<string, unknown>) => {
      const response = await owner.as('/api/brands', jsonBody({ name: 'X', ...body }));
      expect(response.status).toBe(400);
      return ((await response.json()) as { error: { message: string } }).error.message;
    };
    expect(await bad({ color: 'teal' })).toMatch(/hex colour/);
    expect(await bad({ headerStyle: 'baroque' })).toMatch(/classic, modern, minimal/);
    expect(await bad({ name: '  ' })).toMatch(/needs a name/);
    expect(await bad({ watermarkText: 'x'.repeat(41) })).toMatch(/at most 40/);
  });

  it('keeps a raster logo and refuses SVG', async () => {
    const brand = await makeBrand(owner);
    const svg = await owner.as(`/api/brands/${brand.id}/logo`, { method: 'PUT', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    expect(svg.status).toBe(400);
    expect(((await svg.json()) as { error: { message: string } }).error.message).toMatch(/Export SVG logos as PNG/);

    const set = await owner.as(`/api/brands/${brand.id}/logo`, { method: 'PUT', body: PNG });
    expect(set.status).toBe(200);
    const logoUrl = ((await set.json()) as Brand).logoUrl!;
    const logo = await owner.as(logoUrl);
    expect(logo.status).toBe(200);
    expect(logo.headers.get('content-type')).toBe('image/png');
  });

  it('can be shared with the workspace by an admin only, and then only the admin changes it', async () => {
    const brand = await makeBrand(owner);
    expect((await owner.as(`/api/brands/${brand.id}`, send('PATCH', { shared: true }))).status).toBe(403);

    const admin = await signIn(server, 'admin@example.com');
    const adminBrand = await makeBrand(admin, { name: 'House style' });
    expect((await admin.as(`/api/brands/${adminBrand.id}`, send('PATCH', { shared: true }))).status).toBe(200);

    const listed = ((await (await owner.as('/api/brands')).json()) as { brands: Brand[] }).brands;
    expect(listed.map((b) => [b.name, b.mine, b.canEdit])).toEqual([
      ['Applied AI Studio', true, true],
      ['House style', false, false],
    ]);
    expect((await owner.as(`/api/brands/${adminBrand.id}`, send('PATCH', { name: 'Hijacked' }))).status).toBe(403);
  });

  it('go with the account that made them', async () => {
    const brand = await makeBrand(owner);
    expect((await owner.as('/api/auth/account?confirm=true', { method: 'DELETE' })).status).toBeLessThan(300);
    const row = server.database.raw.prepare('SELECT id FROM brands WHERE id = ?').get(brand.id);
    expect(row).toBeUndefined();
  });
});

describe('applying a brand to a doc', () => {
  it('sets the printed page, letterhead, footer, font and watermark, with the logo copied onto the doc', async () => {
    const brand = await makeBrand(owner);
    await owner.as(`/api/brands/${brand.id}/logo`, { method: 'PUT', body: PNG });
    const doc = await owner.publish({ type: 'doc', content: '# Offer\n\nDear Sam,' });

    const response = await owner.as(`/api/artifacts/${doc.id}/page/brand`, jsonBody({ brandId: brand.id }));
    expect(response.status).toBe(200);
    const { settings } = (await response.json()) as Page;
    expect(settings.layout).toBe('page');
    expect(settings.font).toBe('serif');
    expect(settings.header).toMatchObject({
      style: 'classic',
      name: 'Applied AI Studio',
      tagline: 'Production AI for operations',
      details: '12 Harbour Street, Bristol\nhello@studio.example\nstudio.example',
      color: '#0F766E',
    });
    expect(settings.header?.logo).toMatch(/^\/api\/assets\/ast_/);
    expect(settings.footer).toEqual({ text: 'Applied AI Studio Ltd · Registered in England', pageNumbers: true });
    expect(settings.watermark).toEqual({ text: 'Confidential' });

    // Served under the doc's own access, like any image in it.
    expect((await owner.as(settings.header!.logo!)).status).toBe(200);

    // Changing the brand afterwards leaves a doc already made as it was.
    await owner.as(`/api/brands/${brand.id}`, send('PATCH', { name: 'Renamed' }));
    expect((await pageOf(owner, doc.id)).settings.header?.name).toBe('Applied AI Studio');
  });

  it('needs edit access to the doc and a brand the person can see', async () => {
    const brand = await makeBrand(owner);
    const doc = await owner.publish({ type: 'doc', content: '# Plan' });
    const other = await signIn(server, 'other@example.com');
    const theirs = await other.publish({ type: 'doc', content: '# Theirs' });
    expect((await other.as(`/api/artifacts/${theirs.id}/page/brand`, jsonBody({ brandId: brand.id }))).status).toBe(404);
    expect((await other.as(`/api/artifacts/${doc.id}/page/brand`, jsonBody({ brandId: brand.id }))).status).toBe(404);
  });
});

describe('page design settings', () => {
  it('merges a header change, and takes parts away with null', async () => {
    const doc = await owner.publish({ type: 'doc', content: '# Memo' });
    const patch = (settings: unknown) => owner.as(`/api/artifacts/${doc.id}/page`, send('PATCH', { settings }));

    expect((await patch({ header: { name: 'Northwind', style: 'minimal' }, watermark: { text: 'Draft' } })).status).toBe(200);
    expect((await patch({ header: { tagline: 'Retail research' } })).status).toBe(200);
    let { settings } = await pageOf(owner, doc.id);
    expect(settings.header).toMatchObject({ name: 'Northwind', tagline: 'Retail research', style: 'minimal' });
    expect(settings.watermark).toEqual({ text: 'Draft' });

    await patch({ watermark: null, header: null });
    ({ settings } = await pageOf(owner, doc.id));
    expect(settings.watermark).toBeNull();
    expect(settings.header).toBeNull();
  });

  it('refuses a logo from another doc, and says what to send', async () => {
    const mine = await owner.publish({ type: 'doc', content: '# Mine' });
    const other = await owner.publish({ type: 'doc', content: '# Other' });
    const upload = await owner.as(`/api/artifacts/${other.id}/assets`, { method: 'POST', body: PNG });
    const asset = (await upload.json()) as { url: string };
    const response = await owner.as(`/api/artifacts/${mine.id}/page`, send('PATCH', { settings: { header: { logo: asset.url } } }));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { message: string } }).error.message).toMatch(/uploaded to this doc/);
  });
});

describe('page templates', () => {
  it('put the company in a letterhead header and footer, not the letter', async () => {
    const response = await owner.as(
      '/api/templates/letterhead-classic/use',
      jsonBody({ fields: { company: 'Northwind Labs', tagline: '', address: '12 Harbour Street', contact: 'hi@nw.example', subject: 'Pilot' } }),
    );
    expect(response.status).toBe(201);
    const doc = (await response.json()) as { id: string; content: string; title: string };
    expect(doc.title).toBe('Pilot');
    // The letter starts with the date: the company is in the header, not the body.
    expect(doc.content).not.toMatch(/^# /m);
    expect(doc.content).toMatch(/^\d/);
    const { settings } = await pageOf(owner, doc.id);
    expect(settings.layout).toBe('page');
    expect(settings.header).toMatchObject({ style: 'classic', name: 'Northwind Labs', tagline: '', details: '12 Harbour Street\nhi@nw.example' });
    expect(settings.footer?.text).toBe('Northwind Labs · 12 Harbour Street');
  });

  it('drop a footer part whose fields were left blank', async () => {
    const response = await owner.as('/api/templates/invoice/use', jsonBody({ fields: { company: 'Northwind Labs', company_address: 'Bristol' } }));
    const doc = (await response.json()) as { id: string };
    const { settings } = await pageOf(owner, doc.id);
    expect(settings.footer?.text).toBe('Northwind Labs · Bristol');
    expect(settings.header?.details).toBe('Bristol');
  });

  it('take a brand’s logo, colour and font when one is chosen', async () => {
    const brand = await makeBrand(owner);
    await owner.as(`/api/brands/${brand.id}/logo`, { method: 'PUT', body: PNG });
    const response = await owner.as('/api/templates/letterhead-modern/use', jsonBody({ fields: { company: 'Applied AI Studio' }, brandId: brand.id }));
    expect(response.status).toBe(201);
    const { settings } = await pageOf(owner, ((await response.json()) as { id: string }).id);
    expect(settings.font).toBe('serif');
    expect(settings.header).toMatchObject({ style: 'modern', name: 'Applied AI Studio', color: '#0F766E' });
    expect(settings.header?.logo).toMatch(/^\/api\/assets\//);
  });
});

describe('exports carry the page design', () => {
  it('draws the letterhead, footer and watermark in HTML, and a header and footer in Word', async () => {
    const brand = await makeBrand(owner);
    const doc = await owner.publish({ type: 'doc', content: '# Offer\n\nDear Sam,' });
    await owner.as(`/api/artifacts/${doc.id}/page/brand`, jsonBody({ brandId: brand.id }));

    const html = await (await owner.as(`/api/artifacts/${doc.id}/export?format=html`)).text();
    expect(html).toContain('class="lh lh-classic"');
    expect(html).toContain('Applied AI Studio');
    expect(html).toContain('class="lh-footer"');
    expect(html).toContain('class="lh-watermark"');
    expect(html).toContain('Palatino'); // The serif font.

    const docx = await owner.as(`/api/artifacts/${doc.id}/export?format=docx`);
    expect(docx.status).toBe(200);
    const bytes = Buffer.from(await docx.arrayBuffer()).toString('latin1');
    // A zip with a header part and a footer part.
    expect(bytes).toMatch(/word\/header\d\.xml/);
    expect(bytes).toMatch(/word\/footer\d\.xml/);
  });
});
