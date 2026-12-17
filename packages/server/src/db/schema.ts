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
  },
  (table) => [
    index('artifacts_updated_at_idx').on(table.updatedAt),
    index('artifacts_parent_idx').on(table.parentId),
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
  (table) => [index('artifact_domain_shares_artifact_idx').on(table.artifactId)],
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
     * 'document' for a comment about the artifact as a whole, 'text' for a
     * passage in a Markdown document, 'element' for an element in an HTML one.
     *
     * The two positioned kinds differ because the documents differ. Rendered
     * Markdown text is near enough its own source, so a passage can be found by
     * matching it. HTML is not like that, so an HTML comment holds on to an
     * element and is resolved against the source (see comments/html-source.ts).
     */
    anchorKind: text('anchor_kind').notNull().default('document'),

    /**
     * Which heading the passage sits under, by the id in the rendered page.
     * Null for a passage before any heading, and for document-level threads.
     */
    anchorHeadingId: text('anchor_heading_id'),

    /**
     * The exact text that was selected.
     *
     * For a Markdown passage this is matched literally on re-publish. For an
     * HTML element it is never matched against anything — it is what the reader
     * chose, kept as they left it, and shown to people. Verification uses
     * `anchorElementText`, which moves; this does not.
     */
    anchorSnippet: text('anchor_snippet'),

    /**
     * The id attribute of the element an HTML comment sits on.
     *
     * The one handle that survives an agent rewriting the page around it, which
     * is why the tools ask agents to put ids on blocks and keep them. Null when
     * the page gave us nothing to hold on to, or repeated an id, in which case
     * the path below is all there is.
     */
    anchorElementId: text('anchor_element_id'),

    /**
     * Child indices among element siblings, from the document element down, as
     * `0/1/2/0`. Tag names are deliberately not in it: an index says nothing
     * about tag casing, SVG local names, or the tbody a parser inserts.
     */
    anchorElementPath: text('anchor_element_path'),

    /** The element's tag. A cheap sanity check, and it reads well in the output. */
    anchorElementTag: text('anchor_element_tag'),

    /**
     * The element's own text when we last found it, capped.
     *
     * Only ever used to verify that a path match landed on the same element.
     * Refreshed every time the id match succeeds, so a page that later drops the
     * id can still be matched by path against what the element says *now* rather
     * than what it said when the comment was written.
     */
    anchorElementText: text('anchor_element_text'),

    /**
     * Set to 1 when the element's id held but the words under it changed.
     *
     * The thread keeps its place: an agent rewriting that text is usually the fix
     * that was asked for, and dropping the thread the moment the work was done
     * would be a strange thing to build. But a kept id is evidence of identity
     * and not proof of it — agents reuse `section-1` for entirely new subject
     * matter — so the reader and the agent are both shown what it said then and
     * what it says now, instead of being quietly told the comment is about text
     * it was never about.
     */
    anchorDrifted: integer('anchor_drifted').notNull().default(0),

    /**
     * Which occurrence of that snippet within its section, counting from zero.
     * Without this, a comment on the second "See above" would re-attach to the
     * first one after an edit.
     */
    anchorOccurrence: integer('anchor_occurrence'),

    /**
     * Set to 1 when a re-publish could no longer find the passage or the element.
     * The UI says so, because a comment that silently changes what it is about is
     * worse than one that admits it lost its place.
     *
     * The anchor columns are kept as they were rather than cleared. Losing a
     * place must not be one-way: an agent that drops an id in one version and
     * puts it back in the next should get the thread back, and it cannot if we
     * threw away what we were looking for. Every positioned thread is re-examined
     * on every update, lost ones included, and this clears when one is found.
     */
    anchorLost: integer('anchor_lost').notNull().default(0),

    /**
     * For a doc: the block the comment is on, by its stable id, and the
     * character range inside that block's text (null for the whole block).
     * anchorKind is 'block' for these.
     */
    anchorBlockId: text('anchor_block_id'),
    anchorFrom: integer('anchor_from'),
    anchorTo: integer('anchor_to'),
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

    /** 'share', 'mention', 'reply' or 'access-request'. */
    type: text('type').notNull(),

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
 * A person's own folder. Folders are private filing, like stars: they never
 * grant or reveal anything, and nobody else sees them. Nested through parentId.
 * Deleting a folder takes its subfolders with it but never an artifact; the
 * artifacts in it simply become unfiled.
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
  },
  (table) => [index('folders_user_idx').on(table.userId, table.parentId)],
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
    /** JSON array of { key, label, hint? }. */
    fields: text('fields').notNull().default('[]'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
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
