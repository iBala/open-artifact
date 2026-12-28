/**
 * Custom 60fps Retina HTML5 Canvas Grid for Open Artifact Spreadsheets.
 *
 * Renders virtualized rows/cols, frozen panes, merged cells, styles, borders,
 * selection + fill handle, remote Yjs cursors, and floats a native DOM <input>
 * over the active cell when editing (preserving IME, spellcheck, copy/paste).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cellKey,
  colToLetters,
  coordToA1,
  formatCellValue,
  shiftFormula,
  type CellRange,
  type EvaluatedCell,
  type SheetOp,
  type SheetTab,
  type SheetWorkbook,
} from '@open-artifact/sheet';
import type { RemoteCursor } from './useLiveSheet.js';
import type { PasteMode } from './clipboard.js';

const ROW_HEADER_W = 46;
const COL_HEADER_H = 26;
const DEFAULT_COL_W = 110;
const DEFAULT_ROW_H = 26;

interface CanvasThemeColors {
  bgCanvas: string;
  bgSurface: string;
  ink: string;
  ink3: string;
  line: string;
  accent: string;
}

const DEFAULT_THEME_COLORS: CanvasThemeColors = {
  bgCanvas: '#ffffff',
  bgSurface: '#f8f9fa',
  ink: '#111827',
  ink3: '#6b7280',
  line: '#e5e7eb',
  accent: '#3141f5',
};

/** Prefix sums of column widths or row heights: offsets[i] is the pixel start of index i, offsets[count] is total size. */
export function buildOffsets(count: number, overrides: Record<string, number>, defaultSize: number): Float64Array {
  const offsets = new Float64Array(count + 1);
  let acc = 0;
  for (let i = 0; i < count; i += 1) {
    offsets[i] = acc;
    acc += overrides[String(i)] ?? defaultSize;
  }
  offsets[count] = acc;
  return offsets;
}

/** O(log N) binary search for visible [start, end] index range given prefix-sum offsets. */
export function findVisibleRange(
  offsets: Float64Array,
  count: number,
  frozenCount: number,
  scrollPos: number,
  viewSize: number,
): [number, number] {
  let lo = frozenCount;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid + 1]! < scrollPos) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const start = lo;
  if (start >= count - 1) return [start, start];

  lo = start;
  hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid]! - scrollPos < viewSize) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return [start, lo];
}

/** O(log N) binary search for the row/col index containing world pixel coordinate `pos`. */
export function findIndexAtOffset(offsets: Float64Array, count: number, pos: number): number {
  if (count <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid + 1]! <= pos) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** O(log N) binary search for a column resize handle within ±5px of `px` in the column header. */
export function findResizeCol(
  colOffsets: Float64Array,
  colCount: number,
  frozenCols: number,
  scrollX: number,
  px: number,
  rowHeaderW = ROW_HEADER_W,
): number | null {
  const frozenEnd = Math.min(frozenCols, colCount);
  if (frozenEnd > 0) {
    const target = px - rowHeaderW;
    let lo = 0;
    let hi = frozenEnd - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (colOffsets[mid + 1]! < target - 5) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    if (Math.abs(px - (rowHeaderW + colOffsets[lo + 1]!)) <= 5) {
      return lo;
    }
  }

  if (frozenEnd < colCount) {
    const target = px - rowHeaderW + scrollX;
    let lo = frozenEnd;
    let hi = colCount - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (colOffsets[mid + 1]! < target - 5) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    if (Math.abs(px - (rowHeaderW - scrollX + colOffsets[lo + 1]!)) <= 5) {
      return lo;
    }
  }

  return null;
}

export interface SheetCanvasProps {
  workbook: SheetWorkbook;
  sheet: SheetTab;
  evaluated: Record<string, EvaluatedCell>;
  cursors: RemoteCursor[];
  canEdit: boolean;
  selection: CellRange;
  active: { row: number; col: number };
  editing: { sheetId: string; row: number; col: number; draft: string } | null;
  copiedRange?: CellRange | null;
  onSelect: (active: { row: number; col: number }, selection: CellRange) => void;
  onStartEdit: (row: number, col: number, initialDraft?: string) => void;
  onChangeDraft: (draft: string) => void;
  /** Optional hook to intercept editor keys (e.g. formula autocomplete). Return true if handled. */
  onEditorKeyDown?: (e: React.KeyboardEvent) => boolean;
  onCommitEdit: (move?: { dRow: number; dCol: number }) => void;
  onCancelEdit: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onCopy?: (cut: boolean) => void;
  onPaste?: (mode: PasteMode) => void;
  onClearClipboard?: () => void;
  onContextMenu?: (pos: { x: number; y: number }) => void;
  onOps: (ops: SheetOp[]) => void;
}

function isFormulaExpectingRef(draft: string): boolean {
  if (!draft.startsWith('=')) return false;
  return /[=(,;+\-*/^&<>:]\s*$/.test(draft);
}

function formatFormulaRangeRef(range: CellRange, currentSheet: SheetTab, editingSheetId: string): string {
  const start = coordToA1(range.startRow, range.startCol);
  const end = coordToA1(range.endRow, range.endCol);
  const a1 = range.startRow === range.endRow && range.startCol === range.endCol ? start : `${start}:${end}`;
  if (currentSheet.id === editingSheetId) return a1;
  const escaped = currentSheet.name.replace(/'/g, "''");
  const prefix = /^[A-Za-z0-9_]+$/.test(currentSheet.name) ? currentSheet.name : `'${escaped}'`;
  return `${prefix}!${a1}`;
}

export function SheetCanvas(props: SheetCanvasProps) {
  const {
    workbook,
    sheet,
    evaluated,
    cursors,
    canEdit,
    selection,
    active,
    editing,
    copiedRange,
    onSelect,
    onStartEdit,
    onChangeDraft,
    onEditorKeyDown,
    onCommitEdit,
    onCancelEdit,
    onUndo,
    onRedo,
    onCopy,
    onPaste,
    onClearClipboard,
    onContextMenu,
    onOps,
  } = props;

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [size, setSize] = useState({ w: 900, h: 520 });
  const [scroll, setScroll] = useState({ x: 0, y: 0 });
  const dragMode = useRef<
    | null
    | { kind: 'select'; anchorRow: number; anchorCol: number }
    | { kind: 'fill'; base: CellRange }
    | { kind: 'resize-col'; col: number; startX: number; startW: number }
    | { kind: 'formula-pick'; anchorRow: number; anchorCol: number }
  >(null);
  const [fillPreview, setFillPreview] = useState<CellRange | null>(null);
  const [formulaRefRange, setFormulaRefRange] = useState<CellRange | null>(null);
  const formulaRefTokenRef = useRef<{ start: number; end: number } | null>(null);
  const internalPickDraftRef = useRef<string | null>(null);
  const editingRef = useRef(editing);
  editingRef.current = editing;

  // Clear active point-and-click formula token when editing ends or user types manually
  useEffect(() => {
    if (!editing) {
      formulaRefTokenRef.current = null;
      internalPickDraftRef.current = null;
      setFormulaRefRange(null);
      return;
    }
    if (internalPickDraftRef.current === editing.draft) {
      internalPickDraftRef.current = null;
      return;
    }
    formulaRefTokenRef.current = null;
    setFormulaRefRange(null);
  }, [editing?.draft, editing?.row, editing?.col, editing?.sheetId]);

  const colOffsets = useMemo(
    () => buildOffsets(sheet.colCount, sheet.colWidths, DEFAULT_COL_W),
    [sheet.colWidths, sheet.colCount],
  );
  const rowOffsets = useMemo(
    () => buildOffsets(sheet.rowCount, sheet.rowHeights, DEFAULT_ROW_H),
    [sheet.rowHeights, sheet.rowCount],
  );

  const colWidth = useCallback(
    (c: number) => (c >= 0 && c + 1 < colOffsets.length ? colOffsets[c + 1]! - colOffsets[c]! : DEFAULT_COL_W),
    [colOffsets],
  );
  const rowHeight = useCallback(
    (r: number) => (r >= 0 && r + 1 < rowOffsets.length ? rowOffsets[r + 1]! - rowOffsets[r]! : DEFAULT_ROW_H),
    [rowOffsets],
  );

  const colOffset = useCallback(
    (col: number) => (col <= 0 ? 0 : col < colOffsets.length ? colOffsets[col]! : colOffsets[colOffsets.length - 1]!),
    [colOffsets],
  );

  const rowOffset = useCallback(
    (row: number) => (row <= 0 ? 0 : row < rowOffsets.length ? rowOffsets[row]! : rowOffsets[rowOffsets.length - 1]!),
    [rowOffsets],
  );

  const frozenW = colOffset(sheet.frozenCols);
  const frozenH = rowOffset(sheet.frozenRows);

  const [themeColors, setThemeColors] = useState<CanvasThemeColors>(DEFAULT_THEME_COLORS);

  // Cache CSS theme variables outside the scroll draw loop, refreshing on mount and theme/class changes.
  useEffect(() => {
    const readTheme = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const cs = getComputedStyle(canvas);
      const next: CanvasThemeColors = {
        bgCanvas: cs.getPropertyValue('--color-canvas').trim() || DEFAULT_THEME_COLORS.bgCanvas,
        bgSurface: cs.getPropertyValue('--color-surface').trim() || DEFAULT_THEME_COLORS.bgSurface,
        ink: cs.getPropertyValue('--color-ink').trim() || DEFAULT_THEME_COLORS.ink,
        ink3: cs.getPropertyValue('--color-ink-3').trim() || DEFAULT_THEME_COLORS.ink3,
        line: cs.getPropertyValue('--color-line-2').trim() || DEFAULT_THEME_COLORS.line,
        accent: cs.getPropertyValue('--color-accent').trim() || DEFAULT_THEME_COLORS.accent,
      };
      setThemeColors((prev) =>
        prev.bgCanvas === next.bgCanvas &&
        prev.bgSurface === next.bgSurface &&
        prev.ink === next.ink &&
        prev.ink3 === next.ink3 &&
        prev.line === next.line &&
        prev.accent === next.accent
          ? prev
          : next,
      );
    };

    readTheme();
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(readTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'data-style', 'style'],
    });
    return () => observer.disconnect();
  }, []);

  // Observe container size
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setSize({ w: Math.floor(rect.width), h: Math.floor(rect.height) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Focus grid on initial mount so arrow keys & typing work right away
  useEffect(() => {
    wrapRef.current?.focus({ preventScroll: true });
  }, []);

  // Focus floating editor input when editing starts, and return focus to the
  // grid wrapper when editing ends (Enter / Tab / Escape) so keyboard nav keeps working.
  const wasEditingRef = useRef(false);
  const skipBlurCommitRef = useRef(false);
  const isEditing = editing !== null;
  useEffect(() => {
    if (isEditing) {
      wasEditingRef.current = true;
      skipBlurCommitRef.current = false;
      const ae = document.activeElement;
      const editingInFormulaBar = ae instanceof HTMLElement && ae.classList.contains('oa-sheet-finput');
      const input = inputRef.current;
      if (input && !editingInFormulaBar) {
        input.focus();
        const len = input.value.length;
        input.setSelectionRange(len, len);
      }
    } else if (wasEditingRef.current) {
      wasEditingRef.current = false;
      const ae = document.activeElement;
      if (!ae || ae === document.body || wrapRef.current?.contains(ae)) {
        wrapRef.current?.focus({ preventScroll: true });
      }
    }
  }, [editing?.row, editing?.col, isEditing]);

  // Ensure active cell stays visible when navigating
  useEffect(() => {
    const cx = colOffset(active.col);
    const cw = colWidth(active.col);
    const cy = rowOffset(active.row);
    const ch = rowHeight(active.row);
    setScroll((prev) => {
      let nx = prev.x;
      let ny = prev.y;
      const viewW = size.w - ROW_HEADER_W;
      const viewH = size.h - COL_HEADER_H;
      if (active.col >= sheet.frozenCols) {
        if (cx - nx < frozenW) nx = Math.max(0, cx - frozenW);
        else if (cx + cw - nx > viewW) nx = Math.max(0, cx + cw - viewW);
      }
      if (active.row >= sheet.frozenRows) {
        if (cy - ny < frozenH) ny = Math.max(0, cy - frozenH);
        else if (cy + ch - ny > viewH) ny = Math.max(0, cy + ch - viewH);
      }
      return nx === prev.x && ny === prev.y ? prev : { x: nx, y: ny };
    });
  }, [active.row, active.col, colOffset, rowOffset, colWidth, rowHeight, size.w, size.h, sheet.frozenCols, sheet.frozenRows, frozenW, frozenH]);

  const cellRectOnScreen = useCallback(
    (row: number, col: number) => {
      const x = ROW_HEADER_W + colOffset(col) - (col < sheet.frozenCols ? 0 : scroll.x);
      const y = COL_HEADER_H + rowOffset(row) - (row < sheet.frozenRows ? 0 : scroll.y);
      return { x, y, w: colWidth(col), h: rowHeight(row) };
    },
    [colOffset, rowOffset, colWidth, rowHeight, scroll.x, scroll.y, sheet.frozenCols, sheet.frozenRows],
  );

  const hitTestCell = useCallback(
    (clientX: number, clientY: number): { row: number; col: number; inColHeader: boolean; resizeCol: number | null } | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;

      // Check column resize handle in header (O(log N) binary search)
      if (py >= 0 && py <= COL_HEADER_H && px >= ROW_HEADER_W) {
        const resizeCol = findResizeCol(colOffsets, sheet.colCount, sheet.frozenCols, scroll.x, px, ROW_HEADER_W);
        if (resizeCol !== null) {
          return { row: 0, col: resizeCol, inColHeader: true, resizeCol };
        }
      }

      if (px < ROW_HEADER_W || py < COL_HEADER_H) return null;

      const worldX = px - ROW_HEADER_W < frozenW ? px - ROW_HEADER_W : px - ROW_HEADER_W + scroll.x;
      const worldY = py - COL_HEADER_H < frozenH ? py - COL_HEADER_H : py - COL_HEADER_H + scroll.y;

      const col = findIndexAtOffset(colOffsets, sheet.colCount, worldX);
      const row = findIndexAtOffset(rowOffsets, sheet.rowCount, worldY);

      return { row, col, inColHeader: false, resizeCol: null };
    },
    [colOffsets, rowOffsets, scroll.x, scroll.y, sheet.colCount, sheet.rowCount, sheet.frozenCols, frozenW, frozenH],
  );

  // Main Retina Canvas render loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.floor(size.w * dpr);
    const targetH = Math.floor(size.h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const { bgCanvas, bgSurface, ink, ink3, line, accent } = themeColors;

    ctx.fillStyle = bgCanvas;
    ctx.fillRect(0, 0, size.w, size.h);

    // Compute visible row/col ranges via O(log N) binary search
    const [startCol, endCol] = findVisibleRange(
      colOffsets,
      sheet.colCount,
      sheet.frozenCols,
      scroll.x,
      size.w - ROW_HEADER_W,
    );
    const [startRow, endRow] = findVisibleRange(
      rowOffsets,
      sheet.rowCount,
      sheet.frozenRows,
      scroll.y,
      size.h - COL_HEADER_H,
    );

    const drawCell = (r: number, c: number, x: number, y: number, w: number, h: number) => {
      const k = cellKey(r, c);
      const rec = sheet.cells[k];
      const style = rec?.styleId ? workbook.styles[rec.styleId] : undefined;
      const ev = evaluated[k];

      if (style?.bg) {
        ctx.fillStyle = style.bg;
        ctx.fillRect(x, y, w, h);
      }

      // Gridline
      ctx.strokeStyle = line;
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);

      // Custom borders
      if (style?.border) {
        const drawSide = (side: { style: string; color?: string } | undefined, x1: number, y1: number, x2: number, y2: number) => {
          if (!side) return;
          ctx.strokeStyle = side.color ?? ink;
          ctx.lineWidth = side.style === 'medium' ? 2 : 1;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        };
        drawSide(style.border.top, x, y + 0.5, x + w, y + 0.5);
        drawSide(style.border.bottom, x, y + h - 0.5, x + w, y + h - 0.5);
        drawSide(style.border.left, x + 0.5, y, x + 0.5, y + h);
        drawSide(style.border.right, x + w - 0.5, y, x + w - 0.5, y + h);
      }

      // Text
      let text = '';
      if (ev) text = ev.display;
      else if (rec?.raw !== undefined) text = formatCellValue(rec.raw, style?.numFmt, workbook.settings.locale);

      if (text) {
        const isNum = typeof (ev?.value ?? rec?.raw) === 'number';
        const align = style?.align ?? (isNum ? 'right' : 'left');
        const fontSize = style?.fontSize ?? 12.5;
        const family = style?.fontFamily === 'mono' ? 'ui-monospace, Menlo, monospace' : '-apple-system, BlinkMacSystemFont, Inter, sans-serif';
        ctx.font = `${style?.italic ? 'italic ' : ''}${style?.bold ? '600 ' : '400 '}${fontSize}px ${family}`;
        ctx.fillStyle = ev?.error ? '#dc2626' : (style?.color ?? ink);
        ctx.textBaseline = 'middle';
        ctx.save();
        ctx.beginPath();
        ctx.rect(x + 2, y + 1, Math.max(0, w - 4), Math.max(0, h - 2));
        ctx.clip();
        if (align === 'right') {
          ctx.textAlign = 'right';
          ctx.fillText(text, x + w - 6, y + h / 2);
        } else if (align === 'center') {
          ctx.textAlign = 'center';
          ctx.fillText(text, x + w / 2, y + h / 2);
        } else {
          ctx.textAlign = 'left';
          ctx.fillText(text, x + 6, y + h / 2);
        }
        ctx.restore();
      }

      // Error corner indicator
      if (ev?.error) {
        ctx.fillStyle = '#dc2626';
        ctx.beginPath();
        ctx.moveTo(x + w - 6, y + 1);
        ctx.lineTo(x + w - 1, y + 1);
        ctx.lineTo(x + w - 1, y + 6);
        ctx.closePath();
        ctx.fill();
      }
    };

    // Draw scrollable body
    ctx.save();
    ctx.beginPath();
    ctx.rect(ROW_HEADER_W, COL_HEADER_H, size.w - ROW_HEADER_W, size.h - COL_HEADER_H);
    ctx.clip();

    const maxRow = Math.min(endRow, sheet.rowCount - 1);
    const maxCol = Math.min(endCol, sheet.colCount - 1);
    for (let r = startRow; r <= maxRow; r += 1) {
      const y = COL_HEADER_H + rowOffsets[r]! - scroll.y;
      const h = rowOffsets[r + 1]! - rowOffsets[r]!;
      for (let c = startCol; c <= maxCol; c += 1) {
        const x = ROW_HEADER_W + colOffsets[c]! - scroll.x;
        drawCell(r, c, x, y, colOffsets[c + 1]! - colOffsets[c]!, h);
      }
    }

    // Selection overlay
    const s1 = cellRectOnScreen(selection.startRow, selection.startCol);
    const s2 = cellRectOnScreen(selection.endRow, selection.endCol);
    const selX = Math.min(s1.x, s2.x);
    const selY = Math.min(s1.y, s2.y);
    const selW = Math.max(s1.x + s1.w, s2.x + s2.w) - selX;
    const selH = Math.max(s1.y + s1.h, s2.y + s2.h) - selY;
    ctx.fillStyle = 'rgba(49, 65, 245, 0.08)';
    ctx.fillRect(selX, selY, selW, selH);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.strokeRect(selX + 0.5, selY + 0.5, selW - 1, selH - 1);

    // Fill handle square at bottom-right of selection
    if (canEdit) {
      ctx.fillStyle = accent;
      ctx.fillRect(selX + selW - 4, selY + selH - 4, 7, 7);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.strokeRect(selX + selW - 4, selY + selH - 4, 7, 7);
    }

    // Fill drag preview outline
    if (fillPreview) {
      const f1 = cellRectOnScreen(fillPreview.startRow, fillPreview.startCol);
      const f2 = cellRectOnScreen(fillPreview.endRow, fillPreview.endCol);
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(f1.x, f1.y, f2.x + f2.w - f1.x, f2.y + f2.h - f1.y);
      ctx.restore();
    }

    // Copied range highlight (dashed accent border, like Excel/Sheets)
    if (copiedRange) {
      const c1 = cellRectOnScreen(copiedRange.startRow, copiedRange.startCol);
      const c2 = cellRectOnScreen(copiedRange.endRow, copiedRange.endCol);
      const cx = Math.min(c1.x, c2.x);
      const cy = Math.min(c1.y, c2.y);
      const cw = Math.max(c1.x + c1.w, c2.x + c2.w) - cx;
      const ch = Math.max(c1.y + c1.h, c2.y + c2.h) - cy;
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(cx + 0.5, cy + 0.5, cw - 1, ch - 1);
      ctx.restore();
    }

    // Formula point-and-click range highlight (dashed amber border)
    if (formulaRefRange) {
      const f1 = cellRectOnScreen(formulaRefRange.startRow, formulaRefRange.startCol);
      const f2 = cellRectOnScreen(formulaRefRange.endRow, formulaRefRange.endCol);
      const fx = Math.min(f1.x, f2.x);
      const fy = Math.min(f1.y, f2.y);
      const fw = Math.max(f1.x + f1.w, f2.x + f2.w) - fx;
      const fh = Math.max(f1.y + f1.h, f2.y + f2.h) - fy;
      ctx.save();
      ctx.fillStyle = 'rgba(245, 158, 11, 0.12)';
      ctx.fillRect(fx, fy, fw, fh);
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(fx + 0.5, fy + 0.5, fw - 1, fh - 1);
      ctx.restore();
    }

    // Remote collaborator cursors
    for (const cur of cursors) {
      if (cur.sheetId !== sheet.id) continue;
      const cr = cellRectOnScreen(cur.row, cur.col);
      ctx.strokeStyle = cur.color;
      ctx.lineWidth = 2;
      ctx.strokeRect(cr.x + 0.5, cr.y + 0.5, cr.w - 1, cr.h - 1);
      ctx.fillStyle = cur.color;
      ctx.font = '600 10px -apple-system, sans-serif';
      const tw = ctx.measureText(cur.name).width + 8;
      ctx.fillRect(cr.x, Math.max(COL_HEADER_H, cr.y - 15), tw, 15);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(cur.name, cr.x + 4, Math.max(COL_HEADER_H + 7, cr.y - 7.5));
    }

    ctx.restore();

    // Column headers
    ctx.fillStyle = bgSurface;
    ctx.fillRect(ROW_HEADER_W, 0, size.w - ROW_HEADER_W, COL_HEADER_H);
    ctx.font = '600 11.5px -apple-system, BlinkMacSystemFont, Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let c = startCol; c <= maxCol; c += 1) {
      const x = ROW_HEADER_W + colOffsets[c]! - scroll.x;
      const w = colOffsets[c + 1]! - colOffsets[c]!;
      const inSel = c >= selection.startCol && c <= selection.endCol;
      if (inSel) {
        ctx.fillStyle = 'rgba(49, 65, 245, 0.1)';
        ctx.fillRect(x, 0, w, COL_HEADER_H);
      }
      ctx.strokeStyle = line;
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, 0.5, w, COL_HEADER_H);
      ctx.fillStyle = inSel ? accent : ink3;
      ctx.fillText(colToLetters(c), x + w / 2, COL_HEADER_H / 2);
    }

    // Row headers
    ctx.fillStyle = bgSurface;
    ctx.fillRect(0, COL_HEADER_H, ROW_HEADER_W, size.h - COL_HEADER_H);
    for (let r = startRow; r <= maxRow; r += 1) {
      const y = COL_HEADER_H + rowOffsets[r]! - scroll.y;
      const h = rowOffsets[r + 1]! - rowOffsets[r]!;
      const inSel = r >= selection.startRow && r <= selection.endRow;
      if (inSel) {
        ctx.fillStyle = 'rgba(49, 65, 245, 0.1)';
        ctx.fillRect(0, y, ROW_HEADER_W, h);
      }
      ctx.strokeStyle = line;
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, y + 0.5, ROW_HEADER_W, h);
      ctx.fillStyle = inSel ? accent : ink3;
      ctx.fillText(String(r + 1), ROW_HEADER_W / 2, y + h / 2);
    }

    // Top-left corner square
    ctx.fillStyle = bgSurface;
    ctx.fillRect(0, 0, ROW_HEADER_W, COL_HEADER_H);
    ctx.strokeStyle = line;
    ctx.strokeRect(0.5, 0.5, ROW_HEADER_W, COL_HEADER_H);
  }, [
    size,
    scroll,
    sheet,
    workbook,
    evaluated,
    selection,
    cursors,
    canEdit,
    fillPreview,
    formulaRefRange,
    copiedRange,
    colOffsets,
    rowOffsets,
    themeColors,
    cellRectOnScreen,
  ]);

  const applyFormulaPick = useCallback(
    (range: CellRange) => {
      const cur = editingRef.current;
      if (!cur) return;
      const refText = formatFormulaRangeRef(range, sheet, cur.sheetId);
      const existing = formulaRefTokenRef.current;
      let nextDraft: string;
      let nextEnd: number;
      if (existing) {
        nextDraft = cur.draft.slice(0, existing.start) + refText + cur.draft.slice(existing.end);
        nextEnd = existing.start + refText.length;
        formulaRefTokenRef.current = { start: existing.start, end: nextEnd };
      } else {
        const start = cur.draft.length;
        nextDraft = cur.draft + refText;
        nextEnd = start + refText.length;
        formulaRefTokenRef.current = { start, end: nextEnd };
      }
      internalPickDraftRef.current = nextDraft;
      editingRef.current = { ...cur, draft: nextDraft };
      setFormulaRefRange(range);
      onChangeDraft(nextDraft);
      // Keep caret right after the inserted reference
      requestAnimationFrame(() => {
        const ae = document.activeElement;
        if (ae instanceof HTMLInputElement && (ae === inputRef.current || ae.classList.contains('oa-sheet-finput'))) {
          ae.setSelectionRange(nextEnd, nextEnd);
        }
      });
    },
    [sheet, onChangeDraft],
  );

  // Mouse handlers (select, fill handle, column resize, formula point-and-click)
  const onMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = hitTestCell(e.clientX, e.clientY);

    // Formula reference picking: clicking/dragging cells while typing a formula inserts A1/range refs
    if (
      editing &&
      editing.draft.startsWith('=') &&
      (isFormulaExpectingRef(editing.draft) || formulaRefTokenRef.current !== null) &&
      hit &&
      hit.resizeCol === null
    ) {
      e.preventDefault();
      applyFormulaPick({ startRow: hit.row, startCol: hit.col, endRow: hit.row, endCol: hit.col });
      dragMode.current = { kind: 'formula-pick', anchorRow: hit.row, anchorCol: hit.col };
      return;
    }

    if (editing) {
      skipBlurCommitRef.current = true;
      onCommitEdit();
    }
    wrapRef.current?.focus({ preventScroll: true });
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;

    // Check fill handle hit
    if (canEdit) {
      const s1 = cellRectOnScreen(selection.startRow, selection.startCol);
      const s2 = cellRectOnScreen(selection.endRow, selection.endCol);
      const hx = Math.max(s1.x + s1.w, s2.x + s2.w);
      const hy = Math.max(s1.y + s1.h, s2.y + s2.h);
      if (Math.abs(px - hx) <= 7 && Math.abs(py - hy) <= 7) {
        dragMode.current = { kind: 'fill', base: { ...selection } };
        return;
      }
    }

    if (!hit) return;
    if (hit.resizeCol !== null && canEdit) {
      dragMode.current = { kind: 'resize-col', col: hit.resizeCol, startX: e.clientX, startW: colWidth(hit.resizeCol) };
      return;
    }

    if (e.shiftKey) {
      onSelect(active, {
        startRow: Math.min(active.row, hit.row),
        startCol: Math.min(active.col, hit.col),
        endRow: Math.max(active.row, hit.row),
        endCol: Math.max(active.col, hit.col),
      });
    } else {
      onSelect({ row: hit.row, col: hit.col }, { startRow: hit.row, startCol: hit.col, endRow: hit.row, endCol: hit.col });
      dragMode.current = { kind: 'select', anchorRow: hit.row, anchorCol: hit.col };
    }
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const mode = dragMode.current;
      if (!mode) return;
      if (mode.kind === 'resize-col') {
        const nextW = Math.max(40, Math.min(600, Math.round(mode.startW + (e.clientX - mode.startX))));
        onOps([{ op: 'set_col_width', sheet: sheet.id, col: mode.col, width: nextW }]);
        return;
      }
      const hit = hitTestCell(e.clientX, e.clientY);
      if (!hit) return;
      if (mode.kind === 'select') {
        onSelect(
          { row: mode.anchorRow, col: mode.anchorCol },
          {
            startRow: Math.min(mode.anchorRow, hit.row),
            startCol: Math.min(mode.anchorCol, hit.col),
            endRow: Math.max(mode.anchorRow, hit.row),
            endCol: Math.max(mode.anchorCol, hit.col),
          },
        );
      } else if (mode.kind === 'formula-pick') {
        applyFormulaPick({
          startRow: Math.min(mode.anchorRow, hit.row),
          startCol: Math.min(mode.anchorCol, hit.col),
          endRow: Math.max(mode.anchorRow, hit.row),
          endCol: Math.max(mode.anchorCol, hit.col),
        });
      } else if (mode.kind === 'fill') {
        setFillPreview({
          startRow: Math.min(mode.base.startRow, hit.row),
          startCol: Math.min(mode.base.startCol, hit.col),
          endRow: Math.max(mode.base.endRow, hit.row),
          endCol: Math.max(mode.base.endCol, hit.col),
        });
      }
    };

    const onUp = () => {
      const mode = dragMode.current;
      dragMode.current = null;
      if (mode?.kind === 'fill' && fillPreview) {
        const cells: Record<string, string | number | boolean | null> = {};
        const b = mode.base;
        const bRows = b.endRow - b.startRow + 1;
        const bCols = b.endCol - b.startCol + 1;
        for (let r = fillPreview.startRow; r <= fillPreview.endRow; r += 1) {
          for (let c = fillPreview.startCol; c <= fillPreview.endCol; c += 1) {
            if (r >= b.startRow && r <= b.endRow && c >= b.startCol && c <= b.endCol) continue;
            const srcR = b.startRow + (((r - b.startRow) % bRows) + bRows) % bRows;
            const srcC = b.startCol + (((c - b.startCol) % bCols) + bCols) % bCols;
            const srcRaw = sheet.cells[cellKey(srcR, srcC)]?.raw;
            if (srcRaw === undefined) continue;
            const val =
              typeof srcRaw === 'string' && srcRaw.startsWith('=')
                ? shiftFormula(srcRaw, r - srcR, c - srcC)
                : srcRaw;
            cells[coordToA1(r, c)] = val;
          }
        }
        if (Object.keys(cells).length > 0) {
          onOps([{ op: 'set_cells', sheet: sheet.id, cells }]);
        }
        onSelect({ row: fillPreview.startRow, col: fillPreview.startCol }, fillPreview);
        setFillPreview(null);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [hitTestCell, onSelect, onOps, sheet.id, sheet.cells, fillPreview, applyFormulaPick]);

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    setScroll((prev) => ({
      x: Math.max(0, prev.x + e.deltaX),
      y: Math.max(0, prev.y + e.deltaY),
    }));
  };

  // Keyboard navigation, undo/redo & clipboard
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (editing) return;
    const mod = e.metaKey || e.ctrlKey;
    const lower = e.key.toLowerCase();

    if (mod && lower === 'z' && canEdit) {
      e.preventDefault();
      if (e.shiftKey) onRedo?.();
      else onUndo?.();
      return;
    }

    if (mod && lower === 'y' && canEdit) {
      e.preventDefault();
      onRedo?.();
      return;
    }

    if (mod && lower === 'c') {
      e.preventDefault();
      onCopy?.(false);
      return;
    }

    if (mod && lower === 'x' && canEdit) {
      e.preventDefault();
      onCopy?.(true);
      return;
    }

    if (mod && lower === 'v' && canEdit) {
      e.preventDefault();
      onPaste?.(e.shiftKey ? 'values' : 'all');
      return;
    }

    if (e.key === 'Escape') {
      onClearClipboard?.();
      return;
    }

    const move = (dRow: number, dCol: number) => {
      const nr = Math.max(0, Math.min(sheet.rowCount - 1, active.row + dRow));
      const nc = Math.max(0, Math.min(sheet.colCount - 1, active.col + dCol));
      onSelect({ row: nr, col: nc }, { startRow: nr, startCol: nc, endRow: nr, endCol: nc });
    };

    if (e.key === 'ArrowUp') { e.preventDefault(); move(-1, 0); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1, 0); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); move(0, -1); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); move(0, 1); return; }
    if (e.key === 'Tab') { e.preventDefault(); move(0, e.shiftKey ? -1 : 1); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (canEdit) onStartEdit(active.row, active.col);
      else move(1, 0);
      return;
    }
    if (e.key === 'F2' && canEdit) {
      e.preventDefault();
      onStartEdit(active.row, active.col);
      return;
    }
    if ((e.key === 'Backspace' || e.key === 'Delete') && canEdit) {
      e.preventDefault();
      const range = `${coordToA1(selection.startRow, selection.startCol)}:${coordToA1(selection.endRow, selection.endCol)}`;
      onOps([{ op: 'clear_range', sheet: sheet.id, range }]);
      return;
    }
    if (!mod && !e.altKey && e.key.length === 1 && canEdit) {
      e.preventDefault();
      onStartEdit(active.row, active.col, e.key);
    }
  };

  const editRect = editing && editing.sheetId === sheet.id ? cellRectOnScreen(editing.row, editing.col) : null;

  return (
    <div
      ref={wrapRef}
      className="oa-sheet-canvas-wrap"
      tabIndex={0}
      role="grid"
      aria-label={sheet.name}
      onKeyDown={onKeyDown}
      onWheel={onWheel}
    >
      <canvas
        ref={canvasRef}
        className="oa-sheet-canvas"
        onMouseDown={onMouseDown}
        onContextMenu={(e) => {
          if (!onContextMenu) return;
          e.preventDefault();
          const hit = hitTestCell(e.clientX, e.clientY);
          if (hit && hit.resizeCol === null) {
            const inside =
              hit.row >= selection.startRow &&
              hit.row <= selection.endRow &&
              hit.col >= selection.startCol &&
              hit.col <= selection.endCol;
            if (!inside) {
              onSelect(
                { row: hit.row, col: hit.col },
                { startRow: hit.row, startCol: hit.col, endRow: hit.row, endCol: hit.col },
              );
            }
          }
          onContextMenu({ x: e.clientX, y: e.clientY });
        }}
        onDoubleClick={(e) => {
          if (!canEdit) return;
          const hit = hitTestCell(e.clientX, e.clientY);
          if (hit) onStartEdit(hit.row, hit.col);
        }}
      />
      {editing && editRect && (
        <input
          ref={inputRef}
          className="oa-sheet-cell-editor"
          style={{
            left: editRect.x,
            top: editRect.y,
            minWidth: editRect.w,
            height: editRect.h,
          }}
          value={editing.draft}
          onChange={(e) => onChangeDraft(e.target.value)}
          onKeyDown={(e) => {
            if (onEditorKeyDown?.(e)) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              skipBlurCommitRef.current = true;
              onCommitEdit({ dRow: e.shiftKey ? -1 : 1, dCol: 0 });
            } else if (e.key === 'Tab') {
              e.preventDefault();
              e.stopPropagation();
              skipBlurCommitRef.current = true;
              onCommitEdit({ dRow: 0, dCol: e.shiftKey ? -1 : 1 });
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              skipBlurCommitRef.current = true;
              onCancelEdit();
            }
          }}
          onBlur={() => {
            if (skipBlurCommitRef.current) {
              skipBlurCommitRef.current = false;
              return;
            }
            onCommitEdit();
          }}
        />
      )}
    </div>
  );
}
