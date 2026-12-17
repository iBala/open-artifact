/**
 * Reading what was pasted: Markdown worth converting, and rows from a
 * spreadsheet or a CSV worth turning into a table.
 */

/** Lines that only Markdown would start with. */
const BLOCK_SIGNALS = [
  /^#{1,6}\s+\S/,
  /^\s*[-*+]\s+\[[ xX]\]\s/,
  /^\s*[-*+]\s+\S/,
  /^\s*\d+[.)]\s+\S/,
  /^>\s?\S/,
  /^```/,
  /^\|.*\|\s*$/,
  /^:{2,}[a-z]/,
  /^\$\$\s*$/,
  /^-{3,}\s*$/,
];

const INLINE_SIGNALS = [/\*\*[^*\n]+\*\*/, /\[[^\]\n]+\]\([^)\s]+\)/, /`[^`\n]+`/, /(^|\s)_[^_\n]+_(\s|$)/, /==[^=\n]+==/];

/**
 * True when plain text reads as Markdown: a heading, a list or a fence, or
 * several inline marks. One stray asterisk in an email is not enough.
 */
export function looksLikeMarkdown(text: string): boolean {
  const lines = text.split(/\r?\n/);
  const blockHits = lines.filter((line) => BLOCK_SIGNALS.some((signal) => signal.test(line))).length;
  if (blockHits >= 1 && (lines.length > 1 || /^(#{1,6}\s|```|:::)/.test(text))) return true;
  const inlineHits = INLINE_SIGNALS.filter((signal) => signal.test(text)).length;
  return inlineHits >= 2;
}

const MAX_ROWS = 200;
const MAX_COLUMNS = 20;

/**
 * Rows of cells, when the text is a table: tab-separated from a spreadsheet,
 * or comma-separated with the same number of fields on every line. Null for
 * anything else, prose with commas included.
 */
export function delimitedRows(text: string): string[][] | null {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  if (lines.length < 2 || lines.length > MAX_ROWS) return null;

  if (lines.every((line) => line.includes('\t'))) {
    const rows = lines.map((line) => line.split('\t').map((cell) => cell.trim()));
    return rectangular(rows);
  }

  const rows = lines.map(parseCsvLine);
  if (rows.some((row) => row === null)) return null;
  const parsed = rows as string[][];
  const width = parsed[0]!.length;
  if (width < 2 || !parsed.every((row) => row.length === width)) return null;
  // Prose with commas has long fields; a CSV has short ones.
  if (parsed.some((row) => row.some((cell) => cell.length > 120))) return null;
  return rectangular(parsed);
}

function rectangular(rows: string[][]): string[][] | null {
  const width = Math.max(...rows.map((row) => row.length));
  if (width < 2 || width > MAX_COLUMNS) return null;
  return rows.map((row) => [...row, ...Array<string>(width - row.length).fill('')]);
}

function parseCsvLine(line: string): string[] | null {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]!;
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (char === ',') {
      cells.push(cell.trim());
      cell = '';
    } else cell += char;
  }
  if (quoted) return null;
  cells.push(cell.trim());
  return cells;
}

/** A table node for the editor, with the first row as its header. */
export function tableFromRows(rows: string[][]) {
  const cell = (type: 'tableHeader' | 'tableCell', text: string) => ({
    type,
    content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }],
  });
  return {
    type: 'table',
    content: rows.map((row, index) => ({
      type: 'tableRow',
      content: row.map((text) => cell(index === 0 ? 'tableHeader' : 'tableCell', text)),
    })),
  };
}
