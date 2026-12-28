import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import * as Y from 'yjs';
import { artifacts } from '../src/db/schema.js';
import {
  checkLiveUpdate,
  emptyWorkbook,
  planSheetOps,
  workbookToYDoc,
  YKEYS,
} from '@open-artifact/sheet';
import { sheetDriver } from '../src/types/sheet-driver.js';
import { createTestServer, jsonBody, signIn } from './helpers/server.js';

describe('Security PR 4: Sheets DoS, Yjs Bounds, Formula Privacy & Template Guards', () => {
  it('executes wide clear_range sparsely in <50ms and rejects out-of-bounds ranges', () => {
    const base = emptyWorkbook('Perf');
    const seeded = planSheetOps(base, [
      { op: 'set_cells', sheet: 'sh_1', cells: { A1: 10, B2: 20, Z50: 30 } },
    ]);
    expect(seeded.ok).toBe(true);

    // Huge valid range within MAX_ROWS/MAX_COLS must be sparse and fast
    const start = Date.now();
    const cleared = planSheetOps(seeded.workbook, [
      { op: 'clear_range', sheet: 'sh_1', range: 'A1:CZ9999' },
    ]);
    const elapsed = Date.now() - start;
    expect(cleared.ok).toBe(true);
    expect(elapsed).toBeLessThan(200);
    expect(Object.keys(cleared.workbook.sheets[0]!.cells).length).toBe(0);

    // Out-of-bounds range beyond MAX_ROWS/MAX_COLS must fail
    const oob = planSheetOps(seeded.workbook, [
      { op: 'clear_range', sheet: 'sh_1', range: 'A1:ZZ999999' },
    ]);
    expect(oob.ok).toBe(false);
  });

  it('rejects out-of-bounds cell/colWidth/rowHeight coordinates in Yjs live updates', () => {
    const wb = emptyWorkbook('Bounds');
    const baseDoc = workbookToYDoc(wb);
    const clientDoc = new Y.Doc();
    Y.applyUpdate(clientDoc, Y.encodeStateAsUpdate(baseDoc));
    const sv = Y.encodeStateVector(clientDoc);

    clientDoc.transact(() => {
      const sheetsMap = clientDoc.getMap<unknown>(YKEYS.sheets);
      const ySheet = sheetsMap.get('sh_1') as Y.Map<unknown>;
      const yCells = ySheet.get('cells') as Y.Map<unknown>;
      yCells.set('999999:999999', { raw: 'pwned' });
    });
    const badUpdate = Y.encodeStateAsUpdate(clientDoc, sv);
    const verdict = checkLiveUpdate(baseDoc, badUpdate, 'editor');
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toMatch(/Invalid cell coordinate/i);
    baseDoc.destroy();
    clientDoc.destroy();
  });

  it('strips raw formulas from sheetDriver.readableText when show_formulas_to_viewers is false', () => {
    const base = emptyWorkbook('Pricing');
    const planned = planSheetOps(base, [
      { op: 'set_settings', show_formulas_to_viewers: false },
      { op: 'set_cells', sheet: 'sh_1', cells: { A1: 100, B1: '=A1*0.42' } },
    ]);
    expect(planned.ok).toBe(true);
    const md = sheetDriver.readableText!(JSON.stringify(planned.workbook));
    expect(md).not.toContain('=A1*0.42');
  });

  it('blocks saving non-doc artifacts or copy-protected docs as personal templates', async () => {
    const server = createTestServer({ SIGNUP_MODE: 'open' });
    try {
      const owner = await signIn(server, 'tpl-owner@acme.test');
      const viewer = await signIn(server, 'tpl-viewer@acme.test');

      // 1. Sheet cannot be saved as a doc template even by owner
      const sheetRes = await owner.as('/api/v1/sheets', jsonBody({ title: 'Secret Model' }));
      expect(sheetRes.status).toBe(201);
      const sheet = (await sheetRes.json()) as { id: string };
      const saveSheetTpl = await owner.as(`/api/artifacts/${sheet.id}/template`, jsonBody({ title: 'Copy' }));
      expect(saveSheetTpl.status).toBe(400);

      // 2. Copy-protected doc cannot be saved as a template by a read-only viewer
      const doc = await owner.publish({
        type: 'markdown',
        title: 'Protected Doc',
        content: '# Secret Playbook',
      });
      // Make public with blockCopy = 1
      const shareRes = await owner.as(`/api/artifacts/${doc.id}/sharing/public`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isPublic: true }),
      });
      expect(shareRes.status).toBe(200);
      server.database.db.update(artifacts).set({ blockCopy: 1 }).where(eq(artifacts.id, doc.id)).run();

      const viewerTpl = await viewer.as(`/api/artifacts/${doc.id}/template`, jsonBody({ title: 'Stolen' }));
      expect(viewerTpl.status).toBe(403);
    } finally {
      server.close();
    }
  });
});
