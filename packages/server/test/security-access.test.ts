import { describe, expect, it } from 'vitest';
import { createTestServer, jsonBody, signIn } from './helpers/server.js';

describe('Security PR 2: Access Control, IDOR & MCP hardening', () => {
  it('prevents a non-admin teamspace editor from moving another member’s artifacts across teamspaces', async () => {
    const server = createTestServer({ SIGNUP_MODE: 'open' });
    try {
      const owner = await signIn(server, 'owner@acme.test');
      const editor = await signIn(server, 'editor@acme.test');

      const tsA = (await (await owner.as('/api/teamspaces', jsonBody({ name: 'Team A' }))).json()) as { id: string };
      expect(
        (await owner.as(`/api/teamspaces/${tsA.id}/members`, jsonBody({ email: 'editor@acme.test', role: 'editor' }))).status,
      ).toBe(201);

      const tsB = (await (await editor.as('/api/teamspaces', jsonBody({ name: 'Team B' }))).json()) as { id: string };
      const folderA = (await (
        await owner.as(`/api/teamspaces/${tsA.id}/folders`, jsonBody({ name: 'Shared Folder' }))
      ).json()) as { id: string };

      const ownerArt = await owner.publish({ type: 'markdown', title: 'Owner Secret', content: '# Secret' });
      const editorArt = await editor.publish({ type: 'markdown', title: 'Editor Doc', content: '# Mine' });

      expect(
        (
          await owner.as(`/api/artifacts/${ownerArt.id}/teamspace`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamspaceId: tsA.id, folderId: folderA.id }),
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await editor.as(`/api/artifacts/${editorArt.id}/teamspace`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamspaceId: tsA.id, folderId: folderA.id }),
          })
        ).status,
      ).toBe(200);

      const moveRes = await editor.as(
        `/api/teamspaces/${tsA.id}/folders/${folderA.id}/move`,
        jsonBody({ targetTeamspaceId: tsB.id, targetParentId: null }),
      );
      expect(moveRes.status).toBe(200);
      const movedBody = (await moveRes.json()) as { movedArtifacts: number };
      expect(movedBody.movedArtifacts).toBe(1);

      // Verify owner's artifact stayed in Team A (unfiled to Team A root) and editor's moved to Team B
      const ownerArtState = (await (await owner.as(`/api/artifacts/${ownerArt.id}`)).json()) as {
        teamspaceId: string | null;
        teamspaceFolderId: string | null;
      };
      const editorArtState = (await (await editor.as(`/api/artifacts/${editorArt.id}`)).json()) as {
        teamspaceId: string | null;
      };
      expect(ownerArtState.teamspaceId).toBe(tsA.id);
      expect(ownerArtState.teamspaceFolderId).toBeNull();
      expect(editorArtState.teamspaceId).toBe(tsB.id);
    } finally {
      server.close();
    }
  });

  it('blocks cross-workspace reads/applications of shared brands', async () => {
    const server = createTestServer({ SIGNUP_MODE: 'open', ADMIN_EMAILS: 'admin@acme.test' });
    try {
      const admin = await signIn(server, 'admin@acme.test');
      const outsider = await signIn(server, 'outsider@other.test');

      const wsRes = await admin.as(
        '/api/admin/workspaces',
        jsonBody({ name: 'Private Corp', slug: 'private-corp', openMembership: false }),
      );
      expect(wsRes.status).toBe(201);
      const privateWs = (await wsRes.json()) as { id: string };

      const switchRes = await admin.as('/api/workspaces/current', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId: privateWs.id }),
      });
      expect(switchRes.status).toBe(200);

      const brandRes = await admin.as(
        '/api/brands',
        jsonBody({ name: 'Private Corp Brand', shared: true }),
      );
      expect(brandRes.status).toBe(201);
      const brand = (await brandRes.json()) as { id: string };

      // Outsider in default workspace tries to apply Private Corp's shared brand to their doc
      const outsiderDoc = await outsider.publish({
        type: 'doc',
        title: 'Outsider Doc',
        content: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] }),
      });
      const applyRes = await outsider.as(
        `/api/artifacts/${outsiderDoc.id}/page/brand`,
        jsonBody({ brandId: brand.id }),
      );
      expect(applyRes.status).toBe(404);
    } finally {
      server.close();
    }
  });

  it('blocks MCP callers without share:domain from creating auto-join domain teamspaces, while allowing filing into existing ones', async () => {
    const server = createTestServer({ SIGNUP_MODE: 'open', ADMIN_EMAILS: 'admin@acme.test' });
    try {
      const admin = await signIn(server, 'admin@acme.test');
      const doc = await admin.publish({ title: 'Internal Spec', content: '# Spec', type: 'markdown' });

      // Admin creates an auto-join domain teamspace via interactive browser session
      const tsRes = await admin.as(
        '/api/teamspaces',
        jsonBody({ name: 'Acme All', autoJoinDomain: 'acme.test' }),
      );
      expect(tsRes.status).toBe(201);
      const ts = (await tsRes.json()) as { id: string };

      const tokRes = await admin.as('/api/auth/mcp-tokens', jsonBody({ label: 'agent-mcp' }));
      expect(tokRes.status).toBe(201);
      const { token } = (await tokRes.json()) as { token: string };

      const mcpCall = async (name: string, args: Record<string, unknown>) =>
        server.request('/mcp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: args },
          }),
        });

      const createRes = await mcpCall('create_teamspace', {
        name: 'Sneaky Domain Team',
        auto_join_domain: 'acme.test',
      });
      const createText = await createRes.text();
      expect(createText).toContain('isError');

      const fileRes = await mcpCall('file_artifact', {
        artifact_id: doc.id,
        teamspace_id: ts.id,
      });
      const fileText = await fileRes.text();
      expect(fileText).not.toContain('"isError":true');
      expect(fileText).toContain('Moved');
    } finally {
      server.close();
    }
  });
});
