/**
 * Starts a real Open Artifact server for a browser test, on a throwaway database
 * and a free port. In-process rather than a spawned container so a failing test
 * points at a stack frame instead of a log file.
 */

import { serve } from '@hono/node-server';
import type { Server as HttpServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '@open-artifact/server/config';
import { openDatabase } from '@open-artifact/server/db';
import { createApp, realtimeOf } from '@open-artifact/server/http/app';
import { silentLogger } from '@open-artifact/server/logging';
import { createMemoryMailer, type MemoryMailer } from '@open-artifact/server/mail';

/** The shape Playwright's addCookies wants, without importing Playwright here. */
export interface BrowserCookie {
  name: string;
  value: string;
  url: string;
}

export interface PublishedArtifact {
  id: string;
  slug: string;
  url: string;
  title: string;
  version: number;
  ownerId: string;
}

export interface RunningServer {
  baseUrl: string;
  /** The session cookie of the person these tests act as, as "name=value". */
  sessionCookie: string;
  /** Just the secret half of it, for tests that check it cannot be stolen. */
  sessionValue: string;
  /** Publishes an artifact owned by that person. */
  publish: (body: {
    type: 'markdown' | 'html' | 'doc';
    content: string;
    title?: string;
  }) => Promise<PublishedArtifact>;
  /** Republishes one, the way an agent acting on a comment would. */
  update: (body: {
    id: string;
    content: string;
    baseVersion: number;
  }) => Promise<PublishedArtifact>;
  /** Makes a request as that person, the way their browser would. */
  as: (path: string, init?: RequestInit) => Promise<Response>;
  /** The six-digit code sent to an address, for driving the flow in a browser. */
  signInCodeFor: (email: string) => string;
  /** Signs somebody else in and returns their session cookie, for access checks. */
  signInAs: (email: string) => Promise<string>;
  /** Connects a command line the way `open-artifact login` does, and returns its token. */
  connectCommandLine: (label: string) => Promise<string>;
  /** Gives a Playwright browser context that person's session. */
  signInBrowser: (context: { addCookies: (cookies: BrowserCookie[]) => Promise<void> }) => Promise<void>;
  stop: () => Promise<void>;
}

export async function startServer(): Promise<RunningServer> {
  const directory = mkdtempSync(join(tmpdir(), 'open-artifact-e2e-'));

  // Port 0 asks the operating system for any free port, so parallel tests never
  // collide.
  const listener = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const placeholder = { fetch: () => new Response('starting', { status: 503 }) };
    const server = serve({ fetch: placeholder.fetch, port: 0, hostname: '127.0.0.1' }, () =>
      resolve(server),
    );
  });
  const port = (listener.address() as AddressInfo).port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));

  const baseUrl = `http://127.0.0.1:${port}`;
  const config = loadConfig({
    NODE_ENV: 'test',
    BASE_URL: baseUrl,
    SESSION_SECRET: 'e2e-session-secret-long-enough-to-pass',
    SIGNUP_MODE: 'open',
    DATABASE_PATH: join(directory, 'e2e.db'),
    LOG_LEVEL: 'error',
  });

  const database = openDatabase({ path: config.databasePath });
  const mailer = createMemoryMailer();
  const app = createApp({ config, database, logger: silentLogger(), mailer });

  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const started = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () =>
      resolve(started),
    );
  });
  realtimeOf(app).attach(server as HttpServer);

  // Sign somebody in through the real flow, reading the code out of the mailer.
  const sessionCookie = await signInThroughTheRealFlow(baseUrl, mailer);

  const as = (path: string, init: RequestInit = {}) =>
    fetch(`${baseUrl}${path}`, {
      ...init,
      headers: { Cookie: sessionCookie, ...(init.headers ?? {}) },
    });

  return {
    baseUrl,
    sessionCookie,
    sessionValue: sessionCookie.split('=').slice(1).join('='),
    as,
    signInCodeFor: (email) => signInCodeFrom(mailer, email),
    signInAs: async (email) => {
      await fetch(`${baseUrl}/api/auth/code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const verified = await fetch(`${baseUrl}/api/auth/verify-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code: signInCodeFrom(mailer, email) }),
      });
      const cookie = verified.headers
        .getSetCookie()
        .map((header) => header.split(';')[0] ?? '')
        .find((pair) => pair.startsWith('oa_session='));
      if (!cookie) throw new Error(`could not sign in as ${email}`);
      return cookie;
    },
    connectCommandLine: async (label) => {
      const started = (await (
        await fetch(`${baseUrl}/api/auth/device`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label }),
        })
      ).json()) as { deviceCode: string; userCode: string };

      await as('/api/auth/device/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userCode: started.userCode }),
      });

      const claimed = (await (
        await fetch(`${baseUrl}/api/auth/device/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceCode: started.deviceCode }),
        })
      ).json()) as { token: string };

      return claimed.token;
    },
    signInBrowser: async (context) => {
      const [name, ...rest] = sessionCookie.split('=');
      await context.addCookies([{ name: name ?? '', value: rest.join('='), url: baseUrl }]);
    },
    publish: async (body) => {
      const response = await as('/api/artifacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`publish failed: ${await response.text()}`);
      return (await response.json()) as PublishedArtifact;
    },
    update: async ({ id, content, baseVersion }) => {
      const response = await as(`/api/artifacts/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, baseVersion }),
      });
      if (!response.ok) throw new Error(`update failed: ${await response.text()}`);
      return (await response.json()) as PublishedArtifact;
    },
    stop: async () => {
      // A browser leaves its keep-alive sockets open, and server.close() waits
      // for every one of them before it calls back. That is a hang, not a
      // shutdown: the test that just finished holds the connection, so nothing
      // will ever close it. Drop them first, then close.
      (server as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      database.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

export const E2E_USER_EMAIL = 'e2e-owner@example.com';

/**
 * Signs the test's person in the way a real person would: ask for a code, read it
 * out of the email, type it back. Nothing about authentication is stubbed, so
 * these tests would notice if sign-in broke.
 */
async function signInThroughTheRealFlow(baseUrl: string, mailer: MemoryMailer): Promise<string> {
  const requested = await fetch(`${baseUrl}/api/auth/code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: E2E_USER_EMAIL }),
  });
  if (!requested.ok) throw new Error(`could not request a sign-in code: ${await requested.text()}`);

  const verified = await fetch(`${baseUrl}/api/auth/verify-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: E2E_USER_EMAIL, code: signInCodeFrom(mailer, E2E_USER_EMAIL) }),
  });
  const cookie = verified.headers.get('set-cookie');
  if (!cookie) throw new Error(`sign-in did not set a cookie: ${verified.status}`);
  return cookie.split(';')[0] ?? '';
}

/**
 * Reads the six digits out of the most recent email to an address. The template
 * writes them grouped, as "428 913"; what gets typed in has no space.
 */
function signInCodeFrom(mailer: MemoryMailer, email: string): string {
  const message = mailer.lastTo(email);
  const match = message && /\b(\d{3}) (\d{3})\b/.exec(message.text);
  if (!match) throw new Error(`no sign-in code was sent to ${email}`);
  return `${match[1]}${match[2]}`;
}
