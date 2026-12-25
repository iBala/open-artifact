/**
 * A1 coordinate math, range parsing, Excel sheet-name quoting, and formula
 * reference shifting (for copy/fill, row/col insert/delete, and sheet rename).
 */

export interface CellCoord {
  row: number; // 0-indexed
  col: number; // 0-indexed
}

export interface CellRange {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

const A1_RE = /^(\$?)([A-Z]{1,3})(\$?)(\d{1,7})$/i;
const SHEET_INVALID_RE = /[:\\/?*[\]]/;

export function colToLetters(col: number): string {
  let n = col + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function lettersToCol(letters: string): number {
  let col = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i += 1) {
    col = col * 26 + (upper.charCodeAt(i) - 64);
  }
  return col - 1;
}

export function coordToA1(row: number, col: number, absRow = false, absCol = false): string {
  return `${absCol ? '$' : ''}${colToLetters(col)}${absRow ? '$' : ''}${row + 1}`;
}

export function parseA1(ref: string): (CellCoord & { absRow: boolean; absCol: boolean }) | null {
  const m = A1_RE.exec(ref.trim());
  if (!m) return null;
  const row = Number(m[4]) - 1;
  const col = lettersToCol(m[2]!);
  if (row < 0 || col < 0) return null;
  return { row, col, absCol: m[1] === '$', absRow: m[3] === '$' };
}

export function cellKey(row: number, col: number): string {
  return `${row}:${col}`;
}

export function parseCellKey(key: string): CellCoord | null {
  const idx = key.indexOf(':');
  if (idx <= 0) return null;
  const row = Number(key.slice(0, idx));
  const col = Number(key.slice(idx + 1));
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0) return null;
  return { row, col };
}

export function parseRange(input: string): CellRange | null {
  const parts = input.trim().split(':');
  if (parts.length === 1) {
    const c = parseA1(parts[0]!);
    if (!c) return null;
    return { startRow: c.row, startCol: c.col, endRow: c.row, endCol: c.col };
  }
  if (parts.length === 2) {
    const a = parseA1(parts[0]!);
    const b = parseA1(parts[1]!);
    if (!a || !b) return null;
    return {
      startRow: Math.min(a.row, b.row),
      startCol: Math.min(a.col, b.col),
      endRow: Math.max(a.row, b.row),
      endCol: Math.max(a.col, b.col),
    };
  }
  return null;
}

export function rangeToA1(range: CellRange): string {
  const a = coordToA1(range.startRow, range.startCol);
  if (range.startRow === range.endRow && range.startCol === range.endCol) return a;
  return `${a}:${coordToA1(range.endRow, range.endCol)}`;
}

export function isValidSheetName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= 31 && !SHEET_INVALID_RE.test(trimmed);
}

export function quoteSheetName(name: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) return name;
  return `'${name.replace(/'/g, "''")}'`;
}

/**
 * Shift relative cell references in a formula by (dRow, dCol) — used for copy/fill.
 * Respects `$` absolute anchors and skips quoted string literals.
 */
export function shiftFormula(formula: string, dRow: number, dCol: number): string {
  if (!formula.startsWith('=') || (dRow === 0 && dCol === 0)) return formula;
  return transformFormulaRefs(formula, (ref) => {
    const nextRow = ref.absRow ? ref.row : ref.row + dRow;
    const nextCol = ref.absCol ? ref.col : ref.col + dCol;
    if (nextRow < 0 || nextCol < 0) return '#REF!';
    return coordToA1(nextRow, nextCol, ref.absRow, ref.absCol);
  });
}

/**
 * Shift references in a formula when `count` rows or columns are inserted at `atIndex`
 * (or deleted when `count < 0`) on `targetSheetName`.
 */
export function shiftFormulaForStructure(
  formula: string,
  axis: 'row' | 'col',
  atIndex: number,
  delta: number,
  currentSheetName: string,
  targetSheetName: string,
): string {
  if (!formula.startsWith('=') || delta === 0) return formula;
  return transformFormulaRefs(formula, (ref) => {
    const refSheet = ref.sheetName ?? currentSheetName;
    if (refSheet.toLowerCase() !== targetSheetName.toLowerCase()) return null;

    let row = ref.row;
    let col = ref.col;
    if (axis === 'row') {
      if (delta > 0 && row >= atIndex) row += delta;
      else if (delta < 0) {
        const delEnd = atIndex + Math.abs(delta);
        if (row >= atIndex && row < delEnd) return '#REF!';
        if (row >= delEnd) row += delta;
      }
    } else {
      if (delta > 0 && col >= atIndex) col += delta;
      else if (delta < 0) {
        const delEnd = atIndex + Math.abs(delta);
        if (col >= atIndex && col < delEnd) return '#REF!';
        if (col >= delEnd) col += delta;
      }
    }
    return coordToA1(row, col, ref.absRow, ref.absCol);
  });
}

/** Rewrite cross-sheet references when a sheet is renamed. */
export function rewriteSheetNameInFormula(formula: string, oldName: string, newName: string): string {
  if (!formula.startsWith('=') || oldName.toLowerCase() === newName.toLowerCase()) return formula;
  const quoted = quoteSheetName(newName);
  // Match either `'Old Name'!` or bare `OldName!` outside double-quoted string literals.
  let out = '';
  let i = 0;
  let inStr = false;
  while (i < formula.length) {
    const ch = formula[i]!;
    if (ch === '"') {
      inStr = !inStr;
      out += ch;
      i += 1;
      continue;
    }
    if (!inStr) {
      if (ch === "'") {
        // Parse quoted sheet name ending with '!
        let j = i + 1;
        let name = '';
        while (j < formula.length) {
          if (formula[j] === "'" && formula[j + 1] === "'") {
            name += "'";
            j += 2;
          } else if (formula[j] === "'") {
            break;
          } else {
            name += formula[j];
            j += 1;
          }
        }
        if (formula[j] === "'" && formula[j + 1] === '!') {
          if (name.toLowerCase() === oldName.toLowerCase()) {
            out += `${quoted}!`;
          } else {
            out += formula.slice(i, j + 2);
          }
          i = j + 2;
          continue;
        }
      }
      // Bare identifier followed by !
      const bareMatch = /^([A-Za-z_][A-Za-z0-9_.]*)!/.exec(formula.slice(i));
      if (bareMatch) {
        const prev = i > 0 ? formula[i - 1]! : '';
        if (!/[A-Za-z0-9_.]/.test(prev)) {
          if (bareMatch[1]!.toLowerCase() === oldName.toLowerCase()) {
            out += `${quoted}!`;
          } else {
            out += bareMatch[0];
          }
          i += bareMatch[0].length;
          continue;
        }
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

interface RefToken {
  sheetName: string | null;
  row: number;
  col: number;
  absRow: boolean;
  absCol: boolean;
}

/**
 * Walks a formula outside double-quoted strings and lets `replacer` rewrite
 * every A1 cell reference (including those prefixed by `Sheet!` or `'My Sheet'!`).
 */
function transformFormulaRefs(
  formula: string,
  replacer: (ref: RefToken) => string | null,
): string {
  let out = '';
  let i = 0;
  let inStr = false;
  let activeSheet: string | null = null;
  let activeSheetExpiresAt = -1;

  while (i < formula.length) {
    const ch = formula[i]!;
    if (ch === '"') {
      inStr = !inStr;
      out += ch;
      i += 1;
      continue;
    }
    if (inStr) {
      out += ch;
      i += 1;
      continue;
    }

    // Check for quoted sheet prefix `'Sheet Name'!`
    if (ch === "'") {
      let j = i + 1;
      let name = '';
      while (j < formula.length) {
        if (formula[j] === "'" && formula[j + 1] === "'") {
          name += "'";
          j += 2;
        } else if (formula[j] === "'") {
          break;
        } else {
          name += formula[j];
          j += 1;
        }
      }
      if (formula[j] === "'" && formula[j + 1] === '!') {
        activeSheet = name;
        activeSheetExpiresAt = j + 2;
        out += formula.slice(i, j + 2);
        i = j + 2;
        continue;
      }
    }

    // Check for bare sheet prefix `Sheet1!`
    const prev = i > 0 ? formula[i - 1]! : '';
    if (!/[A-Za-z0-9_.$]/.test(prev)) {
      const bareSheet = /^([A-Za-z_][A-Za-z0-9_.]*)!/.exec(formula.slice(i));
      if (bareSheet) {
        activeSheet = bareSheet[1]!;
        activeSheetExpiresAt = i + bareSheet[0].length;
        out += bareSheet[0];
        i += bareSheet[0].length;
        continue;
      }
    }

    // Check for A1 cell reference (not followed by '(' which would be a function name)
    if (!/[A-Za-z0-9_.]/.test(prev) || prev === ':' || prev === '!') {
      const refMatch = /^(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(])/i.exec(formula.slice(i));
      if (refMatch) {
        const col = lettersToCol(refMatch[2]!);
        const row = Number(refMatch[4]) - 1;
        if (row >= 0 && col >= 0 && col < 16384) {
          const sheetName = i === activeSheetExpiresAt || (prev === ':' && activeSheet !== null) ? activeSheet : null;
          const replaced = replacer({
            sheetName,
            row,
            col,
            absCol: refMatch[1] === '$',
            absRow: refMatch[3] === '$',
          });
          out += replaced ?? refMatch[0];
          i += refMatch[0].length;
          if (formula[i] !== ':') {
            activeSheet = null;
            activeSheetExpiresAt = -1;
          }
          continue;
        }
      }
    }

    if (ch !== ':') {
      activeSheet = null;
      activeSheetExpiresAt = -1;
    }
    out += ch;
    i += 1;
  }

  return out;
}
