import { describe, it, expect } from 'vitest';
import { canAccess, requireAccess, type ArtifactAccessFacts } from '../src/artifacts/access.js';
import {
  ANONYMOUS_CALLER,
  MCP_SCOPES,
  SCOPES,
  isAgentCaller,
  mcpCaller,
  requireScope,
  sessionCaller,
  tokenCaller,
  type Caller,
} from '../src/auth/caller.js';
import type { UserRow } from '../src/db/schema.js';
import { ApiError } from '../src/errors.js';

/**
 * F4: one Caller for every credential. A Caller's scopes narrow the person's
 * own access and never widen it, and today's credentials map to scopes that
 * reproduce today's permissions exactly.
 */

function person(overrides: Partial<UserRow> = {}): UserRow {
  return {
    id: 'usr_owner',
    email: 'owner@example.com',
    displayName: null,
    emailVerified: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

const facts: ArtifactAccessFacts = {
  ownerId: 'usr_owner',
  isPublic: true,
  sharedEmails: [],
  sharedDomains: [],
  expiresAt: null,
};

const OWNER = person();
const connection = { id: 'mcp_1', label: 'Claude' };

describe('the credentials of today, as scopes', () => {
  it('gives a browser session and a CLI token every scope', () => {
    for (const caller of [sessionCaller(OWNER), tokenCaller(OWNER)]) {
      for (const scope of SCOPES) expect(caller.scopes.has(scope)).toBe(true);
    }
  });

  it('keeps the consumer MCP from deleting, sharing widely or making anything public', () => {
    const caller = mcpCaller(OWNER, connection);
    expect(caller.scopes).toBe(MCP_SCOPES);
    expect(caller.scopes.has('artifacts:delete')).toBe(false);
    expect(caller.scopes.has('share:public')).toBe(false);
    expect(caller.scopes.has('share:domain')).toBe(false);
    expect(caller.scopes.has('account:manage')).toBe(false);
    expect(caller.scopes.has('share:named')).toBe(true);
    expect(() => requireScope(caller, 'artifacts:delete')).toThrow(ApiError);
    expect(() => requireScope(caller, 'share:public')).toThrow(/share:public/);
  });

  it('records who acted on the person\'s behalf', () => {
    expect(mcpCaller(OWNER, connection).actor).toEqual({ kind: 'mcp', connectionId: 'mcp_1', label: 'Claude' });
    expect(isAgentCaller(mcpCaller(OWNER, connection))).toBe(true);
    expect(isAgentCaller(tokenCaller(OWNER))).toBe(true);
    expect(isAgentCaller(sessionCaller(OWNER))).toBe(false);
  });

  it('has no workspace until workspaces exist', () => {
    expect(sessionCaller(OWNER).workspace).toBeNull();
    expect(mcpCaller(OWNER, connection).workspace).toBeNull();
  });
});

describe('the access layer takes a Caller', () => {
  it('answers a full-scope caller exactly as it answers the bare user', () => {
    for (const action of ['view', 'comment', 'edit', 'manage'] as const) {
      expect(canAccess(sessionCaller(OWNER), facts, action)).toBe(canAccess(OWNER, facts, action));
      expect(canAccess(ANONYMOUS_CALLER, facts, action)).toBe(canAccess(null, facts, action));
    }
  });

  it('narrows access by scope and never widens it', () => {
    const readOnly: Caller = { ...sessionCaller(OWNER), scopes: new Set(['artifacts:read']) };
    expect(canAccess(readOnly, facts, 'view')).toBe(true);
    expect(canAccess(readOnly, facts, 'edit')).toBe(false);
    expect(canAccess(readOnly, facts, 'comment')).toBe(false);

    const stranger = person({ id: 'usr_x', email: 'x@elsewhere.test' });
    const everything = sessionCaller(stranger);
    expect(canAccess(everything, facts, 'edit')).toBe(false);
  });

  it('says a credential lacks a scope rather than pretending the artifact is missing', () => {
    const readOnly: Caller = { ...sessionCaller(OWNER), scopes: new Set(['artifacts:read']) };
    expect(() => requireAccess(readOnly, facts, 'edit')).toThrow(/artifacts:write/);
  });

  it('still answers "not found" to a caller who cannot see the artifact at all', () => {
    const noScopes: Caller = { ...sessionCaller(person({ id: 'usr_x', email: 'x@e.test' })), scopes: new Set() };
    expect(() => requireAccess(noScopes, { ...facts, isPublic: false }, 'view')).toThrow(
      expect.objectContaining({ code: 'not_found' }),
    );
  });
});
