import { describe, expect, it } from 'vitest';
import { createTestServer, signIn, signInCodeFor, TEST_BASE_URL } from './helpers/server.js';

describe('Security PR 1: account:manage scope, CSRF, safeRedirect & security headers', () => {
  it('blocks non-account:manage and non-session callers from device/approve, mcp-tokens, sessions, and account deletion', async () => {
    const server = createTestServer();
    try {
      const user = await signIn(server, 'alice@example.com');

      // Mint an MCP token (lacks account:manage scope) via browser session
      const mcpRes = await user.as('/api/auth/mcp-tokens', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'Test MCP' }),
      });
      expect(mcpRes.status).toBe(201);
      const mcp = (await mcpRes.json()) as { token: string };

      // 1. MCP token cannot list sessions, mint MCP tokens, or delete account
      const r1 = await server.request('/api/auth/sessions', {
        headers: { authorization: `Bearer ${mcp.token}` },
      });
      expect([401, 403]).toContain(r1.status);

      const r2 = await server.request('/api/auth/mcp-tokens', {
        method: 'POST',
        headers: { authorization: `Bearer ${mcp.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'Escalated' }),
      });
      expect([401, 403]).toContain(r2.status);

      const r3 = await server.request('/api/auth/account?confirm=true', {
        method: 'DELETE',
        headers: { authorization: `Bearer ${mcp.token}` },
      });
      expect([401, 403]).toContain(r3.status);

      // 2. Mint a real CLI API token (via: 'token') and verify it still gets 403 on device/approve (must be interactive session)
      await server.request('/api/auth/code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'alice@example.com' }),
      });
      const cliCode = signInCodeFor(server, 'alice@example.com');
      const cliRes = await server.request('/api/auth/cli-token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'alice@example.com', code: cliCode, label: 'Test CLI' }),
      });
      expect(cliRes.status).toBe(200);
      const cli = (await cliRes.json()) as { token: string };

      const devRes = await server.request('/api/auth/device', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'CLI 2' }),
      });
      expect(devRes.status).toBe(200);
      const dev = (await devRes.json()) as { userCode: string };

      const r4 = await server.request('/api/auth/device/approve', {
        method: 'POST',
        headers: { authorization: `Bearer ${cli.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ userCode: dev.userCode, approve: true }),
      });
      expect(r4.status).toBe(403);

      // 3. Interactive browser session CAN approve device flow
      const r5 = await user.as('/api/auth/device/approve', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userCode: dev.userCode, approve: true }),
      });
      expect(r5.status).toBe(200);
    } finally {
      server.close();
    }
  });

  it('rejects cross-origin and cross-site cookie-authenticated mutations (CSRF)', async () => {
    const server = createTestServer();
    try {
      const user = await signIn(server, 'bob@example.com');

      const badOrigin = await server.request('/api/auth/mcp-tokens', {
        method: 'POST',
        headers: {
          cookie: user.sessionCookie,
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ label: 'CSRF' }),
      });
      expect(badOrigin.status).toBe(403);

      const badFetchSite = await server.request('/api/auth/mcp-tokens', {
        method: 'POST',
        headers: {
          cookie: user.sessionCookie,
          'sec-fetch-site': 'same-site',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ label: 'CSRF' }),
      });
      expect(badFetchSite.status).toBe(403);

      // Same-origin succeeds
      const ok = await server.request('/api/auth/mcp-tokens', {
        method: 'POST',
        headers: {
          cookie: user.sessionCookie,
          origin: new URL(TEST_BASE_URL).origin,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ label: 'Legit' }),
      });
      expect(ok.status).toBe(201);
    } finally {
      server.close();
    }
  });

  it('blocks backslash open redirects in safeRedirect and sets global security headers', async () => {
    const server = createTestServer();
    try {
      const res = await server.request('/api/auth/code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'carol@example.com', redirectTo: '/\\evil.com' }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
      expect(res.headers.get('permissions-policy')).toBe('camera=(), microphone=(), geolocation=()');
      expect(res.headers.get('strict-transport-security')).toContain('max-age=31536000');

      const code = signInCodeFor(server, 'carol@example.com');
      const verified = await server.request('/api/auth/verify-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'carol@example.com', code }),
      });
      expect(verified.status).toBe(200);
      const body = (await verified.json()) as { redirectTo: string | null };
      expect(body.redirectTo).toBeNull();
    } finally {
      server.close();
    }
  });
});
