/** OpenAPI documentation for PDFs REST routes. */

interface Operation {
  summary: string;
  description?: string;
  auth: 'required' | 'optional' | 'none';
  responses: Record<string, string>;
}

export const PDF_API_OPERATIONS: Record<string, Operation> = {
  'POST /api/v1/pdfs': {
    summary: 'Upload a PDF file as a read-only artifact (optionally in a folder or Teamspace)',
    description: 'Multipart form-data with file, optional title, folderId, teamspaceId, teamspaceFolderId.',
    auth: 'required',
    responses: {
      '201': 'Uploaded PDF artifact',
      '400': 'Invalid PDF or form input',
      '401': 'Not signed in',
      '403': 'Not permitted',
      '413': 'PDF exceeds size or page limit',
    },
  },
  'GET /api/v1/pdfs/:id/file': {
    summary: 'Stream raw PDF bytes with Range support and sandboxed headers (?download=1 for attachment)',
    auth: 'optional',
    responses: {
      '200': 'PDF file bytes',
      '206': 'Partial PDF byte range',
      '304': 'Not modified',
      '401': 'Not signed in',
      '403': 'Download blocked or access denied',
      '404': 'Not found',
    },
  },
  'PATCH /api/v1/pdfs/:id': {
    summary: 'Rename a PDF artifact',
    description: 'Body: { title: string }.',
    auth: 'required',
    responses: {
      '200': 'Updated PDF title',
      '400': 'Invalid title',
      '401': 'Not signed in',
      '403': 'Not permitted',
      '404': 'Not found',
    },
  },
};
