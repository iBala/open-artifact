/**
 * Doc Markdown for places that only understand standard Markdown.
 *
 * A doc's Markdown uses our directives (`:::callout{…}`, `::toc`, `@[name](email)`
 * and friends). Anything outside Open Artifact would show those as stray
 * punctuation, so this turns each into the closest plain Markdown: a callout
 * becomes a quote, a toggle a bold line with its content, an embed a link.
 * Code blocks are left exactly as they are.
 */

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const CONTAINER_OPEN = /^\s*(:{3,})([a-z][a-z-]*)\s*(\{.*\})?\s*$/i;
const CONTAINER_CLOSE = /^\s*(:{3,})\s*$/;
const LEAF = /^\s*::([a-z][a-z-]*)\s*(\{.*\})?\s*$/i;

/** Reads `{key=value key="quoted value"}` into an object. */
export function directiveAttributes(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  const inner = raw.trim().replace(/^\{/, '').replace(/\}$/, '');
  for (const match of inner.matchAll(/([a-zA-Z][\w-]*)=(?:"([^"]*)"|'([^']*)'|(\S+))/g)) {
    out[match[1]!] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return out;
}

interface Open {
  name: string;
  attrs: Record<string, string>;
  depth: number;
}

export function toPlainMarkdown(source: string): string {
  const out: string[] = [];
  const stack: Open[] = [];
  let fence: string | null = null;
  const quoteDepth = () => stack.filter((open) => open.name === 'callout').length;
  const prefix = () => '> '.repeat(quoteDepth());

  for (const line of source.replace(/\r\n?/g, '\n').split('\n')) {
    const fenceMatch = line.match(FENCE);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (fence === null) fence = marker[0]!.repeat(marker.length);
      else if (marker.startsWith(fence)) fence = null;
      out.push(prefix() + line);
      continue;
    }
    if (fence !== null) {
      out.push(prefix() + line);
      continue;
    }

    const close = line.match(CONTAINER_CLOSE);
    if (close && stack.length > 0) {
      stack.pop();
      out.push('');
      continue;
    }
    const open = line.match(CONTAINER_OPEN);
    if (open) {
      const name = open[2]!.toLowerCase();
      const attrs = directiveAttributes(open[3]);
      stack.push({ name, attrs, depth: open[1]!.length });
      if (name === 'callout') {
        const emoji = attrs.emoji ? `${attrs.emoji} ` : '';
        if (emoji) out.push(`${prefix()}${emoji}`.trimEnd());
      } else if (name === 'toggle' && attrs.title) {
        out.push(`${prefix()}**${attrs.title}**`, prefix().trimEnd());
      }
      continue;
    }
    const leaf = line.match(LEAF);
    if (leaf) {
      const name = leaf[1]!.toLowerCase();
      const attrs = directiveAttributes(leaf[2]);
      const plain = leafToMarkdown(name, attrs);
      if (plain) out.push(prefix() + plain);
      continue;
    }

    out.push(prefix() + plainInline(line));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** The nearest plain Markdown for a leaf block, or null for one that means nothing outside the app. */
function leafToMarkdown(name: string, attrs: Record<string, string>): string | null {
  const label = (text: string) => text.replace(/([[\]])/g, '\\$1');
  switch (name) {
    case 'embed':
    case 'bookmark': {
      const url = attrs.url ?? '';
      return /^https?:\/\//.test(url) ? `[${label(attrs.title || url)}](${url})` : null;
    }
    case 'image':
      return attrs.src ? `![${label(attrs.alt ?? '')}](${attrs.src})` : null;
    case 'video':
    case 'audio':
    case 'file':
    case 'pdf':
      return attrs.src ? `[${label(attrs.name || attrs.caption || name)}](${attrs.src})` : null;
    case 'doc':
    case 'page':
      // A link to another doc by id; outside the app only its title means anything.
      return attrs.title ? label(attrs.title) : null;
    default:
      // ::toc, ::artifact and the rest have no plain equivalent.
      return null;
  }
}

/** `@[Name](email)` reads as the name, `@date(…)` as the date and `:color[text]{…}` as the text. */
function plainInline(line: string): string {
  return line
    .replace(/@\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/@date\(([^)]+)\)/g, '$1')
    .replace(/:color\[((?:[^[\]\\]|\\.)+)\]\{[^}\n]*\}/g, '$1');
}
