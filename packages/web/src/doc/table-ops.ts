/**
 * Structural table operations for the doc editor: inspecting the active cell's
 * coordinates, moving rows up/down, moving columns left/right, and appending a
 * row at the bottom or a column at the right.
 */

import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import type { Node as PmNode } from '@tiptap/pm/model';

export interface TableContext {
  table: PmNode;
  tablePos: number;
  rowIndex: number;
  colIndex: number;
  rowCount: number;
  colCount: number;
  hasHeaderRow: boolean;
  hasHeaderCol: boolean;
  canMoveRowUp: boolean;
  canMoveRowDown: boolean;
  canMoveColLeft: boolean;
  canMoveColRight: boolean;
  canDeleteRow: boolean;
  canDeleteCol: boolean;
}

/** Locate the active table, row index, and column index from the editor selection. */
export function tableContext(editor: Editor): TableContext | null {
  const { $from } = editor.state.selection;
  let tableDepth = -1;
  let rowDepth = -1;
  let cellDepth = -1;

  for (let d = $from.depth; d > 0; d -= 1) {
    const name = $from.node(d).type.name;
    if (cellDepth === -1 && (name === 'tableCell' || name === 'tableHeader')) cellDepth = d;
    else if (rowDepth === -1 && name === 'tableRow') rowDepth = d;
    else if (name === 'table') {
      tableDepth = d;
      break;
    }
  }
  if (tableDepth === -1 || rowDepth === -1 || cellDepth === -1) return null;

  const table = $from.node(tableDepth);
  const tablePos = $from.before(tableDepth);
  const rowIndex = $from.index(tableDepth);
  const colIndex = $from.index(rowDepth);
  const rowCount = table.childCount;
  const currentRow = table.child(rowIndex);
  const colCount = currentRow.childCount;

  // Only allow swaps when the table has a uniform grid (no merged cells).
  let uniform = true;
  for (let r = 0; r < rowCount; r += 1) {
    const row = table.child(r);
    if (row.childCount !== colCount) {
      uniform = false;
      break;
    }
    for (let c = 0; c < row.childCount; c += 1) {
      const attrs = row.child(c).attrs;
      if ((attrs.colspan ?? 1) !== 1 || (attrs.rowspan ?? 1) !== 1) {
        uniform = false;
        break;
      }
    }
    if (!uniform) break;
  }

  const firstRow = table.child(0);
  const hasHeaderRow =
    firstRow.childCount > 0 &&
    Array.from({ length: firstRow.childCount }, (_, i) => firstRow.child(i)).every(
      (cell) => cell.type.name === 'tableHeader',
    );
  const hasHeaderCol =
    rowCount > 0 &&
    Array.from({ length: rowCount }, (_, r) => table.child(r).child(0)).every(
      (cell) => cell?.type.name === 'tableHeader',
    );

  return {
    table,
    tablePos,
    rowIndex,
    colIndex,
    rowCount,
    colCount,
    hasHeaderRow,
    hasHeaderCol,
    canMoveRowUp: uniform && rowIndex > 0,
    canMoveRowDown: uniform && rowIndex < rowCount - 1,
    canMoveColLeft: uniform && colIndex > 0,
    canMoveColRight: uniform && colIndex < colCount - 1,
    canDeleteRow: rowCount > 1,
    canDeleteCol: colCount > 1,
  };
}

/** Find the document position inside cell (targetRow, targetCol) of a table starting at tablePos. */
function cellTextPos(table: PmNode, tablePos: number, targetRow: number, targetCol: number): number {
  let pos = tablePos + 1; // inside table
  for (let r = 0; r < targetRow; r += 1) {
    pos += table.child(r).nodeSize;
  }
  pos += 1; // inside target row
  const row = table.child(targetRow);
  for (let c = 0; c < targetCol; c += 1) {
    pos += row.child(c).nodeSize;
  }
  // +1 enters cell, +1 enters first paragraph inside cell
  return pos + 2;
}

/** Swap the active row with the row above (-1) or below (+1), keeping cursor in the moved row. */
export function moveTableRow(editor: Editor, direction: -1 | 1): boolean {
  const ctx = tableContext(editor);
  if (!ctx) return false;
  if (direction === -1 && !ctx.canMoveRowUp) return false;
  if (direction === 1 && !ctx.canMoveRowDown) return false;

  const targetRow = ctx.rowIndex + direction;
  const rows: PmNode[] = [];
  for (let r = 0; r < ctx.rowCount; r += 1) rows.push(ctx.table.child(r));
  const moving = rows[ctx.rowIndex]!;
  rows[ctx.rowIndex] = rows[targetRow]!;
  rows[targetRow] = moving;

  const nextTable = ctx.table.type.create(ctx.table.attrs, rows);
  const tr = editor.state.tr.replaceWith(ctx.tablePos, ctx.tablePos + ctx.table.nodeSize, nextTable);
  const cursorPos = Math.min(
    cellTextPos(nextTable, ctx.tablePos, targetRow, ctx.colIndex),
    tr.doc.content.size,
  );
  tr.setSelection(TextSelection.near(tr.doc.resolve(cursorPos)));
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return true;
}

/** Swap the active column with the column to the left (-1) or right (+1), keeping cursor in it. */
export function moveTableColumn(editor: Editor, direction: -1 | 1): boolean {
  const ctx = tableContext(editor);
  if (!ctx) return false;
  if (direction === -1 && !ctx.canMoveColLeft) return false;
  if (direction === 1 && !ctx.canMoveColRight) return false;

  const targetCol = ctx.colIndex + direction;
  const rows: PmNode[] = [];
  for (let r = 0; r < ctx.rowCount; r += 1) {
    const row = ctx.table.child(r);
    const cells: PmNode[] = [];
    for (let c = 0; c < row.childCount; c += 1) cells.push(row.child(c));
    const moving = cells[ctx.colIndex]!;
    cells[ctx.colIndex] = cells[targetCol]!;
    cells[targetCol] = moving;
    rows.push(row.type.create(row.attrs, cells));
  }

  const nextTable = ctx.table.type.create(ctx.table.attrs, rows);
  const tr = editor.state.tr.replaceWith(ctx.tablePos, ctx.tablePos + ctx.table.nodeSize, nextTable);
  const cursorPos = Math.min(
    cellTextPos(nextTable, ctx.tablePos, ctx.rowIndex, targetCol),
    tr.doc.content.size,
  );
  tr.setSelection(TextSelection.near(tr.doc.resolve(cursorPos)));
  editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return true;
}

/** Append a new empty row at the bottom of the active table and move cursor to its first cell. */
export function appendTableRow(editor: Editor): boolean {
  const ctx = tableContext(editor);
  if (!ctx) return false;
  const lastRowPos = cellTextPos(ctx.table, ctx.tablePos, ctx.rowCount - 1, 0);
  return editor
    .chain()
    .focus()
    .setTextSelection(lastRowPos)
    .addRowAfter()
    .run();
}

/** Append a new empty column at the right edge of the active table and move cursor into it. */
export function appendTableColumn(editor: Editor): boolean {
  const ctx = tableContext(editor);
  if (!ctx) return false;
  const lastColPos = cellTextPos(ctx.table, ctx.tablePos, ctx.rowIndex, ctx.colCount - 1);
  return editor
    .chain()
    .focus()
    .setTextSelection(lastColPos)
    .addColumnAfter()
    .run();
}
