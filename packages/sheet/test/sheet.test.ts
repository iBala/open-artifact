import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import {
  YKEYS,
  applySheetOps,
  checkLiveUpdate,
  colToLetters,
  emptyWorkbook,
  evaluateWorkbook,
  formatCellValue,
  isoDateToSerial,
  lettersToCol,
  planSheetOps,
  rewriteSheetNameInFormula,
  shiftFormula,
  workbookToYDoc,
  yDocToWorkbook,
  type SheetOp,
} from '../src/index.js';

describe('@open-artifact/sheet', () => {
  it('converts A1 coordinates and shifts formulas accurately', () => {
    expect(colToLetters(0)).toBe('A');
    expect(colToLetters(25)).toBe('Z');
    expect(colToLetters(26)).toBe('AA');
    expect(lettersToCol('AA')).toBe(26);

    expect(shiftFormula('=SUM(A1:B5)+$C$1', 2, 1)).toBe('=SUM(B3:C7)+$C$1');
    expect(rewriteSheetNameInFormula("=XLOOKUP(A2,Prices!$A$2:$A$5,Prices!$B$2:$B$5)", 'Prices', 'Q3 Prices')).toBe(
      "=XLOOKUP(A2,'Q3 Prices'!$A$2:$A$5,'Q3 Prices'!$B$2:$B$5)",
    );
  });

  it('formats currency (USD + INR Indian grouping/compact), percent, and Excel serial dates', () => {
    expect(formatCellValue(1234567, { kind: 'currency', currency: 'INR', decimals: 0 }, 'en-IN')).toBe('₹12,34,567');
    expect(formatCellValue(25000000, { kind: 'currency', currency: 'INR', compact: true }, 'en-IN')).toBe('₹2.5 Cr');
    expect(formatCellValue(-1250.5, { kind: 'accounting', currency: 'USD', decimals: 2 }, 'en-US')).toBe('($1,250.50)');
    expect(formatCellValue(0.184, { kind: 'percent', decimals: 1 })).toBe('18.4%');
    const serial = isoDateToSerial('2026-12-25')!;
    expect(formatCellValue(serial, { kind: 'date', dateStyle: 'iso' })).toBe('2026-12-25');
    expect(formatCellValue(serial, { kind: 'date', dateStyle: 'medium' })).toBe('25 Dec 2026');
  });

  it('applies ops atomically, rewrites formulas on sheet rename & row insert, and evaluates multi-sheet XLOOKUP/VLOOKUP/SUMIFS', async () => {
    const doc = workbookToYDoc(emptyWorkbook('Q4 Financial Model'));
    const res = applySheetOps(doc, [
      { op: 'rename_sheet', sheet: 'sh_1', name: 'Prices' },
      {
        op: 'set_cells',
        sheet: 'sh_1',
        cells: {
          A1: 'SKU',
          B1: 'Price',
          A2: 'PRO',
          B2: 1200,
          A3: 'ENT',
          B3: 4500,
        },
      },
      { op: 'add_sheet', id: 'sh_orders', name: 'Orders' },
      {
        op: 'set_cells',
        sheet: 'sh_orders',
        cells: {
          A1: 'Region',
          B1: 'SKU',
          C1: 'Qty',
          D1: 'Total',
          A2: 'India',
          B2: 'PRO',
          C2: 5,
          D2: '=C2*XLOOKUP(B2,Prices!$A$2:$A$3,Prices!$B$2:$B$3,0)',
          A3: 'US',
          B3: 'ENT',
          C3: 2,
          D3: '=C3*VLOOKUP(B3,Prices!$A$2:$B$3,2,FALSE)',
          D4: '=SUMIFS(D2:D3,A2:A3,"India")',
        },
      },
      { op: 'set_format', sheet: 'sh_orders', range: 'D2:D4', style: { bold: true, numFmt: { kind: 'currency', currency: 'USD', decimals: 0 } } },
    ]);

    expect(res.ok, JSON.stringify(res.errors)).toBe(true);

    // Rename Prices -> Price List and verify formulas rewrite automatically
    const renamed = applySheetOps(doc, [{ op: 'rename_sheet', sheet: 'sh_1', name: 'Price List' }]);
    expect(renamed.ok).toBe(true);
    const wb = yDocToWorkbook(doc);
    expect(wb.sheets[1]!.cells['1:3']!.raw).toBe("=C2*XLOOKUP(B2,'Price List'!$A$2:$A$3,'Price List'!$B$2:$B$3,0)");

    // Evaluate with Univer formula engine
    const evaluated = await evaluateWorkbook(wb);
    expect(evaluated.timedOut).toBe(false);
    expect(evaluated.errorCount).toBe(0);
    expect(evaluated.sheets.sh_orders!['1:3']!.value).toBe(6000);
    expect(evaluated.sheets.sh_orders!['1:3']!.display).toBe('$6,000');
    expect(evaluated.sheets.sh_orders!['2:3']!.value).toBe(9000);
    expect(evaluated.sheets.sh_orders!['3:3']!.value).toBe(6000);

    // Insert a row at top of Orders and verify formulas shift down cleanly
    const inserted = planSheetOps(wb, [{ op: 'insert_rows', sheet: 'sh_orders', at: 0, count: 1 }]);
    expect(inserted.ok).toBe(true);
    expect(inserted.workbook.sheets[1]!.cells['4:3']!.raw).toBe('=SUMIFS(D3:D4,A3:A4,"India")');
  }, 15_000);

  it('merges concurrent human + agent cell edits losslessly and isolates per-user Undo', async () => {
    const Y = await import('yjs');
    const { YKEYS } = await import('../src/ydoc.js');

    // Seed shared base workbook on server, then clone to Human A and Agent/Human B
    const serverDoc = workbookToYDoc(emptyWorkbook('Q1 Model'));
    const baseState = Y.encodeStateAsUpdate(serverDoc);

    const humanDoc = new Y.Doc();
    const agentDoc = new Y.Doc();
    Y.applyUpdate(humanDoc, baseState);
    Y.applyUpdate(agentDoc, baseState);

    // Attach per-user UndoManager on Human A's doc (tracks only 'local' origin)
    const humanUndo = new Y.UndoManager(
      [
        humanDoc.getMap(YKEYS.meta),
        humanDoc.getMap(YKEYS.styles),
        humanDoc.getArray(YKEYS.sheetOrder),
        humanDoc.getMap(YKEYS.sheets),
      ],
      { trackedOrigins: new Set(['local']), captureTimeout: 0 },
    );

    // Concurrent edits BEFORE syncing:
    // Human A edits A1 and A2; Agent edits B1 and B2 with a formula
    applySheetOps(humanDoc, [{ op: 'set_cells', sheet: 'sh_1', cells: { A1: 100, A2: 200 } }], { origin: 'local' });
    humanUndo.stopCapturing();

    applySheetOps(
      agentDoc,
      [{ op: 'set_cells', sheet: 'sh_1', cells: { B1: 50, B2: '=A1+A2+B1' } }],
      { origin: 'server:ops' },
    );

    // Exchange Yjs updates bidirectionally (simulating WebSocket sync)
    const humanDelta = Y.encodeStateAsUpdate(humanDoc);
    const agentDelta = Y.encodeStateAsUpdate(agentDoc);
    Y.applyUpdate(humanDoc, agentDelta, 'remote');
    Y.applyUpdate(agentDoc, humanDelta, 'remote');

    // Both converge with ALL 4 cells intact — zero clobbering!
    const mergedHuman = yDocToWorkbook(humanDoc);
    const mergedAgent = yDocToWorkbook(agentDoc);
    expect(mergedHuman.sheets[0]!.cells['0:0']?.raw).toBe(100);
    expect(mergedHuman.sheets[0]!.cells['1:0']?.raw).toBe(200);
    expect(mergedHuman.sheets[0]!.cells['0:1']?.raw).toBe(50);
    expect(mergedHuman.sheets[0]!.cells['1:1']?.raw).toBe('=A1+A2+B1');
    expect(mergedAgent.sheets[0]!.cells).toEqual(mergedHuman.sheets[0]!.cells);

    // Human A presses Cmd+Z: ONLY Human A's cells (A1, A2) revert; Agent's cells (B1, B2) stay 100% intact!
    humanUndo.undo();
    const afterUndo = yDocToWorkbook(humanDoc);
    expect(afterUndo.sheets[0]!.cells['0:0']).toBeUndefined();
    expect(afterUndo.sheets[0]!.cells['1:0']).toBeUndefined();
    expect(afterUndo.sheets[0]!.cells['0:1']?.raw).toBe(50);
    expect(afterUndo.sheets[0]!.cells['1:1']?.raw).toBe('=A1+A2+B1');
  });

  it('checkLiveUpdate accepts valid updates and strictly rejects commenters, corrupt bytes, disallowed roots, and invalid payloads', () => {
    const baseDoc = workbookToYDoc(emptyWorkbook('Guard Test'));
    applySheetOps(baseDoc, [{ op: 'set_cells', sheet: 'sh_1', cells: { A1: 'hello', B1: 42 } }]);

    const makeDelta = (mutate: (clone: Y.Doc) => void): Uint8Array => {
      const clone = new Y.Doc();
      Y.applyUpdate(clone, Y.encodeStateAsUpdate(baseDoc));
      const sv = Y.encodeStateVector(clone);
      mutate(clone);
      const delta = Y.encodeStateAsUpdate(clone, sv);
      clone.destroy();
      return delta;
    };

    // Valid cell insert, overwrite, delete, style, colWidth, and meta title update
    const validCellUpdate = makeDelta((d) => {
      applySheetOps(
        d,
        [
          { op: 'set_cells', sheet: 'sh_1', cells: { A1: 'updated', C1: '=B1*2', B1: null } },
          { op: 'set_format', sheet: 'sh_1', range: 'A1:C1', style: { bold: true, color: '#112233' } },
          { op: 'set_col_width', sheet: 'sh_1', col: 0, width: 160 },
          { op: 'rename_workbook', title: 'Renamed Guard Test' },
        ],
        { origin: 'local' },
      );
    });
    expect(checkLiveUpdate(baseDoc, validCellUpdate, 'editor')).toEqual({ ok: true });

    // Empty no-op update is valid for editors
    expect(checkLiveUpdate(baseDoc, new Uint8Array([0, 0]), 'editor')).toEqual({ ok: true });

    // Commenter is rejected immediately even on valid cell updates
    const commenterRes = checkLiveUpdate(baseDoc, validCellUpdate, 'commenter');
    expect(commenterRes.ok).toBe(false);
    expect(commenterRes.reason).toMatch(/editor/i);

    // Corrupt / malformed Yjs bytes are rejected
    expect(checkLiveUpdate(baseDoc, new Uint8Array([255, 255, 255, 1, 2]), 'editor').ok).toBe(false);
    expect(checkLiveUpdate(baseDoc, new Uint8Array(0), 'editor').ok).toBe(false);

    // Disallowed root key is rejected
    const badRoot = makeDelta((d) => {
      d.getMap('evil_root').set('pwn', true);
    });
    expect(checkLiveUpdate(baseDoc, badRoot, 'editor').ok).toBe(false);

    // Invalid cell payload (extra unknown key under strictObject) is rejected
    const badCell = makeDelta((d) => {
      const ySheet = d.getMap<Y.Map<unknown>>(YKEYS.sheets).get('sh_1')!;
      (ySheet.get('cells') as Y.Map<unknown>).set('0:0', { raw: 1, hacked: true });
    });
    expect(checkLiveUpdate(baseDoc, badCell, 'editor').ok).toBe(false);

    // Invalid style payload (bad hex color) is rejected
    const badStyle = makeDelta((d) => {
      d.getMap(YKEYS.styles).set('st_bad', { color: 'red-not-hex' });
    });
    expect(checkLiveUpdate(baseDoc, badStyle, 'editor').ok).toBe(false);

    // Invalid colWidth (out of range) is rejected
    const badColWidth = makeDelta((d) => {
      const ySheet = d.getMap<Y.Map<unknown>>(YKEYS.sheets).get('sh_1')!;
      (ySheet.get('colWidths') as Y.Map<unknown>).set('0', 99999);
    });
    expect(checkLiveUpdate(baseDoc, badColWidth, 'editor').ok).toBe(false);

    // Deleting the last remaining sheet is rejected
    const deleteLastSheet = makeDelta((d) => {
      d.getMap(YKEYS.sheets).delete('sh_1');
    });
    expect(checkLiveUpdate(baseDoc, deleteLastSheet, 'editor').ok).toBe(false);

    // Deleting required 'cells' map is rejected
    const deleteCellsMap = makeDelta((d) => {
      const ySheet = d.getMap<Y.Map<unknown>>(YKEYS.sheets).get('sh_1')!;
      ySheet.delete('cells');
    });
    expect(checkLiveUpdate(baseDoc, deleteCellsMap, 'editor').ok).toBe(false);

    baseDoc.destroy();
  });

  it('fast-path applySheetOps matches planSheetOps identically, stays atomic on error, and preserves CRDT merge & Undo isolation', () => {

    const initial = emptyWorkbook('Parity Test');
    const doc = workbookToYDoc(initial);

    const ops: SheetOp[] = [
      { op: 'rename_workbook', title: 'Q2 Forecast' },
      { op: 'set_settings', locale: 'en-IN', show_formulas_to_viewers: false },
      { op: 'set_cells', sheet: 'sh_1', cells: { A1: 'Rev', B1: 1000, C1: '=B1*1.2', D1: 'temp' } },
      { op: 'set_format', sheet: 'sh_1', range: 'A1:C1', style: { bold: true, align: 'right' } },
      { op: 'set_format', sheet: 'sh_1', range: 'B1:C1', style: { numFmt: { kind: 'currency', currency: 'INR', decimals: 0 } } },
      { op: 'clear_range', sheet: 'sh_1', range: 'D1:D1', clearFormat: true },
      { op: 'set_cells', sheet: 'sh_1', cells: { A1: null } }, // clears raw, keeps styleId
      { op: 'set_col_width', sheet: 'sh_1', col: 1, width: 180 },
      { op: 'set_row_height', sheet: 'sh_1', row: 0, height: 32 },
    ];

    const planned = planSheetOps(initial, ops);
    const fast = applySheetOps(doc, ops, { origin: 'local' });

    expect(fast.ok).toBe(true);
    expect(planned.ok).toBe(true);
    expect(fast.applied).toBe(planned.applied);
    expect(fast.summary).toEqual(planned.summary);
    expect(fast.workbook).toEqual(planned.workbook);
    expect(fast.revision).toBe(planned.revision);
    expect(yDocToWorkbook(doc)).toEqual(planned.workbook);

    // Atomicity: a batch with a valid op #1 and invalid op #2 mutates NOTHING in doc
    const revBeforeFail = fast.revision;
    const failed = applySheetOps(doc, [
      { op: 'set_cells', sheet: 'sh_1', cells: { E1: 'should-not-commit' } },
      { op: 'set_cells', sheet: 'sh_1', cells: { 'NOT_A_CELL!': 123 } },
    ]);
    expect(failed.ok).toBe(false);
    expect(failed.applied).toBe(0);
    expect(failed.revision).toBe(revBeforeFail);
    expect(yDocToWorkbook(doc).sheets[0]!.cells['0:4']).toBeUndefined();

    // Offline concurrent merge (20 human offline edits + 20 agent ops) + Undo isolation
    const serverDoc = new Y.Doc();
    Y.applyUpdate(serverDoc, Y.encodeStateAsUpdate(doc));
    const humanUndo = new Y.UndoManager(
      [
        doc.getMap(YKEYS.meta),
        doc.getMap(YKEYS.styles),
        doc.getArray(YKEYS.sheetOrder),
        doc.getMap(YKEYS.sheets),
      ],
      { trackedOrigins: new Set(['local']), captureTimeout: 0 },
    );

    const svClient = Y.encodeStateVector(doc);
    const svServer = Y.encodeStateVector(serverDoc);

    for (let i = 0; i < 20; i += 1) {
      applySheetOps(doc, [{ op: 'set_cells', sheet: 'sh_1', cells: { [`A${i + 2}`]: `human_${i}` } }], { origin: 'local' });
      humanUndo.stopCapturing();
    }
    for (let i = 0; i < 20; i += 1) {
      applySheetOps(serverDoc, [{ op: 'set_cells', sheet: 'sh_1', cells: { [`B${i + 2}`]: `agent_${i}` } }], {
        origin: 'server:ops',
      });
    }

    const clientDelta = Y.encodeStateAsUpdate(doc, svClient);
    const serverDelta = Y.encodeStateAsUpdate(serverDoc, svServer);

    expect(checkLiveUpdate(serverDoc, clientDelta, 'editor')).toEqual({ ok: true });
    Y.applyUpdate(serverDoc, clientDelta, 'remote');
    Y.applyUpdate(doc, serverDelta, 'remote');

    const mergedServer = yDocToWorkbook(serverDoc);
    const mergedClient = yDocToWorkbook(doc);
    expect(mergedServer.sheets[0]!.cells).toEqual(mergedClient.sheets[0]!.cells);
    for (let i = 0; i < 20; i += 1) {
      expect(mergedServer.sheets[0]!.cells[`${i + 1}:0`]?.raw).toBe(`human_${i}`);
      expect(mergedServer.sheets[0]!.cells[`${i + 1}:1`]?.raw).toBe(`agent_${i}`);
    }

    // Undo one human edit -> only A21 reverts, all agent cells stay intact
    humanUndo.undo();
    const afterOneUndo = yDocToWorkbook(doc);
    expect(afterOneUndo.sheets[0]!.cells['20:0']).toBeUndefined();
    expect(afterOneUndo.sheets[0]!.cells['19:0']?.raw).toBe('human_18');
    expect(afterOneUndo.sheets[0]!.cells['20:1']?.raw).toBe('agent_19');

    humanUndo.destroy();
    serverDoc.destroy();
    doc.destroy();
  });
});
