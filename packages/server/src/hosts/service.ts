/**
 * Host apps and the host sign-in protocol (DASHBOARDS_PRD.md §4).
 *
 * An instance admin registers a host app: the keys it signs with, the
 * workspaces it may act for, the origins that may frame Open Artifact for it,
 * the scopes it is granted and how its roles map to workspace roles.
 *
 * A host gets in two ways, always as one of its people, never as itself:
 *
 * - Server to server: OAuth 2.0 client credentials with a private_key_jwt
 *   assertion (RFC 7523) at /oauth/token. The assertion names the person
 *   (`sub`) and the workspace (`wid`). The access token lasts 15 minutes.
 * - People in a browser: a launch token, a JWT that lives at most 60 seconds
 *   and is used once, exchanged at /auth/host/launch for an 8-hour session.
 *
 * People are keyed by (host_id, sub). Their account is new and separate even
 * when another account has the same email: an email a host asserts was never
 * proved to us, and merging on it would let a host claim somebody's account
 * and everything shared with them. The address the host gave is kept on the
 * identity for display; the account's own email is a reserved address under
 * `.invalid` that no mail is ever sent to.
 *
 * Every assertion and launch token id (jti) is remembered until it would have
 * expired, so none works twice.
 */

import { createHash } from 'node:crypto';
import { and, eq, isNull, lt } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import {
  authSessions,
  hostAccessTokens,
  hostApps,
  hostIdentities,
  hostJtis,
  users,
  type HostAppRow,
  type UserRow,
} from '../db/schema.js';
import { ApiError, notFound } from '../errors.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { generateToken, hashToken } from '../auth/tokens.js';
import {
  HOST_SCOPES,
  hostCaller,
  normaliseHostScopes,
  type Caller,
  type HostScope,
} from '../auth/caller.js';
import { isWorkspaceRole, type WorkspaceRole, type WorkspaceService } from '../workspaces/service.js';
import { SecretBox } from './secret-box.js';
import { decodeJwt, parsePublicKey, verifySignature, type JwtClaims } from './jwt.js';
import { JwksCache, keysOfUpload, type HostKey } from './keys.js';
import { parseCatalogue, readCatalogue, type DataCatalogue } from './data-catalogue.js';

/** Client-credential access tokens: 15 minutes. */
export const HOST_ACCESS_TOKEN_SECONDS = 15 * 60;
/** Sessions opened by a launch token: 8 hours. */
export const HOST_SESSION_SECONDS = 8 * 60 * 60;
/** A launch token lives at most this long (exp - iat, and exp - now). */
export const LAUNCH_TOKEN_MAX_SECONDS = 60;
/** A client assertion or host API token lives at most this long. */
export const ASSERTION_MAX_SECONDS = 5 * 60;
/** Clock skew tolerated on exp, iat and nbf. */
export const CLOCK_SKEW_SECONDS = 30;

export const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

/** Prefixes, so a bearer token says which store to look in. */
export const HOST_ACCESS_TOKEN_PREFIX = 'oah_';
export const HOST_SESSION_TOKEN_PREFIX = 'oas_';

/** What a verified host JWT is for; each has its own audience. */
export type HostTokenPurpose = 'client_assertion' | 'launch' | 'host_api';

/**
 * A refusal in the host protocol. `reason` is stable and machine-readable;
 * `oauth` is the RFC 6749 error code the token endpoint answers with.
 */
export class HostAuthError extends Error {
  constructor(
    readonly reason: HostAuthReason,
    message: string,
    readonly oauth: 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'invalid_scope' | 'access_denied' = 'invalid_grant',
  ) {
    super(message);
    this.name = 'HostAuthError';
  }

  toApiError(): ApiError {
    const code = this.oauth === 'access_denied' || this.reason === 'workspace_not_allowed' || this.reason === 'role_not_mapped' ? 'forbidden' : 'unauthenticated';
    return new ApiError(code, this.message, { reason: this.reason });
  }
}

export type HostAuthReason =
  | 'malformed'
  | 'unknown_host'
  | 'host_disabled'
  | 'unsupported_alg'
  | 'no_key'
  | 'jwks_unavailable'
  | 'bad_signature'
  | 'wrong_audience'
  | 'expired'
  | 'not_yet_valid'
  | 'lifetime_too_long'
  | 'missing_claim'
  | 'replayed'
  | 'workspace_not_allowed'
  | 'role_not_mapped'
  | 'not_a_member'
  | 'bad_return_to'
  | 'invalid_scope';

export interface HostView {
  hostId: string;
  name: string;
  jwksUrl: string | null;
  /** The uploaded public key, as given (public material only). */
  publicKey: string | null;
  hasHs256Secret: boolean;
  allowedWorkspaces: string[];
  allowedOrigins: string[];
  dataEndpoint: string | null;
  scopes: HostScope[];
  roleMap: Record<string, WorkspaceRole>;
  /** The logical datasets its data endpoint serves, with each one's params schema (§5). */
  datasets: DataCatalogue;
  /** Whether people who did not sign in through this host may pull its data. */
  allowOaViewers: boolean;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface HostInput {
  hostId?: unknown;
  name?: unknown;
  jwksUrl?: unknown;
  publicKey?: unknown;
  hs256Secret?: unknown;
  allowedWorkspaces?: unknown;
  allowedOrigins?: unknown;
  dataEndpoint?: unknown;
  scopes?: unknown;
  roleMap?: unknown;
  datasets?: unknown;
  allowOaViewers?: unknown;
  disabled?: unknown;
}

export interface VerifiedHostToken {
  host: HostAppRow;
  claims: JwtClaims & { iss: string; jti: string; exp: number };
}

export interface HostServiceOptions {
  db: Db;
  baseUrl: string;
  sessionSecret: string;
  workspaces: WorkspaceService;
  /** OA_HOST_ALLOW_HS256. */
  allowHs256: boolean;
  /** Development and test allow http:// URLs for JWKS and data endpoints. */
  allowInsecureUrls: boolean;
  fetch?: typeof fetch;
  now?: () => number;
}

export class HostService {
  private readonly db: Db;
  private readonly baseUrl: string;
  private readonly box: SecretBox;
  private readonly jwks: JwksCache;
  private readonly now: () => number;
  readonly workspaces: WorkspaceService;

  constructor(private readonly options: HostServiceOptions) {
    this.db = options.db;
    this.baseUrl = options.baseUrl;
    this.box = new SecretBox(options.sessionSecret, 'host-secret');
    this.now = options.now ?? (() => Date.now());
    this.jwks = new JwksCache(options.fetch ?? fetch, this.now);
    this.workspaces = options.workspaces;
  }

  /** The audience each kind of host JWT must name, exactly. */
  audienceFor(purpose: HostTokenPurpose): string[] {
    switch (purpose) {
      case 'client_assertion':
        return [`${this.baseUrl}/oauth/token`];
      case 'launch':
        return [this.baseUrl, `${this.baseUrl}/auth/host/launch`];
      case 'host_api':
        return [`${this.baseUrl}/api/v1/hosts`];
    }
  }

  // ---------------------------------------------------------------------------
  // The registry (instance admins)
  // ---------------------------------------------------------------------------

  list(): HostView[] {
    return this.db.select().from(hostApps).all().map((row) => this.view(row));
  }

  find(hostId: string): HostAppRow | undefined {
    return this.db.select().from(hostApps).where(eq(hostApps.id, hostId)).get();
  }

  get(hostId: string): HostView {
    const row = this.find(hostId);
    if (!row) throw notFound('host app');
    return this.view(row);
  }

  create(input: HostInput): HostView {
    const hostId = typeof input.hostId === 'string' ? input.hostId.trim().toLowerCase() : '';
    if (!/^[a-z0-9][a-z0-9._-]{1,62}$/.test(hostId)) {
      throw new ApiError('validation_failed', 'hostId must be 2 to 63 characters: lower-case letters, digits, dots, dashes and underscores.');
    }
    if (this.find(hostId)) throw new ApiError('validation_failed', `A host app called "${hostId}" is already registered.`);
    const timestamp = nowIso();
    const row: HostAppRow = {
      id: hostId,
      name: requireText(input.name, 'name', 120),
      jwksUrl: null,
      publicKey: null,
      hs256Secret: null,
      allowedWorkspaces: '[]',
      allowedOrigins: '[]',
      dataEndpoint: null,
      scopes: '[]',
      roleMap: JSON.stringify({ '*': 'member' }),
      datasets: '{}',
      allowOaViewers: 0,
      disabledAt: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const next = this.applyChanges(row, input);
    this.requireSomeKey(next);
    this.db.insert(hostApps).values(next).run();
    return this.view(next);
  }

  update(hostId: string, input: HostInput): HostView {
    const row = this.find(hostId);
    if (!row) throw notFound('host app');
    const next = this.applyChanges({ ...row }, input);
    if (input.name !== undefined) next.name = requireText(input.name, 'name', 120);
    this.requireSomeKey(next);
    next.updatedAt = nowIso();
    this.db.update(hostApps).set(next).where(eq(hostApps.id, hostId)).run();
    if (row.jwksUrl) this.jwks.forget(row.jwksUrl);
    return this.view(next);
  }

  /** Removes the host, its identities' links and its tokens. The accounts stay, signed out. */
  delete(hostId: string): void {
    const row = this.find(hostId);
    if (!row) throw notFound('host app');
    this.db.update(authSessions).set({ revokedAt: nowIso() }).where(and(eq(authSessions.hostId, hostId), isNull(authSessions.revokedAt))).run();
    this.db.delete(hostApps).where(eq(hostApps.id, hostId)).run();
  }

  private applyChanges(row: HostAppRow, input: HostInput): HostAppRow {
    if (input.jwksUrl !== undefined) {
      row.jwksUrl = input.jwksUrl === null || input.jwksUrl === '' ? null : this.requireUrl(input.jwksUrl, 'jwksUrl');
    }
    if (input.publicKey !== undefined) {
      if (input.publicKey === null || input.publicKey === '') row.publicKey = null;
      else {
        if (typeof input.publicKey !== 'string' || !parsePublicKey(input.publicKey)) {
          throw new ApiError('validation_failed', 'publicKey must be an ES256 (P-256) or EdDSA (Ed25519) public key, as a JWK or a PEM.');
        }
        row.publicKey = input.publicKey.trim();
      }
    }
    if (input.hs256Secret !== undefined) {
      if (input.hs256Secret === null || input.hs256Secret === '') row.hs256Secret = null;
      else {
        if (!this.options.allowHs256) {
          throw new ApiError('validation_failed', 'HS256 secrets are accepted only when OA_HOST_ALLOW_HS256 is set, for development. Use an ES256 or EdDSA key.');
        }
        if (typeof input.hs256Secret !== 'string' || input.hs256Secret.length < 32) {
          throw new ApiError('validation_failed', 'hs256Secret must be at least 32 characters.');
        }
        row.hs256Secret = this.box.seal(input.hs256Secret);
      }
    }
    if (input.allowedWorkspaces !== undefined) {
      const ids = requireStringList(input.allowedWorkspaces, 'allowedWorkspaces');
      for (const id of ids) {
        if (!this.workspaces.find(id)) throw new ApiError('validation_failed', `There is no workspace "${id}".`);
      }
      row.allowedWorkspaces = JSON.stringify([...new Set(ids)]);
    }
    if (input.allowedOrigins !== undefined) {
      const origins = requireStringList(input.allowedOrigins, 'allowedOrigins').map((origin) => this.requireOrigin(origin));
      row.allowedOrigins = JSON.stringify([...new Set(origins)]);
    }
    if (input.dataEndpoint !== undefined) {
      row.dataEndpoint = input.dataEndpoint === null || input.dataEndpoint === '' ? null : this.requireUrl(input.dataEndpoint, 'dataEndpoint');
    }
    if (input.scopes !== undefined) {
      const asked = requireStringList(input.scopes, 'scopes');
      const scopes = normaliseHostScopes(asked);
      const unknown = asked.filter((scope) => !scope.endsWith(':*') && !(HOST_SCOPES as readonly string[]).includes(scope));
      if (unknown.length > 0) {
        throw new ApiError('validation_failed', `Unknown scopes: ${unknown.join(', ')}. Choose from ${HOST_SCOPES.join(', ')}.`);
      }
      row.scopes = JSON.stringify(scopes);
    }
    if (input.roleMap !== undefined) {
      if (typeof input.roleMap !== 'object' || input.roleMap === null || Array.isArray(input.roleMap)) {
        throw new ApiError('validation_failed', 'roleMap must be an object from a host role (or "*") to "member" or "admin".');
      }
      const map: Record<string, WorkspaceRole> = {};
      for (const [hostRole, role] of Object.entries(input.roleMap as Record<string, unknown>)) {
        if (!isWorkspaceRole(role)) throw new ApiError('validation_failed', `roleMap["${hostRole}"] must be "member" or "admin".`);
        map[hostRole.slice(0, 100)] = role;
      }
      row.roleMap = JSON.stringify(map);
    }
    if (input.datasets !== undefined) {
      row.datasets = JSON.stringify(input.datasets === null ? {} : parseCatalogue(input.datasets));
    }
    if (input.allowOaViewers !== undefined) {
      if (typeof input.allowOaViewers !== 'boolean') throw new ApiError('validation_failed', 'allowOaViewers must be true or false.');
      row.allowOaViewers = input.allowOaViewers ? 1 : 0;
    }
    if (input.disabled !== undefined) {
      if (typeof input.disabled !== 'boolean') throw new ApiError('validation_failed', 'disabled must be true or false.');
      row.disabledAt = input.disabled ? (row.disabledAt ?? nowIso()) : null;
    }
    return row;
  }

  private requireSomeKey(row: HostAppRow): void {
    if (!row.jwksUrl && !row.publicKey && !row.hs256Secret) {
      throw new ApiError('validation_failed', 'A host app needs a jwksUrl or a publicKey to verify what it signs.');
    }
  }

  private requireUrl(value: unknown, field: string): string {
    let url: URL;
    try {
      url = new URL(String(value));
    } catch {
      throw new ApiError('validation_failed', `${field} must be a URL.`);
    }
    const insecureOk = this.options.allowInsecureUrls && url.protocol === 'http:';
    if (url.protocol !== 'https:' && !insecureOk) throw new ApiError('validation_failed', `${field} must be an https URL.`);
    if (url.username || url.password) throw new ApiError('validation_failed', `${field} must not carry credentials.`);
    return url.toString();
  }

  private requireOrigin(value: string): string {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new ApiError('validation_failed', `"${value}" is not an origin such as https://app.example.com.`);
    }
    const insecureOk = this.options.allowInsecureUrls && url.protocol === 'http:';
    if ((url.protocol !== 'https:' && !insecureOk) || url.pathname !== '/' || url.search || url.hash) {
      throw new ApiError('validation_failed', `"${value}" is not an origin such as https://app.example.com.`);
    }
    return url.origin;
  }

  view(row: HostAppRow): HostView {
    return {
      hostId: row.id,
      name: row.name,
      jwksUrl: row.jwksUrl,
      publicKey: row.publicKey,
      hasHs256Secret: row.hs256Secret !== null,
      allowedWorkspaces: parseList(row.allowedWorkspaces),
      allowedOrigins: parseList(row.allowedOrigins),
      dataEndpoint: row.dataEndpoint,
      scopes: normaliseHostScopes(parseList(row.scopes)),
      roleMap: parseRoleMap(row.roleMap),
      datasets: readCatalogue(row.datasets),
      allowOaViewers: row.allowOaViewers === 1,
      disabled: row.disabledAt !== null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  // ---------------------------------------------------------------------------
  // Verifying what a host signed
  // ---------------------------------------------------------------------------

  /**
   * Verifies a host-signed JWT for one purpose: signature by one of the host's
   * keys, `iss` a registered and enabled host, `aud` exactly this purpose's
   * audience, `exp` in the future and not too far, `iat` not in the future,
   * and a `jti` never seen before (recorded now, so it never works again).
   */
  async verify(token: string, purpose: HostTokenPurpose): Promise<VerifiedHostToken> {
    let decoded;
    try {
      decoded = decodeJwt(token);
    } catch {
      throw new HostAuthError('malformed', 'The token is not a well-formed JWT.', 'invalid_request');
    }
    const { header, claims } = decoded;
    const iss = claims.iss;
    if (typeof iss !== 'string' || !iss) throw new HostAuthError('missing_claim', 'The token has no iss (your host_id).', 'invalid_client');
    const host = this.find(iss);
    if (!host) throw new HostAuthError('unknown_host', `No host app "${iss}" is registered here.`, 'invalid_client');
    if (host.disabledAt) throw new HostAuthError('host_disabled', `The host app "${iss}" is disabled.`, 'invalid_client');

    const keys = await this.keysFor(host, header.alg, header.kid);
    const verified = keys.some((key) => verifySignature(decoded, key.alg, key.key));
    if (!verified) throw new HostAuthError('bad_signature', 'The signature does not verify with any key registered for this host.', 'invalid_client');

    const audience = claims.aud;
    const wanted = this.audienceFor(purpose);
    const audiences = Array.isArray(audience) ? audience : [audience];
    if (!audiences.some((value) => typeof value === 'string' && wanted.includes(value))) {
      throw new HostAuthError('wrong_audience', `The token's aud must be ${wanted.map((value) => `"${value}"`).join(' or ')}.`);
    }

    const now = Math.floor(this.now() / 1000);
    const exp = claims.exp;
    if (typeof exp !== 'number' || !Number.isFinite(exp)) throw new HostAuthError('missing_claim', 'The token has no exp.');
    if (exp + CLOCK_SKEW_SECONDS <= now) throw new HostAuthError('expired', 'The token has expired.');
    const maxLife = purpose === 'launch' ? LAUNCH_TOKEN_MAX_SECONDS : ASSERTION_MAX_SECONDS;
    if (exp - now > maxLife + CLOCK_SKEW_SECONDS) {
      throw new HostAuthError('lifetime_too_long', `The token must expire within ${maxLife} seconds.`);
    }
    const iat = claims.iat;
    if (purpose === 'launch' && typeof iat !== 'number') throw new HostAuthError('missing_claim', 'A launch token needs iat.');
    if (typeof iat === 'number') {
      if (iat - CLOCK_SKEW_SECONDS > now) throw new HostAuthError('not_yet_valid', 'The token was issued in the future.');
      if (exp - iat > maxLife) throw new HostAuthError('lifetime_too_long', `The token must expire within ${maxLife} seconds of iat.`);
    }
    if (typeof claims.nbf === 'number' && claims.nbf - CLOCK_SKEW_SECONDS > now) {
      throw new HostAuthError('not_yet_valid', 'The token is not valid yet.');
    }
    const jti = claims.jti;
    if (typeof jti !== 'string' || !jti || jti.length > 200) throw new HostAuthError('missing_claim', 'The token needs a jti, used once.');
    this.useJti(host.id, jti, exp);
    return { host, claims: claims as VerifiedHostToken['claims'] };
  }

  private async keysFor(host: HostAppRow, alg: string, kid: string | undefined): Promise<HostKey[]> {
    if (alg === 'HS256') {
      if (!this.options.allowHs256 || !host.hs256Secret) {
        throw new HostAuthError('unsupported_alg', 'HS256 is not accepted from this host.', 'invalid_client');
      }
      const secret = this.box.open(host.hs256Secret);
      if (!secret) throw new HostAuthError('no_key', 'The host secret cannot be read on this instance.', 'invalid_client');
      return [{ kid: null, alg: 'HS256', key: Buffer.from(secret, 'utf8') }];
    }
    if (alg !== 'ES256' && alg !== 'EdDSA') {
      throw new HostAuthError('unsupported_alg', 'Tokens must be signed with ES256 or EdDSA.', 'invalid_client');
    }
    const keys: HostKey[] = [];
    if (host.publicKey) keys.push(...keysOfUpload(host.publicKey));
    if (host.jwksUrl) {
      try {
        keys.push(...(await this.jwks.keysFor(host.jwksUrl, kid)));
      } catch {
        if (keys.length === 0) throw new HostAuthError('jwks_unavailable', "The host's JWKS could not be fetched.", 'invalid_client');
      }
    }
    const usable = keys.filter((key) => key.alg === alg && (kid === undefined || key.kid === null || key.kid === kid));
    if (usable.length === 0) throw new HostAuthError('no_key', `No ${alg} key${kid ? ` with kid "${kid}"` : ''} is registered for this host.`, 'invalid_client');
    return usable;
  }

  /** Records a jti, refusing one already seen. Expired entries are swept as it goes. */
  private useJti(hostId: string, jti: string, exp: number): void {
    const nowIsoString = new Date(this.now()).toISOString();
    this.db.delete(hostJtis).where(lt(hostJtis.expiresAt, nowIsoString)).run();
    // Kept a little past exp, so the skew allowance cannot reopen it.
    const keepUntil = new Date((exp + CLOCK_SKEW_SECONDS * 2) * 1000).toISOString();
    const result = this.db.insert(hostJtis).values({ hostId, jti, expiresAt: keepUntil }).onConflictDoNothing().run();
    if (result.changes === 0) throw new HostAuthError('replayed', 'This token has already been used.');
  }

  /** Drops remembered jtis past their expiry. Also done on every verify. */
  sweepJtis(): number {
    return this.db.delete(hostJtis).where(lt(hostJtis.expiresAt, new Date(this.now()).toISOString())).run().changes;
  }

  // ---------------------------------------------------------------------------
  // People and membership
  // ---------------------------------------------------------------------------

  /** The workspace a token names, if the host may act for it. */
  requireWorkspace(host: HostAppRow, claims: JwtClaims): string {
    const wid = claims.wid;
    if (typeof wid !== 'string' || !wid) throw new HostAuthError('missing_claim', 'The token must name the workspace (wid).');
    if (!parseList(host.allowedWorkspaces).includes(wid) || !this.workspaces.find(wid)) {
      throw new HostAuthError('workspace_not_allowed', `The host may not act for workspace "${wid}".`, 'access_denied');
    }
    return wid;
  }

  requireSub(claims: JwtClaims): string {
    const sub = claims.sub;
    if (typeof sub !== 'string' || !sub || sub.length > 255) {
      throw new HostAuthError('missing_claim', 'The token must name the person (sub).');
    }
    return sub;
  }

  /**
   * The account for (host, sub): found, or made on first sight from the email
   * and name claims. Never matched by email.
   */
  identityFor(host: HostAppRow, sub: string, claims: JwtClaims): UserRow {
    const email = typeof claims.email === 'string' ? claims.email.trim().slice(0, 254) || null : null;
    const name = typeof claims.name === 'string' ? claims.name.trim().slice(0, 120) || null : null;
    const timestamp = nowIso();
    const found = this.db
      .select()
      .from(hostIdentities)
      .where(and(eq(hostIdentities.hostId, host.id), eq(hostIdentities.sub, sub)))
      .get();
    if (found) {
      this.db
        .update(hostIdentities)
        .set({ email: email ?? found.email, name: name ?? found.name, lastSeenAt: timestamp })
        .where(and(eq(hostIdentities.hostId, host.id), eq(hostIdentities.sub, sub)))
        .run();
      const user = this.db.select().from(users).where(eq(users.id, found.userId)).get();
      if (!user || user.deletedAt) throw new HostAuthError('not_a_member', 'That account has been closed.', 'access_denied');
      if (name && user.displayName !== name) {
        this.db.update(users).set({ displayName: name, updatedAt: timestamp }).where(eq(users.id, user.id)).run();
        return { ...user, displayName: name };
      }
      return user;
    }
    const user: UserRow = {
      id: newId('usr'),
      email: identityAddress(host.id, sub),
      displayName: name ?? email,
      // Ours, under .invalid: nobody can claim it and no mail goes to it.
      emailVerified: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      deletedAt: null,
      hostId: host.id,
    };
    this.db.transaction((tx) => {
      tx.insert(users).values(user).run();
      tx.insert(hostIdentities)
        .values({ hostId: host.id, sub, userId: user.id, email, name, createdAt: timestamp, lastSeenAt: timestamp })
        .run();
    });
    return user;
  }

  /** The host identity behind an account, for display. */
  identityOf(userId: string): { hostId: string; sub: string; email: string | null; name: string | null } | null {
    const row = this.db.select().from(hostIdentities).where(eq(hostIdentities.userId, userId)).get();
    return row ? { hostId: row.hostId, sub: row.sub, email: row.email, name: row.name } : null;
  }

  /**
   * The workspace role a host's roles map to: the strongest mapped role, or
   * the '*' entry when none of them is mapped. Null when nothing maps.
   */
  mapRoles(host: HostAppRow, roles: unknown): WorkspaceRole | null {
    const map = parseRoleMap(host.roleMap);
    const list = Array.isArray(roles) ? roles.filter((role): role is string => typeof role === 'string') : typeof roles === 'string' ? [roles] : [];
    let best: WorkspaceRole | null = null;
    for (const role of list) {
      const mapped = map[role];
      if (mapped === 'admin') return 'admin';
      if (mapped === 'member') best = 'member';
    }
    return best ?? map['*'] ?? null;
  }

  /** Puts the person in the workspace with the role their host roles map to. */
  applyRoles(host: HostAppRow, user: UserRow, workspaceId: string, roles: unknown): WorkspaceRole {
    const role = this.mapRoles(host, roles);
    if (!role) {
      throw new HostAuthError('role_not_mapped', 'None of the roles in the token maps to a workspace role for this host.', 'access_denied');
    }
    this.workspaces.setMember(workspaceId, user.id, role);
    return role;
  }

  // ---------------------------------------------------------------------------
  // Client credentials: 15-minute access tokens
  // ---------------------------------------------------------------------------

  /**
   * The client-credentials grant (RFC 6749 §4.4 with RFC 7523 client
   * authentication). Always for a person: the assertion's sub and wid.
   */
  async clientCredentials(input: {
    assertionType: string | null;
    assertion: string | null;
    clientId: string | null;
    scope: string | null;
  }): Promise<{ accessToken: string; expiresIn: number; scope: string; userId: string; workspaceId: string }> {
    if (input.assertionType !== CLIENT_ASSERTION_TYPE) {
      throw new HostAuthError('malformed', `client_assertion_type must be ${CLIENT_ASSERTION_TYPE}.`, 'invalid_request');
    }
    if (!input.assertion) throw new HostAuthError('malformed', 'client_assertion is required.', 'invalid_request');
    const { host, claims } = await this.verify(input.assertion, 'client_assertion');
    if (input.clientId && input.clientId !== host.id) {
      throw new HostAuthError('malformed', 'client_id does not match the assertion issuer.', 'invalid_client');
    }
    const sub = this.requireSub(claims);
    const workspaceId = this.requireWorkspace(host, claims);
    const user = this.identityFor(host, sub, claims);
    if (claims.roles !== undefined) this.applyRoles(host, user, workspaceId, claims.roles);
    if (!this.workspaces.isMember(workspaceId, user)) {
      throw new HostAuthError('not_a_member', 'That person is not a member of the workspace. Sign them in once with a launch token, or send roles.', 'access_denied');
    }

    let scopes = normaliseHostScopes(parseList(host.scopes));
    const requested = input.scope ?? (typeof claims.scope === 'string' ? claims.scope : null);
    if (requested) {
      const asked = requested.split(/\s+/).filter(Boolean);
      const unknown = asked.filter((scope) => !scopes.includes(scope as HostScope));
      if (unknown.length > 0) {
        throw new HostAuthError('invalid_scope', `This host was not granted: ${unknown.join(', ')}.`, 'invalid_scope');
      }
      scopes = scopes.filter((scope) => asked.includes(scope));
    }
    // What the person may do in this workspace: nobody makes anything public
    // where the workspace forbids it.
    if (this.workspaces.get(workspaceId).allowPublic !== 1) scopes = scopes.filter((scope) => scope !== 'share:public');

    const token = `${HOST_ACCESS_TOKEN_PREFIX}${generateToken()}`;
    const issuedAt = this.now();
    this.db
      .insert(hostAccessTokens)
      .values({
        id: newId('hat'),
        tokenHash: hashToken(token),
        hostId: host.id,
        userId: user.id,
        workspaceId,
        scopes: JSON.stringify(scopes),
        createdAt: new Date(issuedAt).toISOString(),
        expiresAt: new Date(issuedAt + HOST_ACCESS_TOKEN_SECONDS * 1000).toISOString(),
      })
      .run();
    return { accessToken: token, expiresIn: HOST_ACCESS_TOKEN_SECONDS, scope: scopes.join(' '), userId: user.id, workspaceId };
  }

  /** The caller behind a host access token, or null. */
  authenticateAccessToken(token: string): Caller | null {
    if (!token.startsWith(HOST_ACCESS_TOKEN_PREFIX)) return null;
    const row = this.db.select().from(hostAccessTokens).where(eq(hostAccessTokens.tokenHash, hashToken(token))).get();
    if (!row || row.revokedAt || row.expiresAt <= new Date(this.now()).toISOString()) return null;
    const host = this.find(row.hostId);
    if (!host || host.disabledAt) return null;
    const user = this.db.select().from(users).where(eq(users.id, row.userId)).get();
    if (!user || user.deletedAt) return null;
    const role = this.workspaces.roleOf(row.workspaceId, user);
    if (!role) return null;
    // A grant taken away from the host since the token was issued is gone now.
    const granted = normaliseHostScopes(parseList(host.scopes));
    const scopes = normaliseHostScopes(parseList(row.scopes)).filter((scope) => granted.includes(scope));
    return hostCaller(user, { hostId: host.id, workspace: { id: row.workspaceId, role }, hostScopes: scopes });
  }

  // ---------------------------------------------------------------------------
  // Launch tokens: 8-hour sessions
  // ---------------------------------------------------------------------------

  /**
   * Exchanges a launch token for a session. Creates or updates the person and
   * their membership through the role map.
   */
  async launch(token: string): Promise<{
    sessionToken: string;
    expiresAt: string;
    user: UserRow;
    host: HostAppRow;
    workspaceId: string;
    role: WorkspaceRole;
    returnTo: string | null;
  }> {
    const { host, claims } = await this.verify(token, 'launch');
    const sub = this.requireSub(claims);
    const workspaceId = this.requireWorkspace(host, claims);
    const returnTo = this.returnToOf(claims.return_to);
    const user = this.identityFor(host, sub, claims);
    const role = this.applyRoles(host, user, workspaceId, claims.roles);
    const session = this.openSession(host.id, user.id, workspaceId);
    return { ...session, user, host, workspaceId, role, returnTo };
  }

  /**
   * Where to send the browser after a launch: a path on this instance, or a
   * URL with exactly this instance's origin. Anything else is refused rather
   * than ignored, so a host finds out it built the wrong URL.
   */
  returnToOf(value: unknown): string | null {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || value.length > 2000) {
      throw new HostAuthError('bad_return_to', 'return_to must be a path or a URL on this instance.', 'invalid_request');
    }
    const origin = new URL(this.baseUrl).origin;
    let url: URL;
    try {
      url = new URL(value, `${origin}/`);
    } catch {
      throw new HostAuthError('bad_return_to', 'return_to must be a path or a URL on this instance.', 'invalid_request');
    }
    if (url.origin !== origin || value.startsWith('//') || /^\/\\/.test(value) || /[\r\n]/.test(value)) {
      throw new HostAuthError('bad_return_to', 'return_to must be on this instance (same origin).', 'invalid_request');
    }
    // A bare path is inside the app, so under OA_BASE_PATH it gains the
    // prefix; a full URL already says exactly where it goes.
    const basePath = new URL(this.baseUrl).pathname.replace(/\/+$/, '');
    const prefix = value.startsWith('/') && basePath ? basePath : '';
    return `${prefix}${url.pathname}${url.search}${url.hash}`;
  }

  private openSession(hostId: string, userId: string, workspaceId: string): { sessionToken: string; expiresAt: string } {
    const sessionToken = `${HOST_SESSION_TOKEN_PREFIX}${generateToken()}`;
    const now = this.now();
    const expiresAt = new Date(now + HOST_SESSION_SECONDS * 1000).toISOString();
    this.db
      .insert(authSessions)
      .values({
        id: newId('ses'),
        userId,
        tokenHash: hashToken(sessionToken),
        label: `Signed in by ${hostId}`,
        createdAt: new Date(now).toISOString(),
        lastSeenAt: new Date(now).toISOString(),
        expiresAt,
        hostId,
        workspaceId,
      })
      .run();
    return { sessionToken, expiresAt };
  }

  /**
   * The caller for a session a host opened (cookie or in-memory bearer):
   * pinned to the workspace it was opened for, with the host's grants. Null
   * when the session is not a live host session.
   */
  callerForSession(session: { hostId: string | null; workspaceId: string | null }, user: UserRow): Caller | null {
    if (!session.hostId || !session.workspaceId) return null;
    const host = this.find(session.hostId);
    if (!host || host.disabledAt) return null;
    const role = this.workspaces.roleOf(session.workspaceId, user);
    if (!role) return null;
    let scopes = normaliseHostScopes(parseList(host.scopes));
    if (this.workspaces.get(session.workspaceId).allowPublic !== 1) scopes = scopes.filter((scope) => scope !== 'share:public');
    return hostCaller(user, { hostId: host.id, workspace: { id: session.workspaceId, role }, hostScopes: scopes });
  }

  /** A host session by its bearer token: the session row and person, or null. */
  sessionByToken(token: string): { session: typeof authSessions.$inferSelect; user: UserRow } | null {
    if (!token.startsWith(HOST_SESSION_TOKEN_PREFIX)) return null;
    const session = this.db.select().from(authSessions).where(eq(authSessions.tokenHash, hashToken(token))).get();
    if (!session || !session.hostId || session.revokedAt || session.expiresAt <= new Date(this.now()).toISOString()) return null;
    const user = this.db.select().from(users).where(eq(users.id, session.userId)).get();
    if (!user || user.deletedAt) return null;
    return { session, user };
  }

  // ---------------------------------------------------------------------------
  // Revocation
  // ---------------------------------------------------------------------------

  /**
   * Ends every session and access token this host holds for one person. The
   * caller closes their live connections.
   */
  revoke(hostId: string, sub: string): { userId: string | null; sessions: number; tokens: number } {
    const identity = this.db
      .select()
      .from(hostIdentities)
      .where(and(eq(hostIdentities.hostId, hostId), eq(hostIdentities.sub, sub)))
      .get();
    if (!identity) return { userId: null, sessions: 0, tokens: 0 };
    const at = nowIso();
    const sessions = this.db
      .update(authSessions)
      .set({ revokedAt: at })
      .where(and(eq(authSessions.userId, identity.userId), eq(authSessions.hostId, hostId), isNull(authSessions.revokedAt)))
      .run().changes;
    const tokens = this.db
      .update(hostAccessTokens)
      .set({ revokedAt: at })
      .where(and(eq(hostAccessTokens.userId, identity.userId), eq(hostAccessTokens.hostId, hostId), isNull(hostAccessTokens.revokedAt)))
      .run().changes;
    return { userId: identity.userId, sessions, tokens };
  }

  /** The host's allowed frame origins, for CSP frame-ancestors and postMessage checks. */
  allowedOriginsOf(hostId: string): string[] {
    const host = this.find(hostId);
    return host && !host.disabledAt ? parseList(host.allowedOrigins) : [];
  }

  /** Every enabled host's origins, for an embed page's frame-ancestors. */
  allAllowedOrigins(): string[] {
    return [...new Set(this.db.select().from(hostApps).all().filter((host) => !host.disabledAt).flatMap((host) => parseList(host.allowedOrigins)))];
  }
}

/** The reserved address of a host person's account. Never mailed; never claimable. */
export function identityAddress(hostId: string, sub: string): string {
  const digest = createHash('sha256').update(`${hostId}\u0000${sub}`).digest('hex').slice(0, 24);
  return `h-${digest}@${hostId.replace(/[^a-z0-9-]/g, '-')}.host.invalid`;
}

/** True for an address that belongs to a host person's account. */
export function isHostIdentityAddress(email: string): boolean {
  return /\.host\.invalid$/i.test(email);
}

function parseList(stored: string): string[] {
  try {
    const value: unknown = JSON.parse(stored);
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function parseRoleMap(stored: string): Record<string, WorkspaceRole> {
  try {
    const value: unknown = JSON.parse(stored);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out: Record<string, WorkspaceRole> = {};
    for (const [key, role] of Object.entries(value as Record<string, unknown>)) if (isWorkspaceRole(role)) out[key] = role;
    return out;
  } catch {
    return {};
  }
}

function requireText(value: unknown, field: string, max: number): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new ApiError('validation_failed', `${field} is required.`);
  if (text.length > max) throw new ApiError('validation_failed', `${field} is at most ${max} characters.`);
  return text;
}

function requireStringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string') || value.length > 100) {
    throw new ApiError('validation_failed', `${field} must be a list of text values.`);
  }
  return (value as string[]).map((entry) => entry.trim()).filter(Boolean);
}
