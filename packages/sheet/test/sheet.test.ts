import { describe, it, expect } from 'vitest';
import {
  applySheetOps,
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
});
