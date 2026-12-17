import { getSchema, type JSONContent } from '@tiptap/core';
import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import { docExtensions } from './extensions.js';

let cached: Schema | null = null;

/** The ProseMirror schema for docs. Built once; safe to call headless. */
export function getDocSchema(): Schema {
  cached ??= getSchema(docExtensions());
  return cached;
}

/** Parses JSON against the schema. Throws if the JSON does not fit it. */
export function docNodeFromJSON(json: JSONContent): PMNode {
  const node = getDocSchema().nodeFromJSON(json);
  node.check();
  return node;
}

export const emptyDoc = (): JSONContent => ({ type: 'doc', content: [{ type: 'paragraph' }] });
