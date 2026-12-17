import { describe, it, expect } from 'vitest';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { getDocSchema } from '@open-artifact/doc';
import { slashQueryAt, emojiQueryAt } from '../../src/doc/slash';
import { BLOCK_COMMANDS, matchCommands, rememberCommand, recentCommandIds, suggestedCommands } from '../../src/doc/commands';

const schema = getDocSchema();

/** A state with one block of this text and the caret at its end. */
function typed(text: string, block: 'paragraph' | 'codeBlock' = 'paragraph') {
  const node = schema.nodes[block]!.create(null, text ? schema.text(text) : null);
  const doc = schema.nodes.doc!.create(null, [node]);
  const state = EditorState.create({ doc });
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1 + text.length)));
}

describe('finding a slash command', () => {
  it('opens on a slash at the start of a block', () => {
    expect(slashQueryAt(typed('/'))).toEqual({ from: 1, to: 2, query: '' });
  });

  it('carries the search typed after it', () => {
    expect(slashQueryAt(typed('/head'))).toMatchObject({ from: 1, query: 'head' });
  });

  it('opens after a space mid-sentence', () => {
    expect(slashQueryAt(typed('Add a /tab'))).toMatchObject({ query: 'tab', from: 7 });
  });

  it('stays shut inside a word, like a path or a date', () => {
    expect(slashQueryAt(typed('and/or'))).toBeNull();
    expect(slashQueryAt(typed('12/05'))).toBeNull();
  });

  it('stays shut once a space ends the search', () => {
    expect(slashQueryAt(typed('/head '))).toBeNull();
  });

  it('stays shut in a code block', () => {
    expect(slashQueryAt(typed('/', 'codeBlock'))).toBeNull();
  });
});

describe('searching blocks', () => {
  it('lists everything for an empty search', () => {
    expect(matchCommands('').length).toBeGreaterThan(10);
  });

  it('puts label matches before keyword matches', () => {
    expect(matchCommands('h')[0]?.id).toBe('h1');
    expect(matchCommands('todo').map((c) => c.id)).toEqual(['tasks']);
    expect(matchCommands('list').map((c) => c.id)).toEqual(['bullets', 'numbers', 'tasks', 'toggle']);
  });

  it('finds nothing for nonsense', () => {
    expect(matchCommands('zzz')).toEqual([]);
  });
});

describe('finding an emoji shortcode', () => {
  it('opens after a colon and two letters', () => {
    expect(emojiQueryAt(typed('Ship it :ro'))).toMatchObject({ query: 'ro', from: 9 });
  });

  it('stays shut for times, ratios and a lone colon', () => {
    expect(emojiQueryAt(typed('at 10:30'))).toBeNull();
    expect(emojiQueryAt(typed('Note:'))).toBeNull();
    expect(emojiQueryAt(typed(':r'))).toBeNull();
  });
});

describe('the block menu', () => {
  it('finds new blocks by what people call them', () => {
    expect(matchCommands('callout')[0]?.id).toBe('callout');
    expect(matchCommands('youtube')[0]?.id).toBe('embedVideo');
    expect(matchCommands('latex').map((c) => c.id)).toEqual(['math', 'inlineMath']);
    expect(matchCommands('sub')[0]?.id).toBe('subPage');
  });

  it('gives every command a unique id', () => {
    const ids = BLOCK_COMMANDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('suggests the most recently used first, then the defaults', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(suggestedCommands(recentCommandIds(storage)).map((c) => c.id)).toEqual(['table', 'callout', 'mermaid']);
    rememberCommand('code', storage);
    rememberCommand('h2', storage);
    rememberCommand('code', storage);
    expect(recentCommandIds(storage)).toEqual(['code', 'h2']);
    expect(suggestedCommands(recentCommandIds(storage)).map((c) => c.id)).toEqual(['code', 'h2', 'table']);
  });
});
