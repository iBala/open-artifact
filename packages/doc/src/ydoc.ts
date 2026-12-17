import type { JSONContent } from '@tiptap/core';
import type * as Y from 'yjs';
import { prosemirrorJSONToYDoc, yDocToProsemirrorJSON, initProseMirrorDoc, updateYFragment } from '@tiptap/y-tiptap';
import { getDocSchema, docNodeFromJSON } from './schema.js';
import { markdownToDoc } from './markdown.js';
import { carryBlockIds } from './reconcile.js';

/** The Y.XmlFragment every doc uses. The editor's Collaboration extension must use the same name. */
export const DOC_FRAGMENT = 'default';

export function docToYDoc(json: JSONContent): Y.Doc {
  docNodeFromJSON(json);
  return prosemirrorJSONToYDoc(getDocSchema(), json, DOC_FRAGMENT);
}

export function yDocToDoc(ydoc: Y.Doc): JSONContent {
  return yDocToProsemirrorJSON(ydoc, DOC_FRAGMENT) as JSONContent;
}

/**
 * Replaces the content of a live Y.Doc with `json` as a minimal diff, so
 * unchanged blocks keep their Yjs identity (and people's cursors stay put).
 * Runs in one Yjs transaction with the given origin.
 */
export function applyDocToYDoc(ydoc: Y.Doc, json: JSONContent, origin: unknown = 'server'): void {
  const fragment = ydoc.getXmlFragment(DOC_FRAGMENT);
  const { meta } = initProseMirrorDoc(fragment, getDocSchema());
  const next = docNodeFromJSON(json);
  ydoc.transact(() => updateYFragment(ydoc, fragment, next, meta), origin);
}

/** Replaces a doc with Markdown, keeping the ids of blocks that survive (see carryBlockIds). */
export function applyMarkdownToYDoc(ydoc: Y.Doc, markdown: string, origin: unknown = 'server'): void {
  applyDocToYDoc(ydoc, carryBlockIds(yDocToDoc(ydoc), markdownToDoc(markdown)), origin);
}
