/**
 * Spreadsheets REST API (`/api/v1/sheets`).
 *
 *   POST /api/v1/sheets           create a new workbook
 *   GET  /api/v1/sheets/:id       read workbook + server-evaluated values
 *   POST /api/v1/sheets/:id/ops   apply atomic ops batch (cells, sheets, rows/cols, formats)
 *   GET  /api/v1/sheets/:id/export export JSON or per-sheet CSV (with formula-injection protection)
 */

import type { Hono } from 'hono';
import {
  emptyWorkbook,
  evaluateWorkbook,
  parseCellKey,
  parseSheetOps,
  planSheetOps,
  viewerWorkbook,
  workbookFromSnapshot,
  workbookRevision,
  workbookSnapshot,
  type EvaluatedWorkbook,
  type SheetWorkbook,
} from '@open-artifact/sheet';
import type { AppContext, AppEnv } from '../app.js';
import { ApiError, notFound } from '../../errors.js';
import { readJsonObject } from '../body.js';
import { callerOf, currentCaller, requireUser } from '../session.js';
import { canAccess, requireAccess } from '../../artifacts/access.js';
import { requireScope } from '../../auth/caller.js';
import { publicPath } from '../base-path.js';

const BODY_CAP = 2 * 1024 * 1024;
const EVAL_CACHE_MAX = 64;

function escapeCsvCell(raw: string, neutralizeFormula: boolean): string {
  let text = raw;
  if (neutralizeFormula && /^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function registerSheetRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { artifacts, sharing, folders, teamspaces, kernel, config } = context;

  // Bounded LRU caches (max 64 entries) so repeated reads & CSV exports of an
  // unchanged spreadsheet skip both Zod re-parsing and spinning up Univer.
  const snapshotCache = new Map<string, { content: string; stored: SheetWorkbook; revision: string }>();
  const parseStoredWorkbook = (artifactId: string, content: string, fallbackTitle: string) => {
    const cached = snapshotCache.get(artifactId);
    if (cached && cached.content === content) {
      snapshotCache.delete(artifactId);
      snapshotCache.set(artifactId, cached);
      return cached;
    }
    const stored = workbookFromSnapshot(content) ?? emptyWorkbook(fallbackTitle);
    const revision = workbookRevision(stored);
    const entry = { content, stored, revision };
    if (snapshotCache.size >= EVAL_CACHE_MAX) {
      const oldest = snapshotCache.keys().next().value;
      if (oldest !== undefined) snapshotCache.delete(oldest);
    }
    snapshotCache.set(artifactId, entry);
    return entry;
  };

  const evalCache = new Map<string, EvaluatedWorkbook>();
  const getEvaluated = async (stored: SheetWorkbook, revision: string): Promise<EvaluatedWorkbook> => {
    const cached = evalCache.get(revision);
    if (cached) {
      evalCache.delete(revision);
      evalCache.set(revision, cached);
      return cached;
    }
    const evaluated = await evaluateWorkbook(stored);
    if (!evaluated.timedOut) {
      if (evalCache.size >= EVAL_CACHE_MAX) {
        const oldest = evalCache.keys().next().value;
        if (oldest !== undefined) evalCache.delete(oldest);
      }
      evalCache.set(revision, evaluated);
    }
    return evaluated;
  };

  app.post('/api/v1/sheets', requireUser, async (c) => {
    const caller = currentCaller(c);
    requireScope(caller, 'artifacts:write');
    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 300) : 'Untitled spreadsheet';

    let wb = emptyWorkbook(title);
    if (body.ops !== undefined) {
      const parsed = parseSheetOps(body.ops);
      if (parsed.errors.length > 0) {
        throw new ApiError('validation_failed', parsed.errors.map((e) => e.message).join('; '), { errors: parsed.errors });
      }
      const planned = planSheetOps(wb, parsed.ops);
      if (!planned.ok) {
        throw new ApiError('validation_failed', planned.errors.map((e) => e.message).join('; '), { errors: planned.errors });
      }
      wb = planned.workbook;
    }

    const teamspaceId = typeof body.teamspaceId === 'string' && body.teamspaceId.trim() ? body.teamspaceId.trim() : null;
    const teamspaceFolderId =
      typeof body.teamspaceFolderId === 'string' && body.teamspaceFolderId.trim() ? body.teamspaceFolderId.trim() : null;
    const folderId = typeof body.folderId === 'string' && body.folderId.trim() ? body.folderId.trim() : null;

    const workspaceId = caller.workspace?.id ?? null;
    if (teamspaceId) {
      const ts = teamspaces.get(teamspaceId);
      if (workspaceId && ts.workspaceId !== workspaceId) {
        throw new ApiError('validation_failed', 'Teamspace does not belong to the active workspace.');
      }
      if (!teamspaces.canEdit(teamspaces.roleOf(ts.id, caller.user))) {
        throw new ApiError('forbidden', 'Only Teamspace editors and admins can create artifacts here.');
      }
    }

    const created = artifacts.create({
      ownerId: caller.user.id,
      type: 'sheet',
      content: workbookSnapshot(wb),
      workspaceId,
      teamspaceId,
      teamspaceFolderId: teamspaceId ? teamspaceFolderId : null,
    });

    if (folderId && !teamspaceId) {
      folders.file(caller.user.id, created.id, folderId);
    }

    return c.json(
      {
        id: created.id,
        slug: created.slug,
        url: `${config.baseUrl}${publicPath(config.basePath, `/a/${created.slug}`)}`,
        title: created.title,
        revision: workbookRevision(wb),
      },
      201,
    );
  });

  app.get('/api/v1/sheets/:id', async (c) => {
    const caller = callerOf(c);
    const artifact = artifacts.get(c.req.param('id'));
    if (artifact.type !== 'sheet') throw notFound('spreadsheet');
    const facts = sharing.accessFactsFor(artifact);
    requireAccess(caller, facts, 'view');

    const { stored, revision } = parseStoredWorkbook(artifact.id, artifact.content, artifact.title);
    const isEditor = canAccess(caller, facts, 'edit');
    const visible: SheetWorkbook = isEditor ? stored : viewerWorkbook(stored);
    const evaluated = await getEvaluated(stored, revision);

    return c.json({
      id: artifact.id,
      slug: artifact.slug,
      title: visible.title,
      revision,
      workbook: visible,
      evaluated,
    });
  });

  app.post('/api/v1/sheets/:id/ops', requireUser, async (c) => {
    const caller = currentCaller(c);
    requireScope(caller, 'artifacts:write');
    const artifact = artifacts.get(c.req.param('id'));
    if (artifact.type !== 'sheet') throw notFound('spreadsheet');
    requireAccess(caller, sharing.accessFactsFor(artifact), 'edit');

    const body = await readJsonObject(c.req.raw, BODY_CAP);
    const parsed = parseSheetOps(body.ops);
    if (parsed.errors.length > 0) {
      throw new ApiError('validation_failed', parsed.errors.map((e) => e.message).join('; '), { errors: parsed.errors });
    }
    const baseRevision = typeof body.base_revision === 'string' ? body.base_revision : undefined;
    const outcome = await kernel.applyBatch(artifact.id, caller, parsed.ops, {
      mode: 'direct',
      ...(baseRevision ? { baseRevision } : {}),
    });
    let settingsChanged = false;
    for (let i = parsed.ops.length - 1; i >= 0; i -= 1) {
      const op = parsed.ops[i];
      if (op?.op === 'set_settings') settingsChanged = true;
      if (op?.op === 'rename_workbook') {
        artifacts.renameTitle(artifact.id, op.title);
      }
    }
    if (settingsChanged) {
      context.realtime.revalidate();
    }
    return c.json({
      ok: true,
      revision: outcome.revision,
      applied: outcome.applied,
      created: outcome.created,
      summary: outcome.summary,
    });
  });

  app.get('/api/v1/sheets/:id/export', async (c) => {
    const caller = callerOf(c);
    const artifact = artifacts.get(c.req.param('id'));
    if (artifact.type !== 'sheet') throw notFound('spreadsheet');
    const facts = sharing.accessFactsFor(artifact);
    requireAccess(caller, facts, 'view');

    const { stored, revision } = parseStoredWorkbook(artifact.id, artifact.content, artifact.title);
    const isEditor = canAccess(caller, facts, 'edit');
    if (!isEditor && !stored.settings.export_allowed) {
      throw new ApiError('forbidden', 'Export is disabled on this spreadsheet.');
    }

    const format = (c.req.query('format') ?? 'csv').toLowerCase();
    if (format === 'json') {
      return c.json({
        revision,
        workbook: isEditor ? stored : viewerWorkbook(stored),
      });
    }

    const sheetId = c.req.query('sheet') ?? stored.sheets[0]!.id;
    const tab = stored.sheets.find((s) => s.id === sheetId);
    if (!tab) throw notFound('sheet');
    const evaluated = await getEvaluated(stored, revision);
    const evalCells = evaluated.sheets[tab.id] ?? {};

    const coords = Object.keys(tab.cells)
      .map((k) => parseCellKey(k))
      .filter((x): x is { row: number; col: number } => x !== null);
    const maxRow = coords.reduce((m, pt) => Math.max(m, pt.row), 0);
    const maxCol = coords.reduce((m, pt) => Math.max(m, pt.col), 0);
    const MAX_CSV_CELLS = 500_000;
    if ((maxRow + 1) * (maxCol + 1) > MAX_CSV_CELLS) {
      throw new ApiError('validation_failed', `CSV export grid exceeds the ${MAX_CSV_CELLS.toLocaleString()} cell limit.`);
    }

    const rawMode = isEditor && c.req.query('raw') === '1';
    const lines: string[] = [];
    for (let r = 0; r <= maxRow; r += 1) {
      const cols: string[] = [];
      for (let col = 0; col <= maxCol; col += 1) {
        const k = `${r}:${col}`;
        const ev = evalCells[k];
        const raw = tab.cells[k]?.raw;
        const val = ev?.display ?? (raw !== undefined ? String(raw) : '');
        cols.push(escapeCsvCell(val, !rawMode));
      }
      lines.push(cols.join(','));
    }

    const safeName = `${tab.name.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'sheet'}.csv`;
    return new Response(`${lines.join('\r\n')}\r\n`, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${safeName}"`,
      },
    });
  });
}
