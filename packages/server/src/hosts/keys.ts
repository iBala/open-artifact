/**
 * The keys a host signs with, as Open Artifact finds them.
 *
 * A host registers either a JWKS URL (preferred: it can rotate without asking
 * anybody) or an uploaded public key. JWKS sets are cached for ten minutes. A
 * token naming a kid the cached set does not have triggers one early refetch,
 * at most every 30 seconds per host, which is how a rotation is picked up
 * without letting a stream of made-up kids hammer the host's endpoint.
 */

import type { KeyObject } from 'node:crypto';
import { getFromEndpoint } from './data-call.js';
import { algOfKey, parsePublicKey, publicKeyFromJwk, type JwtAlg } from './jwt.js';

export const JWKS_CACHE_MS = 10 * 60 * 1000;
export const JWKS_MIN_REFETCH_MS = 30 * 1000;
const JWKS_TIMEOUT_MS = 5 * 1000;
const JWKS_MAX_BYTES = 64 * 1024;

export interface HostKey {
  kid: string | null;
  alg: JwtAlg;
  /** A public key, or the shared secret's bytes for HS256. */
  key: KeyObject | Buffer;
}

interface CacheEntry {
  keys: HostKey[];
  fetchedAt: number;
}

export class JwksCache {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly lastFetch = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<HostKey[]>>();

  private readonly customFetch: typeof fetch | undefined;

  constructor(
    fetcher?: typeof fetch,
    private readonly now: () => number = Date.now,
    private readonly options: { allowInsecure?: boolean; allowPrivate?: boolean } = {},
  ) {
    this.customFetch = fetcher && fetcher !== fetch ? fetcher : undefined;
  }

  /**
   * The keys at a JWKS URL that might verify a token with this kid. Refetches
   * once, early, when the kid is unknown (the host rotated).
   */
  async keysFor(url: string, kid: string | undefined): Promise<HostKey[]> {
    let entry = this.cache.get(url);
    const stale = !entry || this.now() - entry.fetchedAt > JWKS_CACHE_MS;
    const unknownKid = entry && kid !== undefined && !entry.keys.some((key) => key.kid === kid);
    const mayRefetch = this.now() - (this.lastFetch.get(url) ?? 0) >= JWKS_MIN_REFETCH_MS;
    if (stale || (unknownKid && mayRefetch)) {
      try {
        entry = { keys: await this.fetchOnce(url), fetchedAt: this.now() };
        this.cache.set(url, entry);
      } catch (error) {
        // Keep serving a set we already had rather than locking every user out
        // because the host's endpoint blinked.
        if (!entry) throw error;
      }
    }
    const keys = entry?.keys ?? [];
    return kid === undefined ? keys : keys.filter((key) => key.kid === kid || key.kid === null);
  }

  /** Forgets a URL, for when an admin changes a host's keys. */
  forget(url: string): void {
    this.cache.delete(url);
    this.lastFetch.delete(url);
  }

  private fetchOnce(url: string): Promise<HostKey[]> {
    const running = this.inFlight.get(url);
    if (running) return running;
    this.lastFetch.set(url, this.now());
    const work = (async () => {
      if (this.customFetch) {
        const response = await this.customFetch(url, {
          headers: { accept: 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`The JWKS endpoint answered ${response.status}.`);
        const text = await response.text();
        if (Buffer.byteLength(text, 'utf8') > JWKS_MAX_BYTES) throw new Error('The JWKS document is too large.');
        return keysOfJwks(JSON.parse(text));
      }
      const response = await getFromEndpoint({
        url,
        headers: { accept: 'application/json' },
        timeoutMs: JWKS_TIMEOUT_MS,
        maxBytes: JWKS_MAX_BYTES,
        allowInsecure: this.options.allowInsecure ?? false,
        allowPrivate: this.options.allowPrivate ?? false,
      });
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`The JWKS endpoint answered ${response.status}.`);
      }
      return keysOfJwks(JSON.parse(response.body.toString('utf8')));
    })().finally(() => this.inFlight.delete(url));
    this.inFlight.set(url, work);
    return work;
  }
}

/** The usable ES256/EdDSA signing keys of a JWKS document. Others are skipped. */
export function keysOfJwks(document: unknown): HostKey[] {
  const list = (document as { keys?: unknown })?.keys;
  if (!Array.isArray(list)) throw new Error('The JWKS document has no keys array.');
  const keys: HostKey[] = [];
  for (const jwk of list) {
    if (typeof jwk !== 'object' || jwk === null) continue;
    const use = (jwk as { use?: unknown }).use;
    if (use !== undefined && use !== 'sig') continue;
    const key = publicKeyFromJwk(jwk);
    const alg = key ? algOfKey(key) : null;
    if (!key || !alg) continue;
    const kid = (jwk as { kid?: unknown }).kid;
    keys.push({ kid: typeof kid === 'string' ? kid : null, alg, key });
  }
  return keys;
}

/** An uploaded key, as a one-key set. */
export function keysOfUpload(text: string): HostKey[] {
  const parsed = parsePublicKey(text);
  if (!parsed) return [];
  const alg = algOfKey(parsed.key);
  return alg ? [{ kid: parsed.kid, alg, key: parsed.key }] : [];
}
