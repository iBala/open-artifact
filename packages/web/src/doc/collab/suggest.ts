/**
 * Suggesting, in the editor.
 *
 * While it is on, typing becomes proposed text and deleting marks text as
 * proposed for removal, in this person's name. For a commenter it is the only
 * way to change the doc: anything else they try is dropped here, before it can
 * reach the server (which would refuse it anyway).
 */

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import {
  suggestInsertText,
  suggestDeleteRange,
  previousLiveChar,
  decideSuggestions,
  type SuggestionAuthor,
  type Decision,
} from '@open-artifact/doc';

export interface SuggestState {
  /** Typing and deleting become suggestions. */
  enabled: boolean;
  /** Only suggestions may change the doc: a commenter. */
  enforce: boolean;
  author: SuggestionAuthor | null;
}

export const suggestKey = new PluginKey<SuggestState>('oaSuggest');
/** The sync plugin's key as ProseMirror files it: other people's changes carry it. */
const SYNC = 'y-sync$';
/** Marks a transaction as a suggestion (or the decision on one), so enforcing lets it through. */
const SUGGESTION = 'oaSuggestion';

const OFF: SuggestState = { enabled: false, enforce: false, author: null };

export function setSuggestState(view: EditorView, next: SuggestState): void {
  view.dispatch(view.state.tr.setMeta(suggestKey, next));
}

export function suggestStateOf(state: EditorState): SuggestState {
  return suggestKey.getState(state) ?? OFF;
}

/** Accepts or rejects suggestions, by id or all of them. */
export function decide(view: EditorView, ids: string[] | 'all', decision: Decision): void {
  const tr = decideSuggestions(view.state, ids, decision).setMeta(SUGGESTION, true);
  view.dispatch(tr);
}

function insertAsSuggestion(view: EditorView, from: number, to: number, text: string, author: SuggestionAuthor) {
  const tr = suggestInsertText(view.state, from, to, text, author);
  view.dispatch(tr.setMeta(SUGGESTION, true).scrollIntoView());
}

export const SuggestMode = Extension.create({
  name: 'oaSuggestMode',

  addProseMirrorPlugins() {
    return [
      new Plugin<SuggestState>({
        key: suggestKey,
        state: {
          init: () => OFF,
          apply: (tr, value) => (tr.getMeta(suggestKey) as SuggestState | undefined) ?? value,
        },

        filterTransaction(tr: Transaction, state: EditorState) {
          const mode = suggestStateOf(state);
          if (!mode.enforce || !tr.docChanged) return true;
          // Other people's changes arrive through sync; suggestions are marked.
          return !!tr.getMeta(SYNC) || !!tr.getMeta(SUGGESTION);
        },

        props: {
          handleTextInput(view, from, to, text) {
            const mode = suggestStateOf(view.state);
            if (!mode.enabled || !mode.author) return false;
            insertAsSuggestion(view, from, to, text, mode.author);
            return true;
          },

          handlePaste(view, event) {
            const mode = suggestStateOf(view.state);
            if (!mode.enabled || !mode.author) return false;
            // Pasted as plain text: a suggestion proposes words, not structure.
            const text = event.clipboardData?.getData('text/plain') ?? '';
            if (text) {
              const { from, to } = view.state.selection;
              insertAsSuggestion(view, from, to, text.replace(/\s*\n\s*/g, ' '), mode.author);
            }
            return true;
          },

          handleDrop(view) {
            return suggestStateOf(view.state).enabled;
          },

          handleKeyDown(view, event) {
            const mode = suggestStateOf(view.state);
            if (!mode.enabled || !mode.author) return false;
            const { state } = view;
            const { from, to, empty } = state.selection;

            if (event.key === 'Enter' && mode.enforce) return true; // New blocks are not suggested yet.
            if (event.key !== 'Backspace' && event.key !== 'Delete') return false;

            let range: [number, number] | null = empty ? null : [from, to];
            if (empty && event.key === 'Backspace') {
              const at = previousLiveChar(state.doc, from);
              if (at !== null) range = [at, at + 1];
            }
            if (empty && event.key === 'Delete') {
              const after = state.doc.resolve(from).nodeAfter;
              if (after?.isText) range = [from, from + 1];
            }
            if (!range) return true;
            const tr = suggestDeleteRange(state, range[0], range[1], mode.author);
            if (tr) view.dispatch(tr.setMeta(SUGGESTION, true).scrollIntoView());
            return true;
          },
        },
      }),
    ];
  },
});
