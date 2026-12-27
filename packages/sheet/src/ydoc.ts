/**
 * Cell-granular Y.Doc CRDT storage, JSON snapshot serialization, Markdown summary,
 * revision hash, and live-update permission guard for Open Artifact Spreadsheets (`sheet`).
 *
 * CRDT Layout (prevents whole-workbook clobbering across concurrent humans & AI agents):
 *   - Y.Map('meta')         : schema_version, title, settings (per-field LWW)
 *   - Y.Map('styles')       : styleId -> CellStyle (content-addressed, conflict-free)
 *   - Y.Array('sheetOrder') : ordered sheet IDs
 *   - Y.Map('sheets')       : sheetId -> Y.Map({
 *       id, name, rowCount, colCount, frozenRows, frozenCols, hidden, merges,
 *       colWidths: Y.Map<number>,
 *       rowHeights: Y.Map<number>,
 *       cells: Y.Map<CellRecord>, // keyed by "row:col" — per-cell CRDT merge & undo!
 *     })
 */

import * as Y from 'yjs';
import {
  SheetWorkbook,
  SHEET_SCHEMA_VERSION,
  type CellRecord,
  type CellStyle,
  type MergeRange,
  type SheetTab,
} from './schema.js';
import { parseCellKey } from './a1.js';

export const YKEY_WORKBOOK = 'workbook';

export const YKEYS = {
  meta: 'meta',
  styles: 'styles',
  sheetOrder: 'sheetOrder',
  sheets: 'sheets',
} as const;

export function emptyWorkbook(title = 'Untitled spreadsheet'): SheetWorkbook {
  return {
    schema_version: SHEET_SCHEMA_VERSION,
    title: title.trim() || 'Untitled spreadsheet',
    settings: {
      locale: 'en-US',
      export_allowed: true,
      show_formulas_to_viewers: true,
      ai_mode: 'suggest',
    },
    styles: {},
    sheets: [
      {
        id: 'sh_1',
        name: 'Sheet1',
        rowCount: 200,
        colCount: 26,
        frozenRows: 0,
        frozenCols: 0,
        colWidths: {},
        rowHeights: {},
        cells: {},
        merges: [],
      },
    ],
  };
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function syncPlainMap<T>(yMap: Y.Map<unknown>, next: Record<string, T>): void {
  const nextKeys = new Set(Object.keys(next));
  for (const key of Array.from(yMap.keys())) {
    if (!nextKeys.has(key)) {
      yMap.delete(key);
    }
  }
  for (const [key, val] of Object.entries(next)) {
    if (!sameJson(yMap.get(key), val)) {
      yMap.set(key, val);
    }
  }
}

function setIfChanged(yMap: Y.Map<unknown>, key: string, value: unknown): void {
  if (value === undefined) {
    if (yMap.has(key)) yMap.delete(key);
    return;
  }
  if (!sameJson(yMap.get(key), value)) {
    yMap.set(key, value);
  }
}

/**
 * Minimally diffs `wb` into the cell-granular Y.Doc structure inside a single
 * Yjs transaction. Only keys that actually changed are mutated, so:
 *  - Concurrent edits to different cells by humans or AI agents merge losslessly
 *  - Y.UndoManager only reverts the specific cells touched by that user's origin
 */
export function writeWorkbook(doc: Y.Doc, wb: SheetWorkbook, origin: unknown = 'local'): void {
  doc.transact(() => {
    const meta = doc.getMap<unknown>(YKEYS.meta);
    setIfChanged(meta, 'schema_version', wb.schema_version);
    setIfChanged(meta, 'title', wb.title);
    setIfChanged(meta, 'settings', wb.settings);

    const styles = doc.getMap<unknown>(YKEYS.styles);
    syncPlainMap(styles, wb.styles);

    const sheetsMap = doc.getMap<Y.Map<unknown>>(YKEYS.sheets);
    const nextIds = wb.sheets.map((s) => s.id);
    const nextIdSet = new Set(nextIds);
    for (const id of Array.from(sheetsMap.keys())) {
      if (!nextIdSet.has(id)) {
        sheetsMap.delete(id);
      }
    }

    for (const sh of wb.sheets) {
      let ySheet = sheetsMap.get(sh.id);
      if (!(ySheet instanceof Y.Map)) {
        ySheet = new Y.Map<unknown>();
        sheetsMap.set(sh.id, ySheet);
      }
      setIfChanged(ySheet, 'id', sh.id);
      setIfChanged(ySheet, 'name', sh.name);
      setIfChanged(ySheet, 'rowCount', sh.rowCount);
      setIfChanged(ySheet, 'colCount', sh.colCount);
      setIfChanged(ySheet, 'frozenRows', sh.frozenRows);
      setIfChanged(ySheet, 'frozenCols', sh.frozenCols);
      setIfChanged(ySheet, 'hidden', sh.hidden);
      setIfChanged(ySheet, 'merges', sh.merges);

      let yColWidths = ySheet.get('colWidths');
      if (!(yColWidths instanceof Y.Map)) {
        yColWidths = new Y.Map<unknown>();
        ySheet.set('colWidths', yColWidths);
      }
      syncPlainMap(yColWidths as Y.Map<unknown>, sh.colWidths);

      let yRowHeights = ySheet.get('rowHeights');
      if (!(yRowHeights instanceof Y.Map)) {
        yRowHeights = new Y.Map<unknown>();
        ySheet.set('rowHeights', yRowHeights);
      }
      syncPlainMap(yRowHeights as Y.Map<unknown>, sh.rowHeights);

      let yCells = ySheet.get('cells');
      if (!(yCells instanceof Y.Map)) {
        yCells = new Y.Map<unknown>();
        ySheet.set('cells', yCells);
      }
      syncPlainMap(yCells as Y.Map<unknown>, sh.cells);
    }

    const order = doc.getArray<string>(YKEYS.sheetOrder);
    const prevOrder = order.toArray();
    if (prevOrder.length !== nextIds.length || prevOrder.some((id, i) => id !== nextIds[i])) {
      if (order.length > 0) order.delete(0, order.length);
      if (nextIds.length > 0) order.insert(0, nextIds);
    }
  }, origin);
}

export function workbookToYDoc(wb: SheetWorkbook): Y.Doc {
  const doc = new Y.Doc();
  writeWorkbook(doc, wb, 'seed');
  return doc;
}

function readYMapPlain<T>(maybeMap: unknown): Record<string, T> {
  const out: Record<string, T> = {};
  if (maybeMap instanceof Y.Map) {
    maybeMap.forEach((val, key) => {
      out[key] = val as T;
    });
  }
  return out;
}

function tryReadGranularWorkbook(doc: Y.Doc): SheetWorkbook | null {
  const sheetsMap = doc.getMap<unknown>(YKEYS.sheets);
  const order = doc.getArray<string>(YKEYS.sheetOrder).toArray();
  if (sheetsMap.size === 0 && order.length === 0) return null;

  const meta = doc.getMap<unknown>(YKEYS.meta);
  const styles = readYMapPlain<CellStyle>(doc.getMap<unknown>(YKEYS.styles));

  // Deduplicate order while preserving any concurrently added sheets not yet in order
  const seen = new Set<string>();
  const orderedIds: string[] = [];
  for (const id of order) {
    if (!seen.has(id) && sheetsMap.has(id)) {
      seen.add(id);
      orderedIds.push(id);
    }
  }
  for (const id of sheetsMap.keys()) {
    if (!seen.has(id)) {
      seen.add(id);
      orderedIds.push(id);
    }
  }

  const sheets: SheetTab[] = [];
  for (const id of orderedIds) {
    const entry = sheetsMap.get(id);
    if (!(entry instanceof Y.Map)) continue;
    const hidden = entry.get('hidden');
    sheets.push({
      id: (entry.get('id') as string) ?? id,
      name: (entry.get('name') as string) ?? 'Sheet1',
      rowCount: (entry.get('rowCount') as number) ?? 200,
      colCount: (entry.get('colCount') as number) ?? 26,
      frozenRows: (entry.get('frozenRows') as number) ?? 0,
      frozenCols: (entry.get('frozenCols') as number) ?? 0,
      ...(typeof hidden === 'boolean' ? { hidden } : {}),
      colWidths: readYMapPlain<number>(entry.get('colWidths')),
      rowHeights: readYMapPlain<number>(entry.get('rowHeights')),
      cells: readYMapPlain<CellRecord>(entry.get('cells')),
      merges: (entry.get('merges') as MergeRange[]) ?? [],
    });
  }

  if (sheets.length === 0) return null;

  const candidate = {
    schema_version: (meta.get('schema_version') as number) ?? SHEET_SCHEMA_VERSION,
    title: (meta.get('title') as string) ?? 'Untitled spreadsheet',
    settings: (meta.get('settings') as SheetWorkbook['settings']) ?? emptyWorkbook().settings,
    styles,
    sheets,
  };
  const parsed = SheetWorkbook.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export function yDocToWorkbook(doc: Y.Doc): SheetWorkbook {
  const granular = tryReadGranularWorkbook(doc);
  if (granular) return granular;

  // Legacy single-blob fallback (safe upgrade path for any pre-CRDT in-memory doc)
  const root = doc.getMap<unknown>(YKEY_WORKBOOK);
  const raw = root.get('json');
  if (typeof raw === 'string') {
    const parsed = workbookFromSnapshot(raw);
    if (parsed) return parsed;
  }
  return emptyWorkbook();
}

export function workbookSnapshot(wb: SheetWorkbook): string {
  return JSON.stringify(wb);
}

export function workbookFromSnapshot(content: string): SheetWorkbook | null {
  const trimmed = content.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = SheetWorkbook.safeParse(JSON.parse(trimmed));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Deterministic short revision string for optimistic locking (`base_revision`). */
export function workbookRevision(wb: SheetWorkbook): string {
  const s = JSON.stringify(wb);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

/** Compact Markdown summary stored for search, link previews, and readableText. */
export function workbookToMarkdown(wb: SheetWorkbook): string {
  const lines: string[] = [`# ${wb.title}`, ''];
  for (const sh of wb.sheets) {
    if (sh.hidden) continue;
    const coords = Object.keys(sh.cells)
      .map((k) => ({ key: k, coord: parseCellKey(k) }))
      .filter((x): x is { key: string; coord: { row: number; col: number } } => x.coord !== null);
    lines.push(`## ${sh.name} (${coords.length} cells)`);
    if (coords.length === 0) {
      lines.push('_Empty sheet_', '');
      continue;
    }
    const maxRow = Math.min(20, coords.reduce((m, c) => Math.max(m, c.coord.row), 0));
    const maxCol = Math.min(10, coords.reduce((m, c) => Math.max(m, c.coord.col), 0));
    for (let r = 0; r <= maxRow; r += 1) {
      const rowVals: string[] = [];
      for (let c = 0; c <= maxCol; c += 1) {
        const rec = sh.cells[`${r}:${c}`];
        rowVals.push(rec?.raw !== undefined ? String(rec.raw).replace(/\|/g, '\\|') : '');
      }
      lines.push(`| ${rowVals.join(' | ')} |`);
      if (r === 0) lines.push(`| ${rowVals.map(() => '---').join(' | ')} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** Strip raw formulas when show_formulas_to_viewers is false (viewer-safe copy). */
export function viewerWorkbook(wb: SheetWorkbook): SheetWorkbook {
  if (wb.settings.show_formulas_to_viewers) return wb;
  const sheets: SheetTab[] = wb.sheets.map((sh) => {
    const nextCells: typeof sh.cells = {};
    for (const [k, rec] of Object.entries(sh.cells)) {
      if (typeof rec.raw === 'string' && rec.raw.startsWith('=')) {
        nextCells[k] = { ...(rec.styleId ? { styleId: rec.styleId } : {}) };
      } else {
        nextCells[k] = rec;
      }
    }
    return { ...sh, cells: nextCells };
  });
  return { ...wb, sheets };
}

/** Server-side Yjs live-update permission & schema validation. */
export function checkLiveUpdate(
  before: Y.Doc,
  update: Uint8Array,
  role: 'editor' | 'commenter',
): { ok: boolean; reason?: string } {
  if (role !== 'editor') {
    return { ok: false, reason: 'Only editors can modify spreadsheet cells or structure.' };
  }
  const probe = new Y.Doc();
  Y.applyUpdate(probe, Y.encodeStateAsUpdate(before));
  try {
    Y.applyUpdate(probe, update);
  } catch {
    return { ok: false, reason: 'Invalid collaborative update.' };
  }
  const granular = tryReadGranularWorkbook(probe);
  if (granular) return { ok: true };

  // Legacy single-blob fallback
  const raw = probe.getMap<unknown>(YKEY_WORKBOOK).get('json');
  if (typeof raw === 'string' && workbookFromSnapshot(raw)) {
    return { ok: true };
  }
  return { ok: false, reason: 'Update produced an invalid workbook state.' };
}
