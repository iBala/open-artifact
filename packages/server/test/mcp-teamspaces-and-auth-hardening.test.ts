import { describe, it, expect, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestServer, signIn, jsonBody, type TestServer } from './helpers/server.js';
import { contextOf } from '../src/http/app.js';
import { mcpConnections } from '../src/db/schema.js';

describe('MCP teamspace tools & auth hardening', () => {
  let server: TestServer | null = null;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
  });

  async function mcpCall(
    srv: TestServer,
    token: string,
    name: string,
    args: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) {
    const res = await srv.request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as {
      result?: { content?: { type: string; text: string }[]; isError?: boolean };
      error?: { message: string };
    };
  }

  it('provisions a Teamspace + Specs/Designs subfolders + files an artifact via MCP', async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' });
    const alice = await signIn(server, 'alice@appliedai.club');
    const minted = (await (
      await alice.as('/api/auth/mcp-tokens', jsonBody({ label: 'Workbench Harness' }))
    ).json()) as { token: string; connectionId: string };

    // 1. Create Teamspace via MCP
    const tsCall = await mcpCall(server, minted.token, 'create_teamspace', {
      name: 'Project Alpha',
      auto_join_domain: 'appliedai.club',
      default_role: 'editor',
    });
    expect(tsCall.result?.isError).not.toBe(true);
    const ts = JSON.parse(tsCall.result!.content![0]!.text) as {
      id: string;
      name: string;
      auto_join_domain: string;
      default_role: string;
    };
    expect(ts.name).toBe('Project Alpha');
    expect(ts.auto_join_domain).toBe('appliedai.club');

    // 2. Create Specs subfolder via MCP
    const folderCall = await mcpCall(server, minted.token, 'create_teamspace_folder', {
      teamspace_id: ts.id,
      name: 'Specs',
    });
    expect(folderCall.result?.isError).not.toBe(true);
    const folder = JSON.parse(folderCall.result!.content![0]!.text) as {
      id: string;
      teamspace_id: string;
      name: string;
      parent_id: string | null;
    };
    expect(folder.teamspace_id).toBe(ts.id);
    expect(folder.name).toBe('Specs');
    expect(folder.parent_id).toBeNull();

    // 3. list_folders shows the Teamspace and Specs subfolder
    const listCall = await mcpCall(server, minted.token, 'list_folders', {});
    const listText = listCall.result!.content![0]!.text;
    expect(listText).toContain('Project Alpha');
    expect(listText).toContain(ts.id);
    expect(listText).toContain('Specs');
    expect(listText).toContain(folder.id);

    // 4. Create doc and file it into Project Alpha -> Specs
    const doc = (await (
      await alice.as('/api/artifacts', jsonBody({ type: 'doc', content: '# Architecture Spec' }))
    ).json()) as { id: string };
    const fileCall = await mcpCall(server, minted.token, 'file_artifact', {
      artifact_id: doc.id,
      teamspace_id: ts.id,
      folder_id: folder.id,
    });
    expect(fileCall.result?.isError).not.toBe(true);
    expect(fileCall.result!.content![0]!.text).toContain(ts.id);
    expect(fileCall.result!.content![0]!.text).toContain(folder.id);
  });

  it('enforces 24h hard TTLs and captures device details on CLI device-flow & MCP logins', async () => {
    server = createTestServer({
      SIGNUP_MODE: 'open',
      SESSION_MAX_AGE_HOURS: '24',
      OAUTH_TOKEN_MAX_AGE_HOURS: '24',
    });
    const alice = await signIn(server, 'alice@appliedai.club');

    // 1. CLI device flow captures device details and caps expiry to 24h
    const startRes = await server.request(
      '/api/auth/device',
      jsonBody({
        label: 'Applied AI CLI',
        device_id: 'dev_mac_001',
        os: 'macOS 15.2',
        hostname: 'bala-mbp',
        client_name: 'open-artifact-cli',
      }),
    );
    expect(startRes.status).toBe(200);
    const started = (await startRes.json()) as { deviceCode: string; userCode: string };

    const approveRes = await alice.as('/api/auth/device/approve', jsonBody({ userCode: started.userCode, approve: true }));
    expect(approveRes.status).toBe(200);

    const pollRes = await server.request('/api/auth/device/token', jsonBody({ deviceCode: started.deviceCode }));
    expect(pollRes.status).toBe(200);
    const polled = (await pollRes.json()) as { token: string; expiresAt: string };
    const cliHours = (Date.parse(polled.expiresAt) - Date.now()) / 3600_000;
    expect(cliHours).toBeGreaterThan(23.5);
    expect(cliHours).toBeLessThanOrEqual(24.1);

    // 2. MCP token captures device headers & 24h hard TTL
    const minted = (await (
      await alice.as('/api/auth/mcp-tokens', jsonBody({ label: 'Antigravity', client_name: 'Antigravity' }))
    ).json()) as { token: string; connectionId: string; expiresAt: string };
    const mcpHours = (Date.parse(minted.expiresAt) - Date.now()) / 3600_000;
    expect(mcpHours).toBeGreaterThan(23.5);
    expect(mcpHours).toBeLessThanOrEqual(24.1);

    // Making an MCP call with device headers updates device metadata + lastSeenAt
    await mcpCall(
      server,
      minted.token,
      'list_folders',
      {},
      {
        'X-OA-Device-Id': 'agy_device_99',
        'X-OA-OS': 'macOS',
        'X-OA-Hostname': 'studio-mac',
        'X-OA-Client-Name': 'Antigravity Harness',
      },
    );

    // 3. GET /api/auth/sessions exposes device details & expiresAt for both CLI and MCP
    const sessions = (await (await alice.as('/api/auth/sessions')).json()) as {
      sessions: { expiresAt: string }[];
      tokens: { deviceId: string; os: string; hostname: string; clientName: string; expiresAt: string }[];
      mcpConnections: {
        id: string;
        deviceId: string;
        os: string;
        hostname: string;
        clientName: string;
        lastSeenAt: string;
        expiresAt: string;
      }[];
    };
    const browserHours = (Date.parse(sessions.sessions[0]!.expiresAt) - Date.now()) / 3600_000;
    expect(browserHours).toBeGreaterThan(23.5);
    expect(browserHours).toBeLessThanOrEqual(24.1);

    expect(sessions.tokens[0]).toMatchObject({
      deviceId: 'dev_mac_001',
      os: 'macOS 15.2',
      hostname: 'bala-mbp',
      clientName: 'open-artifact-cli',
    });
    expect(sessions.mcpConnections[0]).toMatchObject({
      deviceId: 'agy_device_99',
      os: 'macOS',
      hostname: 'studio-mac',
      clientName: 'Antigravity Harness',
    });
    expect(sessions.mcpConnections[0]!.lastSeenAt).toBeTruthy();

    // 4. Expiring the MCP connection hard-blocks further MCP calls
    const ctx = contextOf(server.app);
    ctx.database.db
      .update(mcpConnections)
      .set({ expiresAt: new Date(Date.now() - 1000).toISOString() })
      .where(eq(mcpConnections.id, minted.connectionId))
      .run();

    const rejected = await server.request('/mcp', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${minted.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_folders', arguments: {} } }),
    });
    expect(rejected.status).toBe(401);
  });

  it('captures device metadata on POST /api/auth/cli-token', async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' });
    const alice = await signIn(server, 'cli-user@appliedai.club');

    const { code } = contextOf(server.app).auth.requestSignInCode('cli-user@appliedai.club');
    const tokenRes = await server.request(
      '/api/auth/cli-token',
      jsonBody({
        email: 'cli-user@appliedai.club',
        code,
        label: 'macOS terminal',
        device_id: 'dev_cli_token_123',
        os: 'macOS 15.3',
        hostname: 'studio-laptop',
        client_name: 'open-artifact-cli',
      }),
    );
    expect(tokenRes.status).toBe(200);

    const sessions = (await (await alice.as('/api/auth/sessions')).json()) as {
      tokens: {
        label: string | null;
        deviceId: string | null;
        os: string | null;
        hostname: string | null;
        clientName: string | null;
      }[];
    };
    expect(sessions.tokens[0]).toMatchObject({
      label: 'macOS terminal',
      deviceId: 'dev_cli_token_123',
      os: 'macOS 15.3',
      hostname: 'studio-laptop',
      clientName: 'open-artifact-cli',
    });
  });
});
