/**
 * Headless Excel formula evaluation powered by @univerjs/engine-formula (Apache-2.0).
 * Runs identically in Node.js (server MCP/export/Dashboard sync) and Browser Web Workers.
 */

import { CellValueType, ICommandService, LocaleType, Univer, UniverInstanceType } from '@univerjs/core';
import {
  SetFormulaCalculationNotificationMutation,
  SetFormulaCalculationStartMutation,
  UniverFormulaEnginePlugin,
} from '@univerjs/engine-formula';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import type { SheetWorkbook } from './schema.js';
import { parseCellKey } from './a1.js';
import { formatCellValue } from './format.js';

export interface EvaluatedCell {
  value: string | number | boolean | null;
  display: string;
  error?: string;
}

export interface EvaluatedWorkbook {
  /** Map of sheetId -> Map of "row:col" -> EvaluatedCell. */
  sheets: Record<string, Record<string, EvaluatedCell>>;
  errorCount: number;
  timedOut: boolean;
}

const ERROR_PREFIX = '#';

function normalizeEvaluatedValue(
  rawVal: unknown,
  cellType: number | undefined,
): { value: string | number | boolean | null; error?: string } {
  if (rawVal === null || rawVal === undefined) return { value: null };
  if (cellType === CellValueType.BOOLEAN) {
    return { value: Boolean(rawVal) };
  }
  if (typeof rawVal === 'string') {
    if (rawVal.startsWith(ERROR_PREFIX) && /^#[A-Z0-9_/]+[!?]?$/.test(rawVal)) {
      return { value: rawVal, error: rawVal };
    }
    return { value: rawVal };
  }
  if (typeof rawVal === 'number') {
    return Number.isFinite(rawVal) ? { value: rawVal } : { value: '#NUM!', error: '#NUM!' };
  }
  if (typeof rawVal === 'boolean') return { value: rawVal };
  return { value: String(rawVal) };
}

/**
 * Evaluates all formulas across all sheets in a workbook and returns computed
 * values + formatted display strings, bounded by `timeoutMs` (default 2,000 ms).
 */
export async function evaluateWorkbook(
  wb: SheetWorkbook,
  options: { timeoutMs?: number } = {},
): Promise<EvaluatedWorkbook> {
  const timeoutMs = options.timeoutMs ?? 2_000;
  const outSheets: Record<string, Record<string, EvaluatedCell>> = {};
  let hasFormulas = false;

  for (const sh of wb.sheets) {
    outSheets[sh.id] = {};
    for (const [k, rec] of Object.entries(sh.cells)) {
      if (typeof rec.raw === 'string' && rec.raw.startsWith('=')) {
        hasFormulas = true;
      } else if (rec.raw !== undefined) {
        const style = rec.styleId ? wb.styles[rec.styleId] : undefined;
        outSheets[sh.id]![k] = {
          value: rec.raw,
          display: formatCellValue(rec.raw, style?.numFmt, wb.settings.locale),
        };
      }
    }
  }

  // Fast path: no formulas in the workbook — zero Univer spin-up cost!
  if (!hasFormulas) {
    return { sheets: outSheets, errorCount: 0, timedOut: false };
  }

  const univer = new Univer({ locale: LocaleType.EN_US });
  univer.registerPlugin(UniverFormulaEnginePlugin);
  univer.registerPlugin(UniverSheetsPlugin);
  univer.registerPlugin(UniverSheetsFormulaPlugin);

  let timedOut = false;
  let errorCount = 0;

  try {
    const commandService = univer.__getInjector().get(ICommandService);
    const calcDone = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        disposable.dispose();
        resolve(true);
      }, timeoutMs);
      const disposable = commandService.onCommandExecuted((cmd) => {
        const params = cmd.params as { stageInfo?: { stage?: unknown }; functionsExecutedState?: unknown } | undefined;
        if (
          cmd.id === SetFormulaCalculationNotificationMutation.id &&
          params?.stageInfo?.stage === undefined &&
          params?.functionsExecutedState !== undefined
        ) {
          clearTimeout(timer);
          disposable.dispose();
          resolve(false);
        }
      });
    });

    const sheetsPayload: Record<string, { id: string; name: string; rowCount: number; columnCount: number; cellData: Record<number, Record<number, { v?: string | number | boolean; f?: string }>> }> = {};
    for (const sh of wb.sheets) {
      const cellData: Record<number, Record<number, { v?: string | number | boolean; f?: string }>> = {};
      for (const [k, rec] of Object.entries(sh.cells)) {
        if (rec.raw === undefined) continue;
        const coord = parseCellKey(k);
        if (!coord) continue;
        if (!cellData[coord.row]) cellData[coord.row] = {};
        if (typeof rec.raw === 'string' && rec.raw.startsWith('=')) {
          cellData[coord.row]![coord.col] = { f: rec.raw };
        } else {
          cellData[coord.row]![coord.col] = { v: rec.raw };
        }
      }
      sheetsPayload[sh.id] = {
        id: sh.id,
        name: sh.name,
        rowCount: Math.max(100, sh.rowCount),
        columnCount: Math.max(26, sh.colCount),
        cellData,
      };
    }

    const unit = univer.createUnit(UniverInstanceType.UNIVER_SHEET, {
      id: 'oa-eval',
      name: wb.title,
      appVersion: '3.0.0',
      locale: LocaleType.EN_US,
      styles: {},
      sheetOrder: wb.sheets.map((s) => s.id),
      sheets: sheetsPayload,
    });

    await commandService.executeCommand(SetFormulaCalculationStartMutation.id, {
      commands: [],
      forceCalculation: true,
    });
    timedOut = await calcDone;

    for (const sh of wb.sheets) {
      const uSheet = (unit as unknown as { getSheetBySheetId: (id: string) => { getCellRaw: (r: number, c: number) => { v?: unknown; t?: number } | null } | null }).getSheetBySheetId(sh.id);
      if (!uSheet) continue;
      for (const [k, rec] of Object.entries(sh.cells)) {
        if (typeof rec.raw !== 'string' || !rec.raw.startsWith('=')) continue;
        const coord = parseCellKey(k);
        if (!coord) continue;
        const rawCell = uSheet.getCellRaw(coord.row, coord.col);
        const norm = timedOut && !rawCell
          ? { value: '#CALC_TIMEOUT', error: '#CALC_TIMEOUT' }
          : normalizeEvaluatedValue(rawCell?.v, rawCell?.t);
        if (norm.error) errorCount += 1;
        const style = rec.styleId ? wb.styles[rec.styleId] : undefined;
        outSheets[sh.id]![k] = {
          value: norm.value,
          display: norm.error ? norm.error : formatCellValue(norm.value, style?.numFmt, wb.settings.locale),
          ...(norm.error ? { error: norm.error } : {}),
        };
      }
    }
  } finally {
    univer.dispose();
  }

  return { sheets: outSheets, errorCount, timedOut };
}
