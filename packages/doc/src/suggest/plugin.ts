import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { suggestDeleteRange, suggestInsertText, previousLiveChar } from './commands.js';
import type { SuggestionAuthor } from './marks.js';

export interface SuggestModeState {
  enabled: boolean;
  author: SuggestionAuthor | null;
}

export const suggestModeKey = new PluginKey<SuggestModeState>('suggestMode');

/** Turn suggest mode on or off: `tr.setMeta(suggestModeKey, { enabled, author })`. */
export function suggestModeState(state: EditorState): SuggestModeState {
  return suggestModeKey.getState(state) ?? { enabled: false, author: null };
}

/**
 * Suggest mode. While it is on, typing becomes `suggestInsert` text and
 * Backspace/Delete mark text `suggestDelete` instead of removing it.
 * Spike limits: Enter, paste, drag and block-level edits still apply directly.
 */
export function suggestModePlugin(initial: SuggestModeState = { enabled: false, author: null }): Plugin<SuggestModeState> {
  return new Plugin<SuggestModeState>({
    key: suggestModeKey,
    state: {
      init: () => initial,
      apply: (tr, value) => (tr.getMeta(suggestModeKey) as SuggestModeState | undefined) ?? value,
    },
    props: {
      handleTextInput(view, from, to, text) {
        const mode = suggestModeState(view.state);
        if (!mode.enabled || !mode.author) return false;
        view.dispatch(suggestInsertText(view.state, from, to, text, mode.author));
        return true;
      },
      handleKeyDown(view, event) {
        const mode = suggestModeState(view.state);
        if (!mode.enabled || !mode.author) return false;
        if (event.key !== 'Backspace' && event.key !== 'Delete') return false;
        const { state } = view;
        const { from, to, empty } = state.selection;
        let range: [number, number] | null = empty ? null : [from, to];
        if (empty && event.key === 'Backspace') {
          const at = previousLiveChar(state.doc, from);
          if (at !== null) range = [at, at + 1];
        }
        if (empty && event.key === 'Delete') {
          const after = state.doc.resolve(from).nodeAfter;
          if (after?.isText) range = [from, from + 1];
        }
        if (!range) return true; // swallow: joining blocks is not suggested in the spike
        const tr = suggestDeleteRange(state, range[0], range[1], mode.author);
        if (tr) view.dispatch(tr.scrollIntoView());
        return true;
      },
    },
  });
}
