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
  CellRecord,
  CellStyle,
  MAX_COLS,
  MAX_ROWS,
  MAX_SHEETS,
  MergeRange,
  SHEET_SCHEMA_VERSION,
  SheetId,
  SheetSettings,
  SheetWorkbook,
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

export function readGranularWorkbookUnchecked(doc: Y.Doc): SheetWorkbook | null {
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
    const color = entry.get('color');
    sheets.push({
      id: (entry.get('id') as string) ?? id,
      name: (entry.get('name') as string) ?? 'Sheet1',
      ...(typeof color === 'string' ? { color } : {}),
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

  return {
    schema_version: ((meta.get('schema_version') as number) ?? SHEET_SCHEMA_VERSION) as typeof SHEET_SCHEMA_VERSION,
    title: (meta.get('title') as string) ?? 'Untitled spreadsheet',
    settings: (meta.get('settings') as SheetWorkbook['settings']) ?? emptyWorkbook().settings,
    styles,
    sheets,
  };
}

function tryReadGranularWorkbook(doc: Y.Doc): SheetWorkbook | null {
  const candidate = readGranularWorkbookUnchecked(doc);
  if (!candidate) return null;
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

const ALLOWED_ROOT_KEYS = new Set<string>([
  YKEYS.meta,
  YKEYS.styles,
  YKEYS.sheetOrder,
  YKEYS.sheets,
  YKEY_WORKBOOK,
]);

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function findStructInStore(doc: Y.Doc, client: number, clock: number): Y.Item | Y.GC | null {
  const structs = doc.store.clients.get(client);
  if (!structs || structs.length === 0) return null;
  let lo = 0;
  let hi = structs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const s = structs[mid]!;
    if (clock < s.id.clock) {
      hi = mid - 1;
    } else if (clock >= s.id.clock + s.length) {
      lo = mid + 1;
    } else {
      return s;
    }
  }
  return null;
}

function findStructInDelta(deltaByClient: Map<number, Y.Item[]>, client: number, clock: number): Y.Item | null {
  const list = deltaByClient.get(client);
  if (!list) return null;
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]!;
    if (clock >= item.id.clock && clock < item.id.clock + item.length) {
      return item;
    }
  }
  return null;
}

function isYId(val: unknown): val is Y.ID {
  return (
    typeof val === 'object' &&
    val !== null &&
    typeof (val as Y.ID).client === 'number' &&
    typeof (val as Y.ID).clock === 'number'
  );
}

function singleAnyValue(item: Y.Item): { ok: true; value: unknown } | { ok: false } {
  if (!(item.content instanceof Y.ContentAny) || item.content.arr.length !== 1) {
    return { ok: false };
  }
  return { ok: true, value: item.content.arr[0] };
}

function isYMapContent(item: Y.Item): boolean {
  return item.content instanceof Y.ContentType && item.content.type instanceof Y.Map;
}

function validateDeltaItem(
  parentPath: string[],
  key: string | null,
  item: Y.Item,
): { ok: true } | { ok: false; reason: string } {
  const root = parentPath[0];
  if (!root || !ALLOWED_ROOT_KEYS.has(root)) {
    return { ok: false, reason: `Disallowed root key "${root ?? ''}".` };
  }

  if (parentPath.length === 1) {
    switch (root) {
      case YKEYS.meta: {
        if (typeof key !== 'string') return { ok: false, reason: 'Invalid meta key.' };
        const val = singleAnyValue(item);
        if (!val.ok) return { ok: false, reason: `Invalid meta value for "${key}".` };
        if (key === 'schema_version') {
          if (val.value !== SHEET_SCHEMA_VERSION) return { ok: false, reason: 'Invalid schema_version.' };
          return { ok: true };
        }
        if (key === 'title') {
          if (typeof val.value !== 'string' || val.value.length < 1 || val.value.length > 300) {
            return { ok: false, reason: 'Invalid workbook title.' };
          }
          return { ok: true };
        }
        if (key === 'settings') {
          if (!SheetSettings.safeParse(val.value).success) {
            return { ok: false, reason: 'Invalid workbook settings.' };
          }
          return { ok: true };
        }
        return { ok: false, reason: `Disallowed meta key "${key}".` };
      }

      case YKEYS.styles: {
        if (typeof key !== 'string' || key.length === 0) return { ok: false, reason: 'Invalid style key.' };
        const val = singleAnyValue(item);
        if (!val.ok || !CellStyle.safeParse(val.value).success) {
          return { ok: false, reason: `Invalid style payload for "${key}".` };
        }
        return { ok: true };
      }

      case YKEYS.sheetOrder: {
        if (key !== null) return { ok: false, reason: 'Invalid sheetOrder entry.' };
        if (!(item.content instanceof Y.ContentAny)) {
          return { ok: false, reason: 'Invalid sheetOrder content.' };
        }
        for (const el of item.content.arr) {
          if (!SheetId.safeParse(el).success) {
            return { ok: false, reason: 'Invalid sheet id in sheetOrder.' };
          }
        }
        return { ok: true };
      }

      case YKEYS.sheets: {
        if (typeof key !== 'string' || !SheetId.safeParse(key).success) {
          return { ok: false, reason: `Invalid sheet id "${String(key)}".` };
        }
        if (!isYMapContent(item)) {
          return { ok: false, reason: `Sheet "${key}" must be a Y.Map.` };
        }
        return { ok: true };
      }

      case YKEY_WORKBOOK: {
        if (key !== 'json') return { ok: false, reason: `Disallowed legacy workbook key "${String(key)}".` };
        const val = singleAnyValue(item);
        if (!val.ok || typeof val.value !== 'string' || !workbookFromSnapshot(val.value)) {
          return { ok: false, reason: 'Update produced an invalid legacy workbook snapshot.' };
        }
        return { ok: true };
      }
    }
  }

  if (root === YKEYS.sheets && parentPath.length === 2) {
    if (typeof key !== 'string') return { ok: false, reason: 'Invalid sheet property key.' };
    switch (key) {
      case 'colWidths':
      case 'rowHeights':
      case 'cells':
        if (!isYMapContent(item)) return { ok: false, reason: `Sheet "${key}" must be a Y.Map.` };
        return { ok: true };
      case 'id': {
        const val = singleAnyValue(item);
        if (!val.ok || !SheetId.safeParse(val.value).success) return { ok: false, reason: 'Invalid sheet id.' };
        return { ok: true };
      }
      case 'name': {
        const val = singleAnyValue(item);
        if (!val.ok || typeof val.value !== 'string' || val.value.length < 1 || val.value.length > 31) {
          return { ok: false, reason: 'Invalid sheet name.' };
        }
        return { ok: true };
      }
      case 'color': {
        const val = singleAnyValue(item);
        if (!val.ok || typeof val.value !== 'string' || !HEX_COLOR_RE.test(val.value)) {
          return { ok: false, reason: 'Invalid sheet color.' };
        }
        return { ok: true };
      }
      case 'hidden': {
        const val = singleAnyValue(item);
        if (!val.ok || typeof val.value !== 'boolean') return { ok: false, reason: 'Invalid hidden flag.' };
        return { ok: true };
      }
      case 'rowCount': {
        const val = singleAnyValue(item);
        if (!val.ok || typeof val.value !== 'number' || !Number.isInteger(val.value) || val.value < 1 || val.value > MAX_ROWS) {
          return { ok: false, reason: 'Invalid rowCount.' };
        }
        return { ok: true };
      }
      case 'colCount': {
        const val = singleAnyValue(item);
        if (!val.ok || typeof val.value !== 'number' || !Number.isInteger(val.value) || val.value < 1 || val.value > MAX_COLS) {
          return { ok: false, reason: 'Invalid colCount.' };
        }
        return { ok: true };
      }
      case 'frozenRows': {
        const val = singleAnyValue(item);
        if (!val.ok || typeof val.value !== 'number' || !Number.isInteger(val.value) || val.value < 0 || val.value > 50) {
          return { ok: false, reason: 'Invalid frozenRows.' };
        }
        return { ok: true };
      }
      case 'frozenCols': {
        const val = singleAnyValue(item);
        if (!val.ok || typeof val.value !== 'number' || !Number.isInteger(val.value) || val.value < 0 || val.value > 20) {
          return { ok: false, reason: 'Invalid frozenCols.' };
        }
        return { ok: true };
      }
      case 'merges': {
        const val = singleAnyValue(item);
        if (
          !val.ok ||
          !Array.isArray(val.value) ||
          val.value.length > 1000 ||
          !val.value.every((m) => MergeRange.safeParse(m).success)
        ) {
          return { ok: false, reason: 'Invalid merges payload.' };
        }
        return { ok: true };
      }
      default:
        return { ok: false, reason: `Disallowed sheet property "${key}".` };
    }
  }

  if (root === YKEYS.sheets && parentPath.length === 3) {
    const sub = parentPath[2];
    if (typeof key !== 'string' || key.length === 0) {
      return { ok: false, reason: `Invalid key in "${sub}".` };
    }
    const val = singleAnyValue(item);
    if (!val.ok) return { ok: false, reason: `Invalid value in "${sub}" for "${key}".` };

    if (sub === 'cells') {
      const pt = parseCellKey(key);
      if (!pt || `${pt.row}:${pt.col}` !== key || pt.row < 0 || pt.row >= MAX_ROWS || pt.col < 0 || pt.col >= MAX_COLS) {
        return { ok: false, reason: `Invalid cell coordinate "${key}".` };
      }
      if (!CellRecord.safeParse(val.value).success) {
        return { ok: false, reason: `Invalid cell payload at "${key}".` };
      }
      return { ok: true };
    }
    if (sub === 'colWidths') {
      if (!/^\d+$/.test(key) || Number(key) >= MAX_COLS) {
        return { ok: false, reason: `Invalid colWidth index "${key}".` };
      }
      if (typeof val.value !== 'number' || !Number.isInteger(val.value) || val.value < 32 || val.value > 800) {
        return { ok: false, reason: `Invalid colWidth at "${key}".` };
      }
      return { ok: true };
    }
    if (sub === 'rowHeights') {
      if (!/^\d+$/.test(key) || Number(key) >= MAX_ROWS) {
        return { ok: false, reason: `Invalid rowHeight index "${key}".` };
      }
      if (typeof val.value !== 'number' || !Number.isInteger(val.value) || val.value < 18 || val.value > 400) {
        return { ok: false, reason: `Invalid rowHeight at "${key}".` };
      }
      return { ok: true };
    }
  }

  return { ok: false, reason: `Disallowed update path "${parentPath.join('.')}".` };
}

function checkLiveUpdateFallback(before: Y.Doc, update: Uint8Array): { ok: boolean; reason?: string } {
  const probe = new Y.Doc();
  try {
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
  } finally {
    probe.destroy();
  }
}

/** Server-side O(delta) Yjs live-update permission & schema validation. */
export function checkLiveUpdate(
  before: Y.Doc,
  update: Uint8Array,
  role: 'editor' | 'commenter',
): { ok: boolean; reason?: string } {
  if (role !== 'editor') {
    return { ok: false, reason: 'Only editors can modify spreadsheet cells or structure.' };
  }

  let decoded: ReturnType<typeof Y.decodeUpdate>;
  try {
    decoded = Y.decodeUpdate(update);
  } catch {
    return { ok: false, reason: 'Invalid collaborative update.' };
  }

  if (decoded.structs.length === 0 && decoded.ds.clients.size === 0) {
    return { ok: true };
  }

  // Map root AbstractTypes in `before` to their root share names (<= 5 entries).
  const rootNameByType = new Map<unknown, string>();
  before.share.forEach((type, name) => {
    rootNameByType.set(type, name);
  });

  const typePathCache = new Map<unknown, string[] | null>();
  const pathOfBeforeType = (type: unknown): string[] | null => {
    if (typePathCache.has(type)) return typePathCache.get(type)!;
    const rev: string[] = [];
    let cur: unknown = type;
    let depth = 0;
    while (cur && depth < 8) {
      const rootName = rootNameByType.get(cur);
      if (rootName !== undefined) {
        rev.push(rootName);
        const path = rev.reverse();
        typePathCache.set(type, path);
        return path;
      }
      const parentItem = (cur as { _item?: Y.Item | null })._item;
      if (!parentItem) break;
      if (typeof parentItem.parentSub === 'string') {
        rev.push(parentItem.parentSub);
      }
      cur = parentItem.parent;
      depth += 1;
    }
    typePathCache.set(type, null);
    return null;
  };

  // Index delta items by client for intra-update parent/origin resolution.
  const deltaByClient = new Map<number, Y.Item[]>();
  for (const struct of decoded.structs) {
    if (struct instanceof Y.Item) {
      let arr = deltaByClient.get(struct.id.client);
      if (!arr) {
        arr = [];
        deltaByClient.set(struct.id.client, arr);
      }
      arr.push(struct);
    }
  }

  interface ResolvedTarget {
    parentPath: string[];
    parentSub: string | null;
  }

  const deltaTargetCache = new Map<Y.Item, ResolvedTarget | null>();
  const resolveDeltaTarget = (item: Y.Item, seen = new Set<Y.Item>()): ResolvedTarget | null => {
    if (deltaTargetCache.has(item)) return deltaTargetCache.get(item)!;
    if (seen.has(item)) return null;
    seen.add(item);

    let result: ResolvedTarget | null = null;
    if (typeof item.parent === 'string') {
      result = { parentPath: [item.parent], parentSub: item.parentSub };
    } else if (isYId(item.parent)) {
      const deltaParent = findStructInDelta(deltaByClient, item.parent.client, item.parent.clock);
      if (deltaParent) {
        const base = resolveDeltaTarget(deltaParent, seen);
        if (base && typeof base.parentSub === 'string') {
          result = { parentPath: [...base.parentPath, base.parentSub], parentSub: item.parentSub };
        }
      } else {
        const beforeParent = findStructInStore(before, item.parent.client, item.parent.clock);
        if (beforeParent instanceof Y.Item && beforeParent.content instanceof Y.ContentType) {
          const parentPath = pathOfBeforeType(beforeParent.content.type);
          if (parentPath) result = { parentPath, parentSub: item.parentSub };
        }
      }
    } else {
      // parent (and parentSub for Y.Map overwrites) are omitted on the wire when origin/rightOrigin is set.
      const refs: (Y.ID | null)[] = [item.origin, item.rightOrigin];
      for (const ref of refs) {
        if (!ref) continue;
        const deltaRef = findStructInDelta(deltaByClient, ref.client, ref.clock);
        if (deltaRef) {
          const base = resolveDeltaTarget(deltaRef, seen);
          if (base) {
            result = { parentPath: base.parentPath, parentSub: item.parentSub ?? base.parentSub };
            break;
          }
        } else {
          const beforeRef = findStructInStore(before, ref.client, ref.clock);
          if (beforeRef instanceof Y.Item && beforeRef.parent) {
            const parentPath = pathOfBeforeType(beforeRef.parent);
            if (parentPath) {
              result = { parentPath, parentSub: item.parentSub ?? beforeRef.parentSub };
              break;
            }
          }
        }
      }
    }

    deltaTargetCache.set(item, result);
    return result;
  };

  const replacedKeys = new Set<string>();
  const addedSheetIds = new Set<string>();
  const existingSheetsMap = before.getMap<unknown>(YKEYS.sheets);
  const existingOrderLen = before.getArray<string>(YKEYS.sheetOrder).length;
  let addedOrderCount = 0;

  for (const struct of decoded.structs) {
    if (!(struct instanceof Y.Item)) {
      // GC or Skip structs don't add new user data
      continue;
    }
    const target = resolveDeltaTarget(struct);
    if (!target) {
      // Rare case (e.g., origin was GC'd in `before`): safe bounded fallback with guaranteed destroy().
      return checkLiveUpdateFallback(before, update);
    }
    const { parentPath, parentSub } = target;
    const verdict = validateDeltaItem(parentPath, parentSub, struct);
    if (!verdict.ok) {
      return verdict;
    }
    if (parentPath.length === 1 && parentPath[0] === YKEYS.sheetOrder) {
      addedOrderCount += struct.length;
    }
    if (typeof parentSub === 'string') {
      replacedKeys.add(`${parentPath.join('/')}\0${parentSub}`);
      if (parentPath.length === 1 && parentPath[0] === YKEYS.sheets && !existingSheetsMap.has(parentSub)) {
        addedSheetIds.add(parentSub);
      }
    }
  }

  // Validate unreplaced deletions in the DeleteSet (O(deleted items)).
  const deletedSheetIds = new Set<string>();
  let deletedOrderCount = 0;
  for (const [client, ranges] of decoded.ds.clients) {
    for (const range of ranges) {
      let clock = range.clock;
      const end = range.clock + range.len;
      while (clock < end) {
        const s = findStructInStore(before, client, clock);
        if (!s) {
          // Deleting something created inside this same delta or unknown clock.
          break;
        }
        clock = s.id.clock + s.length;
        if (!(s instanceof Y.Item) || s.deleted || !s.parent) continue;
        const parentPath = pathOfBeforeType(s.parent);
        if (!parentPath) continue;
        const root = parentPath[0];
        const key = s.parentSub;
        if (typeof key === 'string' && replacedKeys.has(`${parentPath.join('/')}\0${key}`)) {
          continue;
        }
        if (parentPath.length === 1 && root === YKEYS.sheetOrder) {
          const delStart = Math.max(clock - s.length, range.clock);
          const delEnd = Math.min(clock, end);
          deletedOrderCount += Math.max(0, delEnd - delStart);
        } else if (parentPath.length === 1 && root === YKEYS.sheets && typeof key === 'string') {
          deletedSheetIds.add(key);
        } else if (parentPath.length === 2 && root === YKEYS.sheets && typeof key === 'string') {
          if (key === 'cells' || key === 'id' || key === 'name') {
            return { ok: false, reason: `Cannot delete required sheet field "${key}".` };
          }
        } else if (parentPath.length === 1 && root === YKEYS.meta && typeof key === 'string') {
          if (key === 'schema_version') {
            return { ok: false, reason: 'Cannot delete required workbook metadata.' };
          }
        }
      }
    }
  }

  if (existingOrderLen > 0 || addedOrderCount > 0) {
    const nextOrderLen = existingOrderLen - deletedOrderCount + addedOrderCount;
    if (nextOrderLen < 1) {
      return { ok: false, reason: 'sheetOrder must contain at least one sheet.' };
    }
  }

  if (existingSheetsMap.size > 0 || addedSheetIds.size > 0) {
    const nextSheetCount = existingSheetsMap.size - deletedSheetIds.size + addedSheetIds.size;
    if (nextSheetCount < 1) {
      return { ok: false, reason: 'Workbook must contain at least one sheet.' };
    }
    if (nextSheetCount > MAX_SHEETS) {
      return { ok: false, reason: `Workbook cannot exceed ${MAX_SHEETS} sheets.` };
    }
  }

  return { ok: true };
}
