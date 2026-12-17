import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { EditorState } from '@tiptap/pm/state';
import {
  applyMarkdownToYDoc,
  applyOps,
  blockIdsOf,
  decideSuggestions,
  docNodeFromJSON,
  docRevision,
  docToMarkdown,
  docToYDoc,
  getDocSchema,
  listSuggestions,
  markdownToDoc,
  validateOpShape,
  yDocToDoc,
  type ApplyOptions,
  type DocOp,
} from '../src/index.js';

const agent: ApplyOptions['author'] = { id: 'conn_1', kind: 'agent', name: 'Claude Code' };
const direct: ApplyOptions = { mode: 'direct', author: agent };
const suggest: ApplyOptions = { mode: 'suggest', author: agent, threadId: 'thr_1' };

const SOURCE = `<!-- b:aaaa1111 -->
# Plan

<!-- b:bbbb2222 -->
We ship in four weeks.

<!-- b:cccc3333 -->
- one
- two

<!-- b:dddd4444 -->
\`\`\`ts
const x = 1;
\`\`\`
`;

const fresh = () => docToYDoc(markdownToDoc(SOURCE));
const md = (ydoc: Y.Doc, decision: 'accept' | 'reject' = 'reject') =>
  docToMarkdown(yDocToDoc(ydoc), { suggestions: decision });
const ids = (ydoc: Y.Doc) => blockIdsOf(yDocToDoc(ydoc));

/** Accepts or rejects every suggestion in a Y.Doc, as a person in the editor would. */
function decideAll(ydoc: Y.Doc, decision: 'accept' | 'reject'): string {
  const state = EditorState.create({ schema: getDocSchema(), doc: docNodeFromJSON(yDocToDoc(ydoc)) });
  return docToMarkdown(decideSuggestions(state, 'all', decision).doc.toJSON());
}

describe('direct ops', () => {
  it('inserts after a block, at the top, before a block and at the end', () => {
    const ydoc = fresh();
    const result = applyOps(
      ydoc,
      [
        { op: 'insert', after: 'bbbb2222', markdown: 'Middle.' },
        { op: 'insert', after: null, markdown: 'Top.' },
        { op: 'insert', before: 'cccc3333', markdown: 'Before the list.' },
        { op: 'insert', markdown: 'End.' },
      ],
      direct,
    );
    expect(result).toMatchObject({ ok: true, applied: 4, errors: [] });
    const text = md(ydoc);
    expect(text.indexOf('Top.')).toBeLessThan(text.indexOf('# Plan'));
    expect(text.indexOf('Middle.')).toBeGreaterThan(text.indexOf('four weeks'));
    expect(text.indexOf('Before the list.')).toBeLessThan(text.indexOf('- one'));
    expect(text.trim().endsWith('End.')).toBe(true);
  });

  it('replaces a block and keeps its id on the first new block', () => {
    const ydoc = fresh();
    applyOps(ydoc, [{ op: 'replace', id: 'bbbb2222', markdown: 'We ship in **three** weeks.\n\nThen we rest.' }], direct);
    expect(md(ydoc)).toContain('We ship in **three** weeks.');
    expect(ids(ydoc)).toContain('bbbb2222');
    expect(new Set(ids(ydoc)).size).toBe(ids(ydoc).length);
  });

  it('updates attributes, refusing unknown and reserved ones with a reason', () => {
    const ydoc = fresh();
    expect(applyOps(ydoc, [{ op: 'update', id: 'aaaa1111', attrs: { level: 2 } }], direct).ok).toBe(true);
    expect(md(ydoc)).toContain('## Plan');

    const unknown = applyOps(ydoc, [{ op: 'update', id: 'aaaa1111', attrs: { colour: 'red' } }], direct);
    expect(unknown.errors[0]).toMatchObject({ rule: 'unknown_attr', blockId: 'aaaa1111' });
    expect(unknown.errors[0]!.message).toContain('level');

    const reserved = applyOps(ydoc, [{ op: 'update', id: 'aaaa1111', attrs: { blockId: 'zzzz9999' } }], direct);
    expect(reserved.errors[0]!.rule).toBe('reserved_attr');
  });

  it('sets part of a block’s text, or all of it, keeping formatting around it', () => {
    const ydoc = docToYDoc(markdownToDoc('<!-- b:pppp1111 -->\nWe ship in **four** weeks.\n'));
    applyOps(ydoc, [{ op: 'setText', id: 'pppp1111', find: 'four', text: 'three' }], direct);
    expect(md(ydoc)).toContain('We ship in **three** weeks.');
    applyOps(ydoc, [{ op: 'setText', id: 'pppp1111', text: 'Replaced.' }], direct);
    expect(md(ydoc).trim()).toBe('Replaced.');
  });

  it('moves a block after another, or to the top', () => {
    const ydoc = fresh();
    applyOps(ydoc, [{ op: 'move', id: 'aaaa1111', after: 'cccc3333' }], direct);
    expect(ids(ydoc)).toEqual(['bbbb2222', 'cccc3333', 'aaaa1111', 'dddd4444']);
    applyOps(ydoc, [{ op: 'move', id: 'dddd4444', after: null }], direct);
    expect(ids(ydoc)[0]).toBe('dddd4444');
  });

  it('deletes a block', () => {
    const ydoc = fresh();
    applyOps(ydoc, [{ op: 'delete', id: 'cccc3333' }], direct);
    expect(md(ydoc)).not.toContain('- one');
  });

  it('gives new blocks fresh ids even when the Markdown names existing ones', () => {
    const ydoc = fresh();
    applyOps(ydoc, [{ op: 'insert', markdown: '<!-- b:aaaa1111 -->\nA copy.' }], direct);
    expect(ids(ydoc).filter((id) => id === 'aaaa1111')).toHaveLength(1);
  });

  it('drops unsafe links in new Markdown', () => {
    const ydoc = fresh();
    applyOps(ydoc, [{ op: 'insert', markdown: '[click](javascript:alert(1)) here' }], direct);
    expect(md(ydoc)).not.toContain('javascript:');
  });
});

describe('a batch lands whole or not at all', () => {
  it('applies nothing when one op fails, and says which and why', () => {
    const ydoc = fresh();
    const before = md(ydoc);
    const result = applyOps(
      ydoc,
      [
        { op: 'insert', after: 'aaaa1111', markdown: 'Fine.' },
        { op: 'delete', id: 'zzzz9999' },
      ],
      direct,
    );
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual([
      expect.objectContaining({ index: 1, rule: 'unknown_block', blockId: 'zzzz9999', message: expect.stringContaining('read_doc') }),
    ]);
    expect(md(ydoc)).toBe(before);
  });

  it('refuses a stale revision, naming the current one', () => {
    const ydoc = fresh();
    const revision = docRevision(ydoc);
    expect(applyOps(ydoc, [{ op: 'delete', id: 'cccc3333' }], { ...direct, ifRevision: revision }).ok).toBe(true);
    const stale = applyOps(ydoc, [{ op: 'delete', id: 'bbbb2222' }], { ...direct, ifRevision: revision });
    expect(stale.errors[0]!.rule).toBe('stale_revision');
    expect(stale.errors[0]!.message).toContain(docRevision(ydoc));
    expect(md(ydoc)).toContain('four weeks');
  });

  it('returns the revision after the batch', () => {
    const ydoc = fresh();
    const result = applyOps(ydoc, [{ op: 'insert', markdown: 'More.' }], direct);
    expect(result.revision).toBe(docRevision(ydoc));
  });

  it('explains text that is not there, and empty Markdown', () => {
    const ydoc = fresh();
    expect(applyOps(ydoc, [{ op: 'setText', id: 'bbbb2222', find: 'five', text: 'x' }], direct).errors[0]!.rule).toBe('text_not_found');
    expect(applyOps(ydoc, [{ op: 'insert', markdown: '  ' }], direct).errors[0]!.rule).toBe('empty_markdown');
    expect(applyOps(ydoc, [], direct).errors[0]!.rule).toBe('empty_batch');
  });
});

describe('suggest mode', () => {
  it('marks inserted blocks as suggestions linked to the thread', () => {
    const ydoc = fresh();
    const result = applyOps(ydoc, [{ op: 'insert', after: 'bbbb2222', markdown: 'A proposed line.' }], suggest);
    expect(result.ok).toBe(true);
    expect(result.suggestionIds).toHaveLength(1);
    const state = EditorState.create({ schema: getDocSchema(), doc: docNodeFromJSON(yDocToDoc(ydoc)) });
    expect(listSuggestions(state.doc)).toEqual([
      expect.objectContaining({ kind: 'insert', text: 'A proposed line.', authorKind: 'agent', authorName: 'Claude Code', threadId: 'thr_1' }),
    ]);
    // Readers of the snapshot see the accepted text only, until someone decides.
    expect(md(ydoc)).not.toContain('A proposed line.');
  });

  it('accepting or rejecting an inserted block leaves no empty line behind', () => {
    const ydoc = fresh();
    applyOps(ydoc, [{ op: 'insert', after: 'bbbb2222', markdown: 'A proposed line.' }], suggest);
    expect(decideAll(ydoc, 'accept')).toContain('A proposed line.');
    const rejected = decideAll(ydoc, 'reject');
    expect(rejected).not.toContain('A proposed line.');
    expect(markdownToDoc(rejected).content).toHaveLength(4);
  });

  it('proposes a text change as a deletion plus an insertion', () => {
    const ydoc = fresh();
    applyOps(ydoc, [{ op: 'setText', id: 'bbbb2222', find: 'four', text: 'three' }], suggest);
    expect(md(ydoc, 'reject')).toContain('We ship in four weeks.');
    expect(md(ydoc, 'accept')).toContain('We ship in three weeks.');
    expect(decideAll(ydoc, 'accept')).toContain('We ship in three weeks.');
    expect(decideAll(ydoc, 'reject')).toContain('We ship in four weeks.');
  });

  it('proposes deleting and replacing whole blocks', () => {
    const ydoc = fresh();
    applyOps(
      ydoc,
      [
        { op: 'delete', id: 'cccc3333' },
        { op: 'replace', id: 'bbbb2222', markdown: 'We ship in three weeks.' },
      ],
      suggest,
    );
    const accepted = decideAll(ydoc, 'accept');
    expect(accepted).not.toContain('- one');
    expect(accepted).toContain('three weeks');
    expect(accepted).not.toContain('four weeks');
    const rejected = decideAll(ydoc, 'reject');
    expect(rejected).toContain('- one');
    expect(rejected).toContain('four weeks');
    expect(rejected).not.toContain('three weeks');
  });

  it('refuses changes it cannot show as a suggestion, saying what to do instead', () => {
    const ydoc = fresh();
    for (const op of [
      { op: 'move', id: 'aaaa1111', after: null },
      { op: 'update', id: 'aaaa1111', attrs: { level: 2 } },
      { op: 'delete', id: 'dddd4444' },
      { op: 'insert', markdown: '---' },
    ] as DocOp[]) {
      const result = applyOps(ydoc, [op], suggest);
      expect(result.errors[0]!.rule).toBe('cannot_suggest');
      expect(result.errors[0]!.message).toMatch(/comment|direct/);
    }
    expect(md(ydoc)).toBe(md(fresh()));
  });

  it('really removes text when the same author takes back their own suggestion', () => {
    const ydoc = fresh();
    applyOps(ydoc, [{ op: 'setText', id: 'bbbb2222', find: 'weeks', text: 'weeks, maybe' }], suggest);
    applyOps(ydoc, [{ op: 'setText', id: 'bbbb2222', find: 'weeks, maybe', text: '' }], suggest);
    expect(md(ydoc, 'accept')).not.toContain('maybe');
  });
});

describe('alongside people editing', () => {
  it('merges with a concurrent edit in another block', () => {
    const server = fresh();
    const person = new Y.Doc();
    Y.applyUpdate(person, Y.encodeStateAsUpdate(server));

    // The person edits the title while the agent's batch lands on the server.
    applyMarkdownToYDoc(person, md(person).replace('# Plan', '# Launch plan'), 'person');
    applyOps(server, [{ op: 'insert', after: 'bbbb2222', markdown: 'From the agent.' }], suggest);

    Y.applyUpdate(server, Y.encodeStateAsUpdate(person));
    Y.applyUpdate(person, Y.encodeStateAsUpdate(server));
    expect(md(server, 'accept')).toBe(md(person, 'accept'));
    expect(md(server, 'accept')).toContain('# Launch plan');
    expect(md(server, 'accept')).toContain('From the agent.');
  });
});

describe('checking the shape of ops from outside', () => {
  it('names what is missing', () => {
    expect(validateOpShape({ op: 'explode' }, 0)?.message).toContain('insert');
    expect(validateOpShape({ op: 'delete' }, 2)).toMatchObject({ index: 2, rule: 'invalid_op' });
    expect(validateOpShape({ op: 'insert' }, 0)?.message).toContain('markdown');
    expect(validateOpShape({ op: 'move', id: 'aaaa1111' }, 0)?.message).toContain('after');
    expect(validateOpShape({ op: 'delete', id: 'aaaa1111' }, 0)).toBeNull();
  });
});
