/**
 * Live collaborative Yjs hook + async Univer formula recalculation for Spreadsheets.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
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
  const live = useLiveDoc(liveEnabled ? artifactId : '');
  const [workbook, setWorkbook] = useState<SheetWorkbook>(() => emptyWorkbook(title));
  const [evaluated, setEvaluated] = useState<EvaluatedWorkbook>({ sheets: {}, errorCount: 0, timedOut: false });
  const [calculating, setCalculating] = useState(false);
  const [cursors, setCursors] = useState<RemoteCursor[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const calcSeq = useRef(0);
  const skipNextCalc = useRef(false);

  // Recalculate formulas asynchronously whenever the workbook changes.
  useEffect(() => {
    if (skipNextCalc.current) {
      skipNextCalc.current = false;
      return;
    }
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
        skipNextCalc.current = true;
        setWorkbook(res.workbook);
        setEvaluated(res.evaluated);
        setCalculating(false);
      })
      .catch(() => undefined);
  }, [artifactId]);

  // Sync Y.Doc updates into React workbook state
  const ydoc = liveEnabled ? (live?.ydoc ?? null) : null;
  const synced = liveEnabled ? (live?.synced ?? false) : false;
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
  };
}
