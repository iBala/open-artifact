/** OpenAPI documentation for Spreadsheets REST routes. */

interface Operation {
  summary: string;
  description?: string;
  auth: 'required' | 'optional' | 'none';
  responses: Record<string, string>;
}

export const SHEET_API_OPERATIONS: Record<string, Operation> = {
  'POST /api/v1/sheets': {
    summary: 'Create a new spreadsheet workbook (optionally in a folder or Teamspace)',
    description: 'Body: { title?, folderId?, teamspaceId?, teamspaceFolderId?, ops? }.',
    auth: 'required',
    responses: { '201': 'Created spreadsheet', '400': 'Invalid input', '401': 'Not signed in' },
  },
  'GET /api/v1/sheets/:id': {
    summary: 'Read a spreadsheet workbook and its server-evaluated cell values',
    auth: 'optional',
    responses: { '200': 'Workbook and evaluated values', '401': 'Not signed in', '404': 'Not found' },
  },
  'POST /api/v1/sheets/:id/ops': {
    summary: 'Apply an atomic batch of spreadsheet operations (cells, formulas, sheets, structure, formatting)',
    description: 'Body: { ops: SheetOp[], base_revision? }.',
    auth: 'required',
    responses: { '200': 'Applied ops', '400': 'Validation error', '401': 'Not signed in', '403': 'Not permitted', '409': 'Revision conflict' },
  },
  'GET /api/v1/sheets/:id/export': {
    summary: 'Export a spreadsheet as JSON (?format=json) or per-sheet CSV (?format=csv&sheet=sh_1)',
    auth: 'optional',
    responses: { '200': 'Exported file', '401': 'Not signed in', '403': 'Export disabled', '404': 'Not found' },
  },
};
