/**
 * REST client for Open Artifact Spreadsheets (`/api/v1/sheets`).
 */

import type { EvaluatedWorkbook, SheetOp, SheetWorkbook } from '@open-artifact/sheet';
import { api } from '../api.js';

const base = (id: string) => `/api/v1/sheets/${encodeURIComponent(id)}`;

export interface SheetReadResponse {
  id: string;
  slug: string;
  title: string;
  revision: string;
  workbook: SheetWorkbook;
  evaluated: EvaluatedWorkbook;
}

export interface SheetOpsResponse {
  ok: true;
  revision: string;
  applied: number;
  created: string[];
  summary: string;
}

export const sheetApi = {
  create: (input: { title?: string; folderId?: string | null; teamspaceId?: string | null; teamspaceFolderId?: string | null; ops?: SheetOp[] } = {}) =>
    api<{ id: string; slug: string; url: string; title: string; revision: string }>('/api/v1/sheets', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  read: (id: string) => api<SheetReadResponse>(base(id)),
  ops: (id: string, ops: SheetOp[], baseRevision?: string) =>
    api<SheetOpsResponse>(`${base(id)}/ops`, {
      method: 'POST',
      body: JSON.stringify({ ops, ...(baseRevision ? { base_revision: baseRevision } : {}) }),
    }),
  exportCsvUrl: (id: string, sheetId: string) =>
    `${base(id)}/export?format=csv&sheet=${encodeURIComponent(sheetId)}`,
  exportJsonUrl: (id: string) => `${base(id)}/export?format=json`,
};
