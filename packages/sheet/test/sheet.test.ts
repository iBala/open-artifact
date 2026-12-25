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
});
