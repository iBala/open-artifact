/** OpenAPI documentation for Sidebar Teamspaces routes. */

interface Operation {
  summary: string;
  description?: string;
  auth: 'required' | 'optional' | 'none';
  responses: Record<string, string>;
}

export const TEAMSPACE_API_OPERATIONS: Record<string, Operation> = {
  'GET /api/teamspaces': {
    summary: 'List Teamspaces you belong to in the current workspace, with their folders and artifacts',
    auth: 'required',
    responses: { '200': 'Teamspaces, subfolders, and artifacts', '401': 'Not signed in' },
  },
  'POST /api/teamspaces': {
    summary: 'Create a new Teamspace in the current workspace',
    description: 'Body: { name, description?, icon?, color?, defaultRole?, autoJoinDomain?, allowPublic?, members? }.',
    auth: 'required',
    responses: { '201': 'Created Teamspace', '400': 'Invalid input', '401': 'Not signed in', '403': 'Not allowed' },
  },
  'PATCH /api/teamspaces/:id': {
    summary: 'Update a Teamspace’s settings (Teamspace admins only)',
    auth: 'required',
    responses: { '200': 'Updated Teamspace', '401': 'Not signed in', '403': 'Not an admin', '404': 'Not found' },
  },
  'DELETE /api/teamspaces/:id': {
    summary: 'Delete a Teamspace and unfile its artifacts (Teamspace admins only)',
    auth: 'required',
    responses: { '204': 'Deleted', '401': 'Not signed in', '403': 'Not an admin', '404': 'Not found' },
  },
  'GET /api/teamspaces/:id/members': {
    summary: 'List explicit members and pending invites of a Teamspace',
    auth: 'required',
    responses: { '200': 'Member list', '401': 'Not signed in', '404': 'Not found' },
  },
  'POST /api/teamspaces/:id/members': {
    summary: 'Invite or add a member to a Teamspace by email',
    auth: 'required',
    responses: { '201': 'Member added', '400': 'Invalid email or role', '401': 'Not signed in', '403': 'Not an admin' },
  },
  'PUT /api/teamspaces/:id/members/:memberId': {
    summary: 'Change a Teamspace member’s role',
    auth: 'required',
    responses: { '200': 'Updated member list', '400': 'Invalid role or last admin', '401': 'Not signed in', '403': 'Not an admin' },
  },
  'DELETE /api/teamspaces/:id/members/:memberId': {
    summary: 'Remove a member from a Teamspace, or leave it yourself',
    auth: 'required',
    responses: { '200': 'Updated member list', '400': 'Cannot remove last admin', '401': 'Not signed in', '403': 'Not an admin' },
  },
  'POST /api/teamspaces/:id/folders': {
    summary: 'Create a canonical subfolder inside a Teamspace',
    auth: 'required',
    responses: { '201': 'Created subfolder', '400': 'Invalid name or depth', '401': 'Not signed in', '403': 'Not an editor or admin' },
  },
  'PATCH /api/teamspaces/:id/folders/:folderId': {
    summary: 'Rename, recolor, or move a subfolder inside a Teamspace',
    auth: 'required',
    responses: { '200': 'Updated subfolder', '400': 'Invalid move', '401': 'Not signed in', '403': 'Not an editor or admin' },
  },
  'DELETE /api/teamspaces/:id/folders/:folderId': {
    summary: 'Delete a Teamspace subfolder (moves its artifacts to Teamspace root)',
    auth: 'required',
    responses: { '204': 'Deleted', '401': 'Not signed in', '403': 'Not an editor or admin' },
  },
  'POST /api/teamspaces/:id/folders/:folderId/move': {
    summary: 'Move a Teamspace subfolder to another Teamspace or out to personal folders',
    description: 'Body: { targetTeamspaceId: string | null, targetParentId?: string | null }.',
    auth: 'required',
    responses: { '200': 'Moved', '400': 'Invalid target', '401': 'Not signed in', '403': 'Not permitted', '404': 'Not found' },
  },
  'POST /api/folders/:id/move-to-teamspace': {
    summary: 'Move a personal folder (and its subfolders & owned artifacts) into a Teamspace',
    description: 'Body: { teamspaceId: string, parentFolderId?: string | null }.',
    auth: 'required',
    responses: { '200': 'Moved', '400': 'Invalid target', '401': 'Not signed in', '403': 'Not permitted', '404': 'Not found' },
  },
  'PUT /api/artifacts/:id/teamspace': {
    summary: 'Move an artifact into a Teamspace (or subfolder), or move it out to personal',
    description: 'Body: { teamspaceId: string | null, folderId?: string | null }.',
    auth: 'required',
    responses: { '200': 'Moved', '400': 'Invalid target', '401': 'Not signed in', '403': 'Not permitted', '404': 'Not found' },
  },
};
