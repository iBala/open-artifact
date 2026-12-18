/**
 * The embed's postMessage bridge (DASHBOARDS_PRD.md §4, §7): origin checks
 * both ways and never "*", the launch exchange with the session token kept in
 * memory only, the session-expired flow, and resize reports. Also the base
 * path helpers every address goes through.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EmbedBridge, hostOriginsFromPage, readCommand, watchHeight, type BridgeTarget, type BridgeWindow } from '../src/embed/bridge';
import { readEmbedParams } from '../src/embed/params';
import { appFetch, sessionToken, setSessionToken } from '../src/transport';
import { stripBase, withBase } from '../src/base-path';

const OWN = 'https://oa.example.com';
const HOST = 'https://erp.acme.test';
const OTHER_HOST = 'http://localhost:5500';

/** A stand-in window: records listeners so a test can deliver messages. */
function fakeSelf(): BridgeWindow & { deliver: (event: Partial<MessageEvent>) => void } {
  const listeners = new Set<(event: MessageEvent) => void>();
  return {
    location: { origin: OWN },
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
    deliver: (event) => {
      for (const listener of listeners) listener(event as MessageEvent);
    },
  };
}

function fakeParent(): BridgeTarget & { sent: { message: unknown; origin: string }[] } {
  const sent: { message: unknown; origin: string }[] = [];
  return { sent, postMessage: (message, origin) => sent.push({ message, origin }) };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let self: ReturnType<typeof fakeSelf>;
let parent: ReturnType<typeof fakeParent>;
let fetchCalls: { url: string; init: RequestInit }[];
let respond: (url: string, init: RequestInit) => Response;
const storageWrites: string[] = [];

beforeEach(() => {
  self = fakeSelf();
  parent = fakeParent();
  fetchCalls = [];
  respond = () => json({ sessionToken: 'oas_secret', expiresIn: 28800, expiresAt: '2026-12-18T20:00:00Z', tokenType: 'Bearer' });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    fetchCalls.push({ url, init });
    return respond(url, init);
  });
  // Storage that remembers being written to, so a test can prove nothing was.
  const storage = { setItem: (key: string) => storageWrites.push(key), getItem: () => null, removeItem: () => undefined };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', storage);
  storageWrites.length = 0;
  setSessionToken(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setSessionToken(null);
});

function bridgeFor(hostOrigins: string[] | null, extra: Partial<ConstructorParameters<typeof EmbedBridge>[0]> = {}) {
  const bridge = new EmbedBridge({ self, parent, hostOrigins, ...extra });
  bridge.start();
  return bridge;
}

const fromParent = (data: unknown, origin = HOST) => self.deliver({ data, origin, source: parent as unknown as MessageEventSource });
const types = () => parent.sent.map((entry) => (entry.message as { type: string }).type);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('which origins the frame talks to', () => {
  it('reads the host’s origins from the page only when a host is named', () => {
    const page = { querySelector: () => ({ getAttribute: () => `${HOST} ${OTHER_HOST} javascript:alert(1) * https://x.test/path` }) } as unknown as Document;
    expect(hostOriginsFromPage(page, '?host=acme')).toEqual([HOST, OTHER_HOST]);
    expect(hostOriginsFromPage(page, '?theme=dark')).toBeNull();
    const empty = { querySelector: () => null } as unknown as Document;
    expect(hostOriginsFromPage(empty, '?host=nobody')).toEqual([]);
  });

  it('is its own origin only, without a host', () => {
    expect(bridgeFor(null).origins).toEqual([OWN]);
  });

  it('posts to each allowed origin by name, never "*"', () => {
    const bridge = bridgeFor([HOST, OTHER_HOST]);
    bridge.post({ type: 'oa:resize', height: 300 });
    expect(parent.sent.map((entry) => entry.origin)).toEqual([HOST, OTHER_HOST]);
    expect(parent.sent.every((entry) => entry.origin !== '*')).toBe(true);
  });

  it('posts nothing at all to a host with no registered origins', () => {
    bridgeFor([]).post({ type: 'oa:resize', height: 300 });
    expect(parent.sent).toEqual([]);
  });
});

describe('what the frame listens to', () => {
  it('passes on commands from its parent at an allowed origin', () => {
    const bridge = bridgeFor([HOST]);
    const heard: unknown[] = [];
    bridge.onCommand((command) => heard.push(command));
    fromParent({ type: 'oa:set-filters', filters: { 'f:region': 'North' } });
    fromParent({ type: 'oa:set-theme', theme: 'dark' });
    fromParent({ type: 'oa:refresh' });
    expect(heard).toEqual([
      { type: 'oa:set-filters', filters: { 'f:region': 'North' } },
      { type: 'oa:set-theme', theme: 'dark' },
      { type: 'oa:refresh' },
    ]);
  });

  it('ignores another origin, another window, and anything malformed', () => {
    const bridge = bridgeFor([HOST]);
    const heard: unknown[] = [];
    bridge.onCommand((command) => heard.push(command));
    fromParent({ type: 'oa:refresh' }, 'https://evil.test');
    self.deliver({ data: { type: 'oa:refresh' }, origin: HOST, source: {} as MessageEventSource });
    fromParent({ type: 'oa:set-theme', theme: 'purple' });
    fromParent({ type: 'oa:set-filters', filters: ['x'] });
    fromParent('oa:refresh');
    fromParent(null);
    fromParent({ type: 'oa:delete-everything' });
    expect(heard).toEqual([]);
  });

  it('takes no launch from an origin it was not told about', async () => {
    bridgeFor([HOST]);
    fromParent({ type: 'oa:launch', launch_token: 'lt' }, 'https://evil.test');
    await settle();
    expect(fetchCalls).toEqual([]);
  });

  it('reads only the commands it knows', () => {
    expect(readCommand({ type: 'oa:launch', launch_token: '' })).toBeNull();
    expect(readCommand({ type: 'oa:launch', launch_token: 'x'.repeat(9000) })).toBeNull();
    expect(readCommand({ type: 'oa:launch', launch_token: 'jwt' })).toEqual({ type: 'oa:launch', launch_token: 'jwt' });
  });
});

describe('the cross-origin handshake', () => {
  it('exchanges the launch token itself and keeps the session token in memory only', async () => {
    const bridge = bridgeFor([HOST]);
    fromParent({ type: 'oa:launch', launch_token: 'launch-jwt' });
    await settle();

    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]!.url).toBe('/auth/host/launch');
    expect(fetchCalls[0]!.init.method).toBe('POST');
    expect(fetchCalls[0]!.init.credentials).toBe('omit');
    expect(JSON.parse(String(fetchCalls[0]!.init.body))).toEqual({ launch_token: 'launch-jwt', delivery: 'token' });

    expect(sessionToken()).toBe('oas_secret');
    expect(bridge.session).toBe('signed-in');
    expect(storageWrites).toEqual([]);
    // The token never travels to the host, nor into any address.
    expect(JSON.stringify(parent.sent)).not.toContain('oas_secret');
    expect(types()).toEqual(['oa:signed-in']);
  });

  it('sends the session token as a bearer on every request', async () => {
    bridgeFor([HOST]);
    fromParent({ type: 'oa:launch', launch_token: 'launch-jwt' });
    await settle();
    respond = () => json({ id: 'u1' });
    await appFetch('/api/auth/me');
    const headers = new Headers(fetchCalls[1]!.init.headers);
    expect(headers.get('authorization')).toBe('Bearer oas_secret');
    expect(fetchCalls[1]!.url).toBe('/api/auth/me');
  });

  it('on a refused session: forgets the token, says oa:session-expired, and signs in again on the next launch', async () => {
    const bridge = bridgeFor([HOST]);
    fromParent({ type: 'oa:launch', launch_token: 'one' });
    await settle();
    respond = () => json({ error: { code: 'unauthenticated' } }, 401);
    await appFetch('/api/v1/dashboards/d1/export?format=json');
    expect(sessionToken()).toBeNull();
    expect(bridge.session).toBe('expired');
    expect(types()).toEqual(['oa:signed-in', 'oa:session-expired']);

    // Further refusals while expired don't repeat it.
    await appFetch('/api/auth/me');
    expect(types().filter((type) => type === 'oa:session-expired')).toHaveLength(1);

    respond = () => json({ sessionToken: 'oas_second', expiresIn: 28800 });
    fromParent({ type: 'oa:launch', launch_token: 'two' });
    await settle();
    expect(sessionToken()).toBe('oas_second');
    expect(bridge.session).toBe('signed-in');
  });

  it('says oa:session-expired a little before the session runs out', async () => {
    const timers: { callback: () => void; ms: number }[] = [];
    bridgeFor([HOST], { setTimeout: (callback, ms) => timers.push({ callback, ms }), clearTimeout: () => undefined });
    fromParent({ type: 'oa:launch', launch_token: 'one' });
    await settle();
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBe((28800 - 30) * 1000);
    timers[0]!.callback();
    expect(sessionToken()).toBeNull();
    expect(types()).toContain('oa:session-expired');
  });

  it('reports a refused launch as oa:error, without asking for another', async () => {
    respond = () => json({ error: { code: 'unauthenticated', message: 'This token has already been used.', details: { reason: 'replayed' } } }, 401);
    const bridge = bridgeFor([HOST]);
    fromParent({ type: 'oa:launch', launch_token: 'used' });
    await settle();
    expect(sessionToken()).toBeNull();
    expect(bridge.session).toBe('expired');
    expect(parent.sent.map((entry) => entry.message)).toEqual([
      { type: 'oa:error', code: 'replayed', message: 'This token has already been used.' },
    ]);
  });
});

describe('resize reports', () => {
  it('reports the height once per change, debounced', async () => {
    vi.useFakeTimers();
    let height = 120;
    let notify: () => void = () => undefined;
    class FakeObserver {
      constructor(callback: () => void) {
        notify = callback;
      }
      observe() {}
      disconnect() {}
    }
    const element = { getBoundingClientRect: () => ({ height }) } as unknown as Element;
    const reports: number[] = [];
    const stop = watchHeight(element, (h) => reports.push(h), 100, FakeObserver as unknown as typeof ResizeObserver);
    vi.advanceTimersByTime(100);
    expect(reports).toEqual([120]);
    height = 340.2;
    notify();
    notify();
    notify();
    vi.advanceTimersByTime(50);
    expect(reports).toEqual([120]);
    vi.advanceTimersByTime(60);
    expect(reports).toEqual([120, 341]);
    notify();
    vi.advanceTimersByTime(200);
    expect(reports).toEqual([120, 341]);
    stop();
    vi.useRealTimers();
  });
});

describe('the embed address', () => {
  it('reads theme, filters and chrome', () => {
    expect(readEmbedParams('?theme=dark&chrome=none&filters=%7B%22f%3Aregion%22%3A%22North%22%7D')).toEqual({
      theme: 'dark',
      chrome: false,
      filters: { 'f:region': 'North' },
    });
    expect(readEmbedParams('?theme=pink&filters=not-json')).toEqual({ theme: null, chrome: true, filters: {} });
    expect(readEmbedParams('?filters=%5B1%5D').filters).toEqual({});
  });
});

describe('the base path helpers', () => {
  it('leave everything alone at the root', () => {
    expect(withBase('/api/x', '')).toBe('/api/x');
    expect(stripBase('/a/slug', '')).toBe('/a/slug');
  });

  it('put app paths under the base path and take it off again', () => {
    expect(withBase('/api/x', '/artifacts')).toBe('/artifacts/api/x');
    expect(withBase('/', '/artifacts')).toBe('/artifacts/');
    expect(withBase('https://elsewhere.test/x', '/artifacts')).toBe('https://elsewhere.test/x');
    expect(withBase('//elsewhere.test/x', '/artifacts')).toBe('//elsewhere.test/x');
    expect(stripBase('/artifacts', '/artifacts')).toBe('/');
    expect(stripBase('/artifacts/a/slug', '/artifacts')).toBe('/a/slug');
    expect(stripBase('/artifactsx/a', '/artifacts')).toBe('/artifactsx/a');
  });
});
