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
});
