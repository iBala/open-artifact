import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestServer,
  signIn,
  jsonBody,
  type TestServer,
  type SignedInUser,
  type PublishedArtifact,
} from './helpers/server.js';

/**
 * Sharing a folder shares every artifact its owner owns and filed in it, or
 * in a folder below it, including ones filed later. It never re-shares an
 * artifact somebody else owns, and the folder turns up for the people it was
 * shared with.
 */

interface FolderState {
  isPublic: boolean;
  expiresAt: string | null;
  people: { email: string; pending: boolean; role: string }[];
  domains: { domain: string; role: string }[];
  artifactCount: number;
  inheritedFrom: { id: string; name: string }[];
}
interface SharedFolders {
  folders: { id: string; parentId: string | null; name: string; ownerEmail: string | null }[];
  items: { artifactId: string; folderId: string }[];
  artifacts: { id: string; title: string }[];
}

let server: TestServer;
let owner: SignedInUser;
let colleague: SignedInUser;
let artifact: PublishedArtifact;

const put = (body: unknown): RequestInit => ({ ...jsonBody(body), method: 'PUT' });
const patch = (body: unknown): RequestInit => ({ ...jsonBody(body), method: 'PATCH' });

async function makeFolder(as: SignedInUser, body: Record<string, unknown>): Promise<{ id: string }> {
  const response = await as.as('/api/folders', jsonBody(body));
  expect(response.status).toBe(201);
  return (await response.json()) as { id: string };
}

const file = (as: SignedInUser, artifactId: string, folderId: string | null) =>
  as.as(`/api/artifacts/${artifactId}/folder`, put({ folderId }));

const shareFolder = (folderId: string, email: string, role?: string) =>
  owner.as(`/api/folders/${folderId}/sharing/people`, jsonBody({ email, role }));

const canOpen = async (as: SignedInUser, artifactId: string) => (await as.as(`/api/artifacts/${artifactId}`)).status;

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open' });
  owner = await signIn(server, 'owner@example.com');
  colleague = await signIn(server, 'colleague@example.com');
  artifact = await owner.publish({ type: 'markdown', content: '# Launch plan' });
});

afterEach(() => server.close());

describe('sharing a folder with a person', () => {
  it('gives them every artifact the owner filed in it, and in its subfolders', async () => {
    const top = await makeFolder(owner, { name: 'Launch' });
    const below = await makeFolder(owner, { name: 'Research', parentId: top.id });
    const deeper = await owner.publish({ type: 'markdown', content: '# Interviews' });
    await file(owner, artifact.id, top.id);
    await file(owner, deeper.id, below.id);

    expect(await canOpen(colleague, artifact.id)).toBe(404);
    expect((await shareFolder(top.id, 'colleague@example.com', 'viewer')).status).toBe(201);

    expect(await canOpen(colleague, artifact.id)).toBe(200);
    expect(await canOpen(colleague, deeper.id)).toBe(200);
  });

  it('covers artifacts filed after it was shared, and stops when they leave', async () => {
    const folder = await makeFolder(owner, { name: 'Launch' });
    await shareFolder(folder.id, 'colleague@example.com');

    await file(owner, artifact.id, folder.id);
    expect(await canOpen(colleague, artifact.id)).toBe(200);

    await file(owner, artifact.id, null);
    expect(await canOpen(colleague, artifact.id)).toBe(404);
  });

  it('gives the role of the share', async () => {
    const folder = await makeFolder(owner, { name: 'Launch' });
    await file(owner, artifact.id, folder.id);
    await shareFolder(folder.id, 'colleague@example.com', 'viewer');

    const comment = () =>
      colleague.as(`/api/artifacts/${artifact.id}/comments`, jsonBody({ body: 'Looks good', anchor: null }));
    expect((await comment()).status).not.toBe(201);

    await shareFolder(folder.id, 'colleague@example.com', 'commenter');
    const state = (await (await owner.as(`/api/folders/${folder.id}/sharing`)).json()) as FolderState;
    expect(state.people).toEqual([expect.objectContaining({ email: 'colleague@example.com', role: 'commenter' })]);
  });

  it('never re-shares an artifact somebody else owns', async () => {
    const outsider = await signIn(server, 'outsider@example.com');
    const theirs = await colleague.publish({ type: 'markdown', content: '# Not the owner’s' });
    await colleague.as(`/api/artifacts/${theirs.id}/sharing/people`, jsonBody({ email: 'owner@example.com' }));

    const folder = await makeFolder(owner, { name: 'Mixed' });
    expect((await file(owner, theirs.id, folder.id)).status).toBe(200);
    await owner.as(`/api/folders/${folder.id}/sharing/people`, jsonBody({ email: 'outsider@example.com' }));

    expect(await canOpen(outsider, theirs.id)).toBe(404);
  });

  it('emails them once', async () => {
    const folder = await makeFolder(owner, { name: 'Launch' });
    await shareFolder(folder.id, 'colleague@example.com');
    await shareFolder(folder.id, 'colleague@example.com');
    const sent = server.mailer.sent.filter((mail) => mail.to === 'colleague@example.com' && mail.subject.includes('Launch'));
    expect(sent).toHaveLength(1);
  });

  it('cuts them off when it stops, or the folder is deleted', async () => {
    const folder = await makeFolder(owner, { name: 'Launch' });
    await file(owner, artifact.id, folder.id);
    await shareFolder(folder.id, 'colleague@example.com');
    expect(await canOpen(colleague, artifact.id)).toBe(200);

    const removed = await owner.as(`/api/folders/${folder.id}/sharing/people/colleague%40example.com`, { method: 'DELETE' });
    expect(removed.status).toBe(200);
    expect(await canOpen(colleague, artifact.id)).toBe(404);

    await shareFolder(folder.id, 'colleague@example.com');
    expect(await canOpen(colleague, artifact.id)).toBe(200);
    expect((await owner.as(`/api/folders/${folder.id}`, { method: 'DELETE' })).status).toBe(204);
    expect(await canOpen(colleague, artifact.id)).toBe(404);
  });

  it('reaches a folder moved into a shared one', async () => {
    const shared = await makeFolder(owner, { name: 'Shared' });
    const loose = await makeFolder(owner, { name: 'Loose' });
    await file(owner, artifact.id, loose.id);
    await shareFolder(shared.id, 'colleague@example.com');
    expect(await canOpen(colleague, artifact.id)).toBe(404);

    expect((await owner.as(`/api/folders/${loose.id}`, patch({ parentId: shared.id }))).status).toBe(200);
    expect(await canOpen(colleague, artifact.id)).toBe(200);

    const state = (await (await owner.as(`/api/folders/${loose.id}/sharing`)).json()) as FolderState;
    expect(state.inheritedFrom.map((folder) => folder.name)).toEqual(['Shared']);
  });

  it('stamps the default deadline on the first share, and grants nothing once it passes', async () => {
    const folder = await makeFolder(owner, { name: 'Launch' });
    await file(owner, artifact.id, folder.id);
    const state = (await (await shareFolder(folder.id, 'colleague@example.com')).json()) as FolderState;
    expect(state.expiresAt).not.toBeNull();

    server.database.raw.prepare('UPDATE folders SET expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', folder.id);
    expect(await canOpen(colleague, artifact.id)).toBe(404);
  });

  it('is the owner’s alone to change', async () => {
    const folder = await makeFolder(owner, { name: 'Launch' });
    expect((await colleague.as(`/api/folders/${folder.id}/sharing`)).status).toBe(404);
    expect(
      (await colleague.as(`/api/folders/${folder.id}/sharing/people`, jsonBody({ email: 'colleague@example.com' }))).status,
    ).toBe(404);
  });

  it('refuses the owner’s own address', async () => {
    const folder = await makeFolder(owner, { name: 'Launch' });
    expect((await shareFolder(folder.id, 'owner@example.com')).status).toBe(400);
  });
});

describe('other ways to share a folder', () => {
  it('shares with a domain', async () => {
    const folder = await makeFolder(owner, { name: 'Launch' });
    await file(owner, artifact.id, folder.id);
    const response = await owner.as(`/api/folders/${folder.id}/sharing/domains`, jsonBody({ domain: 'example.com' }));
    expect(response.status).toBe(201);
    expect(await canOpen(colleague, artifact.id)).toBe(200);
  });

  it('refuses a public email provider', async () => {
    const folder = await makeFolder(owner, { name: 'Launch' });
    const response = await owner.as(`/api/folders/${folder.id}/sharing/domains`, jsonBody({ domain: 'gmail.com' }));
    expect(response.status).toBe(400);
  });

  it('makes what is in it readable by link when public', async () => {
    const folder = await makeFolder(owner, { name: 'Launch' });
    await file(owner, artifact.id, folder.id);
    expect((await server.request(`/api/artifacts/by-slug/${artifact.slug}`)).status).toBe(404);

    const state = (await (await owner.as(`/api/folders/${folder.id}/sharing/public`, put({ isPublic: true }))).json()) as FolderState;
    expect(state.isPublic).toBe(true);
    expect((await server.request(`/api/artifacts/by-slug/${artifact.slug}`)).status).toBe(200);
  });

  it('shows the artifact’s own share panel which folders it is shared through', async () => {
    const folder = await makeFolder(owner, { name: 'Launch' });
    await file(owner, artifact.id, folder.id);
    await shareFolder(folder.id, 'colleague@example.com');
    const state = (await (await owner.as(`/api/artifacts/${artifact.id}/sharing`)).json()) as {
      sharedThroughFolders: { name: string }[];
    };
    expect(state.sharedThroughFolders.map((shared) => shared.name)).toEqual(['Launch']);
  });
});

describe('folders shared with me', () => {
  it('lists the folder from its top down, with what I can open in it', async () => {
    const top = await makeFolder(owner, { name: 'Launch' });
    const below = await makeFolder(owner, { name: 'Research', parentId: top.id });
    await file(owner, artifact.id, below.id);
    await shareFolder(top.id, 'colleague@example.com');

    const listing = (await (await colleague.as('/api/shared-folders')).json()) as SharedFolders;
    expect(listing.folders.map((folder) => [folder.name, folder.parentId])).toEqual(
      expect.arrayContaining([
        ['Launch', null],
        ['Research', top.id],
      ]),
    );
    expect(listing.folders[0]!.ownerEmail).toBe('owner@example.com');
    expect(listing.items).toEqual([expect.objectContaining({ artifactId: artifact.id, folderId: below.id })]);
    expect(listing.artifacts.map((shared) => shared.title)).toEqual(['Launch plan']);
  });

  it('lists only the topmost of nested shared folders', async () => {
    const top = await makeFolder(owner, { name: 'Launch' });
    const below = await makeFolder(owner, { name: 'Research', parentId: top.id });
    await shareFolder(top.id, 'colleague@example.com');
    await shareFolder(below.id, 'colleague@example.com');
    const listing = (await (await colleague.as('/api/shared-folders')).json()) as SharedFolders;
    expect(listing.folders.filter((folder) => folder.parentId === null).map((folder) => folder.name)).toEqual(['Launch']);
  });

  it('lists nothing for somebody it was not shared with, and not public folders', async () => {
    const folder = await makeFolder(owner, { name: 'Launch' });
    await owner.as(`/api/folders/${folder.id}/sharing/public`, put({ isPublic: true }));
    const listing = (await (await colleague.as('/api/shared-folders')).json()) as SharedFolders;
    expect(listing.folders).toEqual([]);
  });

  it('waits for somebody who has not signed in yet', async () => {
    const folder = await makeFolder(owner, { name: 'Launch' });
    await file(owner, artifact.id, folder.id);
    const state = (await (await shareFolder(folder.id, 'newcomer@example.com')).json()) as FolderState;
    expect(state.people).toEqual([expect.objectContaining({ email: 'newcomer@example.com', pending: true })]);

    const newcomer = await signIn(server, 'newcomer@example.com');
    expect(await canOpen(newcomer, artifact.id)).toBe(200);
    const after = (await (await owner.as(`/api/folders/${folder.id}/sharing`)).json()) as FolderState;
    expect(after.people[0]!.pending).toBe(false);
  });
});
