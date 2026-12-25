/**
 * Spreadsheet editor & viewer page (`SheetPage`).
 * Wires Toolbar, Formula Bar + autocomplete, 60fps Canvas Grid, Multi-Sheet Tabs,
 * Selection Summary (Sum/Avg/Count), and Live Yjs collaboration.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cellKey,
  coordToA1,
  rangeToA1,
  type CellRange,
  type CellStyle,
  type SheetOp,
} from '@open-artifact/sheet';
import type { LiveEditorProps } from '../types/registry.js';
import { withBase } from '../base-path.js';
import { sheetApi } from './api.js';
import { useLiveSheet } from './useLiveSheet.js';
import { SheetCanvas } from './SheetCanvas.js';
import {
  buildExternalPasteOps,
  buildPasteOps,
  captureClipboard,
  previewAndBuildSplitOps,
  type PasteMode,
  type SheetClipboardPayload,
  type SplitDelimiterKind,
} from './clipboard.js';
import './sheet.css';

const FORMULA_HINTS: { name: string; sig: string }[] = [
  { name: 'ABS', sig: 'ABS(number)' },
  { name: 'AND', sig: 'AND(logical1, [logical2], ...)' },
  { name: 'AVERAGE', sig: 'AVERAGE(number1, [number2], ...)' },
  { name: 'AVERAGEIF', sig: 'AVERAGEIF(range, criteria, [average_range])' },
  { name: 'AVERAGEIFS', sig: 'AVERAGEIFS(average_range, criteria_range1, criteria1, ...)' },
  { name: 'CONCAT', sig: 'CONCAT(text1, [text2], ...)' },
  { name: 'COUNT', sig: 'COUNT(value1, [value2], ...)' },
  { name: 'COUNTA', sig: 'COUNTA(value1, [value2], ...)' },
  { name: 'COUNTBLANK', sig: 'COUNTBLANK(range)' },
  { name: 'COUNTIF', sig: 'COUNTIF(range, criteria)' },
  { name: 'COUNTIFS', sig: 'COUNTIFS(criteria_range1, criteria1, ...)' },
  { name: 'DATE', sig: 'DATE(year, month, day)' },
  { name: 'DATEDIF', sig: 'DATEDIF(start_date, end_date, unit)' },
  { name: 'DAY', sig: 'DAY(serial_number)' },
  { name: 'EOMONTH', sig: 'EOMONTH(start_date, months)' },
  { name: 'FILTER', sig: 'FILTER(array, include, [if_empty])' },
  { name: 'FIND', sig: 'FIND(find_text, within_text, [start_num])' },
  { name: 'FV', sig: 'FV(rate, nper, pmt, [pv], [type])' },
  { name: 'HLOOKUP', sig: 'HLOOKUP(lookup, range, row_index, [exact_match])' },
  { name: 'IF', sig: 'IF(logical_test, value_if_true, value_if_false)' },
  { name: 'IFERROR', sig: 'IFERROR(value, value_if_error)' },
  { name: 'IFS', sig: 'IFS(condition1, value1, [condition2, value2], ...)' },
  { name: 'INDEX', sig: 'INDEX(array, row_num, [col_num])' },
  { name: 'IRR', sig: 'IRR(values, [guess])' },
  { name: 'LEFT', sig: 'LEFT(text, [num_chars])' },
  { name: 'LEN', sig: 'LEN(text)' },
  { name: 'LET', sig: 'LET(name1, value1, calculation)' },
  { name: 'LOWER', sig: 'LOWER(text)' },
  { name: 'MATCH', sig: 'MATCH(lookup, lookup_array, [match_type])' },
  { name: 'MAX', sig: 'MAX(number1, [number2], ...)' },
  { name: 'MEDIAN', sig: 'MEDIAN(number1, [number2], ...)' },
  { name: 'MID', sig: 'MID(text, start_num, num_chars)' },
  { name: 'MIN', sig: 'MIN(number1, [number2], ...)' },
  { name: 'MONTH', sig: 'MONTH(serial_number)' },
  { name: 'NETWORKDAYS', sig: 'NETWORKDAYS(start_date, end_date, [holidays])' },
  { name: 'NOT', sig: 'NOT(logical)' },
  { name: 'NOW', sig: 'NOW()' },
  { name: 'NPV', sig: 'NPV(rate, value1, ...)' },
  { name: 'OR', sig: 'OR(logical1, [logical2], ...)' },
  { name: 'PMT', sig: 'PMT(rate, nper, pv, [fv], [type])' },
  { name: 'PV', sig: 'PV(rate, nper, pmt, [fv], [type])' },
  { name: 'REGEXMATCH', sig: 'REGEXMATCH(text, regular_expression)' },
  { name: 'RIGHT', sig: 'RIGHT(text, [num_chars])' },
  { name: 'ROUND', sig: 'ROUND(number, num_digits)' },
  { name: 'ROUNDDOWN', sig: 'ROUNDDOWN(number, num_digits)' },
  { name: 'ROUNDUP', sig: 'ROUNDUP(number, num_digits)' },
  { name: 'SORT', sig: 'SORT(array, [sort_index], [sort_order])' },
  { name: 'SUBSTITUTE', sig: 'SUBSTITUTE(text, old_text, new_text, [instance])' },
  { name: 'SUM', sig: 'SUM(number1, [number2], ...)' },
  { name: 'SUMIF', sig: 'SUMIF(range, criteria, [sum_range])' },
  { name: 'SUMIFS', sig: 'SUMIFS(sum_range, criteria_range1, criteria1, ...)' },
  { name: 'SUMPRODUCT', sig: 'SUMPRODUCT(array1, [array2], ...)' },
  { name: 'TEXTJOIN', sig: 'TEXTJOIN(delimiter, ignore_empty, text1, ...)' },
  { name: 'TODAY', sig: 'TODAY()' },
  { name: 'TRIM', sig: 'TRIM(text)' },
  { name: 'UNIQUE', sig: 'UNIQUE(array)' },
  { name: 'UPPER', sig: 'UPPER(text)' },
  { name: 'VLOOKUP', sig: 'VLOOKUP(lookup, range, col_index, [exact_match])' },
  { name: 'XLOOKUP', sig: 'XLOOKUP(lookup, lookup_array, return_array, [if_not_found])' },
  { name: 'YEAR', sig: 'YEAR(serial_number)' },
];

function parseRaw(input: string): string | number | boolean | null {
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

export interface SheetWorkspaceProps {
  artifactId: string;
  title: string;
  canEdit: boolean;
  liveEnabled: boolean;
  person: { id: string; name: string } | null;
  onTitle?: (title: string) => void;
}

export default function SheetPage(props: LiveEditorProps) {
  const canEdit = Boolean(props.isOwner || props.artifact.youMay?.edit);
  return (
    <SheetWorkspace
      artifactId={props.artifact.id}
      title={props.artifact.title}
      canEdit={canEdit}
      liveEnabled
      person={props.person}
      onTitle={props.onTitle}
    />
  );
}

export function SheetWorkspace(props: SheetWorkspaceProps) {
  const { artifactId, title, canEdit, liveEnabled, person, onTitle } = props;
  const selfUser = useMemo(
    () => ({
      id: person?.id ?? 'anon',
      name: person?.name ?? 'Viewer',
      color: '#3141f5',
    }),
    [person],
  );

  const live = useLiveSheet({
    artifactId,
    title,
    user: selfUser,
    canEdit,
    liveEnabled,
  });

  const [activeSheetId, setActiveSheetId] = useState<string>(() => live.workbook.sheets[0]?.id ?? 'sh_1');
  const [active, setActive] = useState({ row: 0, col: 0 });
  const [selection, setSelection] = useState<CellRange>({ startRow: 0, startCol: 0, endRow: 0, endCol: 0 });
  const [editing, setEditing] = useState<{ sheetId: string; row: number; col: number; draft: string } | null>(null);
  const [renamingTab, setRenamingTab] = useState<{ id: string; name: string } | null>(null);
  const [clipboard, setClipboard] = useState<SheetClipboardPayload | null>(null);
  const [pasteMenuOpen, setPasteMenuOpen] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [splitDelim, setSplitDelim] = useState<SplitDelimiterKind>('auto');
  const [splitCustom, setSplitCustom] = useState(',');
  const [splitTrim, setSplitTrim] = useState(true);
  const [splitParseTypes, setSplitParseTypes] = useState(true);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);

  // Close menus on outside click
  useEffect(() => {
    if (!pasteMenuOpen && !ctxMenu) return;
    const close = () => {
      setPasteMenuOpen(false);
      setCtxMenu(null);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [pasteMenuOpen, ctxMenu]);

  const sheet = live.workbook.sheets.find((s) => s.id === activeSheetId) ?? live.workbook.sheets[0]!;
  useEffect(() => {
    if (sheet.id !== activeSheetId) setActiveSheetId(sheet.id);
  }, [sheet.id, activeSheetId]);

  useEffect(() => {
    if (live.workbook.title) onTitle?.(live.workbook.title);
  }, [live.workbook.title, onTitle]);

  const evalSheet = live.evaluated.sheets[sheet.id] ?? {};
  const activeKey = cellKey(active.row, active.col);
  const activeRec = sheet.cells[activeKey];
  const activeStyle = activeRec?.styleId ? live.workbook.styles[activeRec.styleId] : undefined;
  const activeRawStr = activeRec?.raw !== undefined ? String(activeRec.raw) : '';
  const formulaBarValue = editing ? editing.draft : activeRawStr;

  const [acIndex, setAcIndex] = useState(0);
  const [acDismissed, setAcDismissed] = useState(false);
  const acItemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const autocompleteMatches = useMemo(() => {
    if (acDismissed || !editing || !editing.draft.startsWith('=')) return [];
    const m = /([A-Z]+)$/i.exec(editing.draft);
    if (!m || m[1]!.length < 1) return [];
    const q = m[1]!.toUpperCase();
    return FORMULA_HINTS.filter((h) => h.name.startsWith(q)).slice(0, 12);
  }, [editing, acDismissed]);

  const safeAcIndex = autocompleteMatches.length > 0 ? Math.min(acIndex, autocompleteMatches.length - 1) : 0;

  // Reset suggestion selection & dismissed state whenever draft changes
  useEffect(() => {
    setAcIndex(0);
    setAcDismissed(false);
  }, [editing?.draft, editing?.row, editing?.col]);

  // Keep the keyboard-selected suggestion scrolled into view
  useEffect(() => {
    if (autocompleteMatches.length === 0) return;
    acItemRefs.current[safeAcIndex]?.scrollIntoView({ block: 'nearest' });
  }, [safeAcIndex, autocompleteMatches.length]);

  const acceptAutocomplete = useCallback((hint: { name: string; sig: string }) => {
    setEditing((cur) => {
      if (!cur) return cur;
      const next = cur.draft.replace(/[A-Z]+$/i, `${hint.name}(`);
      return { ...cur, draft: next };
    });
    setAcIndex(0);
  }, []);

  const handleAutocompleteKeyDown = useCallback(
    (e: React.KeyboardEvent): boolean => {
      if (autocompleteMatches.length === 0) return false;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setAcIndex((i) => (i + 1) % autocompleteMatches.length);
        return true;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setAcIndex((i) => (i - 1 + autocompleteMatches.length) % autocompleteMatches.length);
        return true;
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        const chosen = autocompleteMatches[safeAcIndex];
        if (!chosen) return false;
        e.preventDefault();
        e.stopPropagation();
        acceptAutocomplete(chosen);
        return true;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setAcDismissed(true);
        return true;
      }
      return false;
    },
    [autocompleteMatches, safeAcIndex, acceptAutocomplete],
  );

  const handleSelect = useCallback(
    (nextActive: { row: number; col: number }, nextSel: CellRange) => {
      setActive(nextActive);
      setSelection(nextSel);
      live.broadcastCursor(sheet.id, nextActive.row, nextActive.col);
    },
    [live, sheet.id],
  );

  const startEdit = useCallback(
    (row: number, col: number, initialDraft?: string) => {
      if (!canEdit) return;
      const raw = sheet.cells[cellKey(row, col)]?.raw;
      setEditing({ sheetId: sheet.id, row, col, draft: initialDraft ?? (raw !== undefined ? String(raw) : '') });
    },
    [canEdit, sheet.cells, sheet.id],
  );

  const commitEdit = useCallback(
    (move?: { dRow: number; dCol: number }) => {
      if (!editing) return;
      const targetSheet = live.workbook.sheets.find((s) => s.id === editing.sheetId) ?? sheet;
      const addr = coordToA1(editing.row, editing.col);
      const nextVal = parseRaw(editing.draft);
      const prevRaw = targetSheet.cells[cellKey(editing.row, editing.col)]?.raw ?? null;
      if (nextVal !== prevRaw) {
        void live.runOps([{ op: 'set_cells', sheet: targetSheet.id, cells: { [addr]: nextVal } }]);
      }
      setEditing(null);
      if (targetSheet.id !== sheet.id) {
        setActiveSheetId(targetSheet.id);
      }
      if (move) {
        const nr = Math.max(0, Math.min(targetSheet.rowCount - 1, editing.row + move.dRow));
        const nc = Math.max(0, Math.min(targetSheet.colCount - 1, editing.col + move.dCol));
        handleSelect({ row: nr, col: nc }, { startRow: nr, startCol: nc, endRow: nr, endCol: nc });
      }
    },
    [editing, live, sheet, handleSelect],
  );

  const applyFormat = (style: CellStyle) => {
    if (!canEdit) return;
    void live.runOps([{ op: 'set_format', sheet: sheet.id, range: rangeToA1(selection), style }]);
  };

  const applyOps = useCallback(
    (ops: SheetOp[]) => {
      void live.runOps(ops);
    },
    [live],
  );

  const handleCopy = useCallback(
    (cut: boolean) => {
      const payload = captureClipboard(live.workbook, sheet, evalSheet, selection, cut);
      setClipboard(payload);
      void navigator.clipboard?.writeText(payload.tsv).catch(() => undefined);
    },
    [live.workbook, sheet, evalSheet, selection],
  );

  const handlePaste = useCallback(
    async (mode: PasteMode) => {
      if (!canEdit) return;
      let osText: string | null = null;
      try {
        osText = (await navigator.clipboard?.readText()) ?? null;
      } catch {
        osText = null;
      }

      const useInternal = clipboard !== null && (osText === null || osText === clipboard.tsv);
      if (useInternal && clipboard) {
        const { ops, pastedRange } = buildPasteOps(clipboard, sheet.id, active.row, active.col, mode);
        if (ops.length > 0) {
          void live.runOps(ops);
          handleSelect({ row: pastedRange.startRow, col: pastedRange.startCol }, pastedRange);
        }
        if (clipboard.cut && mode !== 'format') setClipboard(null);
        return;
      }

      if (osText) {
        const { ops, pastedRange } = buildExternalPasteOps(osText, sheet.id, active.row, active.col, mode);
        if (ops.length > 0) {
          void live.runOps(ops);
          handleSelect({ row: pastedRange.startRow, col: pastedRange.startCol }, pastedRange);
        }
      }
    },
    [canEdit, clipboard, sheet.id, active.row, active.col, live, handleSelect],
  );

  const splitPlan = useMemo(() => {
    if (!splitOpen) return null;
    return previewAndBuildSplitOps(sheet, evalSheet, selection, splitDelim, splitCustom, {
      trim: splitTrim,
      parseTypes: splitParseTypes,
    });
  }, [splitOpen, sheet, evalSheet, selection, splitDelim, splitCustom, splitTrim, splitParseTypes]);

  const applySplitText = useCallback(() => {
    if (!canEdit || !splitPlan || splitPlan.ops.length === 0) return;
    void live.runOps(splitPlan.ops);
    setSplitOpen(false);
  }, [canEdit, splitPlan, live]);

  // Selection quick stats (Sum / Avg / Count)
  const stats = useMemo(() => {
    const nums: number[] = [];
    let nonEmpty = 0;
    for (let r = selection.startRow; r <= selection.endRow; r += 1) {
      for (let c = selection.startCol; c <= selection.endCol; c += 1) {
        const k = cellKey(r, c);
        const val = evalSheet[k]?.value ?? sheet.cells[k]?.raw;
        if (val !== undefined && val !== null && val !== '') {
          nonEmpty += 1;
          if (typeof val === 'number' && Number.isFinite(val)) nums.push(val);
        }
      }
    }
    if (nonEmpty <= 1) return null;
    const sum = nums.reduce((a, b) => a + b, 0);
    return {
      count: nonEmpty,
      sum: nums.length ? sum : null,
      avg: nums.length ? sum / nums.length : null,
    };
  }, [selection, evalSheet, sheet.cells]);

  return (
    <div className="oa-sheet-page">
      {live.notice && (
        <div role="status" className="oa-dpage-notice">
          <span>{live.notice}</span>
          <button type="button" className="oa-dpage-link" onClick={live.dismissNotice}>
            Dismiss
          </button>
        </div>
      )}

      {/* Formatting & structure toolbar */}
      <div className="oa-sheet-toolbar">
        {canEdit && (
          <>
            <button
              type="button"
              className="oa-sheet-tbtn"
              disabled={!live.canUndo}
              onClick={live.undo}
              title="Undo (⌘Z)"
              aria-label="Undo"
            >
              ↶
            </button>
            <button
              type="button"
              className="oa-sheet-tbtn"
              disabled={!live.canRedo}
              onClick={live.redo}
              title="Redo (⌘⇧Z)"
              aria-label="Redo"
            >
              ↷
            </button>
            <span className="oa-sheet-sep" />
            <div className="oa-sheet-pop-wrap" onMouseDown={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="oa-sheet-tbtn"
                data-active={pasteMenuOpen}
                onClick={() => {
                  setPasteMenuOpen((v) => !v);
                  setSplitOpen(false);
                }}
                title="Paste options (⌘V / ⌘⇧V)"
              >
                Paste ▾
              </button>
              {pasteMenuOpen && (
                <div className="oa-sheet-menu" role="menu">
                  <button
                    type="button"
                    className="oa-sheet-menu-item"
                    onClick={() => {
                      setPasteMenuOpen(false);
                      void handlePaste('all');
                    }}
                  >
                    <span>Paste (formulas &amp; formatting)</span>
                    <span className="oa-sheet-menu-kbd">⌘V</span>
                  </button>
                  <button
                    type="button"
                    className="oa-sheet-menu-item"
                    onClick={() => {
                      setPasteMenuOpen(false);
                      void handlePaste('values');
                    }}
                  >
                    <span>Paste values only</span>
                    <span className="oa-sheet-menu-kbd">⌘⇧V</span>
                  </button>
                  <button
                    type="button"
                    className="oa-sheet-menu-item"
                    onClick={() => {
                      setPasteMenuOpen(false);
                      void handlePaste('formulas');
                    }}
                  >
                    <span>Paste formulas only</span>
                  </button>
                  <button
                    type="button"
                    className="oa-sheet-menu-item"
                    onClick={() => {
                      setPasteMenuOpen(false);
                      void handlePaste('format');
                    }}
                  >
                    <span>Paste formatting only</span>
                  </button>
                </div>
              )}
            </div>
            <div className="oa-sheet-pop-wrap" onMouseDown={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="oa-sheet-tbtn"
                data-active={splitOpen}
                onClick={() => {
                  setSplitOpen((v) => !v);
                  setPasteMenuOpen(false);
                }}
                title="Split text in selected column into multiple columns"
              >
                Split text
              </button>
              {splitOpen && splitPlan && (
                <div className="oa-sheet-split-pop" role="dialog" aria-label="Split text to columns">
                  <div className="oa-sheet-split-head">
                    <span>Split text to columns</span>
                    <button type="button" className="oa-sheet-tbtn" onClick={() => setSplitOpen(false)}>
                      ×
                    </button>
                  </div>
                  <label className="oa-sheet-split-row">
                    <span>Separator</span>
                    <select
                      className="oa-sheet-split-select"
                      value={splitDelim}
                      onChange={(e) => setSplitDelim(e.target.value as SplitDelimiterKind)}
                    >
                      <option value="auto">Detect automatically ({splitPlan.detectedLabel})</option>
                      <option value="comma">Comma (,)</option>
                      <option value="tab">Tab</option>
                      <option value="semicolon">Semicolon (;)</option>
                      <option value="pipe">Pipe (|)</option>
                      <option value="space">Space</option>
                      <option value="custom">Custom…</option>
                    </select>
                  </label>
                  {splitDelim === 'custom' && (
                    <label className="oa-sheet-split-row">
                      <span>Custom separator</span>
                      <input
                        className="oa-sheet-split-input"
                        value={splitCustom}
                        onChange={(e) => setSplitCustom(e.target.value)}
                        placeholder="e.g. - or / or :"
                      />
                    </label>
                  )}
                  <div className="oa-sheet-split-opts">
                    <label>
                      <input
                        type="checkbox"
                        checked={splitTrim}
                        onChange={(e) => setSplitTrim(e.target.checked)}
                      />{' '}
                      Trim spaces
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={splitParseTypes}
                        onChange={(e) => setSplitParseTypes(e.target.checked)}
                      />{' '}
                      Parse numbers
                    </label>
                  </div>
                  {splitPlan.preview.length > 0 ? (
                    <div className="oa-sheet-split-preview">
                      <table>
                        <tbody>
                          {splitPlan.preview.map((row, ri) => (
                            <tr key={ri}>
                              {row.map((cell, ci) => (
                                <td key={ci}>{cell}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="oa-sheet-split-empty">Select cells containing text to split.</div>
                  )}
                  <div className="oa-sheet-split-foot">
                    <span className="oa-dpage-muted">
                      {splitPlan.maxCols > 1
                        ? `Splits into up to ${splitPlan.maxCols} columns`
                        : 'No split found for this separator'}
                    </span>
                    <button
                      type="button"
                      className="oa-sheet-split-apply"
                      disabled={splitPlan.ops.length === 0 || splitPlan.maxCols <= 1}
                      onClick={applySplitText}
                    >
                      Split
                    </button>
                  </div>
                </div>
              )}
            </div>
            <span className="oa-sheet-sep" />
            <button
              type="button"
              className="oa-sheet-tbtn"
              data-active={Boolean(activeStyle?.bold)}
              onClick={() => applyFormat({ bold: !activeStyle?.bold })}
              title="Bold"
            >
              <strong>B</strong>
            </button>
            <button
              type="button"
              className="oa-sheet-tbtn"
              data-active={Boolean(activeStyle?.italic)}
              onClick={() => applyFormat({ italic: !activeStyle?.italic })}
              title="Italic"
            >
              <em>I</em>
            </button>
            <span className="oa-sheet-sep" />
            <button
              type="button"
              className="oa-sheet-tbtn"
              data-active={activeStyle?.align === 'left'}
              onClick={() => applyFormat({ align: 'left' })}
              title="Align left"
            >
              Left
            </button>
            <button
              type="button"
              className="oa-sheet-tbtn"
              data-active={activeStyle?.align === 'center'}
              onClick={() => applyFormat({ align: 'center' })}
              title="Align center"
            >
              Center
            </button>
            <button
              type="button"
              className="oa-sheet-tbtn"
              data-active={activeStyle?.align === 'right'}
              onClick={() => applyFormat({ align: 'right' })}
              title="Align right"
            >
              Right
            </button>
            <span className="oa-sheet-sep" />
            <button
              type="button"
              className="oa-sheet-tbtn"
              onClick={() => applyFormat({ numFmt: { kind: 'currency', currency: 'USD', decimals: 2 } })}
              title="Format as USD ($)"
            >
              $
            </button>
            <button
              type="button"
              className="oa-sheet-tbtn"
              onClick={() => applyFormat({ numFmt: { kind: 'currency', currency: 'INR', decimals: 0 } })}
              title="Format as INR (₹)"
            >
              ₹
            </button>
            <button
              type="button"
              className="oa-sheet-tbtn"
              onClick={() => applyFormat({ numFmt: { kind: 'percent', decimals: 1 } })}
              title="Format as Percent (%)"
            >
              %
            </button>
            <button
              type="button"
              className="oa-sheet-tbtn"
              onClick={() => applyFormat({ numFmt: { kind: 'date', dateStyle: 'medium' } })}
              title="Format as Date"
            >
              Date
            </button>
            <span className="oa-sheet-sep" />
            <input
              type="color"
              className="oa-sheet-color-input"
              value={activeStyle?.bg ?? '#ffffff'}
              onChange={(e) => applyFormat({ bg: e.target.value })}
              title="Fill color"
              aria-label="Fill color"
            />
            <input
              type="color"
              className="oa-sheet-color-input"
              value={activeStyle?.color ?? '#111827'}
              onChange={(e) => applyFormat({ color: e.target.value })}
              title="Text color"
              aria-label="Text color"
            />
            <span className="oa-sheet-sep" />
            <button
              type="button"
              className="oa-sheet-tbtn"
              onClick={() => applyOps([{ op: 'insert_rows', sheet: sheet.id, at: active.row, count: 1 }])}
              title="Insert row above"
            >
              +Row
            </button>
            <button
              type="button"
              className="oa-sheet-tbtn"
              onClick={() => applyOps([{ op: 'delete_rows', sheet: sheet.id, at: active.row, count: 1 }])}
              title="Delete row"
            >
              −Row
            </button>
            <button
              type="button"
              className="oa-sheet-tbtn"
              onClick={() => applyOps([{ op: 'insert_cols', sheet: sheet.id, at: active.col, count: 1 }])}
              title="Insert column left"
            >
              +Col
            </button>
            <button
              type="button"
              className="oa-sheet-tbtn"
              onClick={() => applyOps([{ op: 'delete_cols', sheet: sheet.id, at: active.col, count: 1 }])}
              title="Delete column"
            >
              −Col
            </button>
            <button
              type="button"
              className="oa-sheet-tbtn"
              data-active={sheet.frozenRows > 0}
              onClick={() =>
                applyOps([
                  {
                    op: 'set_sheet_props',
                    sheet: sheet.id,
                    frozenRows: sheet.frozenRows > 0 ? 0 : active.row + 1,
                  },
                ])
              }
              title="Toggle freeze top rows"
            >
              {sheet.frozenRows > 0 ? 'Unfreeze' : 'Freeze row'}
            </button>
          </>
        )}
        <span style={{ flex: 1 }} />
        {live.calculating && <span className="oa-dpage-muted">Calculating…</span>}
        {live.evaluated.errorCount > 0 && (
          <span className="oa-dpage-muted" style={{ color: '#dc2626' }}>
            {live.evaluated.errorCount} formula error{live.evaluated.errorCount === 1 ? '' : 's'}
          </span>
        )}
        {(canEdit || live.workbook.settings.export_allowed) && (
          <a
            className="oa-sheet-tbtn"
            href={withBase(sheetApi.exportCsvUrl(artifactId, sheet.id))}
            download
            title="Download current sheet as CSV"
          >
            Export CSV
          </a>
        )}
      </div>

      {/* Formula bar */}
      <div className="oa-sheet-formulabar">
        <div className="oa-sheet-addr" aria-label="Selected range">
          {rangeToA1(selection)}
        </div>
        <span className="oa-sheet-fx" aria-hidden="true">
          fx
        </span>
        <input
          className="oa-sheet-finput"
          aria-label="Formula bar"
          readOnly={!canEdit}
          placeholder={canEdit ? 'Enter a value or formula (e.g. =XLOOKUP(...), =SUMIFS(...))' : ''}
          value={formulaBarValue}
          onFocus={() => {
            if (canEdit && !editing) startEdit(active.row, active.col);
          }}
          onChange={(e) => {
            if (!canEdit) return;
            if (!editing) setEditing({ sheetId: sheet.id, row: active.row, col: active.col, draft: e.target.value });
            else setEditing({ ...editing, draft: e.target.value });
          }}
          onKeyDown={(e) => {
            if (handleAutocompleteKeyDown(e)) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              e.currentTarget.blur();
              commitEdit({ dRow: 1, dCol: 0 });
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.currentTarget.blur();
              setEditing(null);
            }
          }}
        />
        {autocompleteMatches.length > 0 && (
          <div className="oa-sheet-ac" role="listbox" aria-label="Formula suggestions">
            <div className="oa-sheet-ac-list">
              {autocompleteMatches.map((hint, idx) => (
                <button
                  key={hint.name}
                  ref={(el) => {
                    acItemRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={idx === safeAcIndex}
                  data-selected={idx === safeAcIndex}
                  className="oa-sheet-ac-item"
                  onMouseEnter={() => setAcIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    acceptAutocomplete(hint);
                  }}
                >
                  <span className="oa-sheet-ac-name">{hint.name}</span>
                  <span className="oa-sheet-ac-sig">{hint.sig}</span>
                </button>
              ))}
            </div>
            <div className="oa-sheet-ac-foot">
              <span>↑↓ navigate</span>
              <span>Tab / Enter insert</span>
              <span>Esc close</span>
            </div>
          </div>
        )}
      </div>

      {/* 60fps Canvas Grid */}
      <SheetCanvas
        workbook={live.workbook}
        sheet={sheet}
        evaluated={evalSheet}
        cursors={live.cursors}
        canEdit={canEdit}
        selection={selection}
        active={active}
        editing={editing}
        copiedRange={clipboard && clipboard.sourceSheetId === sheet.id ? clipboard.range : null}
        onSelect={handleSelect}
        onStartEdit={startEdit}
        onChangeDraft={(draft) => setEditing((cur) => (cur ? { ...cur, draft } : null))}
        onEditorKeyDown={handleAutocompleteKeyDown}
        onCommitEdit={commitEdit}
        onCancelEdit={() => setEditing(null)}
        onUndo={live.undo}
        onRedo={live.redo}
        onCopy={handleCopy}
        onPaste={(mode) => {
          void handlePaste(mode);
        }}
        onClearClipboard={() => setClipboard(null)}
        onContextMenu={(pos) => {
          setPasteMenuOpen(false);
          setCtxMenu(pos);
        }}
        onOps={applyOps}
      />

      {ctxMenu && (
        <div
          className="oa-sheet-menu oa-sheet-ctx"
          role="menu"
          style={{ left: Math.min(ctxMenu.x, window.innerWidth - 240), top: Math.min(ctxMenu.y, window.innerHeight - 280) }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="oa-sheet-menu-item"
            onClick={() => {
              setCtxMenu(null);
              handleCopy(false);
            }}
          >
            <span>Copy</span>
            <span className="oa-sheet-menu-kbd">⌘C</span>
          </button>
          {canEdit && (
            <>
              <button
                type="button"
                className="oa-sheet-menu-item"
                onClick={() => {
                  setCtxMenu(null);
                  handleCopy(true);
                }}
              >
                <span>Cut</span>
                <span className="oa-sheet-menu-kbd">⌘X</span>
              </button>
              <div className="oa-sheet-menu-div" />
              <button
                type="button"
                className="oa-sheet-menu-item"
                onClick={() => {
                  setCtxMenu(null);
                  void handlePaste('all');
                }}
              >
                <span>Paste (formulas &amp; formatting)</span>
                <span className="oa-sheet-menu-kbd">⌘V</span>
              </button>
              <button
                type="button"
                className="oa-sheet-menu-item"
                onClick={() => {
                  setCtxMenu(null);
                  void handlePaste('values');
                }}
              >
                <span>Paste values only</span>
                <span className="oa-sheet-menu-kbd">⌘⇧V</span>
              </button>
              <button
                type="button"
                className="oa-sheet-menu-item"
                onClick={() => {
                  setCtxMenu(null);
                  void handlePaste('formulas');
                }}
              >
                <span>Paste formulas only</span>
              </button>
              <button
                type="button"
                className="oa-sheet-menu-item"
                onClick={() => {
                  setCtxMenu(null);
                  void handlePaste('format');
                }}
              >
                <span>Paste formatting only</span>
              </button>
              <div className="oa-sheet-menu-div" />
              <button
                type="button"
                className="oa-sheet-menu-item"
                onClick={() => {
                  setCtxMenu(null);
                  setSplitOpen(true);
                }}
              >
                <span>Split text to columns…</span>
              </button>
              <button
                type="button"
                className="oa-sheet-menu-item"
                onClick={() => {
                  setCtxMenu(null);
                  const range = `${coordToA1(selection.startRow, selection.startCol)}:${coordToA1(selection.endRow, selection.endCol)}`;
                  applyOps([{ op: 'clear_range', sheet: sheet.id, range }]);
                }}
              >
                <span>Clear cells</span>
                <span className="oa-sheet-menu-kbd">⌫</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Bottom multi-sheet tabs & quick stats */}
      <div className="oa-sheet-bottom">
        <div className="oa-sheet-tabs" role="tablist" aria-label="Sheets">
          {canEdit && (
            <button
              type="button"
              className="oa-sheet-tbtn"
              title="Add sheet"
              onClick={() => {
                const nextNum = live.workbook.sheets.length + 1;
                const name = `Sheet${nextNum}`;
                void live.runOps([{ op: 'add_sheet', name }]);
              }}
            >
              +
            </button>
          )}
          {live.workbook.sheets.map((tab) => (
            <div
              key={tab.id}
              role="tab"
              aria-selected={tab.id === sheet.id}
              data-active={tab.id === sheet.id}
              className="oa-sheet-tab"
              onMouseDown={(e) => {
                if (editing?.draft.startsWith('=')) e.preventDefault();
              }}
              onClick={() => {
                if (!editing || !editing.draft.startsWith('=')) {
                  setEditing(null);
                }
                setActiveSheetId(tab.id);
                setActive({ row: 0, col: 0 });
                setSelection({ startRow: 0, startCol: 0, endRow: 0, endCol: 0 });
              }}
              onDoubleClick={() => {
                if (canEdit) setRenamingTab({ id: tab.id, name: tab.name });
              }}
            >
              {renamingTab?.id === tab.id ? (
                <input
                  autoFocus
                  value={renamingTab.name}
                  style={{ width: 90, fontSize: 12, padding: '0 4px' }}
                  onChange={(e) => setRenamingTab({ ...renamingTab, name: e.target.value })}
                  onBlur={() => {
                    if (renamingTab.name.trim() && renamingTab.name.trim() !== tab.name) {
                      void live.runOps([{ op: 'rename_sheet', sheet: tab.id, name: renamingTab.name.trim() }]);
                    }
                    setRenamingTab(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
                    if (e.key === 'Escape') setRenamingTab(null);
                  }}
                />
              ) : (
                <span>{tab.name}</span>
              )}
              {canEdit && live.workbook.sheets.length > 1 && (
                <button
                  type="button"
                  className="oa-sheet-tab-del"
                  title={`Delete ${tab.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void live.runOps([{ op: 'delete_sheet', sheet: tab.id }]);
                  }}
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>

        <div className="oa-sheet-stats">
          {stats && (
            <>
              <span>Count: {stats.count}</span>
              {stats.sum !== null && <span>Sum: {stats.sum.toLocaleString()}</span>}
              {stats.avg !== null && <span>Avg: {stats.avg.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
