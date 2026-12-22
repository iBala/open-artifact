/** Decks to and from Markdown. */

import type { DeckOp } from './ops.js';
import { isAssetSrc, plainWords, safeParseDeck, slideTitle, type Deck, type Element, type Slide } from './schema.js';
import { formatValue } from './chart.js';

const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim();
/** Slide-only marks have no Markdown form: keep the words. */
const plainMarks = (text: string) => text.replace(/\[((?:\\.|[^\]\\])*)\]\{[#\w]+\}/g, '$1').replace(/<\/?u>/g, '');

function table(rows: string[][]): string {
  const width = Math.max(...rows.map((r) => r.length));
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => cell(plainMarks(r[i] ?? ''))).join(' | ')} |`;
  return [line(rows[0]!), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)].join('\n');
}

function elementMarkdown(el: Element): string {
  switch (el.type) {
    case 'text':
    case 'shape': {
      const text = plainMarks(el.props.text).trim();
      if (!text) return '';
      if (el.role === 'heading_1' || el.role === 'heading_2') return `### ${plainWords(text)}`;
      if (el.role === 'quote') return text.split('\n').map((l) => `> ${l}`).join('\n');
      // Each slide line is a paragraph; Markdown needs a gap between them.
      return text.replace(/\n(?!\s*(?:[-+*]|\d+[.)])\s)/g, '\n\n');
    }
    case 'image':
      return el.props.src ? `![${el.props.alt.replace(/[[\]]/g, '')}](${el.props.src})` : '';
    case 'table':
      return table(el.props.header ? el.props.rows : [el.props.rows[0]!.map(() => ''), ...el.props.rows]);
    case 'chart':
      return table([['', ...el.props.series.map((s) => s.name)], ...el.props.categories.map((c, i) => [c, ...el.props.series.map((s) => (s.values[i] == null ? '' : formatValue(s.values[i]!, el.props.format)))])]);
    case 'stat':
      return `**${el.props.value}** ${[el.props.label, el.props.delta].filter(Boolean).join(', ')}`.trim();
    case 'code':
      return `\`\`\`${el.props.language ?? ''}\n${el.props.code}\n\`\`\``;
    case 'line':
      return '';
  }
}

export function slideToMarkdown(slide: Slide, number: number): string {
  const title = slideTitle(slide);
  // Reading order is top to bottom, then left to right, not the drawing order.
  const body = [...slide.elements]
    .filter((el) => el.role !== 'title')
    .sort((a, b) => Math.round(a.frame.y / 60) - Math.round(b.frame.y / 60) || a.frame.x - b.frame.x)
    .map(elementMarkdown)
    .filter(Boolean);
  return [`## ${title || `Slide ${number}`}`, ...body].join('\n\n');
}

export function deckToMarkdown(deck: Deck, options: { notes?: boolean } = {}): string {
  const slides = deck.slides.map((slide, i) => {
    const text = slideToMarkdown(slide, i + 1);
    return options.notes && slide.notes.trim() ? `${text}\n\nNotes: ${slide.notes.trim()}` : text;
  });
  return `${[`# ${deck.title}`, ...(deck.meta.description ? [deck.meta.description] : []), slides.join('\n\n---\n\n')].join('\n\n')}\n`;
}

// --- the stored snapshot ---------------------------------------------------------

const FENCE = 'oa-deck';

/** What artifacts.content holds: the deck to read, then the deck itself. */
export function deckSnapshot(deck: Deck): string {
  const json = JSON.stringify(deck);
  const longest = Math.max(2, ...(json.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  return `${deckToMarkdown(deck)}\n${fence}${FENCE}\n${json}\n${fence}\n`;
}

export function deckFromSnapshot(content: string): Deck | null {
  const match = /(?:^|\n)(`{3,})oa-deck\n([\s\S]*?)\n\1\s*$/.exec(content);
  if (!match) return null;
  try {
    const parsed = safeParseDeck(JSON.parse(match[2]!));
    return parsed.success ? (parsed.data as Deck) : null;
  } catch {
    return null;
  }
}

/** The deck as somebody who can only view may have it: no notes, suggestions or skipped slides. */
export function viewerDeck(deck: Deck): Deck {
  return { ...deck, suggestions: [], slides: deck.slides.filter((s) => !s.hidden).map((s) => ({ ...s, notes: '' })) };
}

// --- from Markdown ------------------------------------------------------------------

type Block = { kind: 'heading'; level: number; text: string } | { kind: 'text'; lines: string[] } | { kind: 'code'; language: string; code: string } | { kind: 'table'; rows: string[][] } | { kind: 'quote'; text: string } | { kind: 'image'; alt: string; src: string } | { kind: 'notes'; text: string } | { kind: 'break' };

function blocksOf(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let text: string[] = [];
  const flush = () => {
    if (text.length) out.push({ kind: 'text', lines: text });
    text = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const fence = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i += 1; i < lines.length && !lines[i]!.trim().startsWith(fence[1]!); i += 1) code.push(lines[i]!);
      out.push({ kind: 'code', language: fence[2]!, code: code.join('\n') });
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      flush();
      out.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]! });
      continue;
    }
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      flush();
      out.push({ kind: 'break' });
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      flush();
      const row = (l: string) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
      const rows = [row(line)];
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]!); i += 1) rows.push(row(lines[i]!));
      i -= 1;
      out.push({ kind: 'table', rows });
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const quote = [line.replace(/^\s*>\s?/, '')];
      while (/^\s*>/.test(lines[i + 1] ?? '')) quote.push(lines[(i += 1)]!.replace(/^\s*>\s?/, ''));
      out.push({ kind: 'quote', text: quote.join('\n').trim() });
      continue;
    }
    const notes = /^\s*(?:<!--\s*)?(?:speaker\s+)?notes?:\s*(.*)$/i.exec(line);
    if (notes) {
      flush();
      const rest = [notes[1]!];
      while (i + 1 < lines.length && !/^(#{1,6}\s|---+\s*$)/.test(lines[i + 1]!)) rest.push(lines[(i += 1)]!);
      out.push({ kind: 'notes', text: rest.join('\n').replace(/-->\s*$/, '').trim() });
      continue;
    }
    const image = /^\s*!\[([^\]]*)\]\(([^)\s]+)[^)]*\)\s*$/.exec(line);
    if (image) {
      flush();
      out.push({ kind: 'image', alt: image[1]!, src: image[2]! });
      continue;
    }
    if (line.trim()) text.push(line.replace(/^(\s*)[*+]\s/, '$1- ').trimEnd());
    else if (text.length && (lines[i + 1] ?? '').trim()) flush();
  }
  flush();
  return out;
}

/** Lines a slide's body holds at a comfortable size. */
const MAX_LINES = 9;

export interface MarkdownDeck {
  title: string;
  ops: DeckOp[];
  /** Images left out because they are not files stored here. */
  skippedImages: string[];
}

/**
 * Slides from a Markdown outline: "#" titles the deck, each "##" (or a line
 * of ---) starts a slide, and what follows picks the layout.
 */
export function deckFromMarkdown(markdown: string, fallbackTitle = 'Untitled deck'): MarkdownDeck {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(markdown.replace(/\r\n?/g, '\n'));
  const blocks = blocksOf(front && /^\w[\w-]*:/m.test(front[1]!) ? markdown.replace(/\r\n?/g, '\n').slice(front[0].length) : markdown);
  const skippedImages: string[] = [];
  const slides: Array<{ title: string; level: number; blocks: Block[] }> = [];
  // Without any "##", every "#" is a slide.
  const splitAt = blocks.some((b) => b.kind === 'heading' && b.level === 2) ? 2 : 1;
  for (const block of blocks) {
    if (block.kind === 'heading' && block.level <= splitAt) {
      const open = slides[slides.length - 1];
      if (open && !open.title && !open.blocks.length) Object.assign(open, { title: block.text, level: block.level });
      else slides.push({ title: block.text, level: block.level, blocks: [] });
    } else if (block.kind === 'break') slides.push({ title: '', level: 2, blocks: [] });
    else {
      if (!slides.length) slides.push({ title: '', level: 2, blocks: [] });
      slides[slides.length - 1]!.blocks.push(block);
    }
  }
  const used = slides.filter((s) => s.title || s.blocks.length);
  const title = plainWords(used.find((s) => s.level === 1 && s.title)?.title ?? used.find((s) => s.title)?.title ?? '') || fallbackTitle;
  const ops: DeckOp[] = [];
  used.forEach((slide, index) => {
    const notes = slide.blocks.flatMap((b) => (b.kind === 'notes' ? [b.text] : [])).join('\n\n');
    const rest = slide.blocks.filter((b) => {
      if (b.kind !== 'image' || isAssetSrc(b.src)) return b.kind !== 'notes';
      skippedImages.push(b.src);
      return false;
    });
    const words = rest.filter((b): b is Block & { kind: 'text' } => b.kind === 'text').flatMap((b) => b.lines);
    const add = (layout: string, content: Record<string, unknown>, last = true) =>
      ops.push({ op: 'add_slide', layout, content: Object.fromEntries(Object.entries(content).filter(([, v]) => v !== '' && v !== undefined)), ...(notes && last ? { notes } : {}) } as DeckOp);

    if (index === 0 && slide.level === 1 && splitAt === 2) return add('title', { title: slide.title, subtitle: words.join('\n') });
    if (slide.level === 1 && splitAt === 2 && rest.every((b) => b.kind === 'text') && words.length <= 2) return add('section', { title: slide.title, subtitle: words.join('\n') });
    const quote = rest.find((b) => b.kind === 'quote');
    if (quote?.kind === 'quote' && rest.length <= 2 && !slide.title) return add('quote', { quote: quote.text, attribution: words.join(' ').replace(/^[-–—]+\s*/, '') });

    const heads = rest.filter((b) => b.kind === 'heading');
    if ((heads.length === 2 || heads.length === 3) && rest[0]?.kind === 'heading' && rest.every((b) => b.kind === 'heading' || b.kind === 'text')) {
      const parts: Array<{ head: string; body: string[] }> = [];
      for (const b of rest) {
        if (b.kind === 'heading') parts.push({ head: b.text, body: [] });
        else if (b.kind === 'text') parts[parts.length - 1]!.body.push(...b.lines);
      }
      if (parts.length === 2) return add('comparison', { title: slide.title, heading_1: parts[0]!.head, body: parts[0]!.body.join('\n'), heading_2: parts[1]!.head, body_2: parts[1]!.body.join('\n') });
      return add('three_column', { title: slide.title, ...Object.fromEntries(parts.map((p, i) => [['body', 'body_2', 'body_3'][i]!, [`**${plainWords(p.head)}**`, ...p.body].join('\n')])) });
    }
    const visual = rest.find((b) => b.kind === 'table' || b.kind === 'code' || b.kind === 'image');
    const lines = rest.flatMap((b) => (b.kind === 'text' ? b.lines : b.kind === 'heading' ? [`**${plainWords(b.text)}**`] : b.kind === 'quote' ? b.text.split('\n').map((l) => `*${l}*`) : []));
    const element = (b: Block) =>
      b.kind === 'table'
        ? { type: 'table', props: { rows: b.rows.slice(0, 60).map((r) => r.slice(0, 20)) } }
        : b.kind === 'code'
          ? { type: 'code', props: { code: b.code, ...(b.language ? { language: b.language } : {}) } }
          : b.kind === 'image'
            ? { type: 'image', props: { src: b.src, alt: b.alt, fit: 'contain' } }
            : null;
    if (visual?.kind === 'image' && lines.length) add('image_right', { title: slide.title, body: lines.join('\n'), image: { type: 'image', props: { src: visual.src, alt: visual.alt } } });
    else if (visual && lines.length <= 1) add('visual', { title: slide.title, visual: element(visual), caption: lines[0] ?? '' });
    else {
      const first = lines.slice(0, MAX_LINES);
      add('title_content', { title: slide.title, body: first.join('\n') }, lines.length <= MAX_LINES && !visual);
      for (let at = MAX_LINES; at < lines.length; at += MAX_LINES) add('title_content', { title: `${slide.title} (continued)`, body: lines.slice(at, at + MAX_LINES).join('\n') }, at + MAX_LINES >= lines.length && !visual);
      if (visual) add('visual', { title: slide.title, visual: element(visual) });
    }
    for (const more of rest) if (more !== visual && element(more)) add('visual', { title: slide.title, visual: element(more) }, false);
  });
  return { title, ops, skippedImages: [...new Set(skippedImages)] };
}

