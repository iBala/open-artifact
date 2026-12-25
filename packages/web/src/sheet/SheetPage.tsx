/**
 * Spreadsheet editor & viewer page (`SheetPage`).
 * Wires Toolbar, Formula Bar + autocomplete, 60fps Canvas Grid, Multi-Sheet Tabs,
 * Selection Summary (Sum/Avg/Count), and Live Yjs collaboration.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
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
import './sheet.css';

const FORMULA_HINTS: { name: string; sig: string }[] = [
  { name: 'XLOOKUP', sig: 'XLOOKUP(lookup, lookup_array, return_array, [if_not_found])' },
  { name: 'VLOOKUP', sig: 'VLOOKUP(lookup, range, col_index, [exact_match])' },
  { name: 'INDEX', sig: 'INDEX(array, row_num, [col_num])' },
  { name: 'MATCH', sig: 'MATCH(lookup, lookup_array, [match_type])' },
  { name: 'SUM', sig: 'SUM(number1, [number2], ...)' },
  { name: 'SUMIFS', sig: 'SUMIFS(sum_range, criteria_range1, criteria1, ...)' },
  { name: 'COUNTIFS', sig: 'COUNTIFS(criteria_range1, criteria1, ...)' },
  { name: 'AVERAGEIF', sig: 'AVERAGEIF(range, criteria, [average_range])' },
  { name: 'IF', sig: 'IF(logical_test, value_if_true, value_if_false)' },
  { name: 'IFERROR', sig: 'IFERROR(value, value_if_error)' },
  { name: 'FILTER', sig: 'FILTER(array, include, [if_empty])' },
  { name: 'UNIQUE', sig: 'UNIQUE(array)' },
  { name: 'SORT', sig: 'SORT(array, [sort_index], [sort_order])' },
  { name: 'EOMONTH', sig: 'EOMONTH(start_date, months)' },
  { name: 'PMT', sig: 'PMT(rate, nper, pv)' },
  { name: 'NPV', sig: 'NPV(rate, value1, ...)' },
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
  const [editing, setEditing] = useState<{ row: number; col: number; draft: string } | null>(null);
  const [renamingTab, setRenamingTab] = useState<{ id: string; name: string } | null>(null);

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

  const autocompleteMatches = useMemo(() => {
    if (!editing || !editing.draft.startsWith('=')) return [];
    const m = /([A-Z]+)$/i.exec(editing.draft);
    if (!m || m[1]!.length < 1) return [];
    const q = m[1]!.toUpperCase();
    return FORMULA_HINTS.filter((h) => h.name.startsWith(q)).slice(0, 6);
  }, [editing]);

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
      setEditing({ row, col, draft: initialDraft ?? (raw !== undefined ? String(raw) : '') });
    },
    [canEdit, sheet.cells],
  );

  const commitEdit = useCallback(
    (move?: { dRow: number; dCol: number }) => {
      if (!editing) return;
      const addr = coordToA1(editing.row, editing.col);
      const nextVal = parseRaw(editing.draft);
      const prevRaw = sheet.cells[cellKey(editing.row, editing.col)]?.raw ?? null;
      if (nextVal !== prevRaw) {
        void live.runOps([{ op: 'set_cells', sheet: sheet.id, cells: { [addr]: nextVal } }]);
      }
      setEditing(null);
      if (move) {
        const nr = Math.max(0, Math.min(sheet.rowCount - 1, editing.row + move.dRow));
        const nc = Math.max(0, Math.min(sheet.colCount - 1, editing.col + move.dCol));
        handleSelect({ row: nr, col: nc }, { startRow: nr, startCol: nc, endRow: nr, endCol: nc });
      }
    },
    [editing, sheet.cells, sheet.id, sheet.rowCount, sheet.colCount, live, handleSelect],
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
            if (!editing) setEditing({ row: active.row, col: active.col, draft: e.target.value });
            else setEditing({ ...editing, draft: e.target.value });
          }}
          onKeyDown={(e) => {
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
            {autocompleteMatches.map((hint) => (
              <button
                key={hint.name}
                type="button"
                className="oa-sheet-ac-item"
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (!editing) return;
                  const next = editing.draft.replace(/[A-Z]+$/i, `${hint.name}(`);
                  setEditing({ ...editing, draft: next });
                }}
              >
                <span className="oa-sheet-ac-name">{hint.name}</span>
                <span className="oa-sheet-ac-sig">{hint.sig}</span>
              </button>
            ))}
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
        onSelect={handleSelect}
        onStartEdit={startEdit}
        onChangeDraft={(draft) => setEditing((cur) => (cur ? { ...cur, draft } : null))}
        onCommitEdit={commitEdit}
        onCancelEdit={() => setEditing(null)}
        onOps={applyOps}
      />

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
              onClick={() => {
                setEditing(null);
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
