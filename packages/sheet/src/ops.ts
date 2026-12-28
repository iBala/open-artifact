/**
 * Atomic, deterministic operations kernel for Open Artifact Spreadsheets.
 * Every change — whether from the Canvas UI, REST, MCP, or CLI — runs through
 * `planSheetOps` / `applySheetOps`.
 */

import * as Y from 'yjs';
import {
  MAX_COLS,
  MAX_OPS_PER_BATCH,
  MAX_POPULATED_CELLS,
  MAX_ROWS,
  MAX_SHEETS,
  SheetOp,
  type CellRecord,
  type CellStyle,
  type SheetTab,
  type SheetWorkbook,
} from './schema.js';
import {
  cellKey,
  isValidSheetName,
  parseA1,
  parseCellKey,
  parseRange,
  rewriteSheetNameInFormula,
  shiftFormulaForStructure,
} from './a1.js';
import {
  YKEYS,
  emptyWorkbook,
  readGranularWorkbookUnchecked,
  workbookRevision,
  writeWorkbook,
  yDocToWorkbook,
} from './ydoc.js';

export interface SheetOpError {
  index: number;
  rule: string;
  message: string;
  target?: string;
}

export interface SheetApplyResult {
  ok: boolean;
  applied: number;
  errors: SheetOpError[];
  revision: string;
  workbook: SheetWorkbook;
  created: { index: number; kind: string; id: string }[];
  summary: string[];
}

export const SHEET_GUIDE = `# Building Open Artifact Spreadsheets

A spreadsheet (\`sheet\`) is a multi-tab workbook with Excel-compatible formulas (VLOOKUP, XLOOKUP, INDEX/MATCH, SUMIFS, FILTER, SORT, UNIQUE, LET, dates, financial functions), formatting, and live multi-user editing.

## Operations
- Workbook: \`rename_workbook\`, \`set_settings\` (locale, export_allowed, show_formulas_to_viewers, ai_mode)
- Sheets: \`add_sheet\`, \`rename_sheet\` (rewrites cross-sheet formulas), \`delete_sheet\`, \`duplicate_sheet\`, \`reorder_sheets\`, \`set_sheet_props\` (color, frozenRows, frozenCols, hidden)
- Cells: \`set_cells\` (map of A1 -> formula/scalar/null), \`clear_range\`
- Structure: \`insert_rows\`, \`delete_rows\`, \`insert_cols\`, \`delete_cols\` (shifts all formula refs across sheets), \`set_col_width\`, \`set_row_height\`, \`merge_cells\`, \`unmerge_cells\`
- Formatting: \`set_format\` (bold, italic, color, bg, align, wrap, border, numFmt)
`;

export function parseSheetOps(raw: unknown): { ops: SheetOp[]; errors: SheetOpError[] } {
  if (!Array.isArray(raw)) {
    return { ops: [], errors: [{ index: 0, rule: 'invalid_ops', message: 'ops must be an array.' }] };
  }
  if (raw.length > MAX_OPS_PER_BATCH) {
    return {
      ops: [],
      errors: [{ index: 0, rule: 'too_many_ops', message: `At most ${MAX_OPS_PER_BATCH} ops per batch.` }],
    };
  }
  const ops: SheetOp[] = [];
  const errors: SheetOpError[] = [];
  raw.forEach((item, index) => {
    const res = SheetOp.safeParse(item);
    if (res.success) ops.push(res.data);
    else {
      errors.push({
        index,
        rule: 'invalid_op',
        message: res.error.issues.map((i) => `${i.path.join('.') || 'op'}: ${i.message}`).join('; '),
      });
    }
  });
  return { ops, errors };
}

function cloneWorkbook(wb: SheetWorkbook): SheetWorkbook {
  return JSON.parse(JSON.stringify(wb)) as SheetWorkbook;
}

function stableStyleKey(style: CellStyle): string {
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(style).sort()) {
    const v = (style as Record<string, unknown>)[k];
    if (v !== undefined) sorted[k] = v;
  }
  return JSON.stringify(sorted);
}

function internStyle(wb: SheetWorkbook, style: CellStyle): string | undefined {
  const key = stableStyleKey(style);
  if (key === '{}') return undefined;
  for (const [id, existing] of Object.entries(wb.styles)) {
    if (stableStyleKey(existing) === key) return id;
  }
  let idx = Object.keys(wb.styles).length + 1;
  while (wb.styles[`st_${idx}`]) idx += 1;
  const id = `st_${idx}`;
  wb.styles[id] = style;
  return id;
}

function nextSheetId(wb: SheetWorkbook): string {
  let n = wb.sheets.length + 1;
  const ids = new Set(wb.sheets.map((s) => s.id));
  while (ids.has(`sh_${n}`)) n += 1;
  return `sh_${n}`;
}

function uniqueSheetName(wb: SheetWorkbook, desired: string): string {
  const taken = new Set(wb.sheets.map((s) => s.name.toLowerCase()));
  if (!taken.has(desired.toLowerCase())) return desired;
  for (let i = 2; i < 200; i += 1) {
    const candidate = `${desired.slice(0, 27)} (${i})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${desired.slice(0, 24)}_${Date.now().toString(36).slice(-4)}`;
}

function totalPopulatedCells(wb: SheetWorkbook): number {
  let total = 0;
  for (const sh of wb.sheets) total += Object.keys(sh.cells).length;
  return total;
}

function rewriteAllFormulasForStructure(
  wb: SheetWorkbook,
  axis: 'row' | 'col',
  atIndex: number,
  delta: number,
  targetSheetName: string,
): void {
  for (const sh of wb.sheets) {
    for (const rec of Object.values(sh.cells)) {
      if (typeof rec.raw === 'string' && rec.raw.startsWith('=')) {
        rec.raw = shiftFormulaForStructure(rec.raw, axis, atIndex, delta, sh.name, targetSheetName);
      }
    }
  }
}

export function planSheetOps(
  before: SheetWorkbook,
  ops: SheetOp[],
  options: { baseRevision?: string } = {},
): SheetApplyResult {
  const currentRev = workbookRevision(before);
  if (options.baseRevision && options.baseRevision !== currentRev) {
    return {
      ok: false,
      applied: 0,
      errors: [{ index: 0, rule: 'version_conflict', message: `Expected revision ${options.baseRevision}, current is ${currentRev}.` }],
      revision: currentRev,
      workbook: before,
      created: [],
      summary: [],
    };
  }

  const wb = cloneWorkbook(before);
  const errors: SheetOpError[] = [];
  const created: { index: number; kind: string; id: string }[] = [];
  const summary: string[] = [];

  const findSheet = (id: string, index: number): SheetTab | null => {
    const sh = wb.sheets.find((s) => s.id === id);
    if (!sh) {
      errors.push({ index, rule: 'unknown_sheet', message: `Sheet "${id}" not found.`, target: id });
      return null;
    }
    return sh;
  };

  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index]!;
    switch (op.op) {
      case 'rename_workbook': {
        wb.title = op.title.trim();
        summary.push(`Renamed workbook to "${wb.title}"`);
        break;
      }
      case 'set_settings': {
        if (op.locale !== undefined) wb.settings.locale = op.locale;
        if (op.export_allowed !== undefined) wb.settings.export_allowed = op.export_allowed;
        if (op.show_formulas_to_viewers !== undefined) wb.settings.show_formulas_to_viewers = op.show_formulas_to_viewers;
        if (op.ai_mode !== undefined) wb.settings.ai_mode = op.ai_mode;
        summary.push('Updated workbook settings');
        break;
      }
      case 'add_sheet': {
        if (wb.sheets.length >= MAX_SHEETS) {
          errors.push({ index, rule: 'limit_exceeded', message: `A workbook can have at most ${MAX_SHEETS} sheets.` });
          break;
        }
        const name = op.name.trim();
        if (!isValidSheetName(name)) {
          errors.push({ index, rule: 'invalid_name', message: `Invalid sheet name "${op.name}".` });
          break;
        }
        if (wb.sheets.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
          errors.push({ index, rule: 'duplicate_name', message: `A sheet named "${name}" already exists.` });
          break;
        }
        const id = op.id ?? nextSheetId(wb);
        if (wb.sheets.some((s) => s.id === id)) {
          errors.push({ index, rule: 'duplicate_id', message: `Sheet id "${id}" already exists.` });
          break;
        }
        const tab: SheetTab = {
          id,
          name,
          ...(op.color ? { color: op.color } : {}),
          rowCount: 200,
          colCount: 26,
          frozenRows: 0,
          frozenCols: 0,
          colWidths: {},
          rowHeights: {},
          cells: {},
          merges: [],
        };
        const at = op.index !== undefined ? Math.max(0, Math.min(op.index, wb.sheets.length)) : wb.sheets.length;
        wb.sheets.splice(at, 0, tab);
        created.push({ index, kind: 'sheet', id });
        summary.push(`Added sheet "${name}"`);
        break;
      }
      case 'rename_sheet': {
        const sh = findSheet(op.sheet, index);
        if (!sh) break;
        const name = op.name.trim();
        if (!isValidSheetName(name)) {
          errors.push({ index, rule: 'invalid_name', message: `Invalid sheet name "${op.name}".`, target: sh.id });
          break;
        }
        if (wb.sheets.some((s) => s.id !== sh.id && s.name.toLowerCase() === name.toLowerCase())) {
          errors.push({ index, rule: 'duplicate_name', message: `A sheet named "${name}" already exists.`, target: sh.id });
          break;
        }
        const oldName = sh.name;
        sh.name = name;
        for (const s of wb.sheets) {
          for (const rec of Object.values(s.cells)) {
            if (typeof rec.raw === 'string' && rec.raw.startsWith('=')) {
              rec.raw = rewriteSheetNameInFormula(rec.raw, oldName, name);
            }
          }
        }
        summary.push(`Renamed "${oldName}" to "${name}"`);
        break;
      }
      case 'delete_sheet': {
        if (wb.sheets.length <= 1) {
          errors.push({ index, rule: 'last_sheet', message: 'Cannot delete the only remaining sheet.' });
          break;
        }
        const idx = wb.sheets.findIndex((s) => s.id === op.sheet);
        if (idx === -1) {
          errors.push({ index, rule: 'unknown_sheet', message: `Sheet "${op.sheet}" not found.`, target: op.sheet });
          break;
        }
        const [removed] = wb.sheets.splice(idx, 1);
        summary.push(`Deleted sheet "${removed!.name}"`);
        break;
      }
      case 'duplicate_sheet': {
        const src = findSheet(op.sheet, index);
        if (!src) break;
        if (wb.sheets.length >= MAX_SHEETS) {
          errors.push({ index, rule: 'limit_exceeded', message: `A workbook can have at most ${MAX_SHEETS} sheets.` });
          break;
        }
        const id = op.id ?? nextSheetId(wb);
        const name = op.name ? uniqueSheetName(wb, op.name.trim()) : uniqueSheetName(wb, `${src.name} Copy`);
        const copy: SheetTab = {
          ...(JSON.parse(JSON.stringify(src)) as SheetTab),
          id,
          name,
        };
        const srcIdx = wb.sheets.findIndex((s) => s.id === src.id);
        wb.sheets.splice(srcIdx + 1, 0, copy);
        created.push({ index, kind: 'sheet', id });
        summary.push(`Duplicated "${src.name}" as "${name}"`);
        break;
      }
      case 'reorder_sheets': {
        const byId = new Map(wb.sheets.map((s) => [s.id, s]));
        if (op.order.length !== wb.sheets.length || op.order.some((id) => !byId.has(id))) {
          errors.push({ index, rule: 'invalid_order', message: 'order must list every sheet id exactly once.' });
          break;
        }
        wb.sheets = op.order.map((id) => byId.get(id)!);
        summary.push('Reordered sheets');
        break;
      }
      case 'set_sheet_props': {
        const sh = findSheet(op.sheet, index);
        if (!sh) break;
        if (op.color !== undefined) {
          if (op.color === null) delete sh.color;
          else sh.color = op.color;
        }
        if (op.frozenRows !== undefined) sh.frozenRows = op.frozenRows;
        if (op.frozenCols !== undefined) sh.frozenCols = op.frozenCols;
        if (op.hidden !== undefined) sh.hidden = op.hidden;
        summary.push(`Updated properties on "${sh.name}"`);
        break;
      }
      case 'set_cells': {
        const sh = findSheet(op.sheet, index);
        if (!sh) break;
        let changed = 0;
        for (const [addr, value] of Object.entries(op.cells)) {
          const coord = parseA1(addr);
          if (!coord || coord.row >= MAX_ROWS || coord.col >= MAX_COLS) {
            errors.push({ index, rule: 'invalid_cell', message: `Invalid cell address "${addr}".`, target: addr });
            continue;
          }
          if (coord.row + 1 > sh.rowCount) sh.rowCount = Math.min(MAX_ROWS, coord.row + 20);
          if (coord.col + 1 > sh.colCount) sh.colCount = Math.min(MAX_COLS, coord.col + 5);
          const k = cellKey(coord.row, coord.col);
          const prev = sh.cells[k];
          if (value === null || value === '') {
            if (prev?.styleId) sh.cells[k] = { styleId: prev.styleId };
            else delete sh.cells[k];
          } else {
            sh.cells[k] = {
              ...(prev?.styleId ? { styleId: prev.styleId } : {}),
              raw: value,
            };
          }
          changed += 1;
        }
        summary.push(`Updated ${changed} cell${changed === 1 ? '' : 's'} on "${sh.name}"`);
        break;
      }
      case 'clear_range': {
        const sh = findSheet(op.sheet, index);
        if (!sh) break;
        const rng = parseRange(op.range);
        if (!rng || rng.endRow >= MAX_ROWS || rng.endCol >= MAX_COLS) {
          errors.push({ index, rule: 'invalid_range', message: `Invalid range "${op.range}".` });
          break;
        }
        // Sparse iteration over populated cells so wide ranges like A1:ZZ999999 stay O(populated).
        for (const k of Object.keys(sh.cells)) {
          const pt = parseCellKey(k);
          if (!pt || pt.row < rng.startRow || pt.row > rng.endRow || pt.col < rng.startCol || pt.col > rng.endCol) {
            continue;
          }
          const prev = sh.cells[k];
          if (!prev) continue;
          if (op.clearFormat || !prev.styleId) delete sh.cells[k];
          else sh.cells[k] = { styleId: prev.styleId };
        }
        summary.push(`Cleared ${op.range} on "${sh.name}"`);
        break;
      }
      case 'set_format': {
        const sh = findSheet(op.sheet, index);
        if (!sh) break;
        const rng = parseRange(op.range);
        if (!rng) {
          errors.push({ index, rule: 'invalid_range', message: `Invalid range "${op.range}".` });
          break;
        }
        const cellCount = (rng.endRow - rng.startRow + 1) * (rng.endCol - rng.startCol + 1);
        if (cellCount > 20_000) {
          errors.push({ index, rule: 'range_too_large', message: 'Cannot format more than 20,000 cells in one op.' });
          break;
        }
        for (let r = rng.startRow; r <= rng.endRow; r += 1) {
          for (let c = rng.startCol; c <= rng.endCol; c += 1) {
            const k = cellKey(r, c);
            const prev = sh.cells[k];
            const baseStyle = !op.replace && prev?.styleId ? (wb.styles[prev.styleId] ?? {}) : {};
            const merged: CellStyle = { ...baseStyle, ...op.style };
            const styleId = internStyle(wb, merged);
            if (prev?.raw !== undefined || styleId) {
              sh.cells[k] = {
                ...(prev?.raw !== undefined ? { raw: prev.raw } : {}),
                ...(styleId ? { styleId } : {}),
              };
            }
          }
        }
        summary.push(`Formatted ${op.range} on "${sh.name}"`);
        break;
      }
      case 'insert_rows':
      case 'delete_rows': {
        const sh = findSheet(op.sheet, index);
        if (!sh) break;
        const delta = op.op === 'insert_rows' ? op.count : -op.count;
        const nextCells: typeof sh.cells = {};
        for (const [k, rec] of Object.entries(sh.cells)) {
          const coord = parseCellKey(k);
          if (!coord) continue;
          if (delta > 0) {
            const nr = coord.row >= op.at ? coord.row + delta : coord.row;
            if (nr < MAX_ROWS) nextCells[cellKey(nr, coord.col)] = rec;
          } else {
            const delEnd = op.at + op.count;
            if (coord.row >= op.at && coord.row < delEnd) continue;
            const nr = coord.row >= delEnd ? coord.row + delta : coord.row;
            nextCells[cellKey(nr, coord.col)] = rec;
          }
        }
        sh.cells = nextCells;
        sh.rowCount = Math.max(20, Math.min(MAX_ROWS, sh.rowCount + delta));
        rewriteAllFormulasForStructure(wb, 'row', op.at, delta, sh.name);
        summary.push(`${delta > 0 ? 'Inserted' : 'Deleted'} ${op.count} row(s) at row ${op.at + 1} on "${sh.name}"`);
        break;
      }
      case 'insert_cols':
      case 'delete_cols': {
        const sh = findSheet(op.sheet, index);
        if (!sh) break;
        const delta = op.op === 'insert_cols' ? op.count : -op.count;
        const nextCells: typeof sh.cells = {};
        for (const [k, rec] of Object.entries(sh.cells)) {
          const coord = parseCellKey(k);
          if (!coord) continue;
          if (delta > 0) {
            const nc = coord.col >= op.at ? coord.col + delta : coord.col;
            if (nc < MAX_COLS) nextCells[cellKey(coord.row, nc)] = rec;
          } else {
            const delEnd = op.at + op.count;
            if (coord.col >= op.at && coord.col < delEnd) continue;
            const nc = coord.col >= delEnd ? coord.col + delta : coord.col;
            nextCells[cellKey(coord.row, nc)] = rec;
          }
        }
        sh.cells = nextCells;
        sh.colCount = Math.max(10, Math.min(MAX_COLS, sh.colCount + delta));
        rewriteAllFormulasForStructure(wb, 'col', op.at, delta, sh.name);
        summary.push(`${delta > 0 ? 'Inserted' : 'Deleted'} ${op.count} column(s) at col ${op.at + 1} on "${sh.name}"`);
        break;
      }
      case 'set_col_width': {
        const sh = findSheet(op.sheet, index);
        if (!sh) break;
        sh.colWidths[String(op.col)] = op.width;
        summary.push(`Resized column ${op.col + 1}`);
        break;
      }
      case 'set_row_height': {
        const sh = findSheet(op.sheet, index);
        if (!sh) break;
        sh.rowHeights[String(op.row)] = op.height;
        summary.push(`Resized row ${op.row + 1}`);
        break;
      }
      case 'merge_cells': {
        const sh = findSheet(op.sheet, index);
        if (!sh) break;
        const rng = parseRange(op.range);
        if (!rng) {
          errors.push({ index, rule: 'invalid_range', message: `Invalid range "${op.range}".` });
          break;
        }
        // Remove any overlapping prior merges cleanly
        sh.merges = sh.merges.filter(
          (m) => m.endRow < rng.startRow || m.startRow > rng.endRow || m.endCol < rng.startCol || m.startCol > rng.endCol,
        );
        if (rng.startRow !== rng.endRow || rng.startCol !== rng.endCol) {
          sh.merges.push(rng);
        }
        summary.push(`Merged ${op.range}`);
        break;
      }
      case 'unmerge_cells': {
        const sh = findSheet(op.sheet, index);
        if (!sh) break;
        const rng = parseRange(op.range);
        if (!rng) {
          errors.push({ index, rule: 'invalid_range', message: `Invalid range "${op.range}".` });
          break;
        }
        sh.merges = sh.merges.filter(
          (m) => m.endRow < rng.startRow || m.startRow > rng.endRow || m.endCol < rng.startCol || m.startCol > rng.endCol,
        );
        summary.push(`Unmerged ${op.range}`);
        break;
      }
    }
  }

  if (errors.length === 0 && totalPopulatedCells(wb) > MAX_POPULATED_CELLS) {
    errors.push({
      index: 0,
      rule: 'limit_exceeded',
      message: `Workbook exceeds the limit of ${MAX_POPULATED_CELLS.toLocaleString()} populated cells.`,
    });
  }

  if (errors.length > 0) {
    return {
      ok: false,
      applied: 0,
      errors,
      revision: currentRev,
      workbook: before,
      created: [],
      summary: [],
    };
  }

  return {
    ok: true,
    applied: ops.length,
    errors: [],
    revision: workbookRevision(wb),
    workbook: wb,
    created,
    summary,
  };
}

const FAST_PATH_OPS = new Set<SheetOp['op']>([
  'set_cells',
  'clear_range',
  'set_format',
  'set_col_width',
  'set_row_height',
  'rename_workbook',
  'set_settings',
]);

function sameCellRecord(a: CellRecord | undefined, b: CellRecord | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.raw === b.raw && a.styleId === b.styleId;
}

function makeLazyResult(
  doc: Y.Doc,
  base: Omit<SheetApplyResult, 'workbook' | 'revision'>,
): SheetApplyResult {
  let cachedWorkbook: SheetWorkbook | undefined;
  let cachedRevision: string | undefined;
  const readWb = (): SheetWorkbook => {
    if (!cachedWorkbook) {
      cachedWorkbook = readGranularWorkbookUnchecked(doc) ?? yDocToWorkbook(doc);
    }
    return cachedWorkbook;
  };
  return {
    ...base,
    get revision(): string {
      if (cachedRevision === undefined) {
        cachedRevision = workbookRevision(readWb());
      }
      return cachedRevision;
    },
    get workbook(): SheetWorkbook {
      return readWb();
    },
  };
}

function applySheetOpsFastPath(
  doc: Y.Doc,
  ops: SheetOp[],
  origin: unknown,
): SheetApplyResult {
  const sheetsMap = doc.getMap<Y.Map<unknown>>(YKEYS.sheets);
  const metaMap = doc.getMap<unknown>(YKEYS.meta);
  const stylesMap = doc.getMap<unknown>(YKEYS.styles);

  const errors: SheetOpError[] = [];
  const summary: string[] = [];

  // Staged mutations per sheet / workbook so we validate atomically BEFORE touching `doc`.
  let stagedTitle: string | undefined;
  let stagedSettings: SheetWorkbook['settings'] | undefined;
  const stagedStyles = new Map<string, CellStyle>();

  // Lazy style interning cache (only populated if a `set_format` op is present)
  let styleKeyToId: Map<string, string> | null = null;
  let styleIdToStyle: Map<string, CellStyle> | null = null;
  const ensureStyleIndex = () => {
    if (styleKeyToId && styleIdToStyle) return;
    styleKeyToId = new Map<string, string>();
    styleIdToStyle = new Map<string, CellStyle>();
    stylesMap.forEach((val, id) => {
      const style = val as CellStyle;
      styleKeyToId!.set(stableStyleKey(style), id);
      styleIdToStyle!.set(id, style);
    });
  };
  const internStyleFast = (style: CellStyle): string | undefined => {
    const key = stableStyleKey(style);
    if (key === '{}') return undefined;
    ensureStyleIndex();
    const existing = styleKeyToId!.get(key);
    if (existing) return existing;
    let idx = styleIdToStyle!.size + 1;
    while (styleIdToStyle!.has(`st_${idx}`)) idx += 1;
    const id = `st_${idx}`;
    styleKeyToId!.set(key, id);
    styleIdToStyle!.set(id, style);
    stagedStyles.set(id, style);
    return id;
  };

  interface StagedSheet {
    ySheet: Y.Map<unknown>;
    yCells: Y.Map<unknown> | null;
    name: string;
    rowCount: number;
    colCount: number;
    rowCountChanged: boolean;
    colCountChanged: boolean;
    cells: Map<string, CellRecord | undefined>;
    colWidths: Map<string, number>;
    rowHeights: Map<string, number>;
  }

  const stagedSheets = new Map<string, StagedSheet>();
  let netCellDelta = 0;

  const getStagedSheet = (sheetId: string, index: number): StagedSheet | null => {
    const cached = stagedSheets.get(sheetId);
    if (cached) return cached;
    const ySheet = sheetsMap.get(sheetId);
    if (!(ySheet instanceof Y.Map)) {
      errors.push({ index, rule: 'unknown_sheet', message: `Sheet "${sheetId}" not found.`, target: sheetId });
      return null;
    }
    const rawCells = ySheet.get('cells');
    const entry: StagedSheet = {
      ySheet,
      yCells: rawCells instanceof Y.Map ? rawCells : null,
      name: (ySheet.get('name') as string) ?? 'Sheet1',
      rowCount: (ySheet.get('rowCount') as number) ?? 200,
      colCount: (ySheet.get('colCount') as number) ?? 26,
      rowCountChanged: false,
      colCountChanged: false,
      cells: new Map(),
      colWidths: new Map(),
      rowHeights: new Map(),
    };
    stagedSheets.set(sheetId, entry);
    return entry;
  };

  const getCell = (sh: StagedSheet, k: string): CellRecord | undefined => {
    if (sh.cells.has(k)) return sh.cells.get(k);
    return sh.yCells ? (sh.yCells.get(k) as CellRecord | undefined) : undefined;
  };

  const stageCell = (sh: StagedSheet, k: string, next: CellRecord | undefined): void => {
    const prev = getCell(sh, k);
    const existed = prev !== undefined;
    const willExist = next !== undefined;
    if (!existed && willExist) netCellDelta += 1;
    else if (existed && !willExist) netCellDelta -= 1;
    sh.cells.set(k, next);
  };

  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index]!;
    switch (op.op) {
      case 'rename_workbook': {
        stagedTitle = op.title.trim();
        summary.push(`Renamed workbook to "${stagedTitle}"`);
        break;
      }
      case 'set_settings': {
        const base =
          stagedSettings ??
          ((metaMap.get('settings') as SheetWorkbook['settings'] | undefined) ?? emptyWorkbook().settings);
        stagedSettings = {
          ...base,
          ...(op.locale !== undefined ? { locale: op.locale } : {}),
          ...(op.export_allowed !== undefined ? { export_allowed: op.export_allowed } : {}),
          ...(op.show_formulas_to_viewers !== undefined ? { show_formulas_to_viewers: op.show_formulas_to_viewers } : {}),
          ...(op.ai_mode !== undefined ? { ai_mode: op.ai_mode } : {}),
        };
        summary.push('Updated workbook settings');
        break;
      }
      case 'set_cells': {
        const sh = getStagedSheet(op.sheet, index);
        if (!sh) break;
        let changed = 0;
        for (const [addr, value] of Object.entries(op.cells)) {
          const coord = parseA1(addr);
          if (!coord || coord.row >= MAX_ROWS || coord.col >= MAX_COLS) {
            errors.push({ index, rule: 'invalid_cell', message: `Invalid cell address "${addr}".`, target: addr });
            continue;
          }
          if (coord.row + 1 > sh.rowCount) {
            sh.rowCount = Math.min(MAX_ROWS, coord.row + 20);
            sh.rowCountChanged = true;
          }
          if (coord.col + 1 > sh.colCount) {
            sh.colCount = Math.min(MAX_COLS, coord.col + 5);
            sh.colCountChanged = true;
          }
          const k = cellKey(coord.row, coord.col);
          const prev = getCell(sh, k);
          if (value === null || value === '') {
            if (prev?.styleId) stageCell(sh, k, { styleId: prev.styleId });
            else stageCell(sh, k, undefined);
          } else {
            stageCell(sh, k, {
              ...(prev?.styleId ? { styleId: prev.styleId } : {}),
              raw: value,
            });
          }
          changed += 1;
        }
        summary.push(`Updated ${changed} cell${changed === 1 ? '' : 's'} on "${sh.name}"`);
        break;
      }
      case 'clear_range': {
        const sh = getStagedSheet(op.sheet, index);
        if (!sh) break;
        const rng = parseRange(op.range);
        if (!rng || rng.endRow >= MAX_ROWS || rng.endCol >= MAX_COLS) {
          errors.push({ index, rule: 'invalid_range', message: `Invalid range "${op.range}".` });
          break;
        }
        const candidateKeys = new Set<string>();
        if (sh.yCells) {
          for (const k of sh.yCells.keys()) candidateKeys.add(k);
        }
        for (const k of sh.cells.keys()) candidateKeys.add(k);
        for (const k of candidateKeys) {
          const pt = parseCellKey(k);
          if (!pt || pt.row < rng.startRow || pt.row > rng.endRow || pt.col < rng.startCol || pt.col > rng.endCol) {
            continue;
          }
          const prev = getCell(sh, k);
          if (!prev) continue;
          if (op.clearFormat || !prev.styleId) stageCell(sh, k, undefined);
          else stageCell(sh, k, { styleId: prev.styleId });
        }
        summary.push(`Cleared ${op.range} on "${sh.name}"`);
        break;
      }
      case 'set_format': {
        const sh = getStagedSheet(op.sheet, index);
        if (!sh) break;
        const rng = parseRange(op.range);
        if (!rng) {
          errors.push({ index, rule: 'invalid_range', message: `Invalid range "${op.range}".` });
          break;
        }
        const cellCount = (rng.endRow - rng.startRow + 1) * (rng.endCol - rng.startCol + 1);
        if (cellCount > 20_000) {
          errors.push({ index, rule: 'range_too_large', message: 'Cannot format more than 20,000 cells in one op.' });
          break;
        }
        ensureStyleIndex();
        for (let r = rng.startRow; r <= rng.endRow; r += 1) {
          for (let c = rng.startCol; c <= rng.endCol; c += 1) {
            const k = cellKey(r, c);
            const prev = getCell(sh, k);
            const baseStyle = !op.replace && prev?.styleId ? (styleIdToStyle!.get(prev.styleId) ?? {}) : {};
            const merged: CellStyle = { ...baseStyle, ...op.style };
            const styleId = internStyleFast(merged);
            if (prev?.raw !== undefined || styleId) {
              stageCell(sh, k, {
                ...(prev?.raw !== undefined ? { raw: prev.raw } : {}),
                ...(styleId ? { styleId } : {}),
              });
            }
          }
        }
        summary.push(`Formatted ${op.range} on "${sh.name}"`);
        break;
      }
      case 'set_col_width': {
        const sh = getStagedSheet(op.sheet, index);
        if (!sh) break;
        sh.colWidths.set(String(op.col), op.width);
        summary.push(`Resized column ${op.col + 1}`);
        break;
      }
      case 'set_row_height': {
        const sh = getStagedSheet(op.sheet, index);
        if (!sh) break;
        sh.rowHeights.set(String(op.row), op.height);
        summary.push(`Resized row ${op.row + 1}`);
        break;
      }
    }
  }

  if (errors.length === 0 && netCellDelta > 0) {
    let totalCells = 0;
    sheetsMap.forEach((s) => {
      if (s instanceof Y.Map) {
        const c = s.get('cells');
        if (c instanceof Y.Map) totalCells += c.size;
      }
    });
    if (totalCells + netCellDelta > MAX_POPULATED_CELLS) {
      errors.push({
        index: 0,
        rule: 'limit_exceeded',
        message: `Workbook exceeds the limit of ${MAX_POPULATED_CELLS.toLocaleString()} populated cells.`,
      });
    }
  }

  if (errors.length > 0) {
    return makeLazyResult(doc, {
      ok: false,
      applied: 0,
      errors,
      created: [],
      summary: [],
    });
  }

  doc.transact(() => {
    if (stagedTitle !== undefined && metaMap.get('title') !== stagedTitle) {
      metaMap.set('title', stagedTitle);
    }
    if (stagedSettings !== undefined) {
      const prev = metaMap.get('settings');
      if (JSON.stringify(prev) !== JSON.stringify(stagedSettings)) {
        metaMap.set('settings', stagedSettings);
      }
    }
    for (const [styleId, style] of stagedStyles) {
      stylesMap.set(styleId, style);
    }
    for (const sh of stagedSheets.values()) {
      if (sh.rowCountChanged && sh.ySheet.get('rowCount') !== sh.rowCount) {
        sh.ySheet.set('rowCount', sh.rowCount);
      }
      if (sh.colCountChanged && sh.ySheet.get('colCount') !== sh.colCount) {
        sh.ySheet.set('colCount', sh.colCount);
      }
      if (sh.cells.size > 0) {
        let yCells = sh.yCells;
        if (!yCells) {
          yCells = new Y.Map<unknown>();
          sh.ySheet.set('cells', yCells);
        }
        for (const [k, next] of sh.cells) {
          const cur = yCells.get(k) as CellRecord | undefined;
          if (next === undefined) {
            if (cur !== undefined) yCells.delete(k);
          } else if (!sameCellRecord(cur, next)) {
            yCells.set(k, next);
          }
        }
      }
      if (sh.colWidths.size > 0) {
        let yColWidths = sh.ySheet.get('colWidths');
        if (!(yColWidths instanceof Y.Map)) {
          yColWidths = new Y.Map<unknown>();
          sh.ySheet.set('colWidths', yColWidths);
        }
        for (const [k, w] of sh.colWidths) {
          if ((yColWidths as Y.Map<unknown>).get(k) !== w) {
            (yColWidths as Y.Map<unknown>).set(k, w);
          }
        }
      }
      if (sh.rowHeights.size > 0) {
        let yRowHeights = sh.ySheet.get('rowHeights');
        if (!(yRowHeights instanceof Y.Map)) {
          yRowHeights = new Y.Map<unknown>();
          sh.ySheet.set('rowHeights', yRowHeights);
        }
        for (const [k, h] of sh.rowHeights) {
          if ((yRowHeights as Y.Map<unknown>).get(k) !== h) {
            (yRowHeights as Y.Map<unknown>).set(k, h);
          }
        }
      }
    }
  }, origin);

  return makeLazyResult(doc, {
    ok: true,
    applied: ops.length,
    errors: [],
    created: [],
    summary,
  });
}

export function applySheetOps(
  doc: Y.Doc,
  ops: SheetOp[],
  options: { baseRevision?: string; origin?: unknown } = {},
): SheetApplyResult {
  if (
    options.baseRevision === undefined &&
    ops.length > 0 &&
    ops.every((op) => FAST_PATH_OPS.has(op.op)) &&
    doc.getMap<unknown>(YKEYS.sheets).size > 0
  ) {
    return applySheetOpsFastPath(doc, ops, options.origin ?? 'ops');
  }
  const before = yDocToWorkbook(doc);
  const planned = planSheetOps(before, ops, options);
  if (planned.ok) {
    writeWorkbook(doc, planned.workbook, options.origin ?? 'ops');
  }
  return planned;
}
