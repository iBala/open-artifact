import { describe, it, expect } from 'vitest';
import { docOpSchema, docOpsSchema, validateOpShape } from '../src/index.js';

/** The doc ops, defined once in Zod: the schema decides, the validator explains. */

describe('the doc op schema', () => {
  it('accepts every op in its documented shape', () => {
    const ops = [
      { op: 'insert', after: null, markdown: 'Hi' },
      { op: 'insert', before: 'aaaa1111', markdown: 'Hi' },
      { op: 'replace', id: 'aaaa1111', markdown: 'Hi' },
      { op: 'update', id: 'aaaa1111', attrs: { level: 2 } },
      { op: 'setText', id: 'aaaa1111', find: 'a', text: 'b' },
      { op: 'move', id: 'aaaa1111', after: null },
      { op: 'delete', id: 'aaaa1111' },
    ];
    expect(docOpsSchema.safeParse(ops).success).toBe(true);
    for (const [index, op] of ops.entries()) expect(validateOpShape(op, index)).toBeNull();
  });

  it('refuses what the schema refuses, with a message that says what to send', () => {
    expect(docOpSchema.safeParse({ op: 'insert', markdown: 5 }).success).toBe(false);
    expect(validateOpShape({ op: 'insert', markdown: 5 }, 3)).toMatchObject({ index: 3, rule: 'invalid_op' });
    expect(validateOpShape({ op: 'setText', id: 'aaaa1111' }, 0)?.message).toContain('text');
    expect(validateOpShape({ op: 'update', id: 'aaaa1111', attrs: 'big' }, 0)?.message).toContain('attrs');
  });

  it('gives a plain answer for a shape the explainer has no words for', () => {
    // Passes the hand checks (after is present) but not the schema (it must be a string or null).
    expect(validateOpShape({ op: 'move', id: 'aaaa1111', after: 7 }, 0)).toMatchObject({ rule: 'invalid_op' });
  });
});
