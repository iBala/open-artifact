/**
 * Formula-aware clipboard (Copy/Cut/Paste/Paste Special) and Split Text to Columns
 * helpers for Open Artifact Spreadsheets.
 */

import {
  cellKey,
  coordToA1,
  shiftFormula,
  type CellRange,
  type CellStyle,
  type EvaluatedCell,
  type SheetOp,
  type SheetTab,
  type SheetWorkbook,
} from '@open-artifact/sheet';

export type PasteMode = 'all' | 'values' | 'formulas' | 'format';

export interface ClipboardCell {
  dRow: number;
  dCol: number;
  raw: string | number | boolean | null;
  value: string | number | boolean | null;
  display: string;
  style?: CellStyle;
}

export interface SheetClipboardPayload {
  sourceSheetId: string;
  range: CellRange;
  cut: boolean;
  tsv: string;
  cells: ClipboardCell[];
}

export function parseTypedValue(input: string): string | number | boolean | null {
  const trimmed = input.trim();
  if (trimmed === '') return null;
  if (trimmed.startsWith('=')) return trimmed;
  if (trimmed.toUpperCase() === 'TRUE') return true;
  if (trimmed.toUpperCase() === 'FALSE') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  return input;
}

export function captureClipboard(
  workbook: SheetWorkbook,
  sheet: SheetTab,
  evaluated: Record<string, EvaluatedCell>,
  selection: CellRange,
  cut = false,
): SheetClipboardPayload {
  const cells: ClipboardCell[] = [];
  const tsvRows: string[] = [];

  for (let r = selection.startRow; r <= selection.endRow; r += 1) {
    const cols: string[] = [];
    for (let c = selection.startCol; c <= selection.endCol; c += 1) {
      const k = cellKey(r, c);
      const rec = sheet.cells[k];
      const ev = evaluated[k];
      const raw = rec?.raw ?? null;
      const value = ev?.value ?? raw;
      const display = ev?.display ?? (raw !== null ? String(raw) : '');
      const style = rec?.styleId ? workbook.styles[rec.styleId] : undefined;
      cols.push(display);
      cells.push({
        dRow: r - selection.startRow,
        dCol: c - selection.startCol,
        raw,
        value,
        display,
        ...(style ? { style } : {}),
      });
    }
    tsvRows.push(cols.join('\t'));
  }

  return {
    sourceSheetId: sheet.id,
    range: { ...selection },
    cut,
    tsv: tsvRows.join('\n'),
    cells,
  };
}

export function buildPasteOps(
  payload: SheetClipboardPayload,
  targetSheetId: string,
  targetRow: number,
  targetCol: number,
  mode: PasteMode,
): { ops: SheetOp[]; pastedRange: CellRange } {
  const ops: SheetOp[] = [];
  const rowDelta = targetRow - payload.range.startRow;
  const colDelta = targetCol - payload.range.startCol;
  const maxDRow = payload.range.endRow - payload.range.startRow;
  const maxDCol = payload.range.endCol - payload.range.startCol;

  const pastedRange: CellRange = {
    startRow: targetRow,
    startCol: targetCol,
    endRow: targetRow + maxDRow,
    endCol: targetCol + maxDCol,
  };

  if (mode !== 'format') {
    const cellUpdates: Record<string, string | number | boolean | null> = {};
    for (const cell of payload.cells) {
      const r = targetRow + cell.dRow;
      const c = targetCol + cell.dCol;
      const addr = coordToA1(r, c);
      if (mode === 'values') {
        cellUpdates[addr] = cell.value;
      } else {
        // 'all' or 'formulas': preserve formulas, shifting relative references on Copy (not Cut)
        if (typeof cell.raw === 'string' && cell.raw.startsWith('=')) {
          cellUpdates[addr] = payload.cut ? cell.raw : shiftFormula(cell.raw, rowDelta, colDelta);
        } else {
          cellUpdates[addr] = cell.raw;
        }
      }
    }
    if (Object.keys(cellUpdates).length > 0) {
      ops.push({ op: 'set_cells', sheet: targetSheetId, cells: cellUpdates });
    }
  }

  if (mode === 'all' || mode === 'format') {
    for (const cell of payload.cells) {
      if (!cell.style) continue;
      const addr = coordToA1(targetRow + cell.dRow, targetCol + cell.dCol);
      ops.push({ op: 'set_format', sheet: targetSheetId, range: addr, style: cell.style });
    }
  }

  if (payload.cut && mode !== 'format') {
    const clearCells: Record<string, null> = {};
    for (let r = payload.range.startRow; r <= payload.range.endRow; r += 1) {
      for (let c = payload.range.startCol; c <= payload.range.endCol; c += 1) {
        const overlapsTarget =
          payload.sourceSheetId === targetSheetId &&
          r >= pastedRange.startRow &&
          r <= pastedRange.endRow &&
          c >= pastedRange.startCol &&
          c <= pastedRange.endCol;
        if (!overlapsTarget) {
          clearCells[coordToA1(r, c)] = null;
        }
      }
    }
    if (Object.keys(clearCells).length > 0) {
      ops.push({ op: 'set_cells', sheet: payload.sourceSheetId, cells: clearCells });
    }
  }

  return { ops, pastedRange };
}

export function buildExternalPasteOps(
  text: string,
  targetSheetId: string,
  targetRow: number,
  targetCol: number,
  mode: PasteMode,
): { ops: SheetOp[]; pastedRange: CellRange } {
  if (mode === 'format') {
    return {
      ops: [],
      pastedRange: { startRow: targetRow, startCol: targetCol, endRow: targetRow, endCol: targetCol },
    };
  }
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const cells: Record<string, string | number | boolean | null> = {};
  let maxCol = targetCol;
  lines.forEach((lineStr, dr) => {
    lineStr.split('\t').forEach((val, dc) => {
      const parsed = parseTypedValue(val);
      const finalVal = mode === 'values' && typeof parsed === 'string' && parsed.startsWith('=') ? val : parsed;
      cells[coordToA1(targetRow + dr, targetCol + dc)] = finalVal;
      if (targetCol + dc > maxCol) maxCol = targetCol + dc;
    });
  });
  return {
    ops: Object.keys(cells).length > 0 ? [{ op: 'set_cells', sheet: targetSheetId, cells }] : [],
    pastedRange: {
      startRow: targetRow,
      startCol: targetCol,
      endRow: targetRow + Math.max(0, lines.length - 1),
      endCol: maxCol,
    },
  };
}

// ---------------------------------------------------------------------------
// Split Text to Columns
// ---------------------------------------------------------------------------

export type SplitDelimiterKind = 'auto' | 'comma' | 'tab' | 'semicolon' | 'pipe' | 'space' | 'custom';

const DELIMITER_MAP: Record<Exclude<SplitDelimiterKind, 'auto' | 'custom'>, string> = {
  comma: ',',
  tab: '\t',
  semicolon: ';',
  pipe: '|',
  space: ' ',
};

export function detectDelimiter(samples: string[]): { kind: Exclude<SplitDelimiterKind, 'auto' | 'custom'>; char: string } {
  const candidates: Array<{ kind: Exclude<SplitDelimiterKind, 'auto' | 'custom'>; char: string }> = [
    { kind: 'tab', char: '\t' },
    { kind: 'comma', char: ',' },
    { kind: 'semicolon', char: ';' },
    { kind: 'pipe', char: '|' },
    { kind: 'space', char: ' ' },
  ];
  let best = candidates[1]!; // default comma
  let bestScore = 0;

  for (const cand of candidates) {
    let score = 0;
    for (const s of samples) {
      const parts = splitLine(s, cand.char, true);
      if (parts.length > 1) score += parts.length;
    }
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

function splitLine(text: string, delimiter: string, trim: boolean): string[] {
  if (!delimiter) return [text];
  // RFC-4180 quote-aware split when delimiter is a single char (comma/semicolon/pipe/tab)
  if (delimiter.length === 1 && delimiter !== ' ') {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i]!;
      if (ch === '"') {
        if (inQuotes && text[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        out.push(trim ? cur.trim() : cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(trim ? cur.trim() : cur);
    return out;
  }
  if (delimiter === ' ') {
    const parts = text.trim().split(/\s+/);
    return trim ? parts.map((p) => p.trim()) : parts;
  }
  return text.split(delimiter).map((p) => (trim ? p.trim() : p));
}

export function resolveDelimiterChar(
  kind: SplitDelimiterKind,
  custom: string,
  samples: string[],
): { char: string; label: string } {
  if (kind === 'custom') return { char: custom, label: custom || '(none)' };
  if (kind === 'auto') {
    const d = detectDelimiter(samples);
    return { char: d.char, label: `Auto (${d.kind})` };
  }
  return { char: DELIMITER_MAP[kind], label: kind };
}

export function previewAndBuildSplitOps(
  sheet: SheetTab,
  evaluated: Record<string, EvaluatedCell>,
  selection: CellRange,
  kind: SplitDelimiterKind,
  customDelimiter: string,
  options: { trim: boolean; parseTypes: boolean },
): { ops: SheetOp[]; preview: string[][]; maxCols: number; detectedLabel: string } {
  const col = selection.startCol;
  const rows: { row: number; text: string }[] = [];
  for (let r = selection.startRow; r <= selection.endRow; r += 1) {
    const k = cellKey(r, col);
    const ev = evaluated[k];
    const raw = sheet.cells[k]?.raw;
    const text = ev?.display ?? (raw !== undefined ? String(raw) : '');
    if (text !== '') rows.push({ row: r, text });
  }

  const samples = rows.slice(0, 20).map((r) => r.text);
  const { char, label } = resolveDelimiterChar(kind, customDelimiter, samples);
  const cellUpdates: Record<string, string | number | boolean | null> = {};
  const preview: string[][] = [];
  let maxCols = 0;

  for (const item of rows) {
    const parts = splitLine(item.text, char, options.trim);
    if (parts.length > maxCols) maxCols = parts.length;
    if (preview.length < 5) preview.push(parts);
    parts.forEach((part, idx) => {
      const val = options.parseTypes ? parseTypedValue(part) : part;
      cellUpdates[coordToA1(item.row, col + idx)] = val;
    });
  }

  const ops: SheetOp[] =
    Object.keys(cellUpdates).length > 0 ? [{ op: 'set_cells', sheet: sheet.id, cells: cellUpdates }] : [];

  return { ops, preview, maxCols, detectedLabel: label };
}
