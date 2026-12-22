/**
 * Slide text: a small Markdown subset, one paragraph per line.
 *
 *   **bold**  *italic*  ~~strike~~  `code`  <u>underline</u>
 *   [words](https://…)  [words]{accent}
 *   - bullet (two spaces per level)    1. numbered
 */

import { COLOR_TOKENS, isSafeHref } from './schema.js';

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  href?: string;
  /** A theme colour name or #rrggbb. */
  color?: string;
}

export interface Para {
  kind: 'p' | 'bullet' | 'number';
  /** Nesting, from 0. */
  level: number;
  /** For a numbered line, its number. */
  number?: number;
  runs: Run[];
}

const COLOR = new RegExp(`^(?:${COLOR_TOKENS.join('|')}|#[0-9a-fA-F]{6})$`);
type Marks = Omit<Run, 'text'>;

export function parseText(source: string): Para[] {
  const counters: number[] = [];
  return source.replace(/\r\n?/g, '\n').split('\n').map((line) => {
    const item = /^(\s*)(?:([-+*•])|(\d{1,3})[.)])\s+(.*)$/.exec(line);
    if (!item) {
      counters.length = 0;
      return { kind: 'p', level: 0, runs: parseInline(line.trim()) };
    }
    const level = Math.min(4, Math.floor(item[1]!.replace(/\t/g, '  ').length / 2));
    counters.length = Math.min(counters.length, level + 1);
    if (item[2]) {
      counters.length = Math.min(counters.length, level);
      return { kind: 'bullet', level, runs: parseInline(item[4]!) };
    }
    counters[level] = counters[level] === undefined ? Number(item[3]) : counters[level]! + 1;
    return { kind: 'number', level, number: counters[level]!, runs: parseInline(item[4]!) };
  });
}

export function parseInline(source: string): Run[] {
  const runs: Run[] = [];
  walk(source, {}, runs);
  return runs;
}

function push(runs: Run[], text: string, marks: Marks): void {
  if (!text) return;
  const last = runs[runs.length - 1];
  if (last && sameMarks(last, marks)) last.text += text;
  else runs.push({ text, ...marks });
}

const MARKS = ['bold', 'italic', 'underline', 'strike', 'code', 'href', 'color'] as const;
function sameMarks(a: Marks, b: Marks): boolean {
  return MARKS.every((m) => (a[m] ?? false) === (b[m] ?? false));
}

function walk(source: string, marks: Marks, out: Run[]): void {
  let plain = '';
  const flush = () => {
    push(out, plain, marks);
    plain = '';
  };
  const wrapped = (open: string, at: number): number => {
    const start = at + open.length;
    if (source[start] === undefined || /\s/.test(source[start]!)) return -1;
    let end = start;
    for (;;) {
      end = source.indexOf(open, end);
      if (end < 0) return -1;
      const escaped = source[end - 1] === '\\';
      // "*a **b***": a single star closes only where it is not part of a double.
      const doubled = open === '*' && (source[end + 1] === '*' || source[end - 1] === '*') && !(source[end - 1] === '*' && source[end - 2] === '*' && source[end + 1] !== '*');
      if (end > start && !escaped && !doubled && !/\s/.test(source[end - 1]!)) return end;
      end += open.length;
    }
  };
  for (let i = 0; i < source.length; ) {
    const ch = source[i]!;
    if (ch === '\\' && /[\\*_`[\]{}~<.+-]/.test(source[i + 1] ?? '')) {
      plain += source[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const end = source.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        push(out, source.slice(i + 1, end), { ...marks, code: true });
        i = end + 1;
        continue;
      }
    }
    if (source.startsWith('<u>', i)) {
      const end = source.indexOf('</u>', i);
      if (end > 0) {
        flush();
        walk(source.slice(i + 3, end), { ...marks, underline: true }, out);
        i = end + 4;
        continue;
      }
    }
    const pair = source.startsWith('**', i) ? (['**', { bold: true }] as const) : source.startsWith('~~', i) ? (['~~', { strike: true }] as const) : ch === '*' ? (['*', { italic: true }] as const) : null;
    if (pair) {
      let end = wrapped(pair[0], i);
      // "**a *b***": the outer pair closes at the last two stars.
      while (pair[0] === '**' && end > 0 && source[end + 2] === '*') end += 1;
      if (end > 0) {
        flush();
        walk(source.slice(i + pair[0].length, end), { ...marks, ...pair[1] }, out);
        i = end + pair[0].length;
        continue;
      }
    }
    if (ch === '[') {
      const link = /^\[((?:\\.|[^\]\\])*)\](?:\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)|\{([#\w]+)\})/.exec(source.slice(i));
      if (link) {
        flush();
        if (link[2] !== undefined) walk(link[1]!, isSafeHref(link[2]) ? { ...marks, href: link[2] } : marks, out);
        else walk(link[1]!, COLOR.test(link[3]!) ? { ...marks, color: link[3]! } : marks, out);
        i += link[0].length;
        continue;
      }
    }
    plain += ch;
    i += 1;
  }
  flush();
}

/** Back to source, for the in-place editor and importers. */
export function textOf(paras: Para[]): string {
  return paras
    .map((p) => {
      const lead = p.kind === 'p' ? '' : `${'  '.repeat(p.level)}${p.kind === 'bullet' ? '-' : `${p.number ?? 1}.`} `;
      const body = inlineOf(p.runs);
      return lead + (p.kind === 'p' ? body.replace(/^(\d+)([.)]\s)/, '$1\\$2').replace(/^([-+])(\s)/, '\\$1$2') : body);
    })
    .join('\n');
}

export function inlineOf(runs: Run[]): string {
  return runs
    .map((run) => {
      const lead = /^\s*/.exec(run.text)![0];
      const core = run.text.trim();
      if (!core) return run.text;
      const tail = run.text.slice(lead.length + core.length);
      let out = run.code && !core.includes('`') ? `\`${core}\`` : core.replace(/[\\*`[\]]|~~|<(?=\/?u>)/g, (m) => m.replace(/./g, '\\$&'));
      if (run.strike) out = `~~${out}~~`;
      if (run.italic) out = `*${out}*`;
      if (run.bold) out = `**${out}**`;
      if (run.underline) out = `<u>${out}</u>`;
      if (run.href) out = `[${out}](${run.href})`;
      if (run.color && !run.href) out = `[${out}]{${run.color}}`;
      return lead + out + tail;
    })
    .join('');
}

export function plainOf(paras: Para[]): string {
  return paras.map((p) => p.runs.map((r) => r.text).join('')).join('\n');
}
