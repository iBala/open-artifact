/**
 * Database schema.
 *
 * Conventions that hold across every table:
 * - Primary keys are opaque random text ids, never sequential integers, so an id
 *   in a URL or an API response never reveals how much data the instance holds.
 * - Timestamps are TEXT holding UTC ISO-8601. One convention everywhere: database,
 *   API and CLI. The web UI converts to the viewer's local time at render.
 * - Booleans are INTEGER 0/1, which is what SQLite actually stores.
 */

import { sql } from 'drizzle-orm';
import {
  sqliteTable,
  text,
  integer,
  blob,
  index,
  uniqueIndex,
  primaryKey,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';

/**
 * People. Email is the identity key: signing in by email link and by Google with
 * the same address lands on the same row.
 *
 * Sprint 1 uses this as a stub so artifacts have somewhere to point. Sign-in
 * columns arrive in Sprint 2.
 */
export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  /** Always stored lowercased. Comparisons elsewhere assume that. */
  email: text('email').notNull().unique(),
  displayName: text('display_name'),
  /**
   * 1 once the person has proved they control the address, by following an email
   * link or by signing in with Google. Access granted by email share only
   * attaches to a verified address, so an unverified one can never claim someone
   * else's invitation.
   */
  emailVerified: integer('email_verified').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  /**
   * Set when the person deletes their account. The row stays so their comments on
   * other people's artifacts keep their shape, shown as "deleted user" (Sprint 7).
   */
  deletedAt: text('deleted_at'),
  /**
   * Set for a person a host app signed in (migration 0021). Such an account is
   * keyed by (host, sub) in host_identities and never merged with another by
   * email; it belongs only to the workspaces it was given.
   */
  hostId: text('host_id'),
});

/**
 * Browser sessions. The cookie holds a random secret; only its hash is stored, so
 * a copy of the database is not a set of working sessions.
 */
export const authSessions = sqliteTable(
  'auth_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    /** Shown on the sessions page so a person can tell their devices apart. */
    label: text('label'),
    createdAt: text('created_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
    /** The workspace this browser is working in; switchable. Null: the person's default (0020). */
    workspaceId: text('workspace_id'),
    /** Set when a host app opened this session with a launch token (0021). */
    hostId: text('host_id'),
  },
  (table) => [index('auth_sessions_user_idx').on(table.userId)],
);

/**
 * A hosted assistant connected to this account: Claude on the web, ChatGPT, or
 * any MCP client that has no terminal.
 *
 * Connections, not tokens, own the artifacts an assistant publishes. A personal
 * MCP token points at its connection; later an OAuth grant will point at the same
 * connection while its own access token rotates hourly. Recording the connection
 * rather than the token is what keeps that history from being orphaned every time
 * the token changes.
 *
 * Never hard-deleted except when the account closes. Taking a connection away is
 * a soft revoke, so what it published keeps its recorded origin.
 */
export const mcpConnections = sqliteTable(
  'mcp_connections',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The product this connection is for, for example "Claude on the web". */
    label: text('label').notNull(),
    createdAt: text('created_at').notNull(),
    /** Set when the connection is revoked. Its tokens are revoked with it. */
    revokedAt: text('revoked_at'),
    /** Hard expiry ceiling when OAUTH_TOKEN_MAX_AGE_HOURS is configured; null means no hard cap. */
    expiresAt: text('expires_at'),
    /** Most recent authenticated MCP request on this connection. */
    lastSeenAt: text('last_seen_at'),
    /** Optional device metadata captured on MCP/OAuth login or request headers. */
    deviceId: text('device_id'),
    os: text('os'),
    hostname: text('hostname'),
    clientName: text('client_name'),
  },
  (table) => [index('mcp_connections_user_idx').on(table.userId)],
);

/**
 * Tokens an assistant uses, of two kinds.
 *
 * A `cli` token has a ninety-day expiry that slides forward on use, so an agent
 * that publishes regularly never gets logged out and one that goes quiet for a
 * quarter does. An `mcp` token has an absolute ninety-day expiry that never
 * slides: it sits in a third party's database, and one that renewed itself on the
 * attacker's own traffic would be a permanent credential.
 *
 * The kind is enforced in the authenticator itself, not in middleware routing:
 * the CLI check accepts only `cli`, the MCP check only `mcp`. An MCP token can
 * therefore never be accepted on the ordinary API, where it would reach
 * delete-artifact and close-account.
 */
export const apiTokens = sqliteTable(
  'api_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    /** 'cli' or 'mcp'. Existing tokens predate the column and are all CLI. */
    kind: text('kind').notNull().default('cli'),
    /** The connection an MCP token belongs to. Null for a CLI token. */
    connectionId: text('connection_id').references(() => mcpConnections.id, {
      onDelete: 'cascade',
    }),
    /**
     * The MCP resource this token is bound to, RFC 8707 style: exactly
     * `<baseUrl>/mcp` for an OAuth access token, so a token minted for another
     * instance is refused here. Null for a personal MCP token and every CLI
     * token, which carry no audience: they only exist on this instance to begin
     * with. The authenticator refuses a non-null value that is not our resource.
     */
    resource: text('resource'),
    /** Where this token lives, for example "Claude Code on bala's laptop". */
    label: text('label'),
    createdAt: text('created_at').notNull(),
    lastUsedAt: text('last_used_at'),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
    /** Optional device metadata captured on CLI login. */
    deviceId: text('device_id'),
    os: text('os'),
    hostname: text('hostname'),
    clientName: text('client_name'),
  },
  (table) => [index('api_tokens_user_idx').on(table.userId)],
);

/**
 * A client registered through dynamic client registration (RFC 7591).
 *
 * This is a connector's software, not a person: Claude on the web and ChatGPT
 * each register once and every user who connects through them shares the same
 * client. So there is no user on this row. Public clients only — the connector
 * screens hold no secret — which is why authentication rests entirely on the
 * exact redirect URI matching what was registered, and on PKCE.
 */
export const oauthClients = sqliteTable('oauth_clients', {
  /** The client_id handed back at registration and sent on every authorize. */
  id: text('id').primaryKey(),
  /** What the connector called itself. Shown on the consent page and used as the
   *  connection label, so a person revoking later sees the product name. */
  clientName: text('client_name').notNull(),
  /** The exact redirect URIs, as a JSON array of strings. An authorize request's
   *  redirect_uri must match one of these character for character. */
  redirectUris: text('redirect_uris').notNull(),
  createdAt: text('created_at').notNull(),
});

/**
 * An authorization code: the short-lived, single-use secret handed to the
 * browser at the end of consent and exchanged once for tokens.
 *
 * Bound to everything that must still hold at exchange — the client, the exact
 * redirect URI, the PKCE challenge, the person, and the resource the tokens will
 * carry — so a code stolen mid-flight cannot be redeemed by anyone else. The
 * connection is created at consent, so the code already knows which connection
 * its tokens will hang off; a replayed (already-spent) code revokes that whole
 * connection rather than merely being refused.
 */
export const oauthCodes = sqliteTable(
  'oauth_codes',
  {
    id: text('id').primaryKey(),
    /** SHA-256 of the code. The code itself is never stored. */
    codeHash: text('code_hash').notNull().unique(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The connection minted at consent. Tokens from this code hang off it, and
     *  a replay of the spent code revokes it entirely. */
    connectionId: text('connection_id')
      .notNull()
      .references(() => mcpConnections.id, { onDelete: 'cascade' }),
    /** The exact redirect the code was issued for; must match again at exchange. */
    redirectUri: text('redirect_uri').notNull(),
    /** The PKCE S256 challenge; the exchange must present a verifier that hashes to it. */
    codeChallenge: text('code_challenge').notNull(),
    /** The RFC 8707 resource, bound so the access token carries it as audience.
     *  Null when the client sent no resource parameter. */
    resource: text('resource'),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    /** Set the moment the code is redeemed. A second redemption is a replay. */
    usedAt: text('used_at'),
  },
  (table) => [index('oauth_codes_connection_idx').on(table.connectionId)],
);

/**
 * A refresh token, rotating and single-use.
 *
 * Every refresh mints a new access token and a new refresh token and retires the
 * one presented. Presenting a retired one again is treated as theft — the real
 * client and an attacker cannot both hold the latest token — and kills the whole
 * connection, with no grace period. That is the deliberate trade in the design:
 * strict rotation catches a leak as an event, at the cost of a rare reconnect
 * when a response is dropped in flight.
 */
export const oauthRefreshTokens = sqliteTable(
  'oauth_refresh_tokens',
  {
    id: text('id').primaryKey(),
    /** SHA-256 of the token. The token itself is never stored. */
    tokenHash: text('token_hash').notNull().unique(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => mcpConnections.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.id, { onDelete: 'cascade' }),
    /** Carried onto each new access token this family issues. */
    resource: text('resource'),
    createdAt: text('created_at').notNull(),
    /** Set when this token is spent by a rotation. A later use of a spent token
     *  is the reuse that kills the connection. */
    usedAt: text('used_at'),
    /** Set when the connection is revoked, so the family is dead even before any
     *  reuse. Distinguished from usedAt so revocation is not mistaken for theft. */
    revokedAt: text('revoked_at'),
  },
  (table) => [index('oauth_refresh_tokens_connection_idx').on(table.connectionId)],
);

/**
 * Sign-in codes: the six digits emailed to somebody who wants to sign in.
 * Single use and short lived, because an email sits in an inbox forever and a
 * code that works forever is a password that never expires.
 *
 * Six digits is only a million combinations, which is guessable if nothing stops
 * the guessing. `attempts` is what stops it: every guess against a code is
 * counted, and a code that has been guessed at too often is thrown away. There is
 * deliberately no unique index on code_hash, both because two addresses can hold
 * the same digits at the same time and because lookups are always by address.
 */
export const signInCodes = sqliteTable(
  'sign_in_codes',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    /** SHA-256 of the address and the code together. The digits are never stored. */
    codeHash: text('code_hash').notNull(),
    /** How many codes have been tried against this row, right or wrong. */
    attempts: integer('attempts').notNull().default(0),
    /** Where to send the person after signing in, so a shared link survives login. */
    redirectTo: text('redirect_to'),
    /**
     * What the code may be spent on: 'sign_in', or 'reader:<artifact id>' for a
     * reader proving their address to one link that requires verification. A
     * code is only ever accepted for its own purpose, so a code sent to read a
     * doc can never sign anybody in, and asking for one never cancels the other.
     */
    purpose: text('purpose').notNull().default('sign_in'),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    usedAt: text('used_at'),
  },
  (table) => [index('sign_in_codes_email_idx').on(table.email)],
);

/**
 * A published document. Holds the current content so viewing is a single read;
 * every past state also lives in artifact_versions.
 */
export const artifacts = sqliteTable(
  'artifacts',
  {
    id: text('id').primaryKey(),
    /** The unguessable part of the artifact's URL. */
    slug: text('slug').notNull().unique(),
    /**
     * Who published it. They are the only one who can change sharing, update or
     * delete it. Deleting the account deletes their artifacts with it.
     */
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /**
     * Which MCP connection published this. Null means it came from the CLI or the
     * web, which own nothing through a connection. An MCP connection may only edit
     * what it published, so every MCP tool filters on this. Set null if the
     * connection is ever hard-deleted, so the artifact survives its origin.
     */
    connectionId: text('connection_id').references(() => mcpConnections.id, {
      onDelete: 'set null',
    }),
    /**
     * 'markdown', 'html' or 'doc'. A doc's live state is its Y.Doc in
     * artifact_ydoc; `content` then holds a Markdown snapshot derived from it, so
     * titles, previews, quota, the CLI and MCP reads keep working unchanged.
     */
    type: text('type').notNull(),
    title: text('title').notNull(),
    /**
     * 1 when the publisher set the title explicitly. Updates re-derive the title
     * from the content unless it was set explicitly, which would otherwise
     * silently overwrite a title someone chose on purpose.
     */
    titleIsExplicit: integer('title_is_explicit').notNull().default(0),
    content: text('content').notNull(),
    /** UTF-8 byte length of `content`, maintained on write so quota checks avoid reading blobs (0033). */
    contentBytes: integer('content_bytes').notNull().default(0),
    /** Matches the highest version number in artifact_versions. Used for conflict detection. */
    currentVersion: integer('current_version').notNull().default(1),
    /**
     * 1 when anybody with the link can read it, signed in or not. Commenting
     * still needs an explicit share: a public artifact is readable by the world,
     * and a comment box open to the world is a different product.
     */
    isPublic: integer('is_public').notNull().default(0),
    /**
     * When access ends for everybody except the owner. Null means never.
     *
     * One deadline covers the whole artifact rather than one per share, so
     * "when does this link die" has a single answer. The owner is never subject
     * to it: expiry withdraws a link, it does not destroy a document.
     *
     * Only ever stamped when access is first granted, because an artifact
     * nobody else can reach has nothing to expire. That is what makes null
     * unambiguous afterwards: on an artifact that is already shared, null is a
     * deliberate "forever" rather than a value nobody has set yet.
     */
    expiresAt: text('expires_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),

    // --- Docs (migration 0014) ---------------------------------------------
    /**
     * 1 when a public link must verify the reader's email (a one-time code)
     * before the content is sent. For sensitive docs.
     */
    requireVerification: integer('require_verification').notNull().default(0),
    /** JSON array of email domains a verified reader must belong to. Null: any. */
    verifyDomains: text('verify_domains'),
    /** 1 to discourage copying and downloading. A deterrent, not a control. */
    blockCopy: integer('block_copy').notNull().default(0),
    /** The doc this one is a sub-page of. Sub-pages inherit their parent's sharing. */
    parentId: text('parent_id').references((): AnySQLiteColumn => artifacts.id, { onDelete: 'set null' }),
    /** An emoji shown above the title and in the sidebar. */
    icon: text('icon'),
    /** JSON: { fullWidth, smallText, font: 'sans'|'serif'|'mono', locked }. */
    pageSettings: text('page_settings'),
    /** What agents may do to this doc: 'suggest' (default) or 'direct'. */
    aiEditMode: text('ai_edit_mode').notNull().default('suggest'),

    // --- Workspaces (migration 0020) ---------------------------------------
    /** The workspace it belongs to. Only that workspace's members can reach it. */
    workspaceId: text('workspace_id').notNull().default('wsp_default'),
    /** Shared with every member of its workspace with this role; null when not. */
    workspaceRole: text('workspace_role'),

    // --- Teamspaces (migration 0030) ---------------------------------------
    /** When set, this artifact lives in a shared Teamspace rather than personal folders. */
    teamspaceId: text('teamspace_id'),
    /** Optional subfolder inside the Teamspace (must belong to the same teamspaceId). */
    teamspaceFolderId: text('teamspace_folder_id'),
  },
  (table) => [
    index('artifacts_updated_at_idx').on(table.updatedAt),
    index('artifacts_parent_idx').on(table.parentId),
    index('artifacts_workspace_idx').on(table.workspaceId, table.ownerId),
    index('artifacts_teamspace_idx').on(table.teamspaceId, table.teamspaceFolderId),
    index('artifacts_list_covering_idx').on(
      table.workspaceId,
      table.ownerId,
      table.updatedAt,
      table.id,
      table.slug,
      table.isPublic,
      table.expiresAt,
      table.type,
      table.title,
      table.currentVersion,
      table.createdAt,
      table.teamspaceId,
      table.teamspaceFolderId,
    ),
    index('artifacts_subpages_covering_idx')
      .on(
        table.workspaceId,
        table.createdAt,
        table.parentId,
        table.updatedAt,
        table.id,
        table.slug,
        table.ownerId,
        table.type,
        table.title,
        table.isPublic,
        table.expiresAt,
        table.icon,
        table.requireVerification,
        table.verifyDomains,
        table.workspaceRole,
        table.teamspaceId,
      )
      .where(sql`${table.parentId} IS NOT NULL`),
    index('artifacts_owner_usage_idx').on(table.ownerId, table.contentBytes, table.id),
  ],
);

/**
 * A person's star on an artifact.
 *
 * A star is one person's private bookmark, held against their account rather
 * than the artifact, so nobody else can tell what anybody has starred. It grants
 * nothing: you can only star what you can already see, and unstarring changes
 * only your own sidebar. The unique index makes starring the same thing twice a
 * no-op rather than two rows. Cascades on both sides, so closing an account or
 * deleting an artifact takes its stars with it.
 */
export const artifactStars = sqliteTable(
  'artifact_stars',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('artifact_stars_user_artifact_idx').on(table.userId, table.artifactId),
    index('artifact_stars_user_idx').on(table.userId),
  ],
);

/**
 * Sharing with a particular person.
 *
 * Held against the email address, not the account, because sharing with somebody
 * who has never signed in has to work. When they first sign in with a verified
 * address, the share attaches to their account (see userId below).
 */
export const artifactShares = sqliteTable(
  'artifact_shares',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** Always lowercased. */
    email: text('email').notNull(),
    /**
     * Filled in once somebody signs in with this address. Null means the
     * invitation is still waiting for them, which the sharing dialog shows.
     */
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** When the "shared with you" email went out. Null means it has not, so it can. */
    notifiedAt: text('notified_at'),
    /**
     * What this share lets them do: 'viewer' reads, 'commenter' also comments,
     * 'editor' also edits. Sharing, deleting and the AI setting stay with the
     * owner whatever the role. Shares made before roles existed are commenters,
     * which is exactly what a share meant then.
     */
    role: text('role').notNull().default('commenter'),
  },
  (table) => [
    index('artifact_shares_artifact_idx').on(table.artifactId),
    index('artifact_shares_email_idx').on(table.email),
  ],
);

/** Sharing with everybody at an email domain. */
export const artifactDomainShares = sqliteTable(
  'artifact_domain_shares',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** Always lowercased, never a public provider like gmail.com. */
    domain: text('domain').notNull(),
    /**
     * What this share lets them do: 'viewer' reads, 'commenter' also comments,
     * 'editor' also edits. Sharing, deleting and the AI setting stay with the
     * owner whatever the role. Shares made before roles existed are commenters,
     * which is exactly what a share meant then.
     */
    role: text('role').notNull().default('commenter'),
    createdAt: text('created_at').notNull(),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
  },
  (table) => [
    index('artifact_domain_shares_artifact_idx').on(table.artifactId),
    index('artifact_domain_shares_domain_idx').on(table.domain, table.artifactId),
  ],
);

/**
 * Every state an artifact has ever been in. Kept internally so an accidental
 * overwrite is recoverable and so comment anchors can be re-matched against the
 * previous content. Not exposed in the UI or the skill by design.
 */
export const artifactVersions = sqliteTable(
  'artifact_versions',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    type: text('type').notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    createdAt: text('created_at').notNull(),
    /** Why it was recorded: 'publish', 'idle', 'saved', 'restore', 'agent', 'ai'. */
    reason: text('reason'),
    /** Who it is credited to, when a person: a named "Save version" or a restore. */
    createdByUserId: text('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    /** A name given with "Save version". */
    label: text('label'),
  },
  (table) => [index('artifact_versions_artifact_idx').on(table.artifactId, table.version)],
);

/**
 * In-progress CLI sign-ins.
 *
 * The command line cannot receive a redirect, so signing in works the way a TV
 * app does: the CLI shows a short code, the person approves it in a browser they
 * are already signed into, and the CLI polls until it is approved.
 *
 * The short code is what a person reads and types. The device code is the long
 * secret the CLI holds and never shows, and only its hash is stored. Approving a
 * short code alone gets an attacker nothing without it.
 */
export const deviceCodes = sqliteTable(
  'device_codes',
  {
    id: text('id').primaryKey(),
    /** Hash of the long secret the CLI holds. */
    deviceCodeHash: text('device_code_hash').notNull().unique(),
    /** The short code shown to the person, like WXYZ-2345. */
    userCode: text('user_code').notNull().unique(),
    /** What the CLI called itself, shown on the approval screen. */
    label: text('label'),
    /** Optional device metadata captured on CLI device-flow start. */
    deviceId: text('device_id'),
    os: text('os'),
    hostname: text('hostname'),
    clientName: text('client_name'),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    /** Set when someone approves it in the browser. */
    approvedAt: text('approved_at'),
    approvedByUserId: text('approved_by_user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    /** Set once the CLI has collected its token, so it can never be collected twice. */
    claimedAt: text('claimed_at'),
    deniedAt: text('denied_at'),
  },
  (table) => [index('device_codes_user_code_idx').on(table.userCode)],
);

/**
 * A conversation about one artifact, at one place in it.
 *
 * Threads carry the position; comments carry what people said. Keeping them
 * apart is what makes one nesting level structural rather than a rule somebody
 * has to remember: a reply is just another comment on the same thread, and there
 * is nowhere for a reply to a reply to go.
 */
export const commentThreads = sqliteTable(
  'comment_threads',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),

    /** 'open' or 'resolved'. */
    status: text('status').notNull().default('open'),

    /**
     * Where the thread sits, as {kind, target, data} (see comments/anchor-model.ts).
     *
     * kind is one of document, heading (a quoted passage under a heading in
     * Markdown), element (HTML), block (doc), widget and datum (dashboards).
     * target is the stable id it hangs on, empty when there is none. data is
     * JSON for that kind: the quote and its occurrence, an element's path, tag
     * and words, a range inside a block, a data point's key.
     *
     * The anchor is kept as it was when a later version loses its place, so a
     * version that brings the passage, element or block back brings the thread
     * back too.
     */
    anchorKind: text('anchor_kind').notNull().default('document'),
    anchorTarget: text('anchor_target').notNull().default(''),
    anchorData: text('anchor_data').notNull().default('{}'),

    /**
     * Set to 1 when an element's id held but the words under it changed. The
     * thread keeps its place, and both readers and agents are shown what it
     * said then and what it says now.
     */
    anchorDrifted: integer('anchor_drifted').notNull().default(0),

    /**
     * Set to 1 when a later version could no longer find the thread's place.
     * The UI says so, because a comment that silently changes what it is about
     * is worse than one that admits it lost its place. Every positioned thread
     * is re-examined on every update, lost ones included, and this clears when
     * one is found.
     */
    anchorLost: integer('anchor_lost').notNull().default(0),

    /**
     * Where AI is in this thread: 'none', 'asked' (server AI is answering),
     * 'waiting_agent' (queued for a person's connected agent), 'answered'.
     */
    aiState: text('ai_state').notNull().default('none'),
    /** Whose agent a 'waiting_agent' thread is queued for. */
    aiForUserId: text('ai_for_user_id').references(() => users.id, { onDelete: 'set null' }),

    createdAt: text('created_at').notNull(),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    resolvedAt: text('resolved_at'),
    resolvedByUserId: text('resolved_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
  },
  (table) => [
    index('comment_threads_artifact_idx').on(table.artifactId),
    index('comment_threads_status_idx').on(table.artifactId, table.status),
    index('comment_threads_anchor_idx').on(table.artifactId, table.anchorKind, table.anchorTarget),
  ],
);

/** What somebody said. The first one on a thread starts it; the rest are replies. */
export const comments = sqliteTable(
  'comments',
  {
    id: text('id').primaryKey(),
    threadId: text('thread_id')
      .notNull()
      .references(() => commentThreads.id, { onDelete: 'cascade' }),

    /**
     * Null once the author deletes their account. Their words stay where they
     * are, shown as written by a deleted user, because removing them would tear
     * holes in conversations other people are still having.
     */
    authorId: text('author_id').references(() => users.id, { onDelete: 'set null' }),

    body: text('body').notNull(),

    /**
     * 'user', 'ai' (the server's model) or 'agent' (a person's connected agent,
     * credited to that person in authorId). Drives the distinct @AI styling.
     */
    authorKind: text('author_kind').notNull().default('user'),
    /** For an agent: what it calls itself, such as "Claude Code". */
    authorLabel: text('author_label'),

    createdAt: text('created_at').notNull(),
    /** Set when the author changes it. The UI marks an edited comment as edited. */
    editedAt: text('edited_at'),

    /**
     * Set when it is deleted. The row survives if replies came after it, so the
     * conversation keeps its shape and a reply never becomes an answer to
     * nothing. The body is not served once this is set.
     */
    deletedAt: text('deleted_at'),
  },
  (table) => [index('comments_thread_idx').on(table.threadId, table.createdAt)],
);

/**
 * Who a comment named.
 *
 * Stored when the comment is written, resolved against the people who could
 * actually be named at that moment. Working it out later by searching the text
 * would mean an address that becomes a user tomorrow silently turns into a
 * mention of something written today.
 */
export const commentMentions = sqliteTable(
  'comment_mentions',
  {
    id: text('id').primaryKey(),
    commentId: text('comment_id')
      .notNull()
      .references(() => comments.id, { onDelete: 'cascade' }),
    /** Always lowercased. Held even when there is no account yet. */
    email: text('email').notNull(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
  },
  (table) => [index('comment_mentions_comment_idx').on(table.commentId)],
);

/**
 * Somebody was named who cannot see the artifact.
 *
 * Raised when a person who does not own the artifact mentions an outsider. They
 * cannot grant access themselves, so the owner is asked. Until it is answered
 * the mention notification is held rather than sent, because telling somebody
 * they were mentioned on a document they cannot open is worse than saying
 * nothing.
 */
export const accessRequests = sqliteTable(
  'access_requests',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** The person who should get access. Lowercased. */
    email: text('email').notNull(),
    requestedByUserId: text('requested_by_user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    /** The comment that named them, so the held notification can be released. */
    commentId: text('comment_id').references(() => comments.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
    /** Set when the owner answers, either way. */
    decidedAt: text('decided_at'),
    granted: integer('granted'),
  },
  (table) => [index('access_requests_artifact_idx').on(table.artifactId)],
);

/**
 * Something happened that somebody should know about.
 *
 * One row per person per event, so marking one as read never affects anybody
 * else's, and so a person who joins later never sees things that happened
 * before they could have cared.
 */
export const notifications = sqliteTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    /**
     * 'share', 'mention', 'reply', 'access-request', 'comment', 'suggestion',
     * 'assigned', 'deleted', or 'permission-change'.
     */
    type: text('type').notNull(),

    /** Optional JSON payload (e.g. deleted doc title, folder name, permission detail). */
    detail: text('detail'),

    /** Whoever caused it. Null once their account is closed. */
    actorUserId: text('actor_user_id').references(() => users.id, { onDelete: 'set null' }),

    artifactId: text('artifact_id').references(() => artifacts.id, { onDelete: 'cascade' }),
    threadId: text('thread_id').references(() => commentThreads.id, { onDelete: 'cascade' }),
    commentId: text('comment_id').references(() => comments.id, { onDelete: 'cascade' }),

    createdAt: text('created_at').notNull(),
    readAt: text('read_at'),

    /**
     * 1 while this is waiting on something before it can be shown. A mention of
     * somebody who cannot see the artifact is held until the owner grants
     * access, and released then. Telling them first would be pointing at a door
     * they cannot open.
     */
    held: integer('held').notNull().default(0),
  },
  (table) => [
    index('notifications_user_idx').on(table.userId, table.createdAt),
    index('notifications_unread_idx').on(table.userId, table.readAt),
  ],
);

/**
 * A person's own folder. Folders are private filing, like stars, until the
 * owner shares one: then everybody it is shared with reaches every artifact
 * the owner owns and filed in it (or in a subfolder), with the role of their
 * share (migration 0026). Nested through parentId. Deleting a folder takes its
 * subfolders and their shares with it but never an artifact; the artifacts in
 * it simply become unfiled.
 */
export const folders = sqliteTable(
  'folders',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    parentId: text('parent_id').references((): AnySQLiteColumn => folders.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** One of a fixed set of glyph names, or null for the plain folder. */
    icon: text('icon'),
    /** A colour key from a fixed palette, or null. */
    color: text('color'),
    /** Sort order among siblings. Gaps are fine; reordering rewrites a sibling set. */
    position: integer('position').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    /** The workspace it files things in (migration 0020). */
    workspaceId: text('workspace_id').notNull().default('wsp_default'),
    /** 1: every artifact the owner filed in it is readable by anybody with its link. */
    isPublic: integer('is_public').notNull().default(0),
    /** When the folder's grants stop counting. Null means never. */
    expiresAt: text('expires_at'),
    /** The role every member of its workspace gets, or null when not shared that way. */
    workspaceRole: text('workspace_role'),
  },
  (table) => [index('folders_user_idx').on(table.userId, table.parentId)],
);

/**
 * Sharing a folder with a person, by address, like artifact_shares. Grants the
 * role on every artifact the folder's owner owns and filed in it or below it.
 */
export const folderShares = sqliteTable(
  'folder_shares',
  {
    id: text('id').primaryKey(),
    folderId: text('folder_id')
      .notNull()
      .references(() => folders.id, { onDelete: 'cascade' }),
    /** Always lowercased. */
    email: text('email').notNull(),
    /** Filled in once somebody signs in with this address. */
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('viewer'),
    createdAt: text('created_at').notNull(),
    createdByUserId: text('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    notifiedAt: text('notified_at'),
  },
  (table) => [
    uniqueIndex('folder_shares_folder_email_idx').on(table.folderId, table.email),
    index('folder_shares_email_idx').on(table.email),
  ],
);

/** Sharing a folder with everybody at an email domain. */
export const folderDomainShares = sqliteTable(
  'folder_domain_shares',
  {
    id: text('id').primaryKey(),
    folderId: text('folder_id')
      .notNull()
      .references(() => folders.id, { onDelete: 'cascade' }),
    /** Always lowercased, never a public provider like gmail.com. */
    domain: text('domain').notNull(),
    role: text('role').notNull().default('viewer'),
    createdAt: text('created_at').notNull(),
    createdByUserId: text('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    uniqueIndex('folder_domain_shares_folder_domain_idx').on(table.folderId, table.domain),
    index('folder_domain_shares_domain_idx').on(table.domain),
  ],
);

/**
 * Which folder a person filed an artifact in. One folder per person per
 * artifact, so the unique index is on (user, artifact). Filing needs only view
 * access and grants nothing.
 */
export const folderItems = sqliteTable(
  'folder_items',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    folderId: text('folder_id')
      .notNull()
      .references(() => folders.id, { onDelete: 'cascade' }),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('folder_items_user_artifact_idx').on(table.userId, table.artifactId),
    index('folder_items_folder_idx').on(table.folderId),
  ],
);

/**
 * A stored file: an image, video or attachment used by an artifact. The bytes
 * live on disk, content-addressed by sha256, so the same file uploaded twice is
 * stored once. A row belongs to one artifact and is served under that
 * artifact's access rules. It counts toward the owner's storage quota.
 */
export const assets = sqliteTable(
  'assets',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** Whoever uploaded it. Set null if they close their account; the artifact keeps the file. */
    uploadedByUserId: text('uploaded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    contentType: text('content_type').notNull(),
    bytes: integer('bytes').notNull(),
    sha256: text('sha256').notNull(),
    /** The name it was uploaded with, for downloads. Never used as a path. */
    filename: text('filename'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('assets_artifact_idx').on(table.artifactId),
    index('assets_sha256_idx').on(table.sha256),
  ],
);

/**
 * The live collaborative state of a doc: a compacted Yjs update. This is the
 * doc's source of truth; artifacts.content is derived from it.
 */
export const artifactYdocs = sqliteTable('artifact_ydoc', {
  artifactId: text('artifact_id')
    .primaryKey()
    .references(() => artifacts.id, { onDelete: 'cascade' }),
  state: blob('state', { mode: 'buffer' }).notNull(),
  updatedAt: text('updated_at').notNull(),
});

export type UserRow = typeof users.$inferSelect;
export type NotificationRow = typeof notifications.$inferSelect;
export type CommentMentionRow = typeof commentMentions.$inferSelect;
export type AccessRequestRow = typeof accessRequests.$inferSelect;
export type CommentThreadRow = typeof commentThreads.$inferSelect;
export type CommentRow = typeof comments.$inferSelect;
export type DeviceCodeRow = typeof deviceCodes.$inferSelect;
export type ArtifactShareRow = typeof artifactShares.$inferSelect;
export type ArtifactStarRow = typeof artifactStars.$inferSelect;
export type ArtifactDomainShareRow = typeof artifactDomainShares.$inferSelect;
export type AuthSessionRow = typeof authSessions.$inferSelect;
export type ApiTokenRow = typeof apiTokens.$inferSelect;
export type McpConnectionRow = typeof mcpConnections.$inferSelect;
export type OAuthClientRow = typeof oauthClients.$inferSelect;
export type OAuthCodeRow = typeof oauthCodes.$inferSelect;
export type OAuthRefreshTokenRow = typeof oauthRefreshTokens.$inferSelect;
export type SignInCodeRow = typeof signInCodes.$inferSelect;
export type ArtifactRow = typeof artifacts.$inferSelect;
export type ArtifactVersionRow = typeof artifactVersions.$inferSelect;
export type FolderRow = typeof folders.$inferSelect;
export type FolderItemRow = typeof folderItems.$inferSelect;
export type FolderShareRow = typeof folderShares.$inferSelect;
export type FolderDomainShareRow = typeof folderDomainShares.$inferSelect;
export type AssetRow = typeof assets.$inferSelect;
export type ArtifactYdocRow = typeof artifactYdocs.$inferSelect;

// ---------------------------------------------------------------------------
// Docs, part two (migration 0014)
// ---------------------------------------------------------------------------

/** An emoji reaction on a comment, one per person per emoji. */
export const commentReactions = sqliteTable(
  'comment_reactions',
  {
    id: text('id').primaryKey(),
    commentId: text('comment_id')
      .notNull()
      .references(() => comments.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    emoji: text('emoji').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('comment_reactions_unique').on(table.commentId, table.userId, table.emoji)],
);

/**
 * Templates a person saved from their own docs. Built-in templates ship as
 * files with the server and are never rows here.
 */
export const templates = sqliteTable(
  'templates',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    /** Extended Markdown, with {{field}} placeholders. */
    body: text('body').notNull(),
    /** 'doc', or 'deck' whose body is a deck snapshot (migration 0025). */
    kind: text('kind').notNull().default('doc'),
    /** JSON array of { key, label, hint? }. */
    fields: text('fields').notNull().default('[]'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    /** The workspace it was saved in (migration 0020). */
    workspaceId: text('workspace_id').notNull().default('wsp_default'),
  },
  (table) => [index('templates_owner_idx').on(table.ownerId)],
);

/** Which docs link to which, kept from each doc's content. Feeds backlinks. */
export const docLinks = sqliteTable(
  'doc_links',
  {
    sourceId: text('source_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    targetId: text('target_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.sourceId, table.targetId] }),
    index('doc_links_target_idx').on(table.targetId),
  ],
);

/** Readers who proved their email to open a link that requires it. */
export const verifiedReads = sqliteTable(
  'verified_reads',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    verifiedAt: text('verified_at').notNull(),
    lastOpenedAt: text('last_opened_at').notNull(),
    openCount: integer('open_count').notNull().default(1),
  },
  (table) => [uniqueIndex('verified_reads_unique').on(table.artifactId, table.email)],
);

/**
 * A verified reader's pass for one artifact: a cookie, stored hashed, so they
 * are not asked for a code on every visit.
 */
export const readerPasses = sqliteTable(
  'reader_passes',
  {
    tokenHash: text('token_hash').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (table) => [index('reader_passes_artifact_idx').on(table.artifactId)],
);

/** Instance-wide settings an admin changes at runtime, such as the AI key. */
export const instanceSettings = sqliteTable('instance_settings', {
  key: text('key').primaryKey(),
  /** JSON. Secrets are stored encrypted with the session secret. */
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/** One row per server AI call, for limits and for showing people their use. */
export const aiUsage = sqliteTable(
  'ai_usage',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    artifactId: text('artifact_id').references(() => artifacts.id, { onDelete: 'set null' }),
    /** 'ask', 'comment', 'template_fill', 'draft'. */
    feature: text('feature').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('ai_usage_user_idx').on(table.userId, table.createdAt)],
);

export type CommentReactionRow = typeof commentReactions.$inferSelect;
export type TemplateRow = typeof templates.$inferSelect;
export type DocLinkRow = typeof docLinks.$inferSelect;
export type VerifiedReadRow = typeof verifiedReads.$inferSelect;
export type ReaderPassRow = typeof readerPasses.$inferSelect;
export type InstanceSettingRow = typeof instanceSettings.$inferSelect;
export type AiUsageRow = typeof aiUsage.$inferSelect;

// ---------------------------------------------------------------------------
// Foundation for more artifact types (DASHBOARDS_PRD.md §0)
// ---------------------------------------------------------------------------

/**
 * Stored bytes, content-addressed by sha256: an uploaded image, an imported
 * file, a dataset version. Kept once however many artifacts use it, and only
 * while some retained reference (blob_refs) points at it.
 */
export const blobs = sqliteTable('blobs', {
  sha256: text('sha256').primaryKey(),
  bytes: integer('bytes').notNull(),
  contentType: text('content_type').notNull(),
  createdAt: text('created_at').notNull(),
});

/**
 * Who uses a blob: one artifact, for one purpose, as of one version. The orphan
 * sweep keeps a blob while any retained reference points at it, and what is
 * retained is decided per kind (see blobs/service.ts): uploads stay while their
 * artifact does; dataset versions follow their own retention rule.
 */
export const blobRefs = sqliteTable(
  'blob_refs',
  {
    id: text('id').primaryKey(),
    blobSha256: text('blob_sha256')
      .notNull()
      .references(() => blobs.sha256, { onDelete: 'cascade' }),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    /** 'asset' (an upload), 'import' (an imported file), 'dataset' (a dataset version). */
    kind: text('kind').notNull(),
    /** What it is within the artifact: the asset id, the dataset id. */
    refId: text('ref_id').notNull(),
    /** The artifact version that used it. 0 when it is not tied to a version. */
    version: integer('version').notNull().default(0),
    /** 1 when a labelled version uses it, so retention never lets it expire. */
    pinned: integer('pinned').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('blob_refs_unique').on(table.artifactId, table.kind, table.refId, table.version, table.blobSha256),
    index('blob_refs_blob_idx').on(table.blobSha256),
  ],
);

/**
 * Batches of ops already applied, by the key the caller sent, so a retried
 * call is a no-op that answers what the first one did. Kept for a day.
 */
export const opIdempotency = sqliteTable(
  'op_idempotency',
  {
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    /** A fingerprint of the request, so the same key with different ops is refused. */
    requestHash: text('request_hash').notNull(),
    /** The JSON response the first call got. */
    response: text('response').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.artifactId, table.userId, table.key] }),
    index('op_idempotency_created_idx').on(table.createdAt),
  ],
);

/**
 * The webhook outbox. Written in the same transaction as the change that
 * caused the event, so a deploy mid-request never drops a delivery; a worker
 * sends from here, records each attempt, and retries with backoff.
 */
export const webhookDeliveries = sqliteTable(
  'webhook_deliveries',
  {
    id: text('id').primaryKey(),
    /** The event's id, sent with every attempt so the receiver can de-duplicate. */
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    /** Which configured endpoint this delivery is for. */
    endpointId: text('endpoint_id').notNull(),
    url: text('url').notNull(),
    /** The JSON body, exactly as it is signed and sent. */
    payload: text('payload').notNull(),
    /** 'pending', 'delivered' or 'failed' (gave up). */
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: text('next_attempt_at').notNull(),
    lastStatus: integer('last_status'),
    lastError: text('last_error'),
    createdAt: text('created_at').notNull(),
    deliveredAt: text('delivered_at'),
  },
  (table) => [
    index('webhook_deliveries_due_idx').on(table.status, table.nextAttemptAt),
    index('webhook_deliveries_endpoint_idx').on(table.endpointId, table.createdAt),
  ],
);

export type BlobRow = typeof blobs.$inferSelect;
export type BlobRefRow = typeof blobRefs.$inferSelect;
export type OpIdempotencyRow = typeof opIdempotency.$inferSelect;
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;

// ---------------------------------------------------------------------------
// Dashboards (DASHBOARDS_PRD.md §1–§3; migration 0019)
// ---------------------------------------------------------------------------

/**
 * A dashboard's dataset, one row per (dashboard, dataset id). Its versions are
 * dataset_versions; which one is current is the structure's pointer (in the
 * Y.Doc). `latest_version` only grows, so a version number is never reused,
 * even after a restore points the structure back at an older one.
 */
export const datasets = sqliteTable(
  'datasets',
  {
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    datasetId: text('dataset_id').notNull(),
    name: text('name').notNull(),
    /** 'shared' or 'per_viewer'. */
    access: text('access').notNull().default('shared'),
    latestVersion: integer('latest_version').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.artifactId, table.datasetId] })],
);

/**
 * One immutable version of a dataset. Its rows are a gzipped JSON blob
 * ({schema, rows}) in the blob store; references to it are recorded per
 * artifact version in blob_refs (kind 'dataset', ref_id 'd:id@version').
 *
 * `state`: 'stored' (rows in the blob; a null blob then means the data
 * expired and was swept), 'per_viewer' (never any rows), 'dropped' (rows
 * removed when the dataset became per_viewer), 'expired' (a restore pointed
 * at data that had already expired).
 */
export const datasetVersions = sqliteTable(
  'dataset_versions',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    datasetId: text('dataset_id').notNull(),
    version: integer('version').notNull(),
    /** JSON Column[]. */
    schema: text('schema').notNull(),
    rowCount: integer('row_count').notNull().default(0),
    /** Uncompressed JSON size of the rows. */
    bytes: integer('bytes').notNull().default(0),
    asOf: text('as_of'),
    access: text('access').notNull().default('shared'),
    /** JSON DataSource, for pull refreshes. */
    source: text('source'),
    key: text('key'),
    blobSha256: text('blob_sha256').references(() => blobs.sha256, { onDelete: 'set null' }),
    state: text('state').notNull().default('stored'),
    createdByUserId: text('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('dataset_versions_unique').on(table.artifactId, table.datasetId, table.version),
    index('dataset_versions_blob_idx').on(table.blobSha256),
  ],
);

export type DatasetRow = typeof datasets.$inferSelect;
export type DatasetVersionRow = typeof datasetVersions.$inferSelect;

// ---------------------------------------------------------------------------
// Workspaces, host apps and workspace webhooks (DASHBOARDS_PRD.md §4, §7;
// migrations 0020 to 0022)
// ---------------------------------------------------------------------------

/**
 * A tenant inside the instance. Artifacts, folders and templates belong to
 * one; people belong to several and work in one at a time. A standalone
 * install has one default workspace with open membership: every account that
 * signed in directly (not through a host) is a member.
 */
export const workspaces = sqliteTable('workspaces', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** 1 for the instance's default workspace. Exactly one row. */
  isDefault: integer('is_default').notNull().default(0),
  /** 1: every account that signed in directly is a member without a row. */
  openMembership: integer('open_membership').notNull().default(0),
  /** 0: nothing in this workspace can be made public. */
  allowPublic: integer('allow_public').notNull().default(1),
  /** Default workspace-wide role stamped onto newly created artifacts ('viewer' | 'commenter' | 'editor' | null). */
  defaultShareRole: text('default_share_role'),
  /** JSON array of lowercase email domains whose direct users automatically belong to this workspace. */
  autoJoinDomains: text('auto_join_domains'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/** Who belongs to a workspace, as 'member' or 'admin'. */
export const workspaceMembers = sqliteTable(
  'workspace_members',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId] }),
    index('workspace_members_user_idx').on(table.userId),
  ],
);

/**
 * A product registered by an instance admin to sign its people in and act for
 * them. Lists are JSON arrays; the role map is a JSON object from a host role
 * (or '*') to a workspace role.
 */
export const hostApps = sqliteTable('host_apps', {
  /** The host_id: what it puts in `iss`. */
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** Where its signing keys are published (preferred). */
  jwksUrl: text('jwks_url'),
  /** An uploaded public key: a JWK (JSON) or a PEM. ES256 or EdDSA. */
  publicKey: text('public_key'),
  /** HS256 shared secret, encrypted. Only honoured with the dev flag. */
  hs256Secret: text('hs256_secret'),
  allowedWorkspaces: text('allowed_workspaces').notNull().default('[]'),
  allowedOrigins: text('allowed_origins').notNull().default('[]'),
  /** Where pull refreshes go (§5). Stored for that lane. */
  dataEndpoint: text('data_endpoint'),
  scopes: text('scopes').notNull().default('[]'),
  roleMap: text('role_map').notNull().default('{}'),
  /** The logical datasets its data endpoint serves: name → { description?, params (JSON Schema) }. */
  datasets: text('datasets').notNull().default('{}'),
  /** 1: people who did not sign in through this host may pull its data too (sent as sub "oa:<user id>"). */
  allowOaViewers: integer('allow_oa_viewers').notNull().default(0),
  disabledAt: text('disabled_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/** A host's person: (host, sub) is the identity, never the email. */
export const hostIdentities = sqliteTable(
  'host_identities',
  {
    hostId: text('host_id')
      .notNull()
      .references(() => hostApps.id, { onDelete: 'cascade' }),
    sub: text('sub').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The address the host gave, for display only. Never used to sign in. */
    email: text('email'),
    name: text('name'),
    createdAt: text('created_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.hostId, table.sub] }),
    uniqueIndex('host_identities_user_idx').on(table.userId),
  ],
);

/** Every assertion and launch token id seen, kept until it expires: single use. */
export const hostJtis = sqliteTable(
  'host_jtis',
  {
    hostId: text('host_id').notNull(),
    jti: text('jti').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.hostId, table.jti] }), index('host_jtis_expires_idx').on(table.expiresAt)],
);

/** A 15-minute access token minted by client credentials for one host user. */
export const hostAccessTokens = sqliteTable(
  'host_access_tokens',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    hostId: text('host_id')
      .notNull()
      .references(() => hostApps.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id').notNull(),
    /** JSON array of host scopes this token carries. */
    scopes: text('scopes').notNull().default('[]'),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
    /** Optional device metadata captured on CLI login. */
    deviceId: text('device_id'),
    os: text('os'),
    hostname: text('hostname'),
    clientName: text('client_name'),
  },
  (table) => [
    uniqueIndex('host_access_tokens_hash_idx').on(table.tokenHash),
    index('host_access_tokens_user_idx').on(table.hostId, table.userId),
  ],
);

/** A workspace's webhook endpoint. The secret is stored encrypted. */
export const webhookEndpoints = sqliteTable(
  'webhook_endpoints',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    secret: text('secret').notNull(),
    /** JSON array of event names, or ["*"]. */
    events: text('events').notNull().default('["*"]'),
    active: integer('active').notNull().default(1),
    description: text('description'),
    /** The host this endpoint belongs to, when a host registered it: its scopes shape payloads. */
    hostId: text('host_id'),
    createdByUserId: text('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('webhook_endpoints_workspace_idx').on(table.workspaceId)],
);

export type WorkspaceRow = typeof workspaces.$inferSelect;
export type WorkspaceMemberRow = typeof workspaceMembers.$inferSelect;
export type HostAppRow = typeof hostApps.$inferSelect;
export type HostIdentityRow = typeof hostIdentities.$inferSelect;
export type HostAccessTokenRow = typeof hostAccessTokens.$inferSelect;
export type WebhookEndpointRow = typeof webhookEndpoints.$inferSelect;

/**
 * A company's look, kept once and applied to docs: name and details for a
 * letterhead, a logo, a colour, a font, and footer and watermark text.
 *
 * Owned by a person, inside one workspace. An admin can share one with the
 * whole workspace. Applying a brand copies it into the doc's page settings,
 * so editing a brand later never rewrites docs already sent.
 */
export const brands = sqliteTable(
  'brands',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** 1: every member of the workspace can apply it. Set by a workspace admin. */
    shared: integer('shared').notNull().default(0),
    name: text('name').notNull(),
    tagline: text('tagline').notNull().default(''),
    address: text('address').notNull().default(''),
    contact: text('contact').notNull().default(''),
    website: text('website').notNull().default(''),
    color: text('color').notNull().default('#3141F5'),
    font: text('font').notNull().default('sans'),
    headerStyle: text('header_style').notNull().default('modern'),
    footerText: text('footer_text').notNull().default(''),
    watermarkText: text('watermark_text').notNull().default(''),
    /** A raster logo (PNG, JPEG, WebP or GIF), small enough to keep in the row. */
    logo: blob('logo', { mode: 'buffer' }),
    logoType: text('logo_type'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('brands_workspace_idx').on(table.workspaceId), index('brands_owner_idx').on(table.ownerId)],
);

export type BrandRow = typeof brands.$inferSelect;

/**
 * Privacy-preserving daily count of signed-out visits to the landing page (`GET /`).
 * Stores only the UTC calendar day and an aggregate integer: no cookies, no IP
 * addresses, no user agents, no per-visitor records.
 */
export const landingViews = sqliteTable('landing_views', {
  /** UTC day, YYYY-MM-DD. */
  day: text('day').primaryKey(),
  views: integer('views').notNull().default(0),
});

export type LandingViewRow = typeof landingViews.$inferSelect;

// ---------------------------------------------------------------------------
// Teamspaces (migration 0030)
// ---------------------------------------------------------------------------

/**
 * Shared spaces in the sidebar where every folder and artifact inside is
 * shared across the team by default — no workspace switching required.
 */
export const teamspaces = sqliteTable(
  'teamspaces',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .default('wsp_default')
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    icon: text('icon'),
    color: text('color'),
    /** Role granted to auto-join domain members ('viewer' | 'commenter' | 'editor'). */
    defaultRole: text('default_role').notNull().default('editor'),
    /** Optional verified org email domain whose users automatically belong to this Teamspace. */
    autoJoinDomain: text('auto_join_domain'),
    /** 0: artifacts inside this Teamspace cannot be made public. */
    allowPublic: integer('allow_public').notNull().default(1),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('teamspaces_workspace_idx').on(table.workspaceId),
    index('teamspaces_auto_join_idx').on(table.autoJoinDomain),
  ],
);

export type TeamspaceRow = typeof teamspaces.$inferSelect;

/** Explicit Teamspace members and pending invites (claimed on sign-in). */
export const teamspaceMembers = sqliteTable(
  'teamspace_members',
  {
    id: text('id').primaryKey(),
    teamspaceId: text('teamspace_id')
      .notNull()
      .references(() => teamspaces.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    /** 'admin' | 'editor' | 'commenter' | 'viewer'. */
    role: text('role').notNull().default('editor'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('teamspace_members_ts_email_unique').on(table.teamspaceId, table.email),
    index('teamspace_members_user_idx').on(table.userId),
    index('teamspace_members_email_idx').on(table.email),
  ],
);

export type TeamspaceMemberRow = typeof teamspaceMembers.$inferSelect;

/** Canonical shared subfolder tree inside a Teamspace. */
export const teamspaceFolders = sqliteTable(
  'teamspace_folders',
  {
    id: text('id').primaryKey(),
    teamspaceId: text('teamspace_id')
      .notNull()
      .references(() => teamspaces.id, { onDelete: 'cascade' }),
    parentId: text('parent_id'),
    name: text('name').notNull(),
    icon: text('icon'),
    color: text('color'),
    position: integer('position').notNull().default(0),
    isPublic: integer('is_public').notNull().default(0),
    expiresAt: text('expires_at'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('teamspace_folders_ts_idx').on(table.teamspaceId, table.parentId, table.position)],
);

export type TeamspaceFolderRow = typeof teamspaceFolders.$inferSelect;

/** Sharing a Teamspace folder with a named person (e.g. external guest or non-member). */
export const teamspaceFolderShares = sqliteTable(
  'teamspace_folder_shares',
  {
    id: text('id').primaryKey(),
    folderId: text('folder_id')
      .notNull()
      .references(() => teamspaceFolders.id, { onDelete: 'cascade' }),
    /** Always lowercased. */
    email: text('email').notNull(),
    /** Filled in once somebody signs in with this address. */
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('viewer'),
    createdAt: text('created_at').notNull(),
    createdByUserId: text('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    notifiedAt: text('notified_at'),
  },
  (table) => [
    uniqueIndex('teamspace_folder_shares_folder_email_idx').on(table.folderId, table.email),
    index('teamspace_folder_shares_email_idx').on(table.email),
  ],
);

/** Sharing a Teamspace folder with everybody at an email domain. */
export const teamspaceFolderDomainShares = sqliteTable(
  'teamspace_folder_domain_shares',
  {
    id: text('id').primaryKey(),
    folderId: text('folder_id')
      .notNull()
      .references(() => teamspaceFolders.id, { onDelete: 'cascade' }),
    /** Always lowercased, never a public provider like gmail.com. */
    domain: text('domain').notNull(),
    role: text('role').notNull().default('viewer'),
    createdAt: text('created_at').notNull(),
    createdByUserId: text('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    uniqueIndex('teamspace_folder_domain_shares_folder_domain_idx').on(table.folderId, table.domain),
    index('teamspace_folder_domain_shares_domain_idx').on(table.domain),
  ],
);

export type TeamspaceFolderShareRow = typeof teamspaceFolderShares.$inferSelect;
export type TeamspaceFolderDomainShareRow = typeof teamspaceFolderDomainShares.$inferSelect;

/**
 * Workspace-scoped external Data Connections (HTTP APIs, internal metrics, etc.).
 * Dashboards reference a connection by id + relative resource path, never raw URLs or secrets.
 */
export const dataConnections = sqliteTable(
  'data_connections',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    teamspaceId: text('teamspace_id').references(() => teamspaces.id, { onDelete: 'set null' }),
    /** 'http' | 'internal_metrics'. */
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    baseUrl: text('base_url'),
    /** 'none' | 'bearer' | 'header'. */
    authType: text('auth_type').notNull().default('none'),
    authHeader: text('auth_header'),
    /** Versioned AES-256-GCM encrypted secret (never returned by list/get APIs). */
    secretEnc: text('secret_enc'),
    configJson: text('config_json').notNull().default('{}'),
    /** 'active' | 'disabled'. */
    status: text('status').notNull().default('active'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('data_connections_workspace_idx').on(table.workspaceId, table.status),
    index('data_connections_teamspace_idx').on(table.teamspaceId),
  ],
);

export type DataConnectionRow = typeof dataConnections.$inferSelect;

/** Durable history & in-flight lease records for dashboard dataset syncs. */
export const datasetSyncRuns = sqliteTable(
  'dataset_sync_runs',
  {
    id: text('id').primaryKey(),
    artifactId: text('artifact_id')
      .notNull()
      .references(() => artifacts.id, { onDelete: 'cascade' }),
    datasetId: text('dataset_id').notNull(),
    connectionId: text('connection_id').references(() => dataConnections.id, { onDelete: 'set null' }),
    /** 'manual' | 'scheduled'. */
    trigger: text('trigger').notNull(),
    /** 'running' | 'ok' | 'error'. */
    status: text('status').notNull(),
    rowCount: integer('row_count'),
    version: integer('version'),
    errorMessage: text('error_message'),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
  },
  (table) => [
    index('dataset_sync_runs_lookup_idx').on(table.artifactId, table.datasetId, table.startedAt),
    index('dataset_sync_runs_status_idx').on(table.status, table.startedAt),
  ],
);

export type DatasetSyncRunRow = typeof datasetSyncRuns.$inferSelect;
