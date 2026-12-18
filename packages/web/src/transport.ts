/**
 * Every request the app makes to its own server goes through here.
 *
 * - The address gains the base path (base-path.ts).
 * - Normally the session is the HttpOnly cookie, and nothing else is sent.
 * - In an embed on another origin (embed/bridge.ts) there is no usable
 *   cookie: the frame holds a session token in memory, set here, and sends it
 *   as a bearer. It is never written to storage or into an address. When the
 *   server refuses it, whoever is listening hears the session ended.
 */

import { withBase } from './base-path';

let bearer: string | null = null;
const expiryListeners = new Set<() => void>();

/** The frame's in-memory session token, or null to go back to the cookie. */
export function setSessionToken(token: string | null): void {
  bearer = token;
}

export function sessionToken(): string | null {
  return bearer;
}

/** Told when the server refuses the in-memory token: the session ended. */
export function onSessionRejected(listener: () => void): () => void {
  expiryListeners.add(listener);
  return () => expiryListeners.delete(listener);
}

/** Says the in-memory session ended (a request or the live socket was refused). */
export function sessionRejected(): void {
  for (const listener of [...expiryListeners]) listener();
}

/** fetch for this app's own server: base path, and the frame's bearer when there is one. */
export async function appFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const sent = bearer;
  let headers = init.headers;
  if (sent) {
    const merged = new Headers(init.headers);
    if (!merged.has('authorization')) merged.set('Authorization', `Bearer ${sent}`);
    headers = merged;
  }
  const response = await fetch(withBase(path), {
    credentials: 'same-origin',
    ...init,
    ...(headers ? { headers } : {}),
  });
  if (response.status === 401 && sent && sent === bearer) sessionRejected();
  return response;
}
