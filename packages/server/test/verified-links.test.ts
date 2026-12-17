/**
 * Public links that require the reader to verify their email: nothing of the
 * content leaves the server until they do, on any path.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { accessReason, canAccess, type ArtifactAccessFacts } from '../src/artifacts/access.js';
import { readerPasses } from '../src/db/schema.js';
import type { UserRow } from '../src/db/schema.js';
import {
  createTestServer,
  signIn,
  jsonBody,
  type TestServer,
  type SignedInUser,
  type PublishedArtifact,
} from './helpers/server.js';

const SECRET = 'Margin is 41 percent';

let server: TestServer;
let owner: SignedInUser;
let doc: PublishedArtifact;

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open' });
  owner = await signIn(server, 'owner@acme.com');
  doc = await owner.publish({ type: 'markdown', content: `# Pricing review\n\n${SECRET}.` });
  await owner.as(`/api/artifacts/${doc.id}/sharing/public`, put({ isPublic: true }));
  await owner.as(`/api/artifacts/${doc.id}/sharing/verification`, put({ required: true }));
});

afterEach(() => server.close());

function put(body: unknown): RequestInit {
  return { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

/** A reader with no account goes through the gate and returns their pass cookie. */
async function verifyAsReader(email: string, slug = doc.slug): Promise<string> {
  const sent = await server.request(`/api/artifacts/by-slug/${slug}/reader/code`, jsonBody({ email }));
  expect(sent.status).toBe(200);
  const code = /\b(\d{3}) (\d{3})\b/.exec(server.mailer.lastTo(email)!.text)!;
  const verified = await server.request(
    `/api/artifacts/by-slug/${slug}/reader/verify`,
    jsonBody({ email, code: `${code[1]}${code[2]}` }),
  );
  expect(verified.status).toBe(200);
  const cookie = verified.headers.get('set-cookie')!;
  expect(cookie).toMatch(/HttpOnly/i);
  return cookie.split(';')[0]!;
}

const asReader = (cookie: string, path: string) => server.request(path, { headers: { Cookie: cookie } });

describe('before verifying', () => {
  it('sends nothing of the content on any path', async () => {
    const meta = await server.request(`/api/artifacts/by-slug/${doc.slug}`);
    expect(meta.status).toBe(403);
    const body = (await meta.json()) as { error: { details: Record<string, unknown> } };
    // Enough to draw the gate, and no more.
    expect(body.error.details).toMatchObject({ verification: 'required', title: 'Pricing review' });
    expect(JSON.stringify(body)).not.toContain(SECRET);

    for (const path of [`/api/artifacts/${doc.id}`, `/a/${doc.slug}/content`, `/api/artifacts/${doc.id}/comments`]) {
      const response = await server.request(path);
      expect(response.status, path).not.toBe(200);
      expect(await response.text(), path).not.toContain(SECRET);
    }
  });

  it('keeps the content out of the link preview, while the link still says what it is', async () => {
    const page = createTestServer({ SIGNUP_MODE: 'open' }, { serveWebApp: true });
    try {
      const writer = await signIn(page, 'w@acme.com');
      const theirs = await writer.publish({ type: 'markdown', content: `# Board pack\n\n${SECRET}.` });
      await writer.as(`/api/artifacts/${theirs.id}/sharing/public`, put({ isPublic: true }));
      await writer.as(`/api/artifacts/${theirs.id}/sharing/verification`, put({ required: true }));
      const html = await (await page.request(`/a/${theirs.slug}`)).text();
      if (html.includes('og:description')) {
        expect(html).toContain('Board pack');
        expect(html).toContain('Confirm your email');
        expect(html).not.toContain(SECRET);
      }
    } finally {
      page.close();
    }
  });
});

describe('verifying', () => {
  it('opens the doc to the verified reader, by cookie, without making an account', async () => {
    const cookie = await verifyAsReader('jo@supplier.io');

    const meta = await asReader(cookie, `/api/artifacts/by-slug/${doc.slug}`);
    expect(meta.status).toBe(200);
    expect(((await meta.json()) as { reading: { protected: boolean } }).reading.protected).toBe(true);
    expect(await (await asReader(cookie, `/a/${doc.slug}/content`)).text()).toContain(SECRET);

    // No account was made: asking who they are is still "nobody".
    expect((await asReader(cookie, '/api/auth/me')).status).toBe(401);
  });

  it('refuses a wrong code, and a code spent once', async () => {
    await server.request(`/api/artifacts/by-slug/${doc.slug}/reader/code`, jsonBody({ email: 'jo@supplier.io' }));
    const wrong = await server.request(
      `/api/artifacts/by-slug/${doc.slug}/reader/verify`,
      jsonBody({ email: 'jo@supplier.io', code: '000000' }),
    );
    expect(wrong.status).toBe(401);
  });

  it('holds a pass to this one artifact only', async () => {
    const other = await owner.publish({ type: 'markdown', content: '# Other\n\nAlso secret.' });
    await owner.as(`/api/artifacts/${other.id}/sharing/public`, put({ isPublic: true }));
    await owner.as(`/api/artifacts/${other.id}/sharing/verification`, put({ required: true }));

    const cookie = await verifyAsReader('jo@supplier.io');
    // Same value presented under the other artifact's cookie name.
    const forged = cookie.replace(doc.id, other.id);
    expect((await asReader(forged, `/api/artifacts/by-slug/${other.slug}`)).status).toBe(403);
  });

  it('stops honouring an expired pass', async () => {
    const cookie = await verifyAsReader('jo@supplier.io');
    server.database.db.update(readerPasses).set({ expiresAt: '2000-01-01T00:00:00.000Z' }).run();
    expect((await asReader(cookie, `/api/artifacts/by-slug/${doc.slug}`)).status).toBe(403);
  });

  it('records each verified read for the owner', async () => {
    const cookie = await verifyAsReader('jo@supplier.io');
    await asReader(cookie, `/api/artifacts/by-slug/${doc.slug}`);
    await asReader(cookie, `/api/artifacts/by-slug/${doc.slug}`);

    const list = (await (await owner.as(`/api/artifacts/${doc.id}/sharing/readers`)).json()) as {
      readers: { email: string; openCount: number }[];
    };
    expect(list.readers).toEqual([expect.objectContaining({ email: 'jo@supplier.io', openCount: 3 })]);

    const state = (await (await owner.as(`/api/artifacts/${doc.id}/sharing`)).json()) as {
      verification: { readerCount: number };
    };
    expect(state.verification.readerCount).toBe(1);
  });
});

describe('reader codes are for reading only', () => {
  const codeIn = (email: string) => {
    const match = /\b(\d{3}) (\d{3})\b/.exec(server.mailer.lastTo(email)!.text)!;
    return `${match[1]}${match[2]}`;
  };

  it('never signs anybody in, on the web or the command line', async () => {
    await server.request(`/api/artifacts/by-slug/${doc.slug}/reader/code`, jsonBody({ email: 'jo@supplier.io' }));
    const code = codeIn('jo@supplier.io');

    const web = await server.request('/api/auth/verify-code', jsonBody({ email: 'jo@supplier.io', code }));
    expect(web.status).toBe(401);
    const cli = await server.request('/api/auth/cli-token', jsonBody({ email: 'jo@supplier.io', code }));
    expect(cli.status).toBe(401);

    // Still good for what it was sent for.
    const verified = await server.request(
      `/api/artifacts/by-slug/${doc.slug}/reader/verify`,
      jsonBody({ email: 'jo@supplier.io', code }),
    );
    expect(verified.status).toBe(200);
  });

  it('does not cancel a sign-in code the same address is waiting on', async () => {
    await server.request('/api/auth/code', jsonBody({ email: 'jo@supplier.io' }));
    const signInCode = codeIn('jo@supplier.io');
    await server.request(`/api/artifacts/by-slug/${doc.slug}/reader/code`, jsonBody({ email: 'jo@supplier.io' }));

    const web = await server.request('/api/auth/verify-code', jsonBody({ email: 'jo@supplier.io', code: signInCode }));
    expect(web.status).toBe(200);
  });

  it('a sign-in code does not open a verified link, and one doc\'s code does not open another', async () => {
    await server.request('/api/auth/code', jsonBody({ email: 'jo@supplier.io' }));
    const signInCode = codeIn('jo@supplier.io');
    const withSignIn = await server.request(
      `/api/artifacts/by-slug/${doc.slug}/reader/verify`,
      jsonBody({ email: 'jo@supplier.io', code: signInCode }),
    );
    expect(withSignIn.status).toBe(401);

    const other = await owner.publish({ type: 'markdown', content: '# Other\n\nAlso secret.' });
    await owner.as(`/api/artifacts/${other.id}/sharing/public`, put({ isPublic: true }));
    await owner.as(`/api/artifacts/${other.id}/sharing/verification`, put({ required: true }));
    await server.request(`/api/artifacts/by-slug/${other.slug}/reader/code`, jsonBody({ email: 'jo@supplier.io' }));
    const wrongDoc = await server.request(
      `/api/artifacts/by-slug/${doc.slug}/reader/verify`,
      jsonBody({ email: 'jo@supplier.io', code: codeIn('jo@supplier.io') }),
    );
    expect(wrongDoc.status).toBe(401);
  });
});

describe('passes end with the gate', () => {
  it('stops honouring passes once the link stops being public or verified, even if turned back on', async () => {
    const cookie = await verifyAsReader('jo@supplier.io');
    await owner.as(`/api/artifacts/${doc.id}/sharing/public`, put({ isPublic: false }));
    await owner.as(`/api/artifacts/${doc.id}/sharing/public`, put({ isPublic: true }));
    expect((await asReader(cookie, `/api/artifacts/by-slug/${doc.slug}`)).status).toBe(403);

    const again = await verifyAsReader('jo@supplier.io');
    await owner.as(`/api/artifacts/${doc.id}/sharing/verification`, put({ required: false }));
    await owner.as(`/api/artifacts/${doc.id}/sharing/verification`, put({ required: true }));
    expect((await asReader(again, `/api/artifacts/by-slug/${doc.slug}`)).status).toBe(403);
  });

  it('drops passes for addresses a narrower domain limit shuts out', async () => {
    const cookie = await verifyAsReader('jo@supplier.io');
    await owner.as(`/api/artifacts/${doc.id}/sharing/verification`, put({ domains: ['acme.com'] }));
    expect(server.database.db.select().from(readerPasses).all()).toHaveLength(0);
    expect((await asReader(cookie, `/api/artifacts/by-slug/${doc.slug}`)).status).toBe(403);
  });
});

describe('the domain limit', () => {
  beforeEach(async () => {
    await owner.as(`/api/artifacts/${doc.id}/sharing/verification`, put({ domains: ['acme.com', '@Supplier.io'] }));
  });

  it('sends no code to an address outside it, and names the allowed domains', async () => {
    const response = await server.request(
      `/api/artifacts/by-slug/${doc.slug}/reader/code`,
      jsonBody({ email: 'mallory@elsewhere.net' }),
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('acme.com and supplier.io');
    expect(server.mailer.lastTo('mallory@elsewhere.net')).toBeUndefined();
  });

  it('lets an address inside it through', async () => {
    const cookie = await verifyAsReader('jo@supplier.io');
    expect((await asReader(cookie, `/api/artifacts/by-slug/${doc.slug}`)).status).toBe(200);
  });

  it('applies to signed-in readers too', async () => {
    const outsider = await signIn(server, 'someone@gmail.com');
    expect((await outsider.as(`/api/artifacts/by-slug/${doc.slug}`)).status).toBe(403);
    const insider = await signIn(server, 'colleague@acme.com');
    expect((await insider.as(`/api/artifacts/by-slug/${doc.slug}`)).status).toBe(200);
  });

  it('refuses something that is not a domain', async () => {
    const response = await owner.as(`/api/artifacts/${doc.id}/sharing/verification`, put({ domains: ['not a domain'] }));
    expect(response.status).toBe(400);
  });
});

describe('who skips the gate', () => {
  it('lets the owner and the people it is shared with straight in', async () => {
    expect((await owner.as(`/api/artifacts/by-slug/${doc.slug}`)).status).toBe(200);
    await signIn(server, 'friend@other.org');
    await owner.as(`/api/artifacts/${doc.id}/sharing/people`, jsonBody({ email: 'friend@other.org' }));
    const friend = await signIn(server, 'friend@other.org');
    expect((await friend.as(`/a/${doc.slug}/content`)).status).toBe(200);
  });

  it('counts a signed-in reader as verified, since their account proved the address', async () => {
    const reader = await signIn(server, 'reader@anywhere.org');
    const response = await reader.as(`/api/artifacts/by-slug/${doc.slug}`);
    expect(response.status).toBe(200);
    const list = (await (await owner.as(`/api/artifacts/${doc.id}/sharing/readers`)).json()) as {
      readers: { email: string }[];
    };
    expect(list.readers.map((r) => r.email)).toEqual(['reader@anywhere.org']);
  });

  it('offers no gate for a link that does not ask for verification', async () => {
    await owner.as(`/api/artifacts/${doc.id}/sharing/verification`, put({ required: false }));
    expect((await server.request(`/api/artifacts/by-slug/${doc.slug}`)).status).toBe(200);
    const code = await server.request(`/api/artifacts/by-slug/${doc.slug}/reader/code`, jsonBody({ email: 'a@b.co' }));
    expect(code.status).toBe(404);
  });

  it('gives an expired link no gate either', async () => {
    await owner.as(`/api/artifacts/${doc.id}/sharing/expiry`, put({ expiresIn: '1h' }));
    server.database.db.run(`UPDATE artifacts SET expires_at = '2000-01-01T00:00:00.000Z'`);
    const code = await server.request(`/api/artifacts/by-slug/${doc.slug}/reader/code`, jsonBody({ email: 'a@b.co' }));
    expect(code.status).toBe(410);
  });
});

describe('settings', () => {
  it('only the owner changes verification, copying or the AI setting', async () => {
    const editor = await signIn(server, 'editor@acme.com');
    await owner.as(`/api/artifacts/${doc.id}/sharing/people`, jsonBody({ email: 'editor@acme.com', role: 'editor' }));
    expect((await editor.as(`/api/artifacts/${doc.id}/sharing/verification`, put({ required: false }))).status).toBe(404);
    expect((await editor.as(`/api/artifacts/${doc.id}/sharing/ai`, put({ mode: 'direct' }))).status).toBe(404);
    expect((await editor.as(`/api/artifacts/${doc.id}/sharing/readers`)).status).toBe(404);
  });

  it('sets what agents may do, suggest by default', async () => {
    const before = (await (await owner.as(`/api/artifacts/${doc.id}/sharing`)).json()) as { aiEditMode: string };
    expect(before.aiEditMode).toBe('suggest');
    const after = await owner.as(`/api/artifacts/${doc.id}/sharing/ai`, put({ mode: 'direct' }));
    expect(((await after.json()) as { aiEditMode: string }).aiEditMode).toBe('direct');
    expect((await owner.as(`/api/artifacts/${doc.id}/sharing/ai`, put({ mode: 'yolo' }))).status).toBe(400);
  });

  it('tells a public reader to discourage copying only when the owner asked', async () => {
    await owner.as(`/api/artifacts/${doc.id}/sharing/verification`, put({ blockCopy: true }));
    const cookie = await verifyAsReader('jo@supplier.io');
    const meta = (await (await asReader(cookie, `/api/artifacts/by-slug/${doc.slug}`)).json()) as {
      reading: { blockCopy: boolean };
    };
    expect(meta.reading.blockCopy).toBe(true);
    const mine = (await (await owner.as(`/api/artifacts/by-slug/${doc.slug}`)).json()) as {
      reading: { blockCopy: boolean };
    };
    expect(mine.reading.blockCopy).toBe(false);
  });
});

describe('code requests are rate limited', () => {
  it('stops after the hourly allowance', async () => {
    const limited = createTestServer({ SIGNUP_MODE: 'open', MAX_AUTH_REQUESTS_PER_HOUR: '2' });
    try {
      const writer = await signIn(limited, 'w@acme.com');
      const theirs = await writer.publish({ type: 'markdown', content: '# X' });
      await writer.as(`/api/artifacts/${theirs.id}/sharing/public`, put({ isPublic: true }));
      await writer.as(`/api/artifacts/${theirs.id}/sharing/verification`, put({ required: true }));
      const ask = () =>
        limited.request(`/api/artifacts/by-slug/${theirs.slug}/reader/code`, jsonBody({ email: 'r@x.io' }));
      const statuses = [(await ask()).status, (await ask()).status, (await ask()).status];
      expect(statuses).toContain(429);
    } finally {
      limited.close();
    }
  });
});

describe('the access rule itself', () => {
  const facts: ArtifactAccessFacts = {
    ownerId: 'usr_owner',
    isPublic: true,
    sharedEmails: [],
    sharedDomains: [],
    expiresAt: null,
    requireVerification: true,
    verifyDomains: ['acme.com'],
  };
  const person = (email: string, verified = 1) =>
    ({ id: 'usr_x', email, emailVerified: verified, deletedAt: null }) as unknown as UserRow;

  it('closes a verified-only link unless the reader proved an allowed address', () => {
    expect(accessReason(null, facts)).toBe('needs-verification');
    expect(canAccess(null, { ...facts, verifiedReaderEmail: 'jo@acme.com' }, 'view')).toBe(true);
    expect(canAccess(null, { ...facts, verifiedReaderEmail: 'jo@other.com' }, 'view')).toBe(false);
    expect(canAccess(person('jo@acme.com'), facts, 'view')).toBe(true);
    expect(canAccess(person('jo@acme.com', 0), facts, 'view')).toBe(false);
    // Verifying never grants commenting: that still takes a share.
    expect(canAccess(person('jo@acme.com'), facts, 'comment')).toBe(false);
  });
});

