/**
 * The written-down API.
 *
 * The HTTP API is the product's contract. Anybody can build their own client
 * against it, which means the description has to be true, and staying true
 * cannot depend on somebody remembering. So this file lists the endpoints, and a
 * test walks the routes the server actually registered and fails if the two
 * disagree in either direction.
 *
 * Written by hand rather than generated from decorators: a spec derived from the
 * code says whatever the code says, including the parts that are wrong. This one
 * is a statement of intent that the code is checked against.
 */

import type { ZodType } from 'zod';
import { jsonSchemaOf } from '../schema/zod.js';
import { DOC_OPS_REQUEST_DOCUMENTED } from '../schema/requests.js';
import { DASHBOARD_API_OPERATIONS } from '../dashboards/openapi.js';
import { DECK_API_OPERATIONS } from '../decks/openapi.js';
import { SHEET_API_OPERATIONS } from '../sheets/openapi.js';
import { PDF_API_OPERATIONS } from '../pdfs/openapi.js';
import { WORKSPACE_API_OPERATIONS } from '../workspaces/openapi.js';
import { TEAMSPACE_API_OPERATIONS } from '../teamspaces/openapi.js';
import { CONNECTION_API_OPERATIONS } from '../connections/openapi.js';

export const OPENAPI_VERSION = '3.1.0';

interface Operation {
  summary: string;
  description?: string;
  /** Whether a credential is required. Checked against the routes by a test. */
  auth: 'required' | 'optional' | 'none';
  responses: Record<string, string>;
  /** The JSON body, from the same Zod schema the route validates with. */
  requestBody?: ZodType;
}

/**
 * Every endpoint, keyed by "METHOD /path".
 *
 * Paths use the same parameter syntax the router does, so the drift test can
 * compare them without translating.
 */
export const API_OPERATIONS: Record<string, Operation> = {
  // Dashboards: the REST twins of the dashboard MCP tools (dashboards/openapi.ts).
  ...DASHBOARD_API_OPERATIONS,
  // Data Connections & sync run history (connections/openapi.ts).
  ...CONNECTION_API_OPERATIONS,
  // Decks: the REST twins of the deck MCP tools (decks/openapi.ts).
  ...DECK_API_OPERATIONS,
  // Spreadsheets (sheets/openapi.ts).
  ...SHEET_API_OPERATIONS,
  // PDFs (pdfs/openapi.ts).
  ...PDF_API_OPERATIONS,
  // Workspaces, host apps and workspace webhooks (workspaces/openapi.ts).
  ...WORKSPACE_API_OPERATIONS,
  ...TEAMSPACE_API_OPERATIONS,

  'GET /api/docs': {
    summary: 'This document',
    description: 'The API described in OpenAPI form, pointed at this instance.',
    auth: 'none',
    responses: { '200': 'The OpenAPI document' },
  },
  'GET /healthz': {
    summary: 'Is this instance healthy',
    description:
      'Returns 200 when the database answers and migrations are applied. Used by container healthchecks and uptime monitoring.',
    auth: 'none',
    responses: { '200': 'Healthy', '503': 'The database is not reachable' },
  },

  // --- Signing in ----------------------------------------------------------

  'GET /api/auth/methods': {
    summary: 'How you can sign in to this instance',
    description: 'The login page asks this before drawing its buttons.',
    auth: 'none',
    responses: { '200': 'Which methods are available' },
  },
  'POST /api/auth/code': {
    summary: 'Ask for a sign-in code by email',
    description:
      'Sends six digits to the address. Always answers the same way, whether or not the address has an account here and whether or not it would be allowed to create one. Asking is never a way to find out who uses this instance. Asking again replaces whatever code was outstanding for that address.',
    auth: 'none',
    responses: { '200': 'A code is on its way, if that address can sign in', '400': 'Not a valid email address' },
  },
  'POST /api/auth/verify-code': {
    summary: 'Sign in with the emailed code',
    description:
      'Works once, expires after 10 minutes, and allows five attempts before the code is thrown away. Sets the session cookie and answers with where the person was headed, so the page that called it can move them there. Every failure gives the same message: a wrong code, an expired one and an address that never asked for one cannot be told apart.',
    auth: 'none',
    responses: {
      '200': 'Signed in',
      '400': 'Not a valid email address',
      '401': 'The code is wrong, used, expired or out of attempts',
      '403': 'That address is not allowed to create an account here',
    },
  },
  'POST /api/auth/cli-token': {
    summary: 'Exchange an emailed code for a command-line token',
    description:
      'The terminal counterpart of verify-code. Sends back a 90-day API token rather than setting a session cookie, so `open-artifact login` can sign in with the same emailed code the website uses. Same single use, same five attempts, same one message for every failure.',
    auth: 'none',
    responses: {
      '200': 'A token, the address it belongs to, and when it expires',
      '400': 'Not a valid email address',
      '401': 'The code is wrong, used, expired or out of attempts',
      '403': 'That address is not allowed to create an account here',
    },
  },
  'GET /auth/google/start': {
    summary: 'Begin signing in with Google',
    auth: 'none',
    responses: { '302': 'Off to Google', '404': 'This instance does not offer Google sign-in' },
  },
  'GET /auth/google/callback': {
    summary: 'Return from Google',
    auth: 'none',
    responses: { '302': 'Signed in', '401': 'The sign-in could not be completed' },
  },
  'GET /api/auth/me': {
    summary: 'Who am I',
    auth: 'required',
    responses: { '200': 'The signed-in person', '401': 'Not signed in' },
  },
  'POST /api/auth/sign-out': {
    summary: 'Sign out of this browser',
    auth: 'optional',
    responses: { '200': 'Signed out' },
  },
  'POST /api/auth/token/revoke': {
    summary: 'Revoke the API token this request was made with',
    description: 'What `open-artifact logout` calls.',
    auth: 'required',
    responses: { '204': 'Revoked', '401': 'Not signed in' },
  },

  // --- Signing in from a command line --------------------------------------

  'POST /api/auth/device': {
    summary: 'Start signing in from a command line',
    description:
      'Returns a long device code for the client to keep and a short code for the person to check against their screen.',
    auth: 'none',
    responses: { '200': 'A sign-in has been started' },
  },
  'POST /api/auth/device/token': {
    summary: 'Ask whether the sign-in has been approved yet',
    description: 'Poll this at the interval the start response gave.',
    auth: 'none',
    responses: {
      '200': 'Approved, with the token',
      '202': 'Still waiting for somebody to approve',
      '403': 'Refused in the browser',
      '410': 'The code expired',
      '401': 'No such sign-in, or its token was already collected',
    },
  },
  'GET /auth/device': {
    summary: 'The page where a person approves a command-line sign-in',
    auth: 'optional',
    responses: { '200': 'The approval page', '302': 'Sign in first, then come back here' },
  },
  'POST /api/auth/device/approve': {
    summary: 'Approve or refuse a command-line sign-in',
    auth: 'required',
    responses: {
      '200': 'Answered',
      '400': 'Already answered, or expired',
      '401': 'Not signed in',
      '404': 'No such code',
    },
  },

  // --- Sessions ------------------------------------------------------------

  'GET /api/auth/sessions': {
    summary: 'Everywhere this account is signed in',
    auth: 'required',
    responses: { '200': 'Browsers and command lines', '401': 'Not signed in' },
  },
  'DELETE /api/auth/sessions/:id': {
    summary: 'Sign a browser out',
    description: 'Takes effect on that browser’s next request.',
    auth: 'required',
    responses: {
      '204': 'Signed out',
      '401': 'Not signed in',
      '404': 'No such session on this account',
    },
  },
  'DELETE /api/auth/tokens/:id': {
    summary: 'Revoke a command line’s access',
    auth: 'required',
    responses: {
      '204': 'Revoked',
      '401': 'Not signed in',
      '404': 'No such token on this account',
    },
  },

  // --- Connecting a hosted assistant over MCP ------------------------------

  'POST /api/auth/mcp-tokens': {
    summary: 'Connect a hosted assistant and mint its MCP token',
    description:
      'Creates a connection for a product, such as Claude on the web, and a personal token that belongs to it. The token is shown once and never again, because only its hash is kept. Its expiry is an absolute ninety days that does not slide on use.',
    auth: 'required',
    responses: {
      '201': 'The token, its connection id and when it expires',
      '400': 'A label is required',
      '401': 'Not signed in',
    },
  },
  'DELETE /api/auth/mcp-connections/:id': {
    summary: 'Disconnect a hosted assistant',
    description: 'Revokes the connection and every token that hangs off it, together.',
    auth: 'required',
    responses: {
      '204': 'Disconnected',
      '401': 'Not signed in',
      '404': 'No such connection on this account',
    },
  },
  'POST /mcp': {
    summary: 'The MCP endpoint for hosted assistants',
    description:
      'Stateless streamable-HTTP JSON-RPC. Identity comes only from an MCP token in the Authorization header — never a session cookie — so this is not one of the standard security schemes. Publish, update, read, list, share, and read and answer comments, each scoped to what this connection published.',
    auth: 'optional',
    responses: {
      '200': 'A JSON-RPC response',
      '202': 'A notification, acknowledged with no body',
      '401': 'No valid MCP token in the Authorization header',
      '403': 'The request came from an origin this endpoint does not accept',
      '413': 'The body is larger than the endpoint accepts',
      '429': 'Too many failed authentications from this address',
    },
  },
  'GET /mcp': {
    summary: 'Not allowed: the MCP endpoint accepts POST only',
    auth: 'none',
    responses: { '405': 'Use POST' },
  },
  'DELETE /mcp': {
    summary: 'Not allowed: the MCP endpoint accepts POST only',
    auth: 'none',
    responses: { '405': 'Use POST' },
  },

  // --- OAuth, so a browser assistant can connect ---------------------------

  'GET /.well-known/oauth-protected-resource/mcp': {
    summary: 'What protects the MCP endpoint (RFC 9728)',
    description:
      'Protected-resource metadata for /mcp. `resource` is exactly this instance’s /mcp URL, and `authorization_servers` names this instance. A connector reaches it from the resource_metadata hint on a 401.',
    auth: 'none',
    responses: { '200': 'The protected-resource metadata' },
  },
  'GET /.well-known/oauth-authorization-server': {
    summary: 'How to get a token for this instance (RFC 8414)',
    description:
      'Authorization-server metadata: the authorize, token and registration endpoints, PKCE S256 only, the authorization_code and refresh_token grants, and offline_access among the scopes.',
    auth: 'none',
    responses: { '200': 'The authorization-server metadata' },
  },
  'GET /.well-known/oauth-authorization-server/mcp': {
    summary: 'The same metadata, at the path-suffixed location some connectors probe',
    description:
      'Identical to the root document. Some connectors derive this path from the resource URL; serving both removes a way for discovery to fail with nothing in any log.',
    auth: 'none',
    responses: { '200': 'The authorization-server metadata' },
  },
  'POST /oauth/register': {
    summary: 'Register a connector (RFC 7591)',
    description:
      'Dynamic client registration for a public client. Refuses a wildcard host, a non-https redirect that is not loopback, and an empty redirect list. Rate limited per address.',
    auth: 'none',
    responses: {
      '201': 'The registered client',
      '400': 'Invalid client metadata or redirect URI',
      '429': 'Too many registrations from this address',
    },
  },
  'GET /oauth/authorize': {
    summary: 'Consent to connect an assistant',
    description:
      'Validates the client and the exact redirect, then shows a server-rendered consent page naming the connector and what a connection may and may not do. A signed-out person is bounced to sign-in and returns with the request intact. Never approves on its own.',
    auth: 'optional',
    responses: {
      '200': 'The consent page',
      '302': 'Sign in first and come back, or a redirect back to the connector with an error',
      '400': 'Unknown client, or a redirect that does not match the registration',
      '401': 'The session could not be confirmed',
    },
  },
  'POST /oauth/authorize': {
    summary: 'Approve or refuse a connection',
    description:
      'The decision from the consent page, protected by a nonce bound to the session. Approving mints a single-use 60-second authorization code and redirects to the connector with it; refusing redirects with access_denied.',
    auth: 'optional',
    responses: {
      '302': 'Back to the connector with a code, or with an error',
      '400': 'Unknown client, or a redirect that does not match the registration',
      '401': 'Not signed in',
      '403': 'The request could not be confirmed',
    },
  },
  'POST /oauth/token': {
    summary: 'Exchange a code, or refresh',
    description:
      'authorization_code exchanges a PKCE-verified code for an access token (one hour, absolute) and a rotating single-use refresh token. refresh_token rotates the pair. Replaying a spent code or refresh token kills the whole connection.',
    auth: 'none',
    responses: {
      '200': 'An access token and a refresh token',
      '400': 'invalid_grant, invalid_request, or unsupported_grant_type',
    },
  },

  // --- Closing an account --------------------------------------------------

  'DELETE /api/auth/account': {
    summary: 'Close your account, permanently',
    description:
      'Requires ?confirm=true. Deletes everything you published, along with its versions, sharing and comments, and signs you out everywhere. Your comments on other people’s artifacts stay where they are, word for word, shown as written by a deleted user: taking them out would tear holes in conversations other people are still having.',
    auth: 'required',
    responses: {
      '204': 'Closed',
      '400': 'The confirm flag is missing',
      '401': 'Not signed in',
    },
  },

  // --- Artifacts -----------------------------------------------------------

  'POST /api/artifacts': {
    summary: 'Publish an artifact',
    description: 'Markdown or HTML. The artifact belongs to whoever published it.',
    auth: 'required',
    responses: {
      '201': 'Published',
      '400': 'Bad request, or a type that cannot be rendered safely',
      '401': 'Not signed in',
      '413': 'Larger than this instance allows',
    },
  },
  'GET /api/artifacts': {
    summary: 'Everything you published',
    auth: 'required',
    responses: { '200': 'Your artifacts, newest change first', '401': 'Not signed in' },
  },
  'GET /api/artifacts/:id': {
    summary: 'Read one artifact, with its content',
    auth: 'optional',
    responses: { '200': 'The artifact', '404': 'No such artifact, or you cannot see it' },
  },
  'PUT /api/artifacts/:id': {
    summary: 'Replace an artifact’s content',
    description:
      'Send the version you last read as baseVersion. If it is no longer current the update is refused rather than overwriting somebody’s change. The URL never changes.',
    auth: 'required',
    responses: {
      '200': 'Updated',
      '400': 'Bad request',
      '401': 'Not signed in',
      '404': 'No such artifact, or it is not yours',
      '409': 'Somebody changed it since you read it',
      '413': 'Larger than this instance allows',
    },
  },
  'DELETE /api/artifacts/:id': {
    summary: 'Delete an artifact, permanently',
    description: 'Requires ?confirm=true. Takes the version history with it.',
    auth: 'required',
    responses: {
      '204': 'Deleted',
      '400': 'The confirm flag is missing',
      '401': 'Not signed in',
      '404': 'No such artifact, or it is not yours',
    },
  },
  'PUT /api/artifacts/:id/star': {
    summary: 'Star an artifact for yourself',
    description:
      'A private bookmark, visible only to you. Needs only that you can see the artifact, and does nothing if you had already starred it.',
    auth: 'required',
    responses: {
      '200': 'Starred',
      '401': 'Not signed in',
      '404': 'No such artifact, or you cannot see it',
    },
  },
  'POST /api/artifacts/:id/assets': {
    summary: 'Upload a file to an artifact',
    description:
      'The body is the raw bytes, with ?filename= for its name. Needs edit access. The type is worked out from the bytes: PNG, JPEG, GIF, WebP, AVIF, MP4, WebM, MP3, Ogg, WAV and PDF are shown inline; anything else, SVG included, is a download. Counts toward the owner’s storage.',
    auth: 'required',
    responses: {
      '201': 'Stored, with its URL',
      '400': 'Empty, or over the owner’s storage',
      '401': 'Not signed in',
      '404': 'No such artifact you can edit',
      '413': 'Larger than this instance accepts',
    },
  },
  'GET /api/artifacts/:id/assets': {
    summary: 'The files on an artifact',
    auth: 'optional',
    responses: { '200': '{ assets }', '404': 'No such artifact you can open' },
  },
  'GET /api/assets/:id': {
    summary: 'A file',
    description: 'Served under the access rules of the artifact it belongs to, checked every time.',
    auth: 'optional',
    responses: {
      '200': 'The bytes',
      '304': 'Unchanged',
      '404': 'No such file on an artifact you can open',
      '410': 'The file is no longer stored',
    },
  },
  'PUT /api/artifacts/:id/sharing/verification': {
    summary: 'Require readers of a public link to verify their email',
    description:
      'Body: any of { required, domains, blockCopy }. With required on, a public link sends nothing of the content until the reader proves their address with a one-time code, or is signed in with it. domains limits readers to those email domains; an empty list allows any. blockCopy discourages copying and downloading, which a browser cannot truly prevent. Owner only.',
    auth: 'required',
    responses: { '200': 'The sharing state', '400': 'A domain that is not one', '401': 'Not signed in', '404': 'No such artifact of yours' },
  },
  'PUT /api/artifacts/:id/sharing/ai': {
    summary: 'Set what connected agents may do to this doc',
    description: 'Body: { mode: "suggest" | "direct" }. Suggest, the default, makes agent edits arrive as suggestions. Owner only.',
    auth: 'required',
    responses: { '200': 'The sharing state', '400': 'An unknown mode', '401': 'Not signed in', '404': 'No such artifact of yours' },
  },
  'GET /api/artifacts/:id/sharing/readers': {
    summary: 'Who verified to read a protected link',
    description: 'Each reader’s address, when they first verified, when they last opened it, and how often. Owner only.',
    auth: 'required',
    responses: { '200': '{ readers }', '401': 'Not signed in', '404': 'No such artifact of yours' },
  },
  'POST /api/artifacts/by-slug/:slug/reader/code': {
    summary: 'Ask for a code to read a protected link',
    description: 'Body: { email }. Emails a six-digit code if the address is allowed by the owner’s domain limit. Rate limited like sign-in codes.',
    auth: 'none',
    responses: { '200': 'Sent', '400': 'Not an allowed address', '404': 'No such protected link', '429': 'Too many requests' },
  },
  'POST /api/artifacts/by-slug/:slug/reader/verify': {
    summary: 'Prove the code and open a protected link',
    description: 'Body: { email, code }. Sets a reader pass for this artifact only, good for 30 days, and records the read for the owner. Does not sign in or create an account.',
    auth: 'none',
    responses: { '200': 'Verified', '400': 'Not an allowed address', '401': 'Wrong or expired code', '404': 'No such protected link', '429': 'Too many requests' },
  },
  'GET /api/ai/status': {
    summary: 'Whether the server’s AI is on, and your allowance today',
    description: 'available is false when no key is set or the instance is over its monthly limit; the app then hides every AI control. admin says whether you may change the AI settings.',
    auth: 'optional',
    responses: { '200': '{ available, usedToday, dailyLimit, admin }' },
  },
  'POST /api/artifacts/:id/ai/ask': {
    summary: 'Ask AI in the editor',
    description:
      'Body: { action, prompt?, selection?, tone?, language? }. action is one of continue, improve, shorten, lengthen, fix, tone, simplify, translate, summarise, actions, table, list, diagram, draft or custom (with prompt). Returns { markdown }, a preview the person accepts or discards. Needs comment access to a doc, and counts toward your daily AI allowance.',
    auth: 'required',
    responses: {
      '200': '{ markdown }',
      '400': 'Unknown action, AI not set up, or over the daily limit',
      '401': 'Not signed in',
      '404': 'No such doc you can comment on',
    },
  },
  'GET /api/admin/ai': {
    summary: 'The AI settings (admins only)',
    description: 'Never returns the key, only whether there is one and its last four characters. Admins are named in ADMIN_EMAILS.',
    auth: 'required',
    responses: { '200': 'The settings', '401': 'Not signed in', '404': 'Not an admin' },
  },
  'PUT /api/admin/ai': {
    summary: 'Change the AI settings (admins only)',
    description: 'Any of { apiKey (null clears it), model, userDailyLimit, instanceMonthlyLimit }. The key is stored encrypted.',
    auth: 'required',
    responses: { '200': 'The settings', '400': 'A value that is not allowed', '401': 'Not signed in', '404': 'Not an admin' },
  },
  'POST /api/comments/threads/:threadId/ai': {
    summary: 'Ask the AI, or your agent, to answer a thread',
    description:
      'Body: { to: "ai" | "agent" }. "ai" has the server’s AI reply in the thread within seconds, with suggestions on the doc if the thread asks for a change. "agent" queues the thread for your connected agent, which answers over MCP. Writing @AI or @agent in a comment does the same.',
    auth: 'required',
    responses: { '200': 'The thread', '400': 'AI is not set up', '401': 'Not signed in', '404': 'No such thread you can comment on' },
  },
  'PUT /api/comments/:commentId/reactions': {
    summary: 'React to a comment with an emoji, or take it back',
    description: 'Body: { emoji, on? }. on false takes your reaction back. One of each emoji per person.',
    auth: 'required',
    responses: { '200': '{ reactions }', '400': 'Not a single emoji', '401': 'Not signed in', '404': 'No such comment you can comment on' },
  },
  'POST /api/artifacts/:id/suggestions': {
    summary: 'Suggest changes to a doc by block id',
    description:
      'Body: { ops, threadId? }, the same ops as edit_doc. They land as suggestions for somebody who can edit to accept or reject; nothing changes directly. Needs comment access.',
    auth: 'required',
    responses: { '200': 'What was suggested', '400': 'An op was refused; the message says which and why', '401': 'Not signed in', '404': 'No such doc you can comment on' },
  },
  'GET /api/artifacts/:id/versions': {
    summary: 'A doc’s version history',
    description: 'Newest first, with why each was recorded (idle, saved, restore, agent, ai), its name if it was given one, and who.',
    auth: 'optional',
    responses: { '200': '{ versions }', '404': 'No such doc you can open' },
  },
  'GET /api/artifacts/:id/versions/:version': {
    summary: 'One version of a doc, as Markdown',
    auth: 'optional',
    responses: { '200': '{ version, title, content }', '404': 'No such version' },
  },
  'GET /api/artifacts/:id/versions/:from/diff/:to': {
    summary: 'What changed between two versions, word by word',
    auth: 'optional',
    responses: { '200': '{ from, to, parts: [{ kind: same | added | removed, text }] }', '404': 'No such version' },
  },
  'POST /api/artifacts/:id/versions': {
    summary: 'Save a version, optionally with a name',
    description: 'Body: { label? }. If nothing changed since the last version, that one is named instead. Needs edit access.',
    auth: 'required',
    responses: { '201': 'The version', '401': 'Not signed in', '404': 'No such doc you can edit' },
  },
  'POST /api/artifacts/:id/versions/:version/restore': {
    summary: 'Restore an old version',
    description: 'Puts its text back for everybody editing, and records that as a new version. History is never rewritten. Needs edit access.',
    auth: 'required',
    responses: { '201': 'The new version', '401': 'Not signed in', '404': 'No such doc or version' },
  },
  'GET /api/artifacts/:id/doc': {
    summary: 'Read a doc by block',
    description:
      'Extended Markdown with each block\'s id as <!-- b:id --> (?ids=false leaves them out), or ?format=json. Includes the revision to pass as ifRevision. ?suggestions=accept reads as if every pending suggestion were accepted.',
    auth: 'optional',
    responses: { '200': '{ id, revision, markdown | doc }', '404': 'No such doc you can open', '400': 'Not a doc' },
  },
  'POST /api/artifacts/:id/ops': {
    summary: 'Edit a doc by block',
    description:
      'Body: { ops, mode?, ifRevision?, threadId?, idempotency_key?, dry_run? }. Ops: insert, replace, update, setText, move, delete, by block id (see the doc_guide MCP tool). The batch lands whole or not at all. mode "suggest" (default) needs comment access; "direct" needs edit access, and with an API token also needs the owner to allow agents to edit directly. The same key sent again answers what the first call did; dry_run checks the batch without changing anything.',
    auth: 'required',
    requestBody: DOC_OPS_REQUEST_DOCUMENTED,
    responses: {
      '200': '{ ok, applied, suggestionIds, revision, created, summary, mode, dryRun, replayed }',
      '400': 'A bad op, with errors naming each one and what to do',
      '401': 'Not signed in',
      '403': 'Not allowed to change it, or not directly',
      '404': 'No such doc you can open',
      '409': 'The doc changed since ifRevision',
    },
  },
  'GET /api/artifacts/:id/page': {
    summary: 'A doc’s page: icon, settings, parent, sub-pages and backlinks',
    description:
      'Sub-pages and backlinks list only docs you can open. settings is { fullWidth, smallText, font, locked, layout, header, footer, watermark }: layout is "doc" or "page" (a printed sheet); header is a letterhead { style, logo, name, tagline, details, color } or null; footer is { text, pageNumbers } or null; watermark is { text } or null.',
    auth: 'optional',
    responses: { '200': 'The page', '404': 'No such artifact you can open' },
  },
  'PATCH /api/artifacts/:id/page': {
    summary: 'Change a doc’s icon or page settings',
    description:
      'Body: { icon?, settings? }. icon is an emoji, or null to remove it. settings may change any of fullWidth, smallText, font, locked, layout, header, footer and watermark; header, footer and watermark merge over what is there, and null removes them. A header logo must be an image uploaded to the same doc. Needs edit access. Locking a page makes it read-only for everyone until an editor unlocks it.',
    auth: 'required',
    responses: {
      '200': 'Changed',
      '400': 'An icon or setting that is not allowed',
      '401': 'Not signed in',
      '404': 'No such doc you can edit',
    },
  },
  'POST /api/artifacts/:id/page/brand': {
    summary: 'Apply a brand to a doc',
    description:
      'Body: { brandId }. Sets the printed-page layout, the brand\u2019s letterhead header, footer, font and (if it has one) watermark. The logo is copied onto the doc. Later changes to the brand do not change the doc.',
    auth: 'required',
    responses: { '200': 'The page, with the brand applied', '401': 'Not signed in', '403': 'The page is locked', '404': 'No such doc you can edit, or brand you can see' },
  },
  'GET /api/brands': {
    summary: 'Your brands and the ones shared with your workspace',
    description: 'Each brand: { id, name, tagline, address, contact, website, color, font, headerStyle, footerText, watermarkText, logoUrl, shared, mine, canEdit, updatedAt }.',
    auth: 'required',
    responses: { '200': '{ brands }', '401': 'Not signed in' },
  },
  'POST /api/brands': {
    summary: 'Make a brand',
    description:
      'Body: { name, tagline?, address?, contact?, website?, color? (#RRGGBB), font? (sans, serif, mono), headerStyle? (classic, modern, minimal), footerText?, watermarkText? }. It belongs to you, in the workspace you are working in.',
    auth: 'required',
    responses: { '201': 'The brand', '400': 'A field that is not allowed', '401': 'Not signed in' },
  },
  'PATCH /api/brands/:id': {
    summary: 'Change a brand',
    description: 'Body: any of the fields of POST /api/brands, and shared (true or false), which only a workspace admin can change.',
    auth: 'required',
    responses: { '401': 'Not signed in', '200': 'The brand', '400': 'A field that is not allowed', '403': 'Not yours to change', '404': 'No such brand you can see' },
  },
  'DELETE /api/brands/:id': {
    summary: 'Delete a brand',
    description: 'Docs it was applied to keep their header.',
    auth: 'required',
    responses: { '401': 'Not signed in', '204': 'Deleted', '403': 'Not yours to delete', '404': 'No such brand you can see' },
  },
  'PUT /api/brands/:id/logo': {
    summary: 'Set a brand\u2019s logo',
    description: 'Body: the image bytes. PNG, JPEG, WebP or GIF, up to 1 MB. SVG is refused: export it as PNG.',
    auth: 'required',
    responses: { '401': 'Not signed in', '200': 'The brand', '400': 'Not a supported image', '413': 'Larger than 1 MB', '404': 'No such brand you can see' },
  },
  'DELETE /api/brands/:id/logo': {
    summary: 'Remove a brand\u2019s logo',
    auth: 'required',
    responses: { '401': 'Not signed in', '200': 'The brand', '404': 'No such brand you can see' },
  },
  'GET /api/brands/:id/logo': {
    summary: 'A brand\u2019s logo',
    auth: 'required',
    responses: { '401': 'Not signed in', '200': 'The image', '404': 'No such brand, or it has no logo' },
  },
  'POST /api/artifacts/:id/subpages': {
    summary: 'Make a sub-page under a doc',
    description:
      'Body: { title? }. Needs edit access to the parent. The sub-page is shared as its parent is, and belongs to you.',
    auth: 'required',
    responses: { '201': 'Made', '401': 'Not signed in', '404': 'No such doc you can edit' },
  },
  'GET /api/page-tree': {
    summary: 'Sub-pages you can open, by parent',
    auth: 'required',
    responses: { '200': '{ children: { parentId: [page] } }', '401': 'Not signed in' },
  },
  'GET /api/search': {
    summary: 'Search titles and text of what you can open',
    description: '?q= the words to find. Up to 20 results, title matches first. With no q, your most recently changed.',
    auth: 'required',
    responses: { '200': '{ results }', '401': 'Not signed in' },
  },
  'GET /embed': {
    summary: 'A page framing one allowed embed',
    description:
      '?url= a YouTube, Vimeo, Loom, Figma, Google Maps, Google Docs, X, Gist, CodePen, Miro, Typeform or Spotify link. Docs frame embeds through this page, so the app only ever frames its own origin.',
    auth: 'optional',
    responses: { '200': 'The framing page', '404': 'Not a link this instance embeds' },
  },
  'GET /api/templates': {
    summary: 'The template gallery: categories, built-in templates and your own',
    description: 'Works signed out (built-ins only). aiFill says whether this instance can fill a template from a brief.',
    auth: 'optional',
    responses: { '200': '{ categories, templates, aiFill }' },
  },
  'GET /api/templates/:id': {
    summary: 'One template, with its fields and Markdown body',
    auth: 'optional',
    responses: { '200': 'The template', '404': 'No such template, or a personal one that is not yours' },
  },
  'POST /api/templates/:id/render': {
    summary: 'The template with values filled in, for a live preview',
    description: 'Body: { fields: { key: text } }. Empty fields show as [Label]. Returns { markdown, html }; the html is sanitized.',
    auth: 'optional',
    responses: { '200': '{ markdown, html }', '404': 'No such template' },
  },
  'POST /api/templates/:id/use': {
    summary: 'Make a new doc from a template',
    description: 'Body: { fields?, folderId? }. The doc is yours and private, filed into the folder when one is given.',
    auth: 'required',
    responses: { '201': 'The new doc, with its url', '400': 'Bad fields or folder', '401': 'Not signed in', '404': 'No such template' },
  },
  'POST /api/templates/:id/fill': {
    summary: "Fill a template's fields from a one-line brief, using this instance's AI",
    description: 'Body: { brief }. Returns { fields } for the person to check before making the doc. Nothing is saved.',
    auth: 'required',
    responses: { '200': '{ fields }', '400': 'No brief, or AI is not set up here', '401': 'Not signed in', '429': 'Too many fills this hour' },
  },
  'POST /api/templates/suggest': {
    summary: 'Pick the template that fits a brief, and fill it in',
    description: 'Body: { brief }. Uses this instance\'s AI. Returns { templateId, fields }; nothing is made until the doc is created with /use.',
    auth: 'required',
    responses: { '200': '{ templateId, fields }', '400': 'No brief, no fitting template, or AI is not set up here', '401': 'Not signed in', '429': 'Too many this hour' },
  },
  'DELETE /api/templates/:id': {
    summary: 'Delete one of your own templates',
    auth: 'required',
    responses: { '204': 'Deleted', '400': 'Built-in templates cannot be deleted', '401': 'Not signed in', '404': 'Not one of yours' },
  },
  'POST /api/artifacts/:id/template': {
    summary: 'Save a doc you can open as one of your templates',
    description: 'Body: { title, category?, description? }. Any {{field}} placeholders in the doc become the template\'s fields.',
    auth: 'required',
    responses: { '201': 'The new template', '400': 'Not a doc, or too many templates', '401': 'Not signed in', '404': 'No such doc' },
  },
  'POST /api/import': {
    summary: 'Import a document as a new doc, or a presentation as a deck',
    description:
      'Send the file as the raw body with ?filename=name.docx, or as multipart form data in a field called file. Accepts .docx, .doc, .odt, .rtf, .md, .html and .txt as docs and .pptx as a deck, up to 50 MB. ?as=deck makes slides from .md or .txt. ?folderId= files the new doc. Returns { artifact, report }, where report lists anything that changed on the way in.',
    auth: 'required',
    responses: {
      '201': '{ artifact, report }',
      '400': 'A file type it cannot import, a damaged file, or .doc on an instance without LibreOffice',
      '401': 'Not signed in',
      '413': 'Larger than 50 MB',
    },
  },
  'POST /api/import/google-doc': {
    summary: 'Import a Google Doc, or Google Slides as a deck, from its link',
    description: 'Body: { url, folderId? }. The doc must be shared as "anyone with the link"; only docs.google.com/document and /presentation links are accepted.',
    auth: 'required',
    responses: { '201': '{ artifact, report }', '400': 'Not a Google Docs link, or the doc is not shared publicly', '401': 'Not signed in' },
  },
  'GET /api/export/formats': {
    summary: 'The export formats this instance offers',
    description: 'pdf is false when the instance has no Chromium; print from the browser instead.',
    auth: 'optional',
    responses: { '200': '{ formats, pdf }' },
  },
  'GET /api/artifacts/:id/export': {
    summary: 'Download a doc as Markdown, HTML, Word or PDF',
    description:
      '?format=md|html|docx|pdf. Markdown is standard Markdown unless ?directives=1 keeps callouts and the rest as Open Artifact directives. ?pageSize=A4|Letter and ?pageNumbers=0 apply to PDF. Anyone who can view the doc can export it.',
    auth: 'optional',
    responses: {
      '200': 'The file, as an attachment',
      '400': 'Unknown format, not a doc, or PDF on an instance without Chromium',
      '404': 'No such doc, or you cannot see it',
    },
  },
  'GET /api/folders': {
    summary: 'Your folders, and which artifacts you filed in them',
    description:
      'Folders are private to you and nested through parentId. They grant nothing: an artifact you filed and can no longer open is still listed by id, and opening it is refused as usual.',
    auth: 'required',
    responses: { '200': '{ folders, items }', '401': 'Not signed in' },
  },
  'POST /api/folders': {
    summary: 'Make a folder',
    description:
      'Body: { name, parentId?, icon?, color?, position? }. icon and color come from fixed sets, named in the error if you send anything else.',
    auth: 'required',
    responses: {
      '201': 'Made',
      '400': 'No name, a parent that is not yours, too deep, or an unknown icon or colour',
      '401': 'Not signed in',
    },
  },
  'PATCH /api/folders/:id': {
    summary: 'Rename, move, recolour or reorder a folder',
    description: 'Any of { name, parentId, icon, color, position }. A folder cannot be moved inside itself.',
    auth: 'required',
    responses: {
      '200': 'Changed',
      '400': 'A change that is not allowed',
      '401': 'Not signed in',
      '404': 'No such folder of yours',
    },
  },
  'DELETE /api/folders/:id': {
    summary: 'Delete a folder',
    description: 'Its subfolders go with it. Artifacts never do: they become unfiled.',
    auth: 'required',
    responses: { '204': 'Deleted', '401': 'Not signed in', '404': 'No such folder of yours' },
  },
  'PUT /api/artifacts/:id/folder': {
    summary: 'File an artifact in one of your folders',
    description:
      'Body: { folderId, position? }. folderId null unfiles it. Needs only that you can open the artifact; an artifact sits in one of your folders at a time.',
    auth: 'required',
    responses: {
      '200': 'Filed, with the folder it is now in',
      '401': 'Not signed in',
      '404': 'No such artifact you can open, or no such folder of yours',
    },
  },

  // --- Folder sharing --------------------------------------------------------

  'GET /api/folders/:id/sharing': {
    summary: 'Who a folder of yours is shared with',
    description:
      'A shared folder shares every artifact you own and filed in it or in a folder below it, including ones filed later, on top of each artifact’s own sharing. Artifacts in it that somebody else owns are never shared by it. Returns { folderId, name, isPublic, people, domains, expiresAt, workspace, artifactCount, inheritedFrom }.',
    auth: 'required',
    responses: { '200': 'The folder’s sharing state', '401': 'Not signed in', '404': 'No such folder of yours' },
  },
  'POST /api/folders/:id/sharing/people': {
    summary: 'Share a folder with somebody',
    description:
      'Body: { email, role? } with role "viewer", "commenter" or "editor". They must be in the folder’s workspace. A new share emails them once; sharing again with another role changes the role. Sharing a folder for the first time sets it to expire in 90 days.',
    auth: 'required',
    responses: {
      '200': 'Already shared; role updated if it changed',
      '201': 'Shared, and they were emailed',
      '400': 'Not an email address, your own, or not a member of the workspace',
      '401': 'Not signed in',
      '404': 'No such folder of yours',
      '429': 'Too many shares this hour',
    },
  },
  'DELETE /api/folders/:id/sharing/people/:email': {
    summary: 'Stop sharing a folder with somebody',
    description: 'Takes effect on their next request, and open live connections are re-checked.',
    auth: 'required',
    responses: { '200': 'The folder’s sharing state', '401': 'Not signed in', '404': 'No such folder of yours, or not shared with them' },
  },
  'POST /api/folders/:id/sharing/domains': {
    summary: 'Share a folder with everybody at a domain',
    description: 'Body: { domain, role? }. Public email providers such as gmail.com are refused.',
    auth: 'required',
    responses: {
      '200': 'Already shared; role updated if it changed',
      '201': 'Shared',
      '400': 'Not a domain, or a public email provider',
      '401': 'Not signed in',
      '404': 'No such folder of yours',
    },
  },
  'DELETE /api/folders/:id/sharing/domains/:domain': {
    summary: 'Stop sharing a folder with a domain',
    auth: 'required',
    responses: { '200': 'The folder’s sharing state', '401': 'Not signed in', '404': 'No such folder of yours, or not shared with that domain' },
  },
  'PUT /api/folders/:id/sharing/workspace': {
    summary: 'Share a folder with everybody in its workspace, or stop',
    description: 'Body: { role: "viewer" | "commenter" | "editor" | null }. Needs the share:workspace scope.',
    auth: 'required',
    responses: { '200': 'The folder’s sharing state', '400': 'A bad role', '401': 'Not signed in', '404': 'No such folder of yours' },
  },
  'PUT /api/folders/:id/sharing/public': {
    summary: 'Make every artifact in a folder readable by anybody with its link, or stop',
    description:
      'Body: { isPublic }. Each artifact’s own email-verification rule still applies, and a dashboard marked sensitive is never public. Going public brings the folder’s deadline in to 7 days unless it is already sooner.',
    auth: 'required',
    responses: { '200': 'The folder’s sharing state', '400': 'isPublic missing', '401': 'Not signed in', '403': 'The workspace does not allow public links', '404': 'No such folder of yours' },
  },
  'PUT /api/folders/:id/sharing/expiry': {
    summary: 'Set when a folder’s sharing stops',
    description: 'Body: { expiresIn } — "12h", "30d", or "forever". After it, the folder grants nothing; each artifact keeps its own sharing.',
    auth: 'required',
    responses: { '200': 'The folder’s sharing state', '400': 'Not a duration', '401': 'Not signed in', '404': 'No such folder of yours' },
  },
  'GET /api/shared-folders': {
    summary: 'Folders other people shared with you',
    description:
      'Returns { folders, items, artifacts }: each shared folder tree from its top down (parentId null at the top), where its owner filed things in it, and the artifacts you can open. Public folders are not listed.',
    auth: 'required',
    responses: { '200': '{ folders, items, artifacts }', '401': 'Not signed in' },
  },
  'DELETE /api/artifacts/:id/star': {
    summary: 'Remove your star from an artifact',
    auth: 'required',
    responses: {
      '200': 'Not starred',
      '401': 'Not signed in',
      '404': 'No such artifact, or you cannot see it',
    },
  },

  // --- Sharing -------------------------------------------------------------

  'GET /api/shared-with-me': {
    summary: 'Artifacts other people shared with you',
    description:
      'Includes ones shared with your address and ones shared with everybody at your email domain.',
    auth: 'required',
    responses: { '200': 'Artifacts shared with you', '401': 'Not signed in' },
  },
  'GET /api/artifacts/:id/sharing': {
    summary: 'Who this artifact is shared with',
    auth: 'required',
    responses: {
      '200': 'People, domains and whether it is public',
      '401': 'Not signed in',
      '404': 'No such artifact, or it is not yours',
    },
  },
  'POST /api/artifacts/:id/sharing/people': {
    summary: 'Share with somebody, by email address',
    description:
      'Body: { email, role? }. role is "viewer", "commenter" (the default) or "editor". Works for an address that has never signed in here: the invitation waits, and attaches when they first sign in with it. Sharing again with the same address does not send a second email; with a different role it changes the role.',
    auth: 'required',
    responses: {
      '201': 'Shared, and an email has gone out',
      '200': 'Already shared with that address, nothing sent',
      '400': 'Not a valid email address, or it is your own',
      '401': 'Not signed in',
      '404': 'No such artifact, or it is not yours',
    },
  },
  'DELETE /api/artifacts/:id/sharing/people/:email': {
    summary: 'Stop sharing with somebody',
    description: 'Takes effect on their next request.',
    auth: 'required',
    responses: {
      '200': 'Removed',
      '401': 'Not signed in',
      '404': 'Not shared with that address, or the artifact is not yours',
    },
  },
  'POST /api/artifacts/:id/sharing/domains': {
    summary: 'Share with everybody at an email domain',
    description:
      'Body: { domain, role? }, with the same roles as sharing with a person. Public email providers such as gmail.com are refused: that would share with most of the internet worded as though it were a company.',
    auth: 'required',
    responses: {
      '201': 'Shared',
      '200': 'Already shared with that domain',
      '400': 'Not a domain, or a public email provider',
      '401': 'Not signed in',
      '404': 'No such artifact, or it is not yours',
    },
  },
  'DELETE /api/artifacts/:id/sharing/domains/:domain': {
    summary: 'Stop sharing with a domain',
    auth: 'required',
    responses: {
      '200': 'Removed',
      '401': 'Not signed in',
      '404': 'Not shared with that domain, or the artifact is not yours',
    },
  },
  'PUT /api/artifacts/:id/sharing/public': {
    summary: 'Make an artifact readable by anybody with the link, or stop',
    description:
      'Public means anybody can read it, signed in or not. Commenting still needs an explicit share.',
    auth: 'required',
    responses: {
      '200': 'Changed',
      '400': 'isPublic is required and must be true or false',
      '401': 'Not signed in',
      '404': 'No such artifact, or it is not yours',
    },
  },
  'PUT /api/artifacts/:id/sharing/expiry': {
    summary: 'Set when the link stops working',
    description:
      'Takes a duration in `expiresIn`, not a date: "12h", "30d", or "forever". Counted from when the server receives it, so setting a duration on an artifact nobody can reach yet starts the clock immediately rather than when it is later shared — share first if you mean the recipient to get the full duration. One deadline covers the whole artifact and applies to everybody except the owner, who is never locked out. Sharing an artifact for the first time sets 90 days; making one public brings the deadline in to 7 days unless it is already sooner. Both are defaults, and this endpoint overrides either, including back to "forever". Granting access to an artifact whose deadline has already passed revives it.',
    auth: 'required',
    responses: {
      '200': 'Changed. Returns the sharing state, including the new expiresAt',
      '400': 'expiresIn is missing or is not a duration',
      '401': 'Not signed in',
      '404': 'No such artifact, or it is not yours',
    },
  },

  // --- Comments ------------------------------------------------------------

  'GET /api/artifacts/:id/comments': {
    summary: 'Everything said about an artifact',
    description:
      'Threads newest first, replies within each oldest first. Filter with ?status=open|resolved and ?since=<UTC ISO-8601>. `since` matches on the newest comment in a thread rather than the thread own age, so a reply to an old thread still shows up. Needs only view access, so somebody reading a public artifact can follow the conversation without being able to join it.',
    auth: 'optional',
    responses: {
      '200': 'The threads',
      '400': 'since is not a timestamp, or status is not open or resolved',
      '404': 'No such artifact, or you cannot see it',
    },
  },
  'POST /api/artifacts/:id/anchor-preview': {
    summary: 'What an element anchor would resolve to',
    description:
      'Give { elementId } or { path } and get back the element as the stored source has it: tag, id, path, the words it holds, and the lines it sits on. For HTML artifacts only. The reader selects inside a sandboxed frame showing somebody else’s page, and that frame may say which element but never what the element says — so the app asks here and quotes this answer, rather than drawing text a page sent it. An element that cannot be anchored to comes back as { found: false, reason }, with a 200: "you cannot comment there" is an ordinary answer, and the composer needs it before the reader types rather than after.',
    auth: 'required',
    responses: {
      '200': 'The resolved element, or found: false with a reason',
      '400': 'A Markdown artifact, or a malformed element',
      '401': 'Not signed in',
      '404': 'No such artifact, or you cannot comment on it',
    },
  },
  'POST /api/artifacts/:id/comments': {
    summary: 'Start a thread',
    description:
      'Leave out position for a comment about the whole document. For a Markdown artifact, give it as { headingId, snippet, occurrence } to attach the comment to a passage. For an HTML artifact, give it as { elementId, path, snippet } to attach it to an element — rendered HTML text is not its source, so a comment holds an element rather than words. Either way the anchor is checked against the artifact as it stands, so something that is not there is refused. Pass baseVersion — the version you were reading — and a positioned comment is refused with 409 if a new version landed while you were writing, rather than anchoring to text nobody can see any more. Leave it out and nothing changes, which is what every client written before it does. Commenting needs an explicit share: reading a public artifact is open to the world, commenting on it is not.',
    auth: 'required',
    responses: {
      '201': 'The new thread, with its first comment',
      '400': 'Empty comment, or a position that cannot be anchored to',
      '401': 'Not signed in',
      '404': 'No such artifact, or you cannot comment on it',
      '409': 'The artifact moved on while the comment was being written',
    },
  },
  'POST /api/comments/threads/:threadId/replies': {
    summary: 'Reply on a thread',
    description:
      'There is one level of nesting by construction: a reply is another comment on the same thread, and there is nowhere for a reply to a reply to go.',
    auth: 'required',
    responses: {
      '201': 'The reply',
      '400': 'Empty comment',
      '401': 'Not signed in',
      '404': 'No such thread, or you cannot comment on it',
    },
  },
  'PUT /api/comments/threads/:threadId/status': {
    summary: 'Settle a thread, or reopen it',
    description:
      'Whoever started the thread, or whoever owns the artifact. Those are the two who can reasonably say something is settled.',
    auth: 'required',
    responses: {
      '200': 'The thread',
      '400': 'status must be open or resolved',
      '401': 'Not signed in',
      '403': 'You neither raised this nor own the artifact',
      '404': 'No such thread, or you cannot see it',
    },
  },
  'PUT /api/comments/:commentId': {
    summary: 'Change what you said',
    description:
      'The author only, never anybody else, not even the artifact owner. The comment is marked as edited afterwards.',
    auth: 'required',
    responses: {
      '200': 'The comment',
      '400': 'Empty comment, or it was deleted',
      '401': 'Not signed in',
      '404': 'No such comment, or it is not yours',
    },
  },
  'DELETE /api/comments/:commentId': {
    summary: 'Delete a comment',
    description:
      'Yours, or anything on an artifact you own. When replies came after it the row stays as a placeholder, so a reply never becomes an answer to nothing; when it was the only thing said, the thread goes too.',
    auth: 'required',
    responses: {
      '200': 'Deleted, and whether the thread went with it',
      '401': 'Not signed in',
      '404': 'No such comment, or you cannot delete it',
    },
  },

  // --- Notifications -------------------------------------------------------

  'GET /api/notifications': {
    summary: 'Everything waiting for you, newest first',
    description:
      'Held notifications are not included. A mention of somebody who cannot see the artifact is held until they are let in, because pointing at a document they cannot open is worse than saying nothing.',
    auth: 'required',
    responses: { '200': 'Notifications and the unread count', '401': 'Not signed in' },
  },
  'POST /api/notifications/:id/read': {
    summary: 'Mark one as read',
    auth: 'required',
    responses: { '204': 'Marked, or it already was', '401': 'Not signed in' },
  },
  'POST /api/notifications/read-all': {
    summary: 'Mark everything as read',
    auth: 'required',
    responses: { '200': 'How many were marked', '401': 'Not signed in' },
  },
  'POST /api/notifications/read-batch': {
    summary: 'Mark a batch of notifications as read',
    auth: 'required',
    responses: { '200': 'How many were marked', '400': 'Invalid ids list', '401': 'Not signed in' },
  },
  'GET /api/artifacts/:id/mention-candidates': {
    summary: 'Who may be named in a comment here',
    description:
      'The people it is shared with plus anybody who has already commented, never every account on the instance. On a public artifact that would turn the mention box into a directory of everybody who has ever signed in.',
    auth: 'required',
    responses: {
      '200': 'The candidates',
      '401': 'Not signed in',
      '404': 'No such artifact, or you cannot comment on it',
    },
  },
  'POST /api/artifacts/by-slug/:slug/access-request': {
    summary: 'Ask for an expired link back',
    description:
      'Raised from the page an expired link lands on. Only somebody the link actually stopped working for can ask; anybody else is answered "no such artifact", so this cannot be used to probe for what exists. Asking twice is idempotent — `alreadyPending` says which it was.',
    auth: 'required',
    responses: {
      '200': 'The owner has been asked',
      '401': 'Not signed in',
      '404': 'No such artifact, or its link has not expired for you',
    },
  },
  'GET /api/access-requests': {
    summary: 'People waiting to be added to your artifacts',
    description:
      'Raised when somebody who does not own an artifact mentions a person who cannot see it. They cannot grant access, so you are asked.',
    auth: 'required',
    responses: { '200': 'The pending requests', '401': 'Not signed in' },
  },
  'POST /api/access-requests/:id/decide': {
    summary: 'Add the person, or do not',
    description:
      'Granting shares the artifact with them and releases the mention that was waiting on it. Refusing leaves them told nothing.',
    auth: 'required',
    responses: {
      '200': 'Answered',
      '400': 'grant is required and must be true or false',
      '401': 'Not signed in',
      '404': 'No such request waiting on you, or it is already answered',
    },
  },

  // --- Viewing -------------------------------------------------------------

  'GET /api/artifacts/by-slug/:slug': {
    summary: 'Read one artifact by the slug in its URL',
    description:
      'What the viewer calls: it has a slug from the address bar rather than an id, and needs to know who published it.',
    auth: 'optional',
    responses: { '200': 'The artifact', '404': 'No such artifact, or you cannot see it' },
  },
  'GET /a/:slug/content': {
    summary: 'The artifact’s own bytes, for the sandboxed frame',
    description:
      'Carries its own Content-Security-Policy sandbox directive, so opening this URL directly in a tab is no more powerful than the frame.',
    auth: 'optional',
    responses: { '200': 'The content', '404': 'No such artifact, or you cannot see it' },
  },
  'GET /leaving': {
    summary: 'The page shown before following an off-site link out of a public artifact',
    description:
      'Off-site links in a public Markdown artifact are rewritten to point here, so the reader sees where they are going and chooses to continue. Renders a "not valid" page, with nothing to click through to, for anything that is not an absolute http/https URL.',
    auth: 'none',
    responses: { '200': 'The interstitial, or a "not valid" page' },
  },
  'GET /setup.md': {
    summary: 'The setup instructions an assistant follows to connect itself',
    description:
      'Markdown, served publicly because an assistant fetches it before it has a session. Contains the install, sign-in and configuration steps, with this instance\'s own address woven in, so a self-hosted instance serves instructions that point at itself.',
    auth: 'none',
    responses: { '200': 'The setup instructions, as Markdown' },
  },
  'GET /setup': {
    summary: 'Alias for /setup.md',
    description: 'The same setup instructions, for the address without the extension.',
    auth: 'none',
    responses: { '200': 'The setup instructions, as Markdown' },
  },
  'GET /llms.txt': {
    summary: 'A short overview of this project for language models',
    description:
      'The llmstxt.org convention: a link-first description of what Open Artifact is and how to connect to it, built with this instance\'s own address. Public.',
    auth: 'none',
    responses: { '200': 'The overview, as plain text' },
  },
  'GET /llm.txt': {
    summary: 'Alias for /llms.txt',
    description: 'The same overview, for the common singular spelling.',
    auth: 'none',
    responses: { '200': 'The overview, as plain text' },
  },
  'GET /privacy': {
    summary: "This instance's privacy policy",
    description:
      'What this instance stores, who else sees it, how long it is kept and how to have it deleted. Server-rendered and public, because a policy that needs an account or a JavaScript runtime to read is no use to the person deciding whether to sign up. Describes the instance serving it, so a self-hoster publishes their own policy rather than someone else\'s.',
    auth: 'none',
    responses: { '200': 'The privacy policy, as a page' },
  },
  'GET /terms': {
    summary: "This instance's terms of use",
    description:
      'What somebody signing into this instance is agreeing to. Public and server-rendered, for the same reason /privacy is: terms you have to accept before you can read them are no terms at all. Covers the hosted service only — the software itself is under the licence in the repository.',
    auth: 'none',
    responses: { '200': 'The terms of use, as a page' },
  },
  'GET /terms.md': {
    summary: 'The terms of use as Markdown',
    description: 'The same document that /terms renders, in its source form.',
    auth: 'none',
    responses: { '200': 'The terms of use, as Markdown' },
  },
  'GET /.well-known/openai-apps-challenge': {
    summary: 'Domain-verification proof for the ChatGPT plugins directory',
    description:
      'Serves the verification value from OPENAI_APPS_CHALLENGE verbatim, as plain text, proving that whoever submitted this server also controls the domain. The address does not exist when the value is unset, which is the normal state for an instance that is not being submitted anywhere.',
    auth: 'none',
    responses: { '200': 'The verification value' },
  },
  'GET /privacy.md': {
    summary: 'The privacy policy as Markdown',
    description:
      'The same document that /privacy renders, in its source form, for anything that would rather read the text than the page.',
    auth: 'none',
    responses: { '200': 'The privacy policy, as Markdown' },
  },
};

/** The OpenAPI document served at /api/docs. */
export function buildOpenApiDocument(baseUrl: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};

  for (const [key, operation] of Object.entries(API_OPERATIONS)) {
    const [method = '', path = ''] = key.split(' ');
    // OpenAPI writes parameters as {id}; the router writes them as :id.
    const openApiPath = path.replace(/:(\w+)/g, '{$1}');

    paths[openApiPath] ??= {};
    paths[openApiPath][method.toLowerCase()] = {
      summary: operation.summary,
      ...(operation.description ? { description: operation.description } : {}),
      ...(operation.auth === 'required' ? { security: [{ bearerAuth: [] }, { sessionCookie: [] }] } : {}),
      ...(operation.auth === 'none' ? { security: [] } : {}),
      parameters: parametersFor(path),
      ...(operation.requestBody
        ? { requestBody: { required: true, content: { 'application/json': { schema: jsonSchemaOf(operation.requestBody) } } } }
        : {}),
      responses: Object.fromEntries(
        Object.entries(operation.responses).map(([status, description]) => [
          status,
          { description },
        ]),
      ),
    };
  }

  return {
    openapi: OPENAPI_VERSION,
    info: {
      title: 'Open Artifact',
      version: '0.1.0',
      description:
        'Publish HTML and Markdown artifacts, share them, and comment on them. This API is the contract: the command line, the web app and the skill all speak it, and so can anything you build.',
      license: {
        name: 'Sustainable Use License',
        url: 'https://github.com/iBala/open-artifact/blob/main/LICENSE',
      },
    },
    servers: [{ url: baseUrl }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'A token from `open-artifact login`.',
        },
        sessionCookie: {
          type: 'apiKey',
          in: 'cookie',
          name: 'oa_session',
          description: 'Set when signing in through a browser.',
        },
      },
    },
    paths,
  };
}

function parametersFor(path: string): Record<string, unknown>[] {
  return [...path.matchAll(/:(\w+)/g)].map((match) => ({
    name: match[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
}
