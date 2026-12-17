import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestServer,
  signIn,
  jsonBody,
  type TestServer,
  type SignedInUser,
  type PublishedArtifact,
} from './helpers/server.js';

interface Folder {
  id: string;
  parentId: string | null;
  name: string;
  icon: string | null;
  color: string | null;
  position: number;
}
interface Listing {
  folders: Folder[];
  items: { artifactId: string; folderId: string; position: number }[];
}

let server: TestServer;
let owner: SignedInUser;
let artifact: PublishedArtifact;

beforeEach(async () => {
  server = createTestServer({ SIGNUP_MODE: 'open' });
  owner = await signIn(server, 'owner@example.com');
  artifact = await owner.publish({ type: 'markdown', content: '# Launch plan' });
});

afterEach(() => server.close());

const patch = (body: unknown): RequestInit => ({ ...jsonBody(body), method: 'PATCH' });
const put = (body: unknown): RequestInit => ({ ...jsonBody(body), method: 'PUT' });

async function makeFolder(as: SignedInUser, body: Record<string, unknown>): Promise<Folder> {
  const response = await as.as('/api/folders', jsonBody(body));
  expect(response.status).toBe(201);
  return (await response.json()) as Folder;
}

async function listing(as: SignedInUser): Promise<Listing> {
  return (await (await as.as('/api/folders')).json()) as Listing;
}

describe('folders', () => {
  it('makes nested folders with an icon and colour', async () => {
    const launch = await makeFolder(owner, { name: 'Q1 launch', icon: 'flag', color: 'purple' });
    const research = await makeFolder(owner, { name: 'Research', parentId: launch.id });

    const { folders } = await listing(owner);
    expect(folders.map((folder) => folder.name).sort()).toEqual(['Q1 launch', 'Research']);
    expect(research.parentId).toBe(launch.id);
    expect(launch.icon).toBe('flag');
  });

  it('refuses an unknown icon, naming the ones it takes', async () => {
    const response = await owner.as('/api/folders', jsonBody({ name: 'X', icon: 'skull' }));
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('flag');
  });

  it('refuses a blank name', async () => {
    expect((await owner.as('/api/folders', jsonBody({ name: '   ' }))).status).toBe(400);
  });

  it('will not move a folder inside itself or its own subfolder', async () => {
    const top = await makeFolder(owner, { name: 'Top' });
    const child = await makeFolder(owner, { name: 'Child', parentId: top.id });

    expect((await owner.as(`/api/folders/${top.id}`, patch({ parentId: top.id }))).status).toBe(400);
    expect((await owner.as(`/api/folders/${top.id}`, patch({ parentId: child.id }))).status).toBe(400);
  });

  it('renames and moves a folder', async () => {
    const a = await makeFolder(owner, { name: 'A' });
    const b = await makeFolder(owner, { name: 'B' });
    const response = await owner.as(`/api/folders/${b.id}`, patch({ name: 'Bee', parentId: a.id }));
    expect(response.status).toBe(200);
    const moved = (await response.json()) as Folder;
    expect(moved).toMatchObject({ name: 'Bee', parentId: a.id });
  });

  it('keeps every person’s folders to themselves', async () => {
    const mine = await makeFolder(owner, { name: 'Mine' });
    const other = await signIn(server, 'other@example.com');

    expect((await listing(other)).folders).toEqual([]);
    expect((await other.as(`/api/folders/${mine.id}`, patch({ name: 'Theirs' }))).status).toBe(404);
    expect((await other.as(`/api/folders/${mine.id}`, { method: 'DELETE' })).status).toBe(404);
    // Nor can anybody nest a folder under somebody else's.
    expect((await other.as('/api/folders', jsonBody({ name: 'Sneaky', parentId: mine.id }))).status).toBe(404);
  });
});

describe('filing artifacts', () => {
  it('files, moves and unfiles an artifact', async () => {
    const a = await makeFolder(owner, { name: 'A' });
    const b = await makeFolder(owner, { name: 'B' });
    const file = (folderId: string | null) =>
      owner.as(`/api/artifacts/${artifact.id}/folder`, put({ folderId }));

    expect(await (await file(a.id)).json()).toEqual({ folderId: a.id });
    expect((await listing(owner)).items).toEqual([
      { artifactId: artifact.id, folderId: a.id, position: 0 },
    ]);

    await file(b.id);
    expect((await listing(owner)).items.map((item) => item.folderId)).toEqual([b.id]);

    await file(null);
    expect((await listing(owner)).items).toEqual([]);
  });

  it('lets somebody file an artifact shared with them, without granting anybody anything', async () => {
    const colleague = await signIn(server, 'colleague@example.com');
    await owner.as(`/api/artifacts/${artifact.id}/sharing/people`, jsonBody({ email: 'colleague@example.com', role: 'viewer' }));

    const theirs = await makeFolder(colleague, { name: 'Shared with me' });
    const filed = await colleague.as(`/api/artifacts/${artifact.id}/folder`, put({ folderId: theirs.id }));
    expect(filed.status).toBe(200);

    // The owner's own view is untouched, and the colleague's role is unchanged.
    expect((await listing(owner)).items).toEqual([]);
    const meta = await colleague.as(`/api/artifacts/by-slug/${artifact.slug}`);
    expect(((await meta.json()) as { youMay: { comment: boolean } }).youMay.comment).toBe(false);
  });

  it('refuses to file an artifact the person cannot open', async () => {
    const stranger = await signIn(server, 'stranger@example.com');
    const folder = await makeFolder(stranger, { name: 'Mine' });
    const response = await stranger.as(`/api/artifacts/${artifact.id}/folder`, put({ folderId: folder.id }));
    expect(response.status).toBe(404);
  });

  it('leaves the artifact in place when its folder is deleted', async () => {
    const top = await makeFolder(owner, { name: 'Top' });
    const inner = await makeFolder(owner, { name: 'Inner', parentId: top.id });
    await owner.as(`/api/artifacts/${artifact.id}/folder`, put({ folderId: inner.id }));

    expect((await owner.as(`/api/folders/${top.id}`, { method: 'DELETE' })).status).toBe(204);

    const after = await listing(owner);
    expect(after.folders).toEqual([]);
    expect(after.items).toEqual([]);
    expect((await owner.as(`/api/artifacts/${artifact.id}`)).status).toBe(200);
  });
});
