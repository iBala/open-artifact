import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createTestServer, signIn, jsonBody, type TestServer, type SignedInUser } from './helpers/server.js';

describe('sidebar teamspaces', () => {
  let server: TestServer;
  let alice: SignedInUser;
  let bob: SignedInUser;
  let charlie: SignedInUser;

  beforeEach(async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' });
    alice = await signIn(server, 'alice@acme.io');
    bob = await signIn(server, 'bob@acme.io');
    charlie = await signIn(server, 'charlie@partner.dev');
  });

  afterEach(async () => {
    await server.close();
  });

  it('supports org domain auto-join, explicit invites, subfolders, and artifact placement', async () => {
    // Blocks consumer email providers and foreign domains
    expect(
      (await alice.as('/api/teamspaces', jsonBody({ name: 'Bad', autoJoinDomain: 'gmail.com' }))).status,
    ).toBe(400);
    expect(
      (await alice.as('/api/teamspaces', jsonBody({ name: 'Foreign', autoJoinDomain: 'othercorp.io' }))).status,
    ).toBe(403);

    // Create Teamspace with verified org domain auto-join + external invite
    const createdRes = await alice.as(
      '/api/teamspaces',
      jsonBody({
        name: 'Acme Engineering',
        autoJoinDomain: 'acme.io',
        defaultRole: 'editor',
        allowPublic: false,
        members: [{ email: 'charlie@partner.dev', role: 'editor' }],
      }),
    );
    expect(createdRes.status).toBe(201);
    const ts = (await createdRes.json()) as { id: string; name: string; role: string; allowPublic: boolean };
    expect(ts.role).toBe('admin');
    expect(ts.allowPublic).toBe(false);

    // Bob auto-joins via @acme.io; Charlie belongs via explicit invite
    const bobList = (await (await bob.as('/api/teamspaces')).json()) as { teamspaces: { id: string; role: string }[] };
    expect(bobList.teamspaces.some((t) => t.id === ts.id && t.role === 'editor')).toBe(true);

    const charlieList = (await (await charlie.as('/api/teamspaces')).json()) as {
      teamspaces: { id: string; role: string }[];
    };
    expect(charlieList.teamspaces.some((t) => t.id === ts.id && t.role === 'editor')).toBe(true);

    // Bob creates a subfolder and a doc inside the Teamspace
    const folderRes = await bob.as(`/api/teamspaces/${ts.id}/folders`, jsonBody({ name: 'RFCs' }));
    expect(folderRes.status).toBe(201);
    const folder = (await folderRes.json()) as { id: string };

    const docRes = await bob.as(
      '/api/artifacts',
      jsonBody({ type: 'doc', content: '# RFC 001', teamspaceId: ts.id, teamspaceFolderId: folder.id }),
    );
    expect(docRes.status).toBe(201);
    const doc = (await docRes.json()) as { id: string; slug: string };

    // Alice (admin) and Charlie (editor) can both read it immediately
    expect((await alice.as(`/api/artifacts/${doc.id}`)).status).toBe(200);
    expect((await charlie.as(`/api/artifacts/${doc.id}`)).status).toBe(200);

    // Public link is refused because allowPublic is false
    const pubRes = await alice.as(`/api/artifacts/${doc.id}/sharing/public`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isPublic: true }),
    });
    expect(pubRes.status).toBe(403);

    // Teamspace admin (Alice) has manage custody over Bob's Teamspace doc
    const delRes = await alice.as(`/api/artifacts/${doc.id}?confirm=true`, { method: 'DELETE' });
    expect(delRes.status).toBe(204);
  });

  it('revokes access on offboarding and preserves Teamspace artifacts on account deletion & teamspace delete', async () => {
    const ts = (await (
      await alice.as(
        '/api/teamspaces',
        jsonBody({
          name: 'Studio Ops',
          members: [{ email: 'charlie@partner.dev', role: 'editor' }],
        }),
      )
    ).json()) as { id: string };

    // Charlie creates a doc in the Teamspace
    const doc = (await (
      await charlie.as('/api/artifacts', jsonBody({ type: 'doc', content: '# Client Runbook', teamspaceId: ts.id }))
    ).json()) as { id: string };

    // Alice removes Charlie from the Teamspace
    const membersRes = (await (await alice.as(`/api/teamspaces/${ts.id}/members`)).json()) as {
      members: { id: string; email: string }[];
    };
    const charlieRow = membersRes.members.find((m) => m.email === 'charlie@partner.dev')!;
    const removeRes = await alice.as(`/api/teamspaces/${ts.id}/members/${charlieRow.id}`, { method: 'DELETE' });
    expect(removeRes.status).toBe(200);

    // Charlie immediately loses access even though they originally created the doc; Alice still owns custody
    expect((await charlie.as(`/api/artifacts/${doc.id}`)).status).toBe(404);
    expect((await alice.as(`/api/artifacts/${doc.id}`)).status).toBe(200);

    // Deleting Charlie's account preserves the Teamspace artifact and transfers owner_id to Alice
    const delAcct = await charlie.as('/api/auth/account?confirm=true', { method: 'DELETE' });
    expect(delAcct.status).toBe(204);
    expect((await alice.as(`/api/artifacts/${doc.id}`)).status).toBe(200);

    // Deleting the Teamspace preserves the artifact by unfiling it
    const delTs = await alice.as(`/api/teamspaces/${ts.id}`, { method: 'DELETE' });
    expect(delTs.status).toBe(204);
    expect((await alice.as(`/api/artifacts/${doc.id}`)).status).toBe(200);
  });

  it('sends invite emails on new teamspace members (and not on duplicates or self)', async () => {
    const beforeCount = server.mailer.sent.length;
    const createdRes = await alice.as(
      '/api/teamspaces',
      jsonBody({
        name: 'Design System',
        members: [{ email: 'charlie@partner.dev', role: 'editor' }],
      }),
    );
    expect(createdRes.status).toBe(201);
    const ts = (await createdRes.json()) as { id: string };

    // Initial invite emailed Charlie, not Alice
    const afterCreate = server.mailer.sent.slice(beforeCount);
    expect(afterCreate).toHaveLength(1);
    expect(afterCreate[0]!.to).toBe('charlie@partner.dev');
    expect(afterCreate[0]!.subject).toContain('Design System');
    expect(afterCreate[0]!.text).toContain('Open it with the link below.');

    // Adding a brand-new external email (no account yet) sends the new-account wording
    const inviteRes = await alice.as(
      `/api/teamspaces/${ts.id}/members`,
      jsonBody({ email: 'newcomer@client.io', role: 'viewer' }),
    );
    expect(inviteRes.status).toBe(201);
    expect(((await inviteRes.json()) as { notified: boolean }).notified).toBe(true);

    const newcomerMail = server.mailer.lastTo('newcomer@client.io');
    expect(newcomerMail).toBeDefined();
    expect(newcomerMail!.subject).toContain('Design System');
    expect(newcomerMail!.text).toContain('sign-in code');

    // Re-posting the same member updates role without sending a second email
    const countBeforeRepeat = server.mailer.sent.length;
    const repeatRes = await alice.as(
      `/api/teamspaces/${ts.id}/members`,
      jsonBody({ email: 'newcomer@client.io', role: 'editor' }),
    );
    expect(repeatRes.status).toBe(200);
    expect(((await repeatRes.json()) as { notified: boolean }).notified).toBe(false);
    expect(server.mailer.sent.length).toBe(countBeforeRepeat);
  });

  it('allows a person invited to a teamspace to sign up in invite-only mode', async () => {
    const inviteOnly = createTestServer({ SIGNUP_MODE: 'invite-only' });
    try {
      const owner = await signIn(inviteOnly, 'owner@studio.io');
      const ts = (await (
        await owner.as('/api/teamspaces', jsonBody({ name: 'Client Portal' }))
      ).json()) as { id: string };

      const inviteRes = await owner.as(
        `/api/teamspaces/${ts.id}/members`,
        jsonBody({ email: 'guest@client.io', role: 'editor' }),
      );
      expect(inviteRes.status).toBe(201);

      // Guest can now sign in despite invite-only mode and immediately sees the teamspace
      const guest = await signIn(inviteOnly, 'guest@client.io');
      const list = (await (await guest.as('/api/teamspaces')).json()) as {
        teamspaces: { id: string; role: string }[];
      };
      expect(list.teamspaces.some((t) => t.id === ts.id && t.role === 'editor')).toBe(true);
    } finally {
      await inviteOnly.close();
    }
  });

  it('moves folders across My Folders and Teamspaces while preserving hierarchy and artifacts', async () => {
    const ts1 = (await (
      await alice.as('/api/teamspaces', jsonBody({ name: 'Alpha', autoJoinDomain: 'acme.io', defaultRole: 'editor' }))
    ).json()) as { id: string };
    const ts2 = (await (
      await alice.as('/api/teamspaces', jsonBody({ name: 'Beta', autoJoinDomain: 'acme.io', defaultRole: 'editor' }))
    ).json()) as { id: string };

    // 1. Personal folder + nested subfolder + owned doc -> move into Teamspace Alpha
    const parentFld = (await (await alice.as('/api/folders', jsonBody({ name: 'Client A' }))).json()) as { id: string };
    const childFld = (await (
      await alice.as('/api/folders', jsonBody({ name: 'Specs', parentId: parentFld.id }))
    ).json()) as { id: string };
    const doc = (await (
      await alice.as('/api/artifacts', jsonBody({ type: 'doc', content: '# Personal Spec' }))
    ).json()) as { id: string };
    await alice.as(`/api/artifacts/${doc.id}/folder`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderId: childFld.id }),
    });

    const moveToTs = await alice.as(
      `/api/folders/${parentFld.id}/move-to-teamspace`,
      jsonBody({ teamspaceId: ts1.id }),
    );
    expect(moveToTs.status).toBe(200);
    const moved1 = (await moveToTs.json()) as { folder: { id: string; name: string }; movedArtifacts: number };
    expect(moved1.folder.name).toBe('Client A');
    expect(moved1.movedArtifacts).toBe(1);

    // Bob (in Alpha) can now read the doc, and Alice's personal folders no longer have Client A
    expect((await bob.as(`/api/artifacts/${doc.id}`)).status).toBe(200);
    const personalAfter = (await (await alice.as('/api/folders')).json()) as { folders: { id: string }[] };
    expect(personalAfter.folders.some((f) => f.id === parentFld.id)).toBe(false);

    // 2. Move the Teamspace subfolder tree from Alpha -> Beta
    const moveCross = await alice.as(
      `/api/teamspaces/${ts1.id}/folders/${moved1.folder.id}/move`,
      jsonBody({ targetTeamspaceId: ts2.id }),
    );
    expect(moveCross.status).toBe(200);
    const tsListing = (await (await alice.as('/api/teamspaces')).json()) as {
      folders: { id: string; teamspaceId: string; name: string }[];
      artifacts: { id: string; teamspaceId: string }[];
    };
    expect(tsListing.folders.some((f) => f.teamspaceId === ts2.id && f.name === 'Client A')).toBe(true);
    expect(tsListing.folders.some((f) => f.teamspaceId === ts2.id && f.name === 'Specs')).toBe(true);
    expect(tsListing.artifacts.some((a) => a.id === doc.id && a.teamspaceId === ts2.id)).toBe(true);

    // 3. Move the Teamspace subfolder tree out of Beta -> back to Alice's My Folders
    const moveOut = await alice.as(
      `/api/teamspaces/${ts2.id}/folders/${moved1.folder.id}/move`,
      jsonBody({ targetTeamspaceId: null }),
    );
    expect(moveOut.status).toBe(200);
    const personalFinal = (await (await alice.as('/api/folders')).json()) as {
      folders: { id: string; name: string }[];
      items: { artifactId: string }[];
    };
    expect(personalFinal.folders.some((f) => f.name === 'Client A')).toBe(true);
    expect(personalFinal.folders.some((f) => f.name === 'Specs')).toBe(true);
    expect(personalFinal.items.some((i) => i.artifactId === doc.id)).toBe(true);
    expect((await bob.as(`/api/artifacts/${doc.id}`)).status).toBe(404);
  });
});
