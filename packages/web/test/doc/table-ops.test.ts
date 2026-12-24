// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { docExtensions } from '@open-artifact/doc';
import {
  appendTableColumn,
  appendTableRow,
  moveTableColumn,
  moveTableRow,
  tableContext,
} from '../../src/doc/table-ops';

function makeTableEditor() {
  const editor = new Editor({
    extensions: docExtensions(),
    content: {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Phase' }] }] },
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Owner' }] }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Plan' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Alice' }] }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Build' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bob' }] }] },
              ],
            },
          ],
        },
      ],
    },
  });
  return editor;
}

function tableTexts(editor: Editor): string[][] {
  const table = editor.state.doc.child(0);
  const out: string[][] = [];
  for (let r = 0; r < table.childCount; r += 1) {
    const row = table.child(r);
    const cells: string[] = [];
    for (let c = 0; c < row.childCount; c += 1) cells.push(row.child(c).textContent);
    out.push(cells);
  }
  return out;
}

describe('table-ops', () => {
  it('moves rows up and down while preserving cell contents and bounds', () => {
    const editor = makeTableEditor();
    try {
      // Place cursor in row 2 ("Build"), col 0.
      const buildPos = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n').indexOf('Build');
      expect(buildPos).toBeGreaterThan(0);
      editor.commands.setTextSelection(editor.state.doc.content.size - 10);
      const before = tableContext(editor);
      expect(before?.rowIndex).toBe(2);
      expect(before?.canMoveRowUp).toBe(true);
      expect(before?.canMoveRowDown).toBe(false);

      expect(moveTableRow(editor, -1)).toBe(true);
      expect(tableTexts(editor)).toEqual([
        ['Phase', 'Owner'],
        ['Build', 'Bob'],
        ['Plan', 'Alice'],
      ]);

      expect(moveTableRow(editor, 1)).toBe(true);
      expect(tableTexts(editor)).toEqual([
        ['Phase', 'Owner'],
        ['Plan', 'Alice'],
        ['Build', 'Bob'],
      ]);
    } finally {
      editor.destroy();
    }
  });

  it('moves columns left and right cleanly', () => {
    const editor = makeTableEditor();
    try {
      editor.commands.setTextSelection(4); // row 0, col 0 ("Phase")
      const ctx = tableContext(editor);
      expect(ctx?.colIndex).toBe(0);
      expect(ctx?.canMoveColLeft).toBe(false);
      expect(ctx?.canMoveColRight).toBe(true);

      expect(moveTableColumn(editor, 1)).toBe(true);
      expect(tableTexts(editor)).toEqual([
        ['Owner', 'Phase'],
        ['Alice', 'Plan'],
        ['Bob', 'Build'],
      ]);
    } finally {
      editor.destroy();
    }
  });

  it('appends a new row at the bottom and a new column at the right', () => {
    const editor = makeTableEditor();
    try {
      editor.commands.setTextSelection(4);
      expect(appendTableRow(editor)).toBe(true);
      expect(tableTexts(editor)).toHaveLength(4);

      expect(appendTableColumn(editor)).toBe(true);
      expect(tableTexts(editor)[0]).toHaveLength(3);
    } finally {
      editor.destroy();
    }
  });
});
