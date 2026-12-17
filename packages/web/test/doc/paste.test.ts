import { describe, it, expect } from 'vitest';
import { delimitedRows, looksLikeMarkdown, tableFromRows } from '../../src/doc/paste';

describe('pasted Markdown', () => {
  it('recognises headings, lists and fences', () => {
    expect(looksLikeMarkdown('# Plan\n\nSome words')).toBe(true);
    expect(looksLikeMarkdown('- one\n- two')).toBe(true);
    expect(looksLikeMarkdown('```ts\nconst a = 1\n```')).toBe(true);
    expect(looksLikeMarkdown(':::callout\nHi\n:::')).toBe(true);
  });

  it('leaves ordinary prose alone', () => {
    expect(looksLikeMarkdown('Thanks for the call today, see you next week.')).toBe(false);
    expect(looksLikeMarkdown('Price is 5*3 = 15')).toBe(false);
    expect(looksLikeMarkdown('One **bold** word')).toBe(false);
  });

  it('takes a single line with several inline marks', () => {
    expect(looksLikeMarkdown('See **this** and [the spec](https://example.com)')).toBe(true);
  });
});

describe('pasted tables', () => {
  it('reads rows from a spreadsheet', () => {
    expect(delimitedRows('Name\tScore\nAda\t9\nBob\t7\n')).toEqual([
      ['Name', 'Score'],
      ['Ada', '9'],
      ['Bob', '7'],
    ]);
  });

  it('reads CSV with quoted commas', () => {
    expect(delimitedRows('city,note\n"Paris, FR",nice\nOslo,"cold ""brr"""')).toEqual([
      ['city', 'note'],
      ['Paris, FR', 'nice'],
      ['Oslo', 'cold "brr"'],
    ]);
  });

  it('ignores prose that happens to have commas', () => {
    expect(delimitedRows('Hello, world\nThis line, has, three commas')).toBeNull();
    expect(delimitedRows('just one line, with a comma')).toBeNull();
  });

  it('makes a table with a header row', () => {
    const table = tableFromRows([
      ['A', 'B'],
      ['1', ''],
    ]);
    expect(table.content[0]?.content[0]?.type).toBe('tableHeader');
    expect(table.content[1]?.content[1]?.content[0]?.content).toEqual([]);
  });
});
