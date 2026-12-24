/**
 * Workspaces, host apps and workspace webhooks as openapi.ts describes them
 * (DASHBOARDS_PRD.md §4, §5, §7).
 */

interface Operation {
  summary: string;
  description?: string;
  auth: 'required' | 'optional' | 'none';
  responses: Record<string, string>;
}

const ADMIN_ONLY = 'Instance admins only (ADMIN_EMAILS); anybody else gets 404.';
const WORKSPACE_ADMIN = 'Admins of the workspace only.';

export const WORKSPACE_API_OPERATIONS: Record<string, Operation> = {
  // --- Workspaces -----------------------------------------------------------
  'GET /api/workspaces': {
    summary: 'Your workspaces, and the one this credential works in',
    description:
      'Returns { current, canSwitch, workspaces: [{ id, name, isDefault, allowPublic, defaultShareRole, autoJoinDomains, role }] }. A host session or token sees only the workspace it is pinned to.',
    auth: 'required',
    responses: { '200': 'Your workspaces', '401': 'Not signed in' },
  },
  'POST /api/workspaces': {
    summary: 'Create a new organization workspace',
    description:
      'Body: { name, allowPublic?, defaultShareRole?, autoJoinDomains? }. Direct (non-host) accounts only; the caller becomes the workspace admin.',
    auth: 'required',
    responses: { '201': 'Created', '400': 'Invalid input', '401': 'Not signed in', '403': 'Host account or missing scope' },
  },
  'PUT /api/workspaces/current': {
    summary: 'Switch the workspace this browser works in',
    description:
      'Body: { workspaceId }. Browser sessions only; a CLI token names its workspace per request with the X-OA-Workspace header, and a host session cannot switch.',
    auth: 'required',
    responses: { '200': 'Switched', '401': 'Not signed in', '403': 'Not a browser session', '404': 'Not a workspace of yours' },
  },
  'PATCH /api/workspaces/:id': {
    summary: 'Update a workspace’s name, public link policy, default sharing, or auto-join domains',
    description: `Body: { name?, allowPublic?, defaultShareRole?, autoJoinDomains? }. ${WORKSPACE_ADMIN}`,
    auth: 'required',
    responses: { '200': 'Changed', '401': 'Not signed in', '403': 'Not an admin of it', '404': 'Not a workspace of yours' },
  },
  'GET /api/workspaces/:id/members': {
    summary: 'Who is in a workspace',
    description: 'Members of the workspace only. Returns { workspaceId, members: [{ userId, email, name, role, hostId }] }.',
    auth: 'required',
    responses: { '200': 'The members', '401': 'Not signed in', '404': 'Not a workspace of yours' },
  },
  'POST /api/workspaces/:id/members': {
    summary: 'Add an account to a workspace',
    description: `Body: { email, role? ("member" | "admin") }. The account must exist. ${WORKSPACE_ADMIN}`,
    auth: 'required',
    responses: { '201': 'Added', '400': 'No such account, or a bad role', '401': 'Not signed in', '403': 'Not an admin of it' },
  },
  'PUT /api/workspaces/:id/members/:userId': {
    summary: "Change a member's role",
    description: `Body: { role: "member" | "admin" }. ${WORKSPACE_ADMIN}`,
    auth: 'required',
    responses: { '200': 'Changed', '400': 'A bad role', '401': 'Not signed in', '403': 'Not an admin of it', '404': 'Not a member' },
  },
  'DELETE /api/workspaces/:id/members/:userId': {
    summary: 'Remove somebody from a workspace',
    description: `They lose access to everything in it at once, live connections included. Nobody can be removed from a workspace with open membership. ${WORKSPACE_ADMIN}`,
    auth: 'required',
    responses: { '200': 'Removed', '400': 'Open membership', '401': 'Not signed in', '403': 'Not an admin of it', '404': 'Not a member' },
  },
  'GET /api/admin/workspaces': {
    summary: 'Every workspace on this instance',
    description: ADMIN_ONLY,
    auth: 'required',
    responses: { '200': '{ workspaces }', '401': 'Not signed in', '404': 'Not an instance admin' },
  },
  'POST /api/admin/workspaces': {
    summary: 'Create a workspace',
    description: `Body: { name, allowPublic? }. You become its admin. ${ADMIN_ONLY}`,
    auth: 'required',
    responses: { '201': 'Created', '400': 'No name', '401': 'Not signed in', '404': 'Not an instance admin' },
  },
  'PUT /api/artifacts/:id/sharing/workspace': {
    summary: 'Share with everybody in the artifact’s workspace, or stop',
    description: 'Body: { role: "viewer" | "commenter" | "editor" | null }. Owner only; needs the share:workspace scope.',
    auth: 'required',
    responses: { '200': 'The sharing state', '400': 'A bad role', '401': 'Not signed in', '403': 'The credential lacks share:workspace', '404': 'Not yours' },
  },
  'GET /api/artifacts/:id/sharing/candidates': {
    summary: 'Who sharing can offer: members of the artifact’s workspace',
    description: 'Query: q (filters by email or name). Owner only.',
    auth: 'required',
    responses: { '200': '{ people: [{ email, name }] }', '401': 'Not signed in', '404': 'Not yours' },
  },

  // --- Workspace webhooks ------------------------------------------------------
  'GET /api/workspaces/:id/webhooks': {
    summary: "A workspace's webhook endpoints",
    description: WORKSPACE_ADMIN,
    auth: 'required',
    responses: { '200': '{ endpoints }', '401': 'Not signed in', '403': 'Not an admin of it', '404': 'Not a workspace of yours' },
  },
  'POST /api/workspaces/:id/webhooks': {
    summary: 'Add a webhook endpoint',
    description:
      'Body: { url, events? (default ["*"]), active?, description?, hostId? }. Events: artifact.created, artifact.updated, artifact.deleted, comment.created, comment.mentioned, share.changed, data.refreshed, dashboard.updated, dashboard.refreshed, or "*". Returns { endpoint, secret }; the secret is shown only here. Deliveries are signed: X-OA-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">.',
    auth: 'required',
    responses: { '201': 'Added', '400': 'A bad URL or event', '401': 'Not signed in', '403': 'Not an admin of it' },
  },
  'PATCH /api/workspaces/:id/webhooks/:endpointId': {
    summary: 'Change a webhook endpoint',
    description: 'Body: { url?, events?, active?, description?, hostId? }.',
    auth: 'required',
    responses: { '200': 'Changed', '400': 'A bad URL or event', '401': 'Not signed in', '403': 'Not an admin of it', '404': 'No such endpoint' },
  },
  'DELETE /api/workspaces/:id/webhooks/:endpointId': {
    summary: 'Remove a webhook endpoint',
    description: 'Deliveries still waiting for it fail.',
    auth: 'required',
    responses: { '204': 'Removed', '401': 'Not signed in', '403': 'Not an admin of it', '404': 'No such endpoint' },
  },
  'POST /api/workspaces/:id/webhooks/:endpointId/rotate-secret': {
    summary: "Replace a webhook endpoint's secret",
    description: 'Returns { endpoint, secret }; the old secret stops signing at once.',
    auth: 'required',
    responses: { '200': 'The new secret', '401': 'Not signed in', '403': 'Not an admin of it', '404': 'No such endpoint' },
  },
  'GET /api/workspaces/:id/webhooks/deliveries': {
    summary: 'The webhook delivery log',
    description: 'Query: endpointId?, limit? (1–200, default 50). Newest first, with status, attempts, last status and error, and the payload sent.',
    auth: 'required',
    responses: { '200': '{ deliveries }', '401': 'Not signed in', '403': 'Not an admin of it', '404': 'No such endpoint' },
  },
  'POST /api/workspaces/:id/webhooks/deliveries/:deliveryId/retry': {
    summary: 'Send a delivery again',
    description: 'Queues it for the next pass of the sender, with a fresh 24-hour retry window.',
    auth: 'required',
    responses: { '200': 'Queued', '401': 'Not signed in', '403': 'Not an admin of it', '404': 'No such delivery' },
  },

  // --- Host apps ------------------------------------------------------------------
  'GET /.well-known/jwks.json': {
    summary: "Open Artifact's public signing keys",
    description: 'ES256 keys. Requests this instance sends to a host (pull refresh) are signed with the current one; retired keys stay listed for seven days after a rotation.',
    auth: 'none',
    responses: { '200': '{ keys }' },
  },
  'POST /auth/host/launch': {
    summary: 'Exchange a launch token for a session',
    description:
      'A host-signed JWT (iss host_id, aud this instance, sub, wid, roles, email?, name?, iat, exp within 60 s, jti once, return_to?). Form post { launch_token }: sets the session cookie and redirects (303) to return_to. JSON { launch_token, delivery: "cookie" | "token" }: "token" sets no cookie and returns { sessionToken } for a frame on another origin to keep in memory and send as a bearer. Sessions last 8 hours. Refusals are 401 (403 for a workspace or role the host may not give) with details.reason.',
    auth: 'none',
    responses: { '200': 'Signed in', '303': 'Signed in; on to return_to', '400': 'No launch_token', '401': 'The token was refused', '403': 'Workspace or role not allowed' },
  },
  'POST /api/v1/hosts/sessions/revoke': {
    summary: "End one person's sessions from a host",
    description:
      'Authorization: Bearer <JWT signed by the host, aud "<base>/api/v1/hosts", exp within 5 minutes, jti once>. Body: { sub }. Ends their sessions and access tokens from this host and closes their live connections.',
    auth: 'none',
    responses: { '200': '{ sub, revoked: { sessions, tokens } }', '400': 'No sub', '401': 'The host token was refused' },
  },
  'GET /api/admin/hosts': {
    summary: 'The host apps registered here',
    description: `Also lists the grantable scopes, the workspaces and the audiences hosts must use. ${ADMIN_ONLY}`,
    auth: 'required',
    responses: { '200': '{ hosts, scopes, workspaces, allowHs256, audiences }', '401': 'Not signed in', '404': 'Not an instance admin' },
  },
  'POST /api/admin/hosts': {
    summary: 'Register a host app',
    description: `Body: { hostId, name, jwksUrl? | publicKey? (ES256 or EdDSA, JWK or PEM), hs256Secret? (dev flag only), allowedWorkspaces, allowedOrigins, dataEndpoint?, scopes, roleMap }. ${ADMIN_ONLY}`,
    auth: 'required',
    responses: { '201': 'Registered', '400': 'Something in it is not valid', '401': 'Not signed in', '404': 'Not an instance admin' },
  },
  'GET /api/admin/hosts/:hostId': {
    summary: 'One host app',
    description: ADMIN_ONLY,
    auth: 'required',
    responses: { '200': 'The host app', '401': 'Not signed in', '404': 'No such host, or not an instance admin' },
  },
  'PATCH /api/admin/hosts/:hostId': {
    summary: 'Change a host app',
    description: `Any field of the registration, and disabled. ${ADMIN_ONLY}`,
    auth: 'required',
    responses: { '200': 'Changed', '400': 'Something in it is not valid', '401': 'Not signed in', '404': 'No such host, or not an instance admin' },
  },
  'DELETE /api/admin/hosts/:hostId': {
    summary: 'Remove a host app',
    description: `Its sessions end; its people's accounts stay. ${ADMIN_ONLY}`,
    auth: 'required',
    responses: { '204': 'Removed', '401': 'Not signed in', '404': 'No such host, or not an instance admin' },
  },
  'GET /api/admin/signing-keys': {
    summary: "Open Artifact's signing keys: ids and dates",
    description: ADMIN_ONLY,
    auth: 'required',
    responses: { '200': '{ keys }', '401': 'Not signed in', '404': 'Not an instance admin' },
  },
  'POST /api/admin/signing-keys/rotate': {
    summary: 'Make a new signing key',
    description: `The old key is retired but stays published for seven days. ${ADMIN_ONLY}`,
    auth: 'required',
    responses: { '200': '{ kid, retired, keys }', '401': 'Not signed in', '404': 'Not an instance admin' },
  },
};
