/**
 * Y.Doc storage, JSON snapshot serialization, Markdown summary, revision hash,
 * and live-update permission guard for Open Artifact Spreadsheets (`sheet`).
 */

import * as Y from 'yjs';
import { SheetWorkbook, SHEET_SCHEMA_VERSION, type SheetTab } from './schema.js';
import { parseCellKey } from './a1.js';

export const YKEY_WORKBOOK = 'workbook';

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

export function writeWorkbook(doc: Y.Doc, wb: SheetWorkbook, origin: unknown = 'local'): void {
  const root = doc.getMap<unknown>(YKEY_WORKBOOK);
  doc.transact(() => {
    root.set('json', JSON.stringify(wb));
  }, origin);
}

export function workbookToYDoc(wb: SheetWorkbook): Y.Doc {
  const doc = new Y.Doc();
  writeWorkbook(doc, wb, 'seed');
  return doc;
}

export function yDocToWorkbook(doc: Y.Doc): SheetWorkbook {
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
  const raw = probe.getMap<unknown>(YKEY_WORKBOOK).get('json');
  if (typeof raw !== 'string' || !workbookFromSnapshot(raw)) {
    return { ok: false, reason: 'Update produced an invalid workbook state.' };
  }
  return { ok: true };
}
