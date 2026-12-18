/**
 * The embed's side of postMessage (DASHBOARDS_PRD.md §4 and §7).
 *
 * Origins: the frame talks only to the origins the server put in the page
 * (`<meta name="oa-embed-origins">`, the registered origins of the host named
 * by `?host=`), or, with no host named, only to its own origin.
 *
 * - Every message it sends targets each allowed origin by name. Never "*": a
 *   message to an origin the parent isn't at is simply dropped by the browser.
 * - Every message it hears must come from its parent window and from an
 *   allowed origin, and be one of the commands below; anything else is ignored.
 *
 * The cross-origin handshake:
 *   1. The frame posts `oa:ready` to each allowed origin.
 *   2. The host checks `event.origin` and posts `{type: 'oa:launch', launch_token}`:
 *      the single-use, 60-second launch token it signed, never a session token.
 *   3. The frame exchanges it itself at POST {base}/auth/host/launch with
 *      delivery "token", and keeps the session token in memory only
 *      (transport.ts): no storage, no address. REST sends it as a bearer and
 *      the live socket as its token.
 *   When the session ends (the server refuses it, or it runs out) the frame
 *   posts `oa:session-expired` and waits for another `oa:launch`.
 */

import { withBase } from '../base-path';
import { onSessionRejected, setSessionToken, sessionToken } from '../transport';

/** Events the frame sends to the host. */
export type EmbedEvent =
  | { type: 'oa:ready'; artifactId: string; signedIn: boolean; protocol: 1 }
  | { type: 'oa:resize'; height: number }
  | { type: 'oa:filters-changed'; filters: Record<string, unknown> }
  | { type: 'oa:widget-click'; widgetId: string; datumKey?: string }
  | { type: 'oa:comment-created'; threadId: string; commentId: string; isReply: boolean }
  | { type: 'oa:session-expired' }
  | { type: 'oa:signed-in'; expiresAt: string }
  | { type: 'oa:error'; code: string; message: string };

/** Commands the frame accepts from the host. */
export type EmbedCommand =
  | { type: 'oa:set-filters'; filters: Record<string, unknown> }
  | { type: 'oa:set-theme'; theme: 'light' | 'dark' }
  | { type: 'oa:refresh' }
  | { type: 'oa:launch'; launch_token: string };

/** The bits of `window` the bridge uses, so tests can stand in for them. */
export interface BridgeWindow {
  location: { origin: string };
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
}

export interface BridgeTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface EmbedBridgeOptions {
  self: BridgeWindow;
  /** The window that framed this one: window.parent. */
  parent: BridgeTarget;
  /** Origins named by the server for `?host=`, or null when no host was named. */
  hostOrigins: string[] | null;
  /** Stands in for fetch in tests. */
  fetch?: typeof fetch;
  /** Stands in for timers in tests. */
  setTimeout?: (callback: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

/** The host origins the server put in the page, or null when no host was named. */
export function hostOriginsFromPage(doc: Pick<Document, 'querySelector'>, search: string): string[] | null {
  if (!new URLSearchParams(search).has('host')) return null;
  const content = doc.querySelector('meta[name="oa-embed-origins"]')?.getAttribute('content') ?? '';
  return content.split(/\s+/).filter(isOrigin);
}

function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
  } catch {
    return false;
  }
}

/** A command, if the data is exactly one; otherwise null. */
export function readCommand(data: unknown): EmbedCommand | null {
  if (!data || typeof data !== 'object') return null;
  const message = data as Record<string, unknown>;
  switch (message.type) {
    case 'oa:set-filters':
      return message.filters && typeof message.filters === 'object' && !Array.isArray(message.filters)
        ? { type: 'oa:set-filters', filters: message.filters as Record<string, unknown> }
        : null;
    case 'oa:set-theme':
      return message.theme === 'light' || message.theme === 'dark' ? { type: 'oa:set-theme', theme: message.theme } : null;
    case 'oa:refresh':
      return { type: 'oa:refresh' };
    case 'oa:launch':
      return typeof message.launch_token === 'string' && message.launch_token.length > 0 && message.launch_token.length < 8192
        ? { type: 'oa:launch', launch_token: message.launch_token }
        : null;
    default:
      return null;
  }
}

export type SessionState = 'none' | 'launching' | 'signed-in' | 'expired';

export class EmbedBridge {
  /** Who the frame talks to. */
  readonly origins: string[];
  private readonly options: EmbedBridgeOptions;
  private readonly listeners = new Set<(command: Exclude<EmbedCommand, { type: 'oa:launch' }>) => void>();
  private readonly sessionListeners = new Set<(state: SessionState) => void>();
  private state: SessionState = 'none';
  private expiryTimer: unknown = null;
  private stopRejections: (() => void) | null = null;
  private readonly onMessage = (event: MessageEvent) => this.hear(event);

  constructor(options: EmbedBridgeOptions) {
    this.options = options;
    this.origins = options.hostOrigins ?? [options.self.location.origin];
  }

  /** Starts listening. Call before posting oa:ready, so a fast reply is heard. */
  start(): void {
    this.options.self.addEventListener('message', this.onMessage);
    this.stopRejections = onSessionRejected(() => this.expire());
  }

  stop(): void {
    this.options.self.removeEventListener('message', this.onMessage);
    this.stopRejections?.();
    this.clearExpiry();
  }

  /** Sends an event to each allowed origin, by name. */
  post(event: EmbedEvent): void {
    for (const origin of this.origins) {
      try {
        this.options.parent.postMessage(event, origin);
      } catch {
        // A parent that went away mid-post; nothing to tell.
      }
    }
  }

  /** Commands other than oa:launch, which the bridge handles itself. */
  onCommand(listener: (command: Exclude<EmbedCommand, { type: 'oa:launch' }>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onSession(listener: (state: SessionState) => void): () => void {
    this.sessionListeners.add(listener);
    return () => this.sessionListeners.delete(listener);
  }

  get session(): SessionState {
    return this.state;
  }

  private hear(event: MessageEvent): void {
    // From the window that framed us, at an origin we were told about. Nothing else.
    if (event.source !== (this.options.parent as unknown)) return;
    if (!this.origins.includes(event.origin)) return;
    const command = readCommand(event.data);
    if (!command) return;
    if (command.type === 'oa:launch') {
      void this.launch(command.launch_token);
      return;
    }
    for (const listener of [...this.listeners]) listener(command);
  }

  /** Exchanges a launch token for a session token held in memory. */
  async launch(launchToken: string): Promise<void> {
    this.setState('launching');
    const fetcher = this.options.fetch ?? fetch;
    type Launched = { sessionToken?: string; expiresIn?: number; expiresAt?: string };
    let answer = null as Launched | null;
    try {
      const response = await fetcher(withBase('/auth/host/launch'), {
        method: 'POST',
        // Never the cookie: this frame's session is the token it is given back.
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ launch_token: launchToken, delivery: 'token' }),
      });
      if (response.ok) answer = (await response.json()) as Launched;
      else {
        let message = `The sign-in was refused (${response.status}).`;
        let code = 'launch_failed';
        try {
          const body = (await response.json()) as { error?: { code?: string; message?: string; details?: { reason?: string } } };
          message = body.error?.message ?? message;
          // The precise reason (replayed, expired, wrong_audience…) when the server gives one.
          code = body.error?.details?.reason ?? body.error?.code ?? code;
        } catch {
          // No JSON: the status says enough.
        }
        this.post({ type: 'oa:error', code, message });
      }
    } catch {
      this.post({ type: 'oa:error', code: 'launch_failed', message: 'The sign-in could not reach the server.' });
    }
    if (!answer?.sessionToken) {
      // Still not signed in. The host heard why (oa:error) and may send a
      // fresh token; it is not asked to, so a token it keeps getting wrong
      // cannot loop.
      setSessionToken(null);
      this.setState(this.state === 'launching' ? 'expired' : this.state);
      return;
    }
    setSessionToken(answer.sessionToken);
    this.scheduleExpiry(answer.expiresIn);
    this.setState('signed-in');
    this.post({ type: 'oa:signed-in', expiresAt: answer.expiresAt ?? '' });
  }

  /** The session ended: forget the token, tell the host, wait for another launch. */
  expire(): void {
    if (this.state === 'expired' && sessionToken() === null) return;
    setSessionToken(null);
    this.clearExpiry();
    this.setState('expired');
    this.post({ type: 'oa:session-expired' });
  }

  private scheduleExpiry(seconds: number | undefined): void {
    this.clearExpiry();
    if (!seconds || seconds <= 0) return;
    const set = this.options.setTimeout ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
    // A little early, so the host has a fresh launch in before anything fails.
    this.expiryTimer = set(() => this.expire(), Math.max(1000, (seconds - 30) * 1000));
  }

  private clearExpiry(): void {
    if (this.expiryTimer === null) return;
    const clear = this.options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    clear(this.expiryTimer);
    this.expiryTimer = null;
  }

  private setState(next: SessionState): void {
    this.state = next;
    for (const listener of [...this.sessionListeners]) listener(next);
  }
}

/**
 * Tells the host the frame's height whenever it changes, at most every
 * `delayMs`. Returns a stop function.
 */
export function watchHeight(
  element: Element,
  report: (height: number) => void,
  delayMs = 100,
  Observer: typeof ResizeObserver | undefined = typeof ResizeObserver === 'undefined' ? undefined : ResizeObserver,
): () => void {
  let last = -1;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const measure = () => {
    timer = null;
    const height = Math.ceil(element.getBoundingClientRect().height);
    if (height === last) return;
    last = height;
    report(height);
  };
  const schedule = () => {
    if (timer !== null) return;
    timer = setTimeout(measure, delayMs);
  };
  if (!Observer) {
    measure();
    return () => undefined;
  }
  const observer = new Observer(schedule);
  observer.observe(element);
  schedule();
  return () => {
    observer.disconnect();
    if (timer !== null) clearTimeout(timer);
  };
}
