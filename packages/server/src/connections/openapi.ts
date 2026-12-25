/** OpenAPI documentation for Data Connections & Dashboard Sync Runs routes. */

interface Operation {
  summary: string;
  description?: string;
  auth: 'required' | 'optional' | 'none';
  responses: Record<string, string>;
}

export const CONNECTION_API_OPERATIONS: Record<string, Operation> = {
  'GET /api/connections': {
    summary: 'List external data connections in the current workspace (secrets redacted)',
    auth: 'required',
    responses: { '200': 'List of connections', '401': 'Not signed in', '403': 'Not an admin' },
  },
  'POST /api/connections': {
    summary: 'Create an external data connection (http or internal_metrics)',
    description: 'Body: { kind, name, baseUrl?, authType?, authHeader?, secret?, teamspaceId? }.',
    auth: 'required',
    responses: { '201': 'Created connection', '400': 'Invalid input', '401': 'Not signed in', '403': 'Not an admin' },
  },
  'PATCH /api/connections/:id': {
    summary: 'Update a data connection or rotate its secret',
    auth: 'required',
    responses: { '200': 'Updated connection', '400': 'Invalid input', '401': 'Not signed in', '403': 'Not an admin', '404': 'Not found' },
  },
  'DELETE /api/connections/:id': {
    summary: 'Delete a data connection',
    auth: 'required',
    responses: { '204': 'Deleted', '401': 'Not signed in', '403': 'Not an admin', '404': 'Not found' },
  },
  'POST /api/connections/:id/test': {
    summary: 'Test connectivity for a data connection',
    auth: 'required',
    responses: { '200': 'Test result', '401': 'Not signed in', '403': 'Not an admin', '404': 'Not found' },
  },
  'GET /api/v1/dashboards/:id/sync-runs': {
    summary: 'List recent manual and scheduled dataset sync runs for a dashboard',
    auth: 'required',
    responses: { '200': 'Sync run history', '401': 'Not signed in', '404': 'Not found' },
  },
};
