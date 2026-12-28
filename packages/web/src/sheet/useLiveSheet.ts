/**
 * Live collaborative Yjs hook + async Univer formula recalculation for Spreadsheets.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import {
  YKEYS,
  applySheetOps,
  emptyWorkbook,
  evaluateWorkbook,
  yDocToWorkbook,
  type EvaluatedWorkbook,
  type SheetOp,
  type SheetWorkbook,
} from '@open-artifact/sheet';
import { caretColorFor, useLiveDoc } from '../doc/live.js';
import { sheetApi } from './api.js';

export interface RemoteCursor {
  key: string;
  name: string;
  color: string;
  sheetId: string;
  row: number;
  col: number;
}

const STRUCTURAL_OPS = new Set<SheetOp['op']>([
  'insert_rows',
  'delete_rows',
  'insert_cols',
  'delete_cols',
  'rename_sheet',
  'delete_sheet',
]);

/**
 * Deterministic fingerprint of ONLY the fields that affect formula evaluation
 * and formatted display values (locale, styles/numFmt, sheet ids/names, cells).
 * Changes to non-value metadata (colWidths, rowHeights, title, frozenRows,
 * frozenCols, hidden, color, merges, export_allowed, ai_mode) produce the
 * exact same signature and skip re-running Univer completely.
 */
function workbookEvalSignature(wb: SheetWorkbook): string {
  const payload = JSON.stringify({
    locale: wb.settings.locale,
    styles: wb.styles,
    sheets: wb.sheets.map((s) => ({ id: s.id, name: s.name, cells: s.cells })),
  });
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < payload.length; i += 1) {
    const c = payload.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return `${payload.length}:${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

export function useLiveSheet({
  artifactId,
  title,
  user,
  canEdit,
  liveEnabled,
}: {
  artifactId: string;
  title: string;
  user: { id: string; name: string; color: string };
  canEdit: boolean;
  liveEnabled: boolean;
}) {
  const live = useLiveDoc(liveEnabled ? artifactId : null);
  const [workbook, setWorkbook] = useState<SheetWorkbook>(() => emptyWorkbook(title));
  const [evaluated, setEvaluated] = useState<EvaluatedWorkbook>({ sheets: {}, errorCount: 0, timedOut: false });
  const [calculating, setCalculating] = useState(false);
  const [cursors, setCursors] = useState<RemoteCursor[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const undoMgrRef = useRef<Y.UndoManager | null>(null);
  const calcSeq = useRef(0);
  const lastEvalSigRef = useRef<string | null>(null);

  // Recalculate formulas asynchronously only when value-affecting workbook data changes.
  useEffect(() => {
    const sig = workbookEvalSignature(workbook);
    if (lastEvalSigRef.current === sig) {
      return;
    }
    lastEvalSigRef.current = sig;
    const seq = ++calcSeq.current;
    setCalculating(true);
    void evaluateWorkbook(workbook, { timeoutMs: 2_000 })
      .then((res) => {
        if (calcSeq.current === seq) {
          setEvaluated(res);
          setCalculating(false);
        }
      })
      .catch(() => {
        if (calcSeq.current === seq) setCalculating(false);
      });
  }, [workbook]);

  // Initial REST load (ensures instant render with server-evaluated values, no client Univer needed until edit)
  useEffect(() => {
    void sheetApi
      .read(artifactId)
      .then((res) => {
        lastEvalSigRef.current = workbookEvalSignature(res.workbook);
        setWorkbook(res.workbook);
        setEvaluated(res.evaluated);
        setCalculating(false);
      })
      .catch(() => undefined);
  }, [artifactId]);

  // Sync Y.Doc updates into React workbook state + attach per-user Y.UndoManager
  const ydoc = liveEnabled ? (live?.ydoc ?? null) : null;
  const synced = liveEnabled ? (live?.synced ?? false) : false;

  useEffect(() => {
    if (!ydoc) {
      undoMgrRef.current = null;
      setCanUndo(false);
      setCanRedo(false);
      return;
    }
    const um = new Y.UndoManager(
      [
        ydoc.getMap(YKEYS.meta),
        ydoc.getMap(YKEYS.styles),
        ydoc.getArray(YKEYS.sheetOrder),
        ydoc.getMap(YKEYS.sheets),
      ],
      {
        trackedOrigins: new Set(['local']),
        captureTimeout: 0,
      },
    );
    undoMgrRef.current = um;
    const syncStack = () => {
      setCanUndo(um.canUndo());
      setCanRedo(um.canRedo());
    };
    um.on('stack-item-added', syncStack);
    um.on('stack-item-popped', syncStack);
    um.on('stack-cleared', syncStack);
    syncStack();
    return () => {
      um.off('stack-item-added', syncStack);
      um.off('stack-item-popped', syncStack);
      um.off('stack-cleared', syncStack);
      um.destroy();
      if (undoMgrRef.current === um) undoMgrRef.current = null;
    };
  }, [ydoc]);

  useEffect(() => {
    if (!ydoc) return;
    const read = () => {
      const next = yDocToWorkbook(ydoc);
      if (next.sheets.length > 0) setWorkbook(next);
    };
    ydoc.on('update', read);
    if (synced) read();
    return () => ydoc.off('update', read);
  }, [ydoc, synced]);

  const undo = useCallback(() => {
    if (!canEdit) return;
    undoMgrRef.current?.undo();
  }, [canEdit]);

  const redo = useCallback(() => {
    if (!canEdit) return;
    undoMgrRef.current?.redo();
  }, [canEdit]);

  // Presence & remote cursors
  useEffect(() => {
    if (!liveEnabled || !live) return;
    const awareness = live.provider.awareness;
    if (!awareness) return;
    awareness.setLocalStateField('user', { id: user.id, name: user.name, color: caretColorFor(user.id) });
    const readAwareness = () => {
      const next: RemoteCursor[] = [];
      awareness.getStates().forEach((state, clientId) => {
        if (clientId === awareness.clientID) return;
        const u = state.user as { id?: string; name?: string; color?: string } | undefined;
        const cur = state.sheetCursor as { sheetId?: string; row?: number; col?: number } | undefined;
        if (!u?.name || !cur?.sheetId || typeof cur.row !== 'number' || typeof cur.col !== 'number') return;
        next.push({
          key: `${clientId}`,
          name: u.name,
          color: u.color ?? '#3141f5',
          sheetId: cur.sheetId,
          row: cur.row,
          col: cur.col,
        });
      });
      setCursors(next);
    };
    awareness.on('change', readAwareness);
    readAwareness();
    return () => awareness.off('change', readAwareness);
  }, [live, liveEnabled, user.id, user.name]);

  const broadcastCursor = useCallback(
    (sheetId: string, row: number, col: number) => {
      const awareness = liveEnabled ? live?.provider.awareness : null;
      if (!awareness) return;
      awareness.setLocalStateField('sheetCursor', { sheetId, row, col });
    },
    [live, liveEnabled],
  );

  const runOps = useCallback(
    async (ops: SheetOp[]) => {
      if (!canEdit || ops.length === 0) return;
      const hasStructural = ops.some((o) => STRUCTURAL_OPS.has(o.op));

      // Structural ops go through server-authoritative endpoint to prevent concurrent formula races.
      if (hasStructural || !live) {
        try {
          await sheetApi.ops(artifactId, ops);
          if (!live) {
            const fresh = await sheetApi.read(artifactId);
            setWorkbook(fresh.workbook);
          }
        } catch (err) {
          setNotice(err instanceof Error ? err.message : 'Could not apply change.');
        }
        return;
      }

      // Cell/format edits apply locally at 0ms over Yjs!
      const res = applySheetOps(live.ydoc, ops, { origin: 'local' });
      undoMgrRef.current?.stopCapturing();
      if (!res.ok) {
        setNotice(res.errors.map((e) => e.message).join('; '));
      } else {
        setWorkbook(res.workbook);
      }
    },
    [artifactId, canEdit, live],
  );

  return {
    workbook,
    evaluated,
    calculating,
    status: live ? live.status : 'synced',
    cursors,
    notice,
    dismissNotice: () => setNotice(null),
    runOps,
    broadcastCursor,
    undo,
    redo,
    canUndo,
    canRedo,
  };
}
