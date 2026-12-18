/**
 * Open Artifact's own signing key (DASHBOARDS_PRD.md §5).
 *
 * OA signs the requests it sends to hosts (pull refresh) with an ES256 key of
 * its own; hosts verify them through `/.well-known/jwks.json`. The key is made
 * on first start and kept in instance_settings with the private half sealed.
 * Rotating makes a new current key and keeps the previous ones published (as
 * retired) for a grace period, so a host that cached the old set still
 * verifies requests signed just before the rotation.
 */

import { createHash, generateKeyPairSync, type JsonWebKey } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { instanceSettings } from '../db/schema.js';
import { nowIso } from '../time.js';
import { newId } from '../ids.js';
import { SecretBox } from './secret-box.js';
import { privateKeyFromJwk, signJwt, type JwtClaims } from './jwt.js';

const SETTINGS_KEY = 'oa_signing_keys';
/** How long a retired key stays in the published set. */
export const RETIRED_KEY_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

interface StoredKey {
  kid: string;
  createdAt: string;
  /** Set when a newer key replaced it. */
  retiredAt: string | null;
  publicJwk: JsonWebKey;
  privateJwkSealed: string;
}

export interface PublicJwk extends JsonWebKey {
  kid: string;
  alg: 'ES256';
  use: 'sig';
}

export class SigningKeys {
  private readonly box: SecretBox;

  constructor(
    private readonly db: Db,
    sessionSecret: string,
  ) {
    this.box = new SecretBox(sessionSecret, 'signing-key');
  }

  /** Makes the first key if there is none. Called at start. */
  ensure(): string {
    const keys = this.stored();
    const current = keys.find((key) => key.retiredAt === null && this.box.open(key.privateJwkSealed) !== null);
    if (current) return current.kid;
    return this.rotate().kid;
  }

  /** The id of the key requests are signed with now. */
  currentKid(): string {
    return this.ensure();
  }

  /** A new current key; the old one is retired but stays published for the grace period. */
  rotate(): { kid: string; retired: string[] } {
    const now = nowIso();
    const keys = this.stored();
    const retired: string[] = [];
    for (const key of keys) {
      if (key.retiredAt === null) {
        key.retiredAt = now;
        retired.push(key.kid);
      }
    }
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const publicJwk = publicKey.export({ format: 'jwk' });
    const kid = `oa-${createHash('sha256').update(JSON.stringify(publicJwk)).digest('base64url').slice(0, 16)}`;
    keys.push({
      kid,
      createdAt: now,
      retiredAt: null,
      publicJwk,
      privateJwkSealed: this.box.seal(JSON.stringify(privateKey.export({ format: 'jwk' }))),
    });
    const cutoff = Date.now() - RETIRED_KEY_GRACE_MS;
    this.save(keys.filter((key) => key.retiredAt === null || Date.parse(key.retiredAt) > cutoff));
    return { kid, retired };
  }

  /** The published set: the current key and any retired within the grace period. */
  jwks(): { keys: PublicJwk[] } {
    this.ensure();
    const cutoff = Date.now() - RETIRED_KEY_GRACE_MS;
    return {
      keys: this.stored()
        .filter((key) => key.retiredAt === null || Date.parse(key.retiredAt) > cutoff)
        .map((key) => ({ ...key.publicJwk, kid: key.kid, alg: 'ES256' as const, use: 'sig' as const })),
    };
  }

  /**
   * Signs claims with the current key. Adds iat and, unless given, a jti and
   * a 60-second exp. The header carries the kid.
   */
  sign(claims: JwtClaims, options: { typ?: string; lifetimeSeconds?: number } = {}): string {
    const kid = this.ensure();
    const key = this.stored().find((entry) => entry.kid === kid)!;
    const opened = this.box.open(key.privateJwkSealed);
    if (!opened) throw new Error('The signing key cannot be opened with this SESSION_SECRET.');
    const now = Math.floor(Date.now() / 1000);
    const full: JwtClaims = {
      iat: now,
      exp: now + (options.lifetimeSeconds ?? 60),
      jti: newId('oajti'),
      ...claims,
    };
    return signJwt(full, 'ES256', privateKeyFromJwk(JSON.parse(opened) as JsonWebKey), {
      kid,
      ...(options.typ ? { typ: options.typ } : {}),
    });
  }

  /** What admins see: ids and dates, never key material. */
  list(): { kid: string; createdAt: string; retiredAt: string | null; current: boolean }[] {
    return this.stored().map((key) => ({
      kid: key.kid,
      createdAt: key.createdAt,
      retiredAt: key.retiredAt,
      current: key.retiredAt === null,
    }));
  }

  private stored(): StoredKey[] {
    const row = this.db.select().from(instanceSettings).where(eq(instanceSettings.key, SETTINGS_KEY)).get();
    if (!row) return [];
    try {
      const parsed = JSON.parse(row.value) as { keys?: StoredKey[] };
      return Array.isArray(parsed.keys) ? parsed.keys : [];
    } catch {
      return [];
    }
  }

  private save(keys: StoredKey[]): void {
    const value = JSON.stringify({ keys });
    this.db
      .insert(instanceSettings)
      .values({ key: SETTINGS_KEY, value, updatedAt: nowIso() })
      .onConflictDoUpdate({ target: instanceSettings.key, set: { value, updatedAt: nowIso() } })
      .run();
  }
}
