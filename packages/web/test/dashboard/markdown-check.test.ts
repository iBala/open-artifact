/**
 * The editor's stand-in for the doc package's Markdown parser: nothing is
 * reported dropped until the real parser has loaded, then it answers exactly
 * as the doc package does (the server always checks with the real one).
 */

import { describe, expect, it } from 'vitest';
import { parseMarkdown as real } from '@open-artifact/doc';
import { loadMarkdownParser, markdownParserReady, parseMarkdown } from '../../src/dashboard/editor/markdown-check';

describe('the lazy Markdown check', () => {
  it('passes Markdown until the parser loads, then reports what the doc parser reports', async () => {
    const unsafe = '[click](javascript:alert(1))';
    expect(markdownParserReady()).toBe(false);
    expect(parseMarkdown(unsafe)).toMatchObject({ droppedLinks: 0, droppedImages: 0 });
    await loadMarkdownParser();
    expect(markdownParserReady()).toBe(true);
    expect(parseMarkdown(unsafe).droppedLinks).toBe(real(unsafe).droppedLinks);
    expect(parseMarkdown(unsafe).droppedLinks).toBeGreaterThan(0);
  });
});
