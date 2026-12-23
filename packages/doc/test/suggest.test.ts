import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import { initProseMirrorDoc, updateYFragment } from '@tiptap/y-tiptap';
import {
  DOC_FRAGMENT,
  decideSuggestions,
  docNodeFromJSON,
  docToMarkdown,
  docToYDoc,
  getDocSchema,
  listSuggestions,
  markdownToDoc,
  plainText,
  suggestDeleteRange,
  suggestInsertText,
  suggestModePlugin,
  yDocToDoc,
  type SuggestionAuthor,
} from '../src/index.js';

const maya: SuggestionAuthor = { id: 'u_maya', kind: 'user', name: 'Maya' };
const claude: SuggestionAuthor = { id: 'c_claude', kind: 'agent', name: 'Claude Code' };

const stateOf = (md: string) =>
  EditorState.create({ schema: getDocSchema(), doc: docNodeFromJSON(markdownToDoc(md)) });

/** Position of the first character of `needle` in the document. */
function posOf(doc: PMNode, needle: string, nth = 0): number {
  let found = -1;
  let seen = 0;
  doc.descendants((node, pos) => {
    if (found >= 0 || !node.isText) return;
    let i = node.text!.indexOf(needle);
    while (i >= 0) {
      if (seen === nth) {
        found = pos + i;
        return;
      }
      seen += 1;
      i = node.text!.indexOf(needle, i + 1);
    }
  });
  if (found < 0) throw new Error(`"${needle}" not found`);
  return found;
}

const textOf = (state: EditorState) => plainText(state.doc.toJSON());
const textIncludingInserts = (state: EditorState) => state.doc.textContent;

describe('suggestions on one document', () => {
  it('an insertion is shown, then kept on accept or removed on reject', () => {
    const s0 = stateOf('We target a 95% service level.');
    const at = posOf(s0.doc, ' service');
    const s1 = s0.apply(suggestInsertText(s0, at, at, ' (97.5% for top SKUs)', maya));
    const [sg] = listSuggestions(s1.doc);
    expect(sg).toMatchObject({ kind: 'insert', authorId: 'u_maya', text: ' (97.5% for top SKUs)' });
    expect(textOf(s1)).toBe('We target a 95% service level.'); // pending text is not accepted text
    const accepted = s1.apply(decideSuggestions(s1, sg!.id, 'accept'));
    expect(textIncludingInserts(accepted)).toBe('We target a 95% (97.5% for top SKUs) service level.');
    expect(listSuggestions(accepted.doc)).toEqual([]);
    const rejected = s1.apply(decideSuggestions(s1, sg!.id, 'reject'));
    expect(textIncludingInserts(rejected)).toBe('We target a 95% service level.');
  });

  it('a deletion keeps the text struck until decided', () => {
    const s0 = stateOf('Cut stock-outs by half on all SKUs.');
    const from = posOf(s0.doc, ' on all SKUs');
    const s1 = s0.apply(suggestDeleteRange(s0, from, from + ' on all SKUs'.length, claude)!);
    expect(textIncludingInserts(s1)).toBe('Cut stock-outs by half on all SKUs.');
    const [sg] = listSuggestions(s1.doc);
    expect(sg).toMatchObject({ kind: 'delete', authorKind: 'agent', text: ' on all SKUs' });
    expect(textIncludingInserts(s1.apply(decideSuggestions(s1, sg!.id, 'accept')))).toBe('Cut stock-outs by half.');
    expect(textIncludingInserts(s1.apply(decideSuggestions(s1, sg!.id, 'reject')))).toBe(
      'Cut stock-outs by half on all SKUs.',
    );
  });

  it('typing continues one suggestion; deleting your own suggested text really removes it', () => {
    let s = stateOf('Hello world');
    const at = posOf(s.doc, ' world');
    for (const ch of [',', ' ', 'd', 'e', 'a', 'r']) {
      const pos = s.selection.from === 0 || s.selection.from === 1 ? at : s.selection.from;
      s = s.apply(suggestInsertText(s, pos, pos, ch, maya));
    }
    const ids = new Set(listSuggestions(s.doc).map((x) => x.id));
    expect(ids.size).toBe(1);
    expect(textIncludingInserts(s)).toBe('Hello, dear world');
    // Backspace over "r", her own pending text: gone, not struck.
    const r = s.selection.from;
    s = s.apply(suggestDeleteRange(s, r - 1, r, maya)!);
    expect(textIncludingInserts(s)).toBe('Hello, dea world');
    expect(listSuggestions(s.doc).filter((x) => x.kind === 'delete')).toEqual([]);
  });

  it('typing over a selection suggests a replacement: deletion, then insertion', () => {
    const s0 = stateOf('Price is $22/seat.');
    const from = posOf(s0.doc, '$22');
    const s1 = s0.apply(suggestInsertText(s0, from, from + 3, '$24', claude));
    const kinds = listSuggestions(s1.doc).map((x) => `${x.kind}:${x.text}`);
    expect(kinds).toEqual(['delete:$22', 'insert:$24']);
    expect(textIncludingInserts(s1.apply(decideSuggestions(s1, 'all', 'accept')))).toBe('Price is $24/seat.');
    expect(textIncludingInserts(s1.apply(decideSuggestions(s1, 'all', 'reject')))).toBe('Price is $22/seat.');
  });

  it('the Markdown snapshot shows accepted text only, unless asked otherwise', () => {
    const s0 = stateOf('Alpha beta.');
    const at = posOf(s0.doc, ' beta');
    const s1 = s0.apply(suggestInsertText(s0, at, at, ' NEW', maya));
    expect(docToMarkdown(s1.doc.toJSON())).toBe('Alpha beta.\n');
    expect(docToMarkdown(s1.doc.toJSON(), { suggestions: 'accept' })).toBe('Alpha NEW beta.\n');
  });

  it('keeps bold around suggested text inside a bold run', () => {
    const s0 = stateOf('**strong words**');
    const at = posOf(s0.doc, ' words');
    const s1 = s0.apply(suggestInsertText(s0, at, at, ' and bold', maya));
    const accepted = s1.apply(decideSuggestions(s1, 'all', 'accept'));
    expect(docToMarkdown(accepted.doc.toJSON())).toBe('**strong and bold words**\n');
  });

  it('suggests deleting and replacing inline code inside tables without leaving a ghost table', () => {
    const tableMd = [
      '| Category | Cost |',
      '| --- | --- |',
      '| AWS (`ap-southeast-1`) | $200 / mo |',
    ].join('\n');
    const s0 = stateOf(tableMd);
    // Mark the entire table as suggested for deletion, then accept: whole table must go.
    const s1 = s0.apply(suggestDeleteRange(s0, 0, s0.doc.content.size, claude)!);
    const accepted = s1.apply(decideSuggestions(s1, 'all', 'accept'));
    expect(docToMarkdown(accepted.doc.toJSON())).not.toContain('ap-southeast-1');
    expect(accepted.doc.childCount).toBe(1);
    expect(accepted.doc.firstChild!.type.name).toBe('paragraph');
  });
});

/** A headless collaborator: a ProseMirror state bound to its own Y.Doc. */
class Client {
  readonly ydoc: Y.Doc;
  state: EditorState;
  private meta: ReturnType<typeof initProseMirrorDoc>['meta'];

  constructor(update: Uint8Array) {
    this.ydoc = new Y.Doc();
    Y.applyUpdate(this.ydoc, update);
    const init = initProseMirrorDoc(this.ydoc.getXmlFragment(DOC_FRAGMENT), getDocSchema());
    this.meta = init.meta;
    this.state = EditorState.create({ schema: getDocSchema(), doc: init.doc });
  }

  /** Applies a local transaction and writes it to this client's Y.Doc. */
  edit(build: (state: EditorState) => Transaction | null) {
    const tr = build(this.state);
    if (!tr) throw new Error('no change');
    this.state = this.state.apply(tr);
    this.ydoc.transact(() => updateYFragment(this.ydoc, this.ydoc.getXmlFragment(DOC_FRAGMENT), this.state.doc, this.meta), this);
  }

  /** Re-reads the Y.Doc after remote updates arrive. */
  refresh() {
    const init = initProseMirrorDoc(this.ydoc.getXmlFragment(DOC_FRAGMENT), getDocSchema());
    this.meta = init.meta;
    this.state = EditorState.create({ schema: getDocSchema(), doc: init.doc });
  }
}

function sync(a: Client, b: Client) {
  const toB = Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc));
  const toA = Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc));
  Y.applyUpdate(b.ydoc, toB);
  Y.applyUpdate(a.ydoc, toA);
  a.refresh();
  b.refresh();
}

describe('two people suggesting at once over Yjs', () => {
  const start = () => {
    const base = docToYDoc(markdownToDoc('# Plan\n\nWe target a 95% service level.\n\nShip to 38 stores in January.\n'));
    const update = Y.encodeStateAsUpdate(base);
    return [new Client(update), new Client(update)] as const;
  };

  it('suggestions in different blocks both survive, and each can be decided', () => {
    const [mayaClient, claudeClient] = start();
    mayaClient.edit((s) => {
      const at = posOf(s.doc, ' service');
      return suggestInsertText(s, at, at, ' (top 50 SKUs)', maya);
    });
    claudeClient.edit((s) => {
      const from = posOf(s.doc, '38');
      return suggestInsertText(s, from, from + 2, '40', claude);
    });
    sync(mayaClient, claudeClient);

    expect(yDocToDoc(mayaClient.ydoc)).toEqual(yDocToDoc(claudeClient.ydoc));
    const found = listSuggestions(mayaClient.state.doc);
    expect(found.map((x) => `${x.authorName}:${x.kind}:${x.text}`).sort()).toEqual([
      'Claude Code:delete:38',
      'Claude Code:insert:40',
      'Maya:insert: (top 50 SKUs)',
    ]);

    // The owner accepts Claude's change and rejects Maya's, on Maya's copy.
    const claudeIds = found.filter((x) => x.authorId === claude.id).map((x) => x.id);
    const mayaIds = found.filter((x) => x.authorId === maya.id).map((x) => x.id);
    mayaClient.edit((s) => decideSuggestions(s, claudeIds, 'accept'));
    mayaClient.edit((s) => decideSuggestions(s, mayaIds, 'reject'));
    sync(mayaClient, claudeClient);

    const md = docToMarkdown(yDocToDoc(claudeClient.ydoc));
    expect(md).toBe('# Plan\n\nWe target a 95% service level.\n\nShip to 40 stores in January.\n');
    expect(listSuggestions(claudeClient.state.doc)).toEqual([]);
  });

  it('suggestions in the same sentence from both authors both survive', () => {
    const [mayaClient, claudeClient] = start();
    mayaClient.edit((s) => {
      const at = posOf(s.doc, 'We');
      return suggestInsertText(s, at, at, 'Next year, ', maya);
    });
    claudeClient.edit((s) => {
      const from = posOf(s.doc, '95%');
      return suggestInsertText(s, from, from + 3, '97.5%', claude);
    });
    sync(mayaClient, claudeClient);
    expect(yDocToDoc(mayaClient.ydoc)).toEqual(yDocToDoc(claudeClient.ydoc));
    const authors = new Set(listSuggestions(mayaClient.state.doc).map((x) => x.authorName));
    expect(authors).toEqual(new Set(['Maya', 'Claude Code']));
    mayaClient.edit((s) => decideSuggestions(s, 'all', 'accept'));
    sync(mayaClient, claudeClient);
    expect(docToMarkdown(yDocToDoc(claudeClient.ydoc))).toContain('Next year, We target a 97.5% service level.');
  });

  it('overlapping deletions of the same text converge on one author (known limit)', () => {
    const [mayaClient, claudeClient] = start();
    for (const [client, who] of [
      [mayaClient, maya],
      [claudeClient, claude],
    ] as const) {
      client.edit((s) => {
        const from = posOf(s.doc, 'in January');
        return suggestDeleteRange(s, from, from + 'in January'.length, who);
      });
    }
    sync(mayaClient, claudeClient);
    expect(yDocToDoc(mayaClient.ydoc)).toEqual(yDocToDoc(claudeClient.ydoc));
    const deletions = listSuggestions(mayaClient.state.doc).filter((x) => x.kind === 'delete');
    expect(deletions).toHaveLength(1);
    mayaClient.edit((s) => decideSuggestions(s, deletions[0]!.id, 'accept'));
    expect(docToMarkdown(yDocToDoc(mayaClient.ydoc))).toContain('Ship to 38 stores .');
  });

  it('a concurrent direct edit and a suggestion in the same paragraph merge', () => {
    const [mayaClient, claudeClient] = start();
    mayaClient.edit((s) => {
      const at = posOf(s.doc, 'Ship');
      return s.tr.insertText('Plan: ', at);
    });
    claudeClient.edit((s) => {
      const from = posOf(s.doc, 'January');
      return suggestInsertText(s, from, from + 'January'.length, 'February', claude);
    });
    sync(mayaClient, claudeClient);
    expect(yDocToDoc(mayaClient.ydoc)).toEqual(yDocToDoc(claudeClient.ydoc));
    mayaClient.edit((s) => decideSuggestions(s, 'all', 'accept'));
    expect(docToMarkdown(yDocToDoc(mayaClient.ydoc))).toContain('Plan: Ship to 38 stores in February.');
  });
});

describe('suggest mode plugin', () => {
  // A stub view is enough: the plugin only reads state and dispatches.
  function viewFor(md: string, on: boolean) {
    const plugin = suggestModePlugin({ enabled: on, author: maya });
    const view = {
      state: EditorState.create({ schema: getDocSchema(), doc: docNodeFromJSON(markdownToDoc(md)), plugins: [plugin] }),
      dispatch(tr: Transaction) {
        view.state = view.state.apply(tr);
      },
    };
    return { view, plugin };
  }

  it('turns typing into a suggestion while on, and leaves it alone while off', () => {
    const { view, plugin } = viewFor('Hello world', true);
    const at = posOf(view.state.doc, ' world');
    const handled = plugin.props.handleTextInput!.call(plugin, view as never, at, at, '!', () => null as never);
    expect(handled).toBe(true);
    expect(listSuggestions(view.state.doc)[0]).toMatchObject({ kind: 'insert', text: '!' });
    const off = viewFor('Hello world', false);
    expect(off.plugin.props.handleTextInput!.call(off.plugin, off.view as never, at, at, '!', () => null as never)).toBe(false);
  });

  it('Backspace marks the previous character, skipping text already struck', () => {
    const { view, plugin } = viewFor('abc', true);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
    const key = (k: string) => plugin.props.handleKeyDown!.call(plugin, view as never, { key: k } as KeyboardEvent);
    expect(key('Backspace')).toBe(true);
    expect(key('Backspace')).toBe(true);
    const deleted = listSuggestions(view.state.doc).filter((x) => x.kind === 'delete').map((x) => x.text).join('');
    expect(deleted.split('').sort().join('')).toBe('bc');
    expect(view.state.doc.textContent).toBe('abc');
  });
});
