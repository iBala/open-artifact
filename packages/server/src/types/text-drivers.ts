/**
 * HTML and Markdown: plain stored text, not live, replaced wholesale by a
 * publish. Their comments anchor to an element (HTML) or a quoted passage
 * under a heading (Markdown), found again in each new version.
 */

import {
  DOCUMENT_STORED,
  relocateHeading,
  relocateHtmlElement,
  type AnchorResolver,
} from '../comments/anchor-model.js';
import type { ArtifactTypeDriver } from './driver.js';

/** Markdown passages: a quote under a heading. */
export const markdownAnchors: AnchorResolver = {
  kinds: ['document', 'heading'],
  relocate(anchor, content) {
    if (anchor.kind === 'heading') return relocateHeading(anchor, content);
    return { found: anchor === DOCUMENT_STORED || anchor.kind === 'document', drifted: false };
  },
};

/** HTML elements: by id, else by path checked against the element's words. */
export const htmlAnchors: AnchorResolver = {
  kinds: ['document', 'element'],
  relocate(anchor, content) {
    if (anchor.kind === 'element') return relocateHtmlElement(anchor, content);
    return { found: anchor.kind === 'document', drifted: false };
  },
};

export const htmlDriver: ArtifactTypeDriver = {
  type: 'html',
  live: false,
  contentFormat: 'html',
  noun: 'page',
  allowsEmptyContent: false,
  fallbackTitle: null,
  pages: false,
  aiComments: false,
  exports: [],
  anchors: htmlAnchors,
};

export const markdownDriver: ArtifactTypeDriver = {
  type: 'markdown',
  live: false,
  contentFormat: 'markdown',
  noun: 'document',
  allowsEmptyContent: false,
  fallbackTitle: null,
  pages: false,
  aiComments: false,
  exports: ['md', 'html', 'docx', 'pdf'],
  anchors: markdownAnchors,
};
