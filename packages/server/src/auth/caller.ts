/**
 * Who is calling, however they got in.
 *
 * A browser session, a CLI token and an MCP token all resolve to one Caller:
 * the person, the workspace they act in, what this credential is allowed to do
 * (its scopes), and how it arrived. The access layer takes a Caller, so the
 * question "may this request do that?" has one answer: the person's own access
 * to the artifact, narrowed by the credential's scopes.
 *
 * Scopes never add access. A scope missing from a credential takes an ability
 * away from it; a scope present only lets the person do what they could already
 * do in the browser. That keeps "an agent can never do more than its user" true
 * by construction.
 *
 * Workspaces: `workspace` is the workspace the call acts in (new artifacts,
 * folders and templates land there; lists and search show only it). Access to
 * an existing artifact needs membership of the artifact's own workspace, which
 * the access layer checks through its facts. A host caller is pinned: it can
 * only reach its one workspace.
 *
 * Host callers (`via: 'host'`) also carry `typeGrants`: what the host app was
 * granted per kind of artifact (dashboards, decks, docs), on top of the scopes.
 */

import type { McpConnectionRow, UserRow } from '../db/schema.js';
import { ApiError } from '../errors.js';

/**
 * Everything a credential can be allowed to do. Each one narrows the person's
 * own access; none grants anything on its own.
 */
export const SCOPES = [
  /** Read artifacts, their content, versions and comments. */
  'artifacts:read',
  /** Create artifacts and change their content (publish, update, edit ops). */
  'artifacts:write',
  /** Delete an artifact. */
  'artifacts:delete',
  /** Add, reply to, resolve and react to comments. */
  'comments:write',
  /** Share with a named person. */
  'share:named',
  /** Share with a whole email domain, or change roles and expiry broadly. */
  'share:domain',
  /** Make an artifact readable by anyone with the link. */
  'share:public',
  /** Share with every member of the artifact's workspace. */
  'share:workspace',
  /** Change an artifact's own settings: AI mode, page lock, page settings. */
  'settings:write',
  /** Account-level actions: tokens, account deletion, connections. */
  'account:manage',
] as const;
export type Scope = (typeof SCOPES)[number];

/** How a caller reached us. */
export type CallerVia = 'anonymous' | 'session' | 'token' | 'mcp' | 'host';

/** Who acted on the person's behalf, when it was not the person themselves. */
export type CallerActor =
  | { kind: 'mcp'; connectionId: string; label: string }
  | { kind: 'host'; hostId: string };

/** The workspace a call acts in, and the caller's role there. */
export interface CallerWorkspace {
  id: string;
  role?: 'member' | 'admin';
}

/** The kinds of artifact a host grant names. */
export type ArtifactKind = 'dashboards' | 'decks' | 'docs';
export type KindVerb = 'read' | 'write' | 'delete';

/** What a host app was granted, per kind of artifact. Absent: no narrowing by kind. */
export type TypeGrants = Readonly<Record<KindVerb, ReadonlySet<ArtifactKind>>>;

export interface Caller {
  /** Null only for an anonymous reader of a public link. */
  user: UserRow | null;
  /**
   * The workspace this call acts in. Null for anonymous callers and for
   * internal callers that act everywhere the person may.
   */
  workspace: CallerWorkspace | null;
  scopes: ReadonlySet<Scope>;
  via: CallerVia;
  actor?: CallerActor;
  /** Host callers only: the host's grants by kind of artifact. */
  typeGrants?: TypeGrants;
}

/**
 * The scopes an admin can grant a host app (DASHBOARDS_PRD.md §4). `docs:*`,
 * `decks:*`, `dashboards:*` and `comments:*` are accepted when registering and expand to
 * the entries below.
 */
export const HOST_SCOPES = [
  'dashboards:read',
  'dashboards:write',
  'dashboards:delete',
  'decks:read',
  'decks:write',
  'decks:delete',
  'docs:read',
  'docs:write',
  'docs:delete',
  'comments:read',
  'comments:write',
  'share:named',
  'share:workspace',
  'share:public',
  /** Webhook payloads keep quoted text on sensitive artifacts. */
  'webhooks:sensitive',
] as const;
export type HostScope = (typeof HOST_SCOPES)[number];

/** Expands wildcards and drops anything unknown. */
export function normaliseHostScopes(values: readonly string[]): HostScope[] {
  const out = new Set<HostScope>();
  for (const raw of values) {
    const value = raw.trim();
    if (value.endsWith(':*')) {
      const prefix = value.slice(0, -1);
      for (const scope of HOST_SCOPES) if (scope.startsWith(prefix)) out.add(scope);
    } else if ((HOST_SCOPES as readonly string[]).includes(value)) {
      out.add(value as HostScope);
    }
  }
  return HOST_SCOPES.filter((scope) => out.has(scope));
}

/** The kind a type falls under for host grants. */
export function kindOfType(type: string): ArtifactKind {
  return type === 'dashboard' ? 'dashboards' : type === 'deck' ? 'decks' : 'docs';
}

/**
 * A host caller: the person, pinned to one workspace, with what the host was
 * granted. Host scopes become the generic scopes the routes check, and the
 * per-kind grants travel alongside for the access layer.
 */
export function hostCaller(
  user: UserRow,
  options: { hostId: string; workspace: CallerWorkspace; hostScopes: readonly HostScope[] },
): Caller {
  const granted = new Set(options.hostScopes);
  const kinds = (verb: KindVerb): ReadonlySet<ArtifactKind> =>
    new Set((['dashboards', 'decks', 'docs'] as const).filter((kind) => granted.has(`${kind}:${verb}` as HostScope)));
  const typeGrants: TypeGrants = { read: kinds('read'), write: kinds('write'), delete: kinds('delete') };
  const scopes = new Set<Scope>();
  if (typeGrants.read.size > 0) scopes.add('artifacts:read');
  if (typeGrants.write.size > 0) {
    scopes.add('artifacts:write');
    scopes.add('settings:write');
  }
  if (typeGrants.delete.size > 0) scopes.add('artifacts:delete');
  if (granted.has('comments:write')) scopes.add('comments:write');
  for (const share of ['share:named', 'share:workspace', 'share:public'] as const) {
    if (granted.has(share)) scopes.add(share);
  }
  return {
    user,
    workspace: options.workspace,
    scopes,
    via: 'host',
    actor: { kind: 'host', hostId: options.hostId },
    typeGrants,
  };
}

/**
 * Whether a host caller's grants cover this verb on this type. Every other
 * caller passes: their scopes already said what they may do.
 */
export function typeAllows(caller: Caller, type: string | undefined, verb: KindVerb): boolean {
  if (!caller.typeGrants || type === undefined) return true;
  return caller.typeGrants[verb].has(kindOfType(type));
}

/** Throws unless a host caller was granted this verb on this type. */
export function requireTypeGrant(caller: Caller, type: string, verb: KindVerb): void {
  if (typeAllows(caller, type, verb)) return;
  throw new ApiError('forbidden', `This credential is not allowed to do that (it lacks the ${kindOfType(type)}:${verb} scope).`);
}

const ALL: ReadonlySet<Scope> = new Set(SCOPES);

/**
 * What the consumer MCP connection may do. Today's rules, written as scopes:
 * it reads, writes, comments and shares with one named person, and can never
 * delete, share with a domain, make anything public, or touch the account.
 */
export const MCP_SCOPES: ReadonlySet<Scope> = new Set<Scope>([
  'artifacts:read',
  'artifacts:write',
  'comments:write',
  'share:named',
]);

/** Nobody signed in: they can read what is public, and nothing else. */
export const ANONYMOUS_CALLER: Caller = Object.freeze({
  user: null,
  workspace: null,
  scopes: new Set<Scope>(['artifacts:read']),
  via: 'anonymous',
}) as Caller;

export function sessionCaller(user: UserRow, workspace: CallerWorkspace | null = null): Caller {
  return { user, workspace, scopes: ALL, via: 'session' };
}

/** A CLI or API token. It stands in for the person fully, as it always has. */
export function tokenCaller(user: UserRow, workspace: CallerWorkspace | null = null): Caller {
  return { user, workspace, scopes: ALL, via: 'token' };
}

export function mcpCaller(
  user: UserRow,
  connection: Pick<McpConnectionRow, 'id' | 'label'>,
  workspace: CallerWorkspace | null = null,
): Caller {
  return {
    user,
    workspace,
    scopes: MCP_SCOPES,
    via: 'mcp',
    actor: { kind: 'mcp', connectionId: connection.id, label: connection.label || 'Agent' },
  };
}

/** A caller standing in for the server itself or a test: a person with every scope. */
export function trustedCaller(user: UserRow | null): Caller {
  return user ? { user, workspace: null, scopes: ALL, via: 'session' } : ANONYMOUS_CALLER;
}

export function hasScope(caller: Caller, scope: Scope): boolean {
  return caller.scopes.has(scope);
}

/** Throws a plain refusal unless the credential carries the scope. */
export function requireScope(caller: Caller, scope: Scope): void {
  if (caller.scopes.has(scope)) return;
  throw new ApiError('forbidden', `This credential is not allowed to do that (it lacks the ${scope} scope).`);
}

/** True when an agent made the call rather than a person in the browser. */
export function isAgentCaller(caller: Caller): boolean {
  return caller.via === 'token' || caller.via === 'mcp' || caller.via === 'host';
}

/** Duck-type check, for functions that accept either a Caller or a bare user. */
export function isCaller(value: unknown): value is Caller {
  return (
    typeof value === 'object' &&
    value !== null &&
    'scopes' in value &&
    'via' in value &&
    (value as { scopes: unknown }).scopes instanceof Set
  );
}
