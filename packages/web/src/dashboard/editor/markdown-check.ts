/**
 * The Markdown parser the dashboard package checks text and callout widgets
 * with, loaded only when it is needed (the editor build points the package's
 * `@open-artifact/doc` import here, see vite.config.ts).
 *
 * @open-artifact/doc brings the whole doc editor (Tiptap, KaTeX, lowlight),
 * several hundred KB the dashboard editor otherwise never uses. Until it has
 * loaded, the editor's instant dry run passes Markdown as it is; the server
 * checks every batch with the real parser, so nothing unsafe is ever stored.
 * Opening a text or callout widget's settings starts the load.
 */

import type { ParseResult } from '@open-artifact/doc';

type Parse = (source: string) => ParseResult;

let parser: Parse | null = null;
let loading: Promise<Parse> | null = null;

/** Starts loading the real parser; resolves once it is in place. */
export function loadMarkdownParser(): Promise<Parse> {
  loading ??= import('@open-artifact/doc').then((doc) => {
    parser = doc.parseMarkdown;
    return parser;
  });
  return loading;
}

/** Whether the real parser has loaded. */
export function markdownParserReady(): boolean {
  return parser !== null;
}

/** The doc package's parseMarkdown once loaded; until then, nothing is reported dropped. */
export function parseMarkdown(source: string): ParseResult {
  if (parser) return parser(source);
  void loadMarkdownParser();
  return { doc: { type: 'doc', content: [] }, droppedLinks: 0, droppedImages: 0 };
}
