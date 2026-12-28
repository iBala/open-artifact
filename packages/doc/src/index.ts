export { docExtensions, BlockId, BLOCK_TYPES, HIGHLIGHT_COLORS, sanitizePastedSlice, type DocExtensionOptions } from './extensions.js';
export { yUndoPluginKey } from '@tiptap/y-tiptap';
export { CALLOUT_COLORS, TEXT_COLORS } from './blocks.js';
export { embedFor, isFramableEmbedSrc, EMBED_PROVIDERS, EMBED_FRAME_HOSTS, parseAttrs, formatAttrs, type EmbedTarget } from './directives.js';
export { docToHtml, embedPagePath, headingsOf, linkedIdsOf, subPageIdsOf, type Heading, type RenderOptions } from './render.js';
export { emojiList, emojiFor, searchEmoji, type EmojiEntry } from './emoji.js';
export { newBlockId, ensureBlockIds, blockIdsOf, BLOCK_ID_PATTERN } from './ids.js';
export { isSafeHref, isSafeImageSrc, isSafeMediaSrc, isStoredAssetSrc, isFramablePdfSrc, sanitizeDoc, SAFE_LINK_PROTOCOLS, ARTIFACT_ID_PATTERN, type SanitizeReport } from './safety.js';
export { getDocSchema, docNodeFromJSON, emptyDoc } from './schema.js';
export {
  parseMarkdown,
  markdownToDoc,
  docToMarkdown,
  resolveSuggestions,
  serialize,
  parse,
  type ParseResult,
  type SerializeOptions,
} from './markdown.js';
export { docToYDoc, yDocToDoc, applyDocToYDoc, applyMarkdownToYDoc, DOC_FRAGMENT } from './ydoc.js';
export { plainText, extractTitle } from './text.js';
export * from './ops.js';
export * from './op-schema.js';
export { carryBlockIds } from './reconcile.js';
export * from './suggest/index.js';
export type { JSONContent } from '@tiptap/core';

// Re-exported so anything that imports this package also sees each extension's
// editor commands (toggleBold, insertTable and so on), which Tiptap declares by
// augmenting its own types from inside these packages.
export type { StarterKitOptions } from '@tiptap/starter-kit';
export type { TaskListOptions, TaskItemOptions } from '@tiptap/extension-list';
export type { TableKitOptions } from '@tiptap/extension-table';
export type { HighlightOptions } from '@tiptap/extension-highlight';
export type { ImageOptions } from '@tiptap/extension-image';
