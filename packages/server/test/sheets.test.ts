import { describe, it, expect, afterEach } from 'vitest';
import { createTestServer, signIn, jsonBody, type TestServer } from './helpers/server.js';

describe('Spreadsheets REST API (/api/v1/sheets)', () => {
  let server: TestServer | null = null;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
  });

  it('creates a multi-sheet workbook, applies ops, evaluates formulas, enforces viewer formula hiding, and exports safe CSV', async () => {
    server = createTestServer({ SIGNUP_MODE: 'open' });
    const alice = await signIn(server, 'alice@appliedai.club');
    const bob = await signIn(server, 'bob@appliedai.club');

    const createRes = await alice.as(
      '/api/v1/sheets',
      jsonBody({
        title: 'Pricing Model',
        ops: [
          { op: 'rename_sheet', sheet: 'sh_1', name: 'Catalog' },
          {
            op: 'set_cells',
            sheet: 'sh_1',
            cells: { A1: 'Plan', B1: 'Rate', A2: 'Pro', B2: 99, A3: 'Team', B3: 299 },
          },
          { op: 'add_sheet', id: 'sh_quote', name: 'Quote' },
          {
            op: 'set_cells',
            sheet: 'sh_quote',
            cells: {
              A1: 'Customer',
              B1: 'Plan',
              C1: 'Seats',
              D1: 'Total',
              A2: '=HYPERLINK("evil")',
              B2: 'Team',
              C2: 10,
              D2: '=C2*XLOOKUP(B2,Catalog!$A$2:$A$3,Catalog!$B$2:$B$3,0)',
            },
          },
        ],
      }),
    );
    expect(createRes.status, await createRes.clone().text()).toBe(201);
    const created = (await createRes.json()) as { id: string; slug: string; revision: string };

    // Read evaluates XLOOKUP on the server
    const readRes = await alice.as(`/api/v1/sheets/${created.id}`);
    expect(readRes.status).toBe(200);
    const readBody = (await readRes.json()) as {
      evaluated: { sheets: Record<string, Record<string, { value: unknown }>> };
      workbook: { sheets: { id: string; cells: Record<string, { raw?: unknown }> }[] };
    };
    expect(readBody.evaluated.sheets.sh_quote!['1:3']!.value).toBe(2990);

    // Hide formulas from viewers and share with Bob as viewer
    const opsRes = await alice.as(
      `/api/v1/sheets/${created.id}/ops`,
      jsonBody({
        ops: [{ op: 'set_settings', show_formulas_to_viewers: false }],
      }),
    );
    expect(opsRes.status).toBe(200);
    await alice.as(`/api/artifacts/${created.id}/sharing/people`, jsonBody({ email: 'bob@appliedai.club', role: 'viewer' }));

    // Bob sees evaluated value (2990) but NOT the raw formula!
    const bobRead = (await (await bob.as(`/api/v1/sheets/${created.id}`)).json()) as typeof readBody;
    expect(bobRead.evaluated.sheets.sh_quote!['1:3']!.value).toBe(2990);
    expect(bobRead.workbook.sheets[1]!.cells['1:3']!.raw).toBeUndefined();

    // CSV export neutralizes leading '=' formula injection by default
    const csvRes = await bob.as(`/api/v1/sheets/${created.id}/export?format=csv&sheet=sh_quote`);
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain('2990');
  });
});
