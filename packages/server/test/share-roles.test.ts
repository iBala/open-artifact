import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { canAccess, shareRoleOf, type ArtifactAccessFacts } from '../src/artifacts/access.js';
import type { UserRow } from '../src/db/schema.js';
import {
  createTestServer,
  signIn,
  jsonBody,
  type TestServer,
  type SignedInUser,
  type PublishedArtifact,
} from './helpers/server.js';

/**
 * Share roles: a viewer reads, a commenter also comments, an editor also edits.
 * Only the owner manages, whatever the role.
 */

function person(email: string, overrides: Partial<UserRow> = {}): UserRow {
  return {
    id: `usr_${email}`,
    email,
    displayName: null,
    emailVerified: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

function facts(overrides: Partial<ArtifactAccessFacts> = {}): ArtifactAccessFacts {
  return {
    ownerId: 'usr_owner',
    isPublic: false,
    sharedEmails: [],
    sharedDomains: [],
    expiresAt: null,
    ...overrides,
  };
}

const READER = person('reader@acme.test');

describe('what each role allows', () => {
  const cases = [
    { role: 'viewer', view: true, comment: false, edit: false, manage: false },
    { role: 'commenter', view: true, comment: true, edit: false, manage: false },
    { role: 'editor', view: true, comment: true, edit: true, manage: false },
  ] as const;

  for (const expected of cases) {
    it(`a ${expected.role} by address`, () => {
      const artifact = facts({
        sharedEmails: [READER.email],
        roles: { emails: { [READER.email]: expected.role } },
      });
      expect(canAccess(READER, artifact, 'view')).toBe(expected.view);
      expect(canAccess(READER, artifact, 'comment')).toBe(expected.comment);
      expect(canAccess(READER, artifact, 'edit')).toBe(expected.edit);
      expect(canAccess(READER, artifact, 'manage')).toBe(expected.manage);
    });

    it(`a ${expected.role} through their domain`, () => {
      const artifact = facts({
        sharedDomains: ['acme.test'],
        roles: { domains: { 'acme.test': expected.role } },
      });
      expect(canAccess(READER, artifact, 'comment')).toBe(expected.comment);
      expect(canAccess(READER, artifact, 'edit')).toBe(expected.edit);
    });
  }

  it('treats a share with no recorded role as a commenter, as before roles existed', () => {
    const artifact = facts({ sharedEmails: [READER.email] });
    expect(shareRoleOf(READER, artifact)).toBe('commenter');
    expect(canAccess(READER, artifact, 'comment')).toBe(true);
    expect(canAccess(READER, artifact, 'edit')).toBe(false);
  });

  it('gives the stronger role when a person has an address share and a domain share', () => {
    const artifact = facts({
      sharedEmails: [READER.email],
      sharedDomains: ['acme.test'],
      roles: { emails: { [READER.email]: 'viewer' }, domains: { 'acme.test': 'editor' } },
    });
    expect(shareRoleOf(READER, artifact)).toBe('editor');
    expect(canAccess(READER, artifact, 'edit')).toBe(true);
  });

  it('lets the owner edit, and nobody on a public link', () => {
    const owner = person('owner@acme.test', { id: 'usr_owner' });
    const artifact = facts({ isPublic: true });
    expect(canAccess(owner, artifact, 'edit')).toBe(true);
    expect(canAccess(READER, artifact, 'edit')).toBe(false);
    expect(canAccess(null, artifact, 'edit')).toBe(false);
  });

  it('takes editing away with everything else when the link expires', () => {
    const artifact = facts({
      sharedEmails: [READER.email],
      roles: { emails: { [READER.email]: 'editor' } },
      expiresAt: '2020-01-01T00:00:00.000Z',
    });
    expect(canAccess(READER, artifact, 'edit')).toBe(false);
  });

  it('gives an unverified address no role', () => {
    const unverified = person('reader@acme.test', { emailVerified: 0 });
    const artifact = facts({
      sharedEmails: [unverified.email],
      roles: { emails: { [unverified.email]: 'editor' } },
    });
    expect(shareRoleOf(unverified, artifact)).toBeNull();
    expect(canAccess(unverified, artifact, 'edit')).toBe(false);
  });
});

describe('roles through the sharing API', () => {
  let server: TestServer;
  let owner: SignedInUser;
  let artifact: PublishedArtifact;

  beforeEach(async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' });
    owner = await signIn(server, 'owner@example.com');
    artifact = await owner.publish({ type: 'markdown', content: '# Plan\n\nThe plan.' });
  });

  afterEach(() => server.close());

  const share = (email: string, role?: string) =>
    owner.as(`/api/artifacts/${artifact.id}/sharing/people`, jsonBody({ email, role }));

  const youMay = async (who: SignedInUser) => {
    const response = await who.as(`/api/artifacts/by-slug/${artifact.slug}`);
    return ((await response.json()) as { youMay: Record<string, boolean> }).youMay;
  };

  it('defaults a new share to commenter', async () => {
    const response = await share('colleague@example.com');
    const state = (await response.json()) as { people: { email: string; role: string }[] };
    expect(state.people[0]?.role).toBe('commenter');
  });

  it('stops a viewer from commenting', async () => {
    const viewer = await signIn(server, 'viewer@example.com');
    await share('viewer@example.com', 'viewer');

    expect(await youMay(viewer)).toEqual({ comment: false, edit: false, manage: false });
    const comment = await viewer.as(
      `/api/artifacts/${artifact.id}/comments`,
      jsonBody({ body: 'Looks good' }),
    );
    expect(comment.status).toBe(404);
  });

  it('tells an editor they may edit, but not manage', async () => {
    const editor = await signIn(server, 'editor@example.com');
    await share('editor@example.com', 'editor');
    expect(await youMay(editor)).toEqual({ comment: true, edit: true, manage: false });
  });

  it('changes the role when the same person is shared with again, without a second email', async () => {
    await share('colleague@example.com', 'viewer');
    const sent = server.mailer.sent.length;

    const again = await share('colleague@example.com', 'editor');
    expect(again.status).toBe(200);
    const state = (await again.json()) as { people: { role: string }[] };
    expect(state.people).toHaveLength(1);
    expect(state.people[0]?.role).toBe('editor');
    expect(server.mailer.sent.length).toBe(sent);
  });

  it('refuses a role that does not exist', async () => {
    const response = await share('colleague@example.com', 'admin');
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('viewer');
  });

  it('applies a domain role', async () => {
    const colleague = await signIn(server, 'someone@acme.test');
    await owner.as(
      `/api/artifacts/${artifact.id}/sharing/domains`,
      jsonBody({ domain: 'acme.test', role: 'viewer' }),
    );
    expect(await youMay(colleague)).toEqual({ comment: false, edit: false, manage: false });
  });
});
