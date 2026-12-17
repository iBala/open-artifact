import { Mark, mergeAttributes } from '@tiptap/core';

/** Who proposed a change: a person, the server-side AI, or a connected agent. */
export type SuggestionAuthorKind = 'user' | 'ai' | 'agent';

export interface SuggestionAuthor {
  id: string;
  kind: SuggestionAuthorKind;
  name: string;
}

export interface SuggestionAttrs {
  id: string;
  authorId: string;
  authorKind: SuggestionAuthorKind;
  authorName: string;
  createdAt: string;
  threadId: string | null;
}

const suggestionAttributes = {
  id: { default: '' },
  authorId: { default: '' },
  authorKind: { default: 'user' },
  authorName: { default: '' },
  createdAt: { default: '' },
  threadId: { default: null },
};

const toDataAttrs = (attrs: Record<string, unknown>) => ({
  'data-suggestion': attrs.id,
  'data-author-id': attrs.authorId,
  'data-author-kind': attrs.authorKind,
  'data-author-name': attrs.authorName,
  'data-created-at': attrs.createdAt,
  ...(attrs.threadId ? { 'data-thread-id': attrs.threadId } : {}),
});

const fromDataAttrs = (el: HTMLElement) => ({
  id: el.getAttribute('data-suggestion') ?? '',
  authorId: el.getAttribute('data-author-id') ?? '',
  authorKind: el.getAttribute('data-author-kind') ?? 'user',
  authorName: el.getAttribute('data-author-name') ?? '',
  createdAt: el.getAttribute('data-created-at') ?? '',
  threadId: el.getAttribute('data-thread-id'),
});

/**
 * Proposed new text. It is part of the document but not yet accepted:
 * accepting drops the mark, rejecting removes the text.
 * Not inclusive: typing next to someone else's suggestion does not join it.
 */
export const SuggestInsert = Mark.create({
  name: 'suggestInsert',
  inclusive: false,
  excludes: 'suggestInsert',
  addAttributes: () => suggestionAttributes,
  parseHTML: () => [{ tag: 'ins[data-suggestion]', getAttrs: (el) => fromDataAttrs(el as HTMLElement) }],
  renderHTML: ({ HTMLAttributes }) => ['ins', mergeAttributes(toDataAttrs(HTMLAttributes), { class: 'sg-ins' }), 0],
});

/**
 * Text proposed for removal. It stays in the document, struck through,
 * until someone decides: accepting removes the text, rejecting drops the mark.
 */
export const SuggestDelete = Mark.create({
  name: 'suggestDelete',
  inclusive: false,
  excludes: 'suggestDelete',
  addAttributes: () => suggestionAttributes,
  parseHTML: () => [{ tag: 'del[data-suggestion]', getAttrs: (el) => fromDataAttrs(el as HTMLElement) }],
  renderHTML: ({ HTMLAttributes }) => ['del', mergeAttributes(toDataAttrs(HTMLAttributes), { class: 'sg-del' }), 0],
});
