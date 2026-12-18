/**
 * Markdown in text and callout widgets, rendered by the doc package exactly as
 * docs render it (the same parser, sanitiser and HTML). Loaded on its own, only
 * when a dashboard has text, so the viewer chunk stays small.
 */

import { docToHtml, markdownToDoc } from '@open-artifact/doc';

export function markdownToHtml(source: string): string {
  return docToHtml(markdownToDoc(source));
}
