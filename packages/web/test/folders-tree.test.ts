import { describe, it, expect } from 'vitest';
import type { FolderListing, FolderView } from '../src/api.js';
import {
  buildTree,
  canNest,
  contentsOf,
  depthOf,
  descendantsOf,
  folderOf,
  pathOf,
  withFiled,
  withoutFolder,
  artifactIdsIn,
  MAX_FOLDER_DEPTH,
} from '../src/components/folders/tree.js';

const folder = (id: string, parentId: string | null, position = 0, name = id): FolderView => ({
  id,
  parentId,
  name,
  icon: null,
  color: null,
  position,
});

// launch ─ research ─ interviews
//        └ metrics
// finance
const folders = [
  folder('launch', null, 0, 'Q1 launch'),
  folder('research', 'launch', 0, 'Research'),
  folder('interviews', 'research', 0, 'Interviews'),
  folder('metrics', 'launch', 1, 'Metrics'),
  folder('finance', null, 1, 'Finance'),
];
const listing: FolderListing = {
  folders,
  items: [
    { artifactId: 'a1', folderId: 'interviews', position: 0 },
    { artifactId: 'a2', folderId: 'launch', position: 1 },
    { artifactId: 'a3', folderId: 'launch', position: 0 },
    { artifactId: 'a4', folderId: 'finance', position: 0 },
  ],
};

describe('the folder tree', () => {
  it('nests folders under their parents, in saved order', () => {
    const tree = buildTree(folders);
    expect(tree.map((node) => node.folder.id)).toEqual(['launch', 'finance']);
    expect(tree[0]?.children.map((node) => node.folder.id)).toEqual(['research', 'metrics']);
    expect(tree[0]?.children[0]?.children[0]?.depth).toBe(2);
  });

  it('puts a folder whose parent is gone at the top rather than losing it', () => {
    const tree = buildTree([folder('orphan', 'deleted-elsewhere')]);
    expect(tree.map((node) => node.folder.id)).toEqual(['orphan']);
  });

  it('survives a cycle without looping forever', () => {
    const tree = buildTree([folder('a', null), folder('b', 'c'), folder('c', 'b')]);
    expect(tree.map((node) => node.folder.id)).toEqual(['a']);
  });

  it('names a folder by its path, so two of the same name can be told apart', () => {
    expect(pathOf(folders, 'interviews')).toBe('Q1 launch / Research / Interviews');
  });

  it('knows everything below a folder and how deep one sits', () => {
    expect([...descendantsOf(folders, 'launch')].sort()).toEqual(['interviews', 'metrics', 'research']);
    expect(depthOf(folders, 'interviews')).toBe(3);
    expect(depthOf(folders, null)).toBe(0);
  });
});

describe('moving folders', () => {
  it('never into itself or anything inside it', () => {
    expect(canNest(folders, 'launch', 'launch')).toBe(false);
    expect(canNest(folders, 'launch', 'interviews')).toBe(false);
    expect(canNest(folders, 'finance', 'interviews')).toBe(true);
    expect(canNest(folders, 'research', null)).toBe(true);
  });

  it('never deeper than the server allows', () => {
    const chain = Array.from({ length: MAX_FOLDER_DEPTH }, (_, index) =>
      folder(`level${index}`, index === 0 ? null : `level${index - 1}`),
    );
    const all = [...chain, folder('loose', null)];
    expect(canNest(all, 'loose', `level${MAX_FOLDER_DEPTH - 2}`)).toBe(true);
    expect(canNest(all, 'loose', `level${MAX_FOLDER_DEPTH - 1}`)).toBe(false);
  });
});

describe('filing', () => {
  it('lists a folder’s artifacts in filed order', () => {
    expect(artifactIdsIn(listing, 'launch')).toEqual(['a3', 'a2']);
  });

  it('files at the end, moves, and unfiles', () => {
    const filed = withFiled(listing, 'a4', 'launch');
    expect(folderOf(filed, 'a4')).toBe('launch');
    expect(artifactIdsIn(filed, 'launch')).toEqual(['a3', 'a2', 'a4']);
    expect(folderOf(withFiled(filed, 'a4', null), 'a4')).toBeNull();
  });

  it('deleting a folder takes its subfolders and unfiles what was inside', () => {
    expect(contentsOf(listing, 'launch')).toEqual({ folders: 3, artifacts: 3 });
    const after = withoutFolder(listing, 'launch');
    expect(after.folders.map((f) => f.id)).toEqual(['finance']);
    expect(after.items.map((item) => item.artifactId)).toEqual(['a4']);
  });
});
