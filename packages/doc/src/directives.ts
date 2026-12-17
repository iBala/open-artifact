/**
 * Extended Markdown directives: `:::name{attrs}` containers, `::name{attrs}`
 * leaves and `:name[text]{attrs}` inline marks. The attribute syntax is the
 * remark-directive one: `{key=value other="quoted value"}`.
 */

/** Reads `{a=b c="d e"}` (braces included or not) into a record of strings. */
export function parseAttrs(source: string | undefined | null): Record<string, string> {
  const attrs: Record<string, string> = {};
  if (!source) return attrs;
  const body = source.trim().replace(/^\{/, '').replace(/\}$/, '');
  const pattern = /([a-zA-Z][\w-]*)(?:=(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s"'}]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(body))) {
    const key = match[1]!;
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[key] = value.replace(/\\(.)/g, '$1');
  }
  return attrs;
}

/** Writes attributes back, quoting only where needed. Empty and null values are left out. */
export function formatAttrs(attrs: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, raw] of Object.entries(attrs)) {
    if (raw === null || raw === undefined || raw === '' || raw === false) continue;
    const value = String(raw);
    parts.push(/^[\w.:/@%+-]+$/u.test(value) && !value.includes('}') ? `${key}=${value}` : `${key}="${value.replace(/(["\\])/g, '\\$1')}"`);
  }
  return parts.length ? `{${parts.join(' ')}}` : '';
}

/**
 * The extent of a container directive at the start of `src`: its opening line,
 * the text inside it and the whole raw match. Containers nest; openers and
 * closers pair up like brackets whatever their colon count, so both
 * `:::columns / :::column / ::: / :::` and the deeper-fence style parse.
 */
export function readContainer(
  src: string,
  name: string,
): { attrs: Record<string, string>; inner: string; raw: string } | null {
  const open = new RegExp(`^(:{3,})${name}(\\{[^\\n]*\\})?[ \\t]*(?:\\n|$)`).exec(src);
  if (!open) return null;
  const lines = src.slice(open[0].length).split('\n');
  let depth = 1;
  let fence: string | null = null;
  const inner: string[] = [];
  let consumed = open[0].length;
  for (const line of lines) {
    consumed += line.length + 1;
    const code = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (code) {
      const marker = code[1]!;
      if (fence === null) fence = marker[0]!.repeat(marker.length);
      else if (marker.startsWith(fence)) fence = null;
    }
    if (fence === null) {
      if (/^:{3,}[a-zA-Z]/.test(line)) depth += 1;
      else if (/^:{3,}[ \t]*$/.test(line)) {
        depth -= 1;
        if (depth === 0) {
          return {
            attrs: parseAttrs(open[2]),
            inner: inner.join('\n'),
            raw: src.slice(0, Math.min(consumed, src.length)),
          };
        }
      }
    }
    inner.push(line);
  }
  return null;
}

/** A leaf directive `::name{attrs}` on its own line at the start of `src`. */
export function readLeaf(src: string, name: string): { attrs: Record<string, string>; raw: string } | null {
  const match = new RegExp(`^::${name}(\\{[^\\n]*\\})?[ \\t]*(?:\\n|$)`).exec(src);
  if (!match) return null;
  return { attrs: parseAttrs(match[1]), raw: match[0] };
}

/** Index of the next line in `src` that opens this directive, for marked's `start`. */
export function startOf(src: string, prefix: RegExp): number {
  const match = prefix.exec(src);
  return match ? match.index + (match[0].startsWith('\n') ? 1 : 0) : -1;
}

/** Colons for a container holding `innerDepth` levels of containers, so nesting stays readable. */
export function fenceFor(innerDepth: number): string {
  return ':'.repeat(3 + innerDepth);
}

// ---------------------------------------------------------------------------
// Embeds: only these hosts are ever framed, each through a known embed URL.
// ---------------------------------------------------------------------------

export interface EmbedTarget {
  provider: string;
  /** The URL put in the iframe. Always https, always on the provider's embed host. */
  src: string;
  /** Height over width, for the frame. */
  aspect: number;
}

/** Google's own web hosts, by country: google.com, google.de, google.co.uk, google.com.au. */
const GOOGLE_HOSTS = /^(www\.|maps\.)?google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/;

/** decodeURIComponent that gives back '' for malformed input, such as a lone '%'. */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return '';
  }
}

const PROVIDERS: Array<{ provider: string; test: (u: URL) => string | null; aspect: number }> = [
  {
    provider: 'YouTube',
    aspect: 9 / 16,
    test: (u) => {
      const host = u.hostname.replace(/^www\./, '');
      let id: string | null = null;
      if (host === 'youtu.be') id = u.pathname.slice(1);
      else if (host === 'youtube.com' || host === 'm.youtube.com') {
        id = u.searchParams.get('v') ?? (/^\/(?:embed|shorts|live)\/([\w-]+)/.exec(u.pathname)?.[1] ?? null);
      } else if (host === 'youtube-nocookie.com') id = /^\/embed\/([\w-]+)/.exec(u.pathname)?.[1] ?? null;
      return id && /^[\w-]{6,20}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null;
    },
  },
  {
    provider: 'Vimeo',
    aspect: 9 / 16,
    test: (u) => {
      if (!/(^|\.)vimeo\.com$/.test(u.hostname)) return null;
      const id = /\/(\d{5,12})(?:$|\/|\?)/.exec(u.pathname + '/')?.[1];
      return id ? `https://player.vimeo.com/video/${id}` : null;
    },
  },
  {
    provider: 'Loom',
    aspect: 9 / 16,
    test: (u) => {
      if (!/(^|\.)loom\.com$/.test(u.hostname)) return null;
      const id = /\/(?:share|embed)\/([0-9a-f]{16,40})/.exec(u.pathname)?.[1];
      return id ? `https://www.loom.com/embed/${id}` : null;
    },
  },
  {
    provider: 'Figma',
    aspect: 0.6,
    test: (u) =>
      /(^|\.)figma\.com$/.test(u.hostname) && /^\/(file|design|proto|board)\//.test(u.pathname)
        ? `https://www.figma.com/embed?embed_host=open-artifact&url=${encodeURIComponent(u.href)}`
        : null,
  },
  {
    provider: 'Google Maps',
    aspect: 0.6,
    test: (u) => {
      // Google's own hosts only. A pattern like google.<anything> also
      // matched google.evil.com, which would then be framed as a map.
      const isMaps =
        (GOOGLE_HOSTS.test(u.hostname) && u.pathname.startsWith('/maps')) || u.hostname === 'maps.google.com';
      if (!isMaps) return null;
      if (u.pathname.startsWith('/maps/embed')) return `https://www.google.com${u.pathname}${u.search}`;
      const query = u.searchParams.get('q') ?? safeDecode(/\/place\/([^/]+)/.exec(u.pathname)?.[1] ?? '');
      return query ? `https://maps.google.com/maps?q=${encodeURIComponent(query.replace(/\+/g, ' '))}&output=embed` : null;
    },
  },
  {
    provider: 'Google Docs',
    aspect: 0.75,
    test: (u) => {
      if (u.hostname !== 'docs.google.com') return null;
      const m = /^\/(spreadsheets|presentation|document)\/d\/([\w-]{20,})/.exec(u.pathname);
      if (!m) return null;
      const kind = m[1]!;
      const suffix = kind === 'presentation' ? 'embed' : 'preview';
      return `https://docs.google.com/${kind}/d/${m[2]}/${suffix}`;
    },
  },
  {
    provider: 'X',
    aspect: 1,
    test: (u) => {
      if (!/^(www\.)?(twitter|x)\.com$/.test(u.hostname)) return null;
      const id = /\/status\/(\d{5,25})/.exec(u.pathname)?.[1];
      return id ? `https://platform.twitter.com/embed/Tweet.html?id=${id}` : null;
    },
  },
  {
    provider: 'GitHub Gist',
    aspect: 0.6,
    test: (u) => {
      if (u.hostname !== 'gist.github.com') return null;
      const m = /^\/([\w-]+)\/([0-9a-f]{8,40})\/?$/.exec(u.pathname);
      return m ? `https://gist.github.com/${m[1]}/${m[2]}.pibb` : null;
    },
  },
  {
    provider: 'CodePen',
    aspect: 0.6,
    test: (u) => {
      if (u.hostname !== 'codepen.io') return null;
      const m = /^\/([\w-]+)\/(?:pen|embed)\/(\w+)/.exec(u.pathname);
      return m ? `https://codepen.io/${m[1]}/embed/${m[2]}?default-tab=result` : null;
    },
  },
  {
    provider: 'Miro',
    aspect: 0.6,
    test: (u) => {
      if (u.hostname !== 'miro.com') return null;
      const id = /^\/app\/(?:board|live-embed)\/([\w=-]+)/.exec(u.pathname)?.[1];
      return id ? `https://miro.com/app/live-embed/${id}/` : null;
    },
  },
  {
    provider: 'Typeform',
    aspect: 0.75,
    test: (u) => {
      if (!/(^|\.)typeform\.com$/.test(u.hostname)) return null;
      const id = /^\/to\/(\w+)/.exec(u.pathname)?.[1];
      return id ? `https://form.typeform.com/to/${id}` : null;
    },
  },
  {
    provider: 'Spotify',
    aspect: 0.3,
    test: (u) => {
      if (u.hostname !== 'open.spotify.com') return null;
      const m = /^\/(?:embed\/)?(track|album|playlist|episode|show|artist)\/(\w+)/.exec(u.pathname);
      return m ? `https://open.spotify.com/embed/${m[1]}/${m[2]}` : null;
    },
  },
];

/** The embed for a URL, or null when it is not a known provider (show a bookmark instead). */
export function embedFor(url: unknown): EmbedTarget | null {
  if (typeof url !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  for (const entry of PROVIDERS) {
    const src = entry.test(parsed);
    // The last word: whatever a builder made, it is framed only if it is
    // https on a host in EMBED_FRAME_HOSTS.
    if (src && isFramableEmbedSrc(src)) return { provider: entry.provider, src, aspect: entry.aspect };
  }
  return null;
}

export const EMBED_PROVIDERS = PROVIDERS.map((p) => p.provider);

/** Hosts an embed's iframe may point at. Kept in step with the builders above. */
export const EMBED_FRAME_HOSTS = [
  'www.youtube-nocookie.com',
  'player.vimeo.com',
  'www.loom.com',
  'www.figma.com',
  'maps.google.com',
  'www.google.com',
  'docs.google.com',
  'platform.twitter.com',
  'gist.github.com',
  'codepen.io',
  'miro.com',
  'form.typeform.com',
  'open.spotify.com',
];

/** True when a URL is https on one of EMBED_FRAME_HOSTS: the only frames an embed may hold. */
export function isFramableEmbedSrc(src: string): boolean {
  try {
    const u = new URL(src);
    return u.protocol === 'https:' && (EMBED_FRAME_HOSTS as readonly string[]).includes(u.hostname);
  } catch {
    return false;
  }
}
