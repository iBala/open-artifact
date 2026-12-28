/**
 * How the doc's richer blocks look and behave while editing: callouts with a
 * clickable emoji, toggles that fold, live contents, framed embeds, link cards,
 * media with captions, resizable images, maths and Mermaid previews, and code
 * with a language picker.
 *
 * The blocks themselves live in @open-artifact/doc, headless, so the server
 * reads and writes the same document. These only draw them in the browser.
 */

import { withBase } from '../base-path';
import { flash } from './flash';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react';
import type { NodeViewRenderer } from '@tiptap/core';
import type katex from 'katex';
import { CALLOUT_COLORS, embedFor, embedPagePath, isSafeMediaSrc } from '@open-artifact/doc';
import { endpoints } from '../api';
import { useRouter } from '../router';
import { EmojiPicker } from './EmojiPicker';
import { observeMermaidTheme, renderMermaid } from './mermaid-render';
import { artifactContentPath, artifactPath, imageSrc, isAssetPath, webUrl } from './safe-urls';

type View = (props: NodeViewProps) => ReactNode;
const view = (component: View): (() => NodeViewRenderer) => () => ReactNodeViewRenderer(component);

// ---------------------------------------------------------------------------
// Callout
// ---------------------------------------------------------------------------

function CalloutView({ node, updateAttributes, editor }: NodeViewProps) {
  const [picking, setPicking] = useState(false);
  const color = CALLOUT_COLORS.includes(node.attrs.color as never) ? (node.attrs.color as string) : 'blue';
  return (
    <NodeViewWrapper className="oa-callout" data-color={color}>
      <span className="oa-callout-emoji" contentEditable={false}>
        <button
          type="button"
          aria-label="Change the callout’s emoji"
          disabled={!editor.isEditable}
          onClick={() => setPicking((open) => !open)}
        >
          {(node.attrs.emoji as string | null) || '💡'}
        </button>
        {picking && (
          <EmojiPicker
            onPick={(emoji) => {
              updateAttributes({ emoji });
              setPicking(false);
            }}
            onClose={() => setPicking(false)}
          />
        )}
      </span>
      <NodeViewContent className="oa-callout-body" />
    </NodeViewWrapper>
  );
}

// ---------------------------------------------------------------------------
// Toggle
// ---------------------------------------------------------------------------

function ToggleView({ node, updateAttributes, editor, getPos }: NodeViewProps) {
  const [open, setOpen] = useState(true);
  const level = Number(node.attrs.level ?? 0);
  const title = (node.attrs.title as string | null) ?? '';
  return (
    <NodeViewWrapper className="oa-toggle" data-open={open ? 'true' : 'false'} data-level={level || undefined}>
      <div className="oa-toggle-head" contentEditable={false}>
        <button
          type="button"
          className="oa-toggle-chevron"
          aria-expanded={open}
          aria-label={open ? 'Fold' : 'Unfold'}
          onClick={() => setOpen((value) => !value)}
        >
          ▸
        </button>
        <input
          className={`oa-toggle-title${level ? ` oa-toggle-title-h${level}` : ''}`}
          value={title}
          readOnly={!editor.isEditable}
          placeholder={level ? `Toggle heading ${level}` : 'Toggle'}
          aria-label="Toggle title"
          onChange={(event) => updateAttributes({ title: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              setOpen(true);
              // Into the body, where the writing goes.
              const pos = getPos();
              if (typeof pos === 'number') editor.chain().focus(pos + 2).run();
            }
          }}
        />
      </div>
      <NodeViewContent className="oa-toggle-body" hidden={!open} />
    </NodeViewWrapper>
  );
}

// ---------------------------------------------------------------------------
// Table of contents
// ---------------------------------------------------------------------------

interface LiveHeading {
  level: number;
  text: string;
  pos: number;
}

export function liveHeadings(editor: NodeViewProps['editor']): LiveHeading[] {
  const found: LiveHeading[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      // The first heading is the doc's title, not a section.
      if (pos > 0) found.push({ level: Number(node.attrs.level ?? 1), text: node.textContent, pos });
      return false;
    }
    if (node.type.name === 'toggle' && Number(node.attrs.level ?? 0) > 0) {
      found.push({ level: Number(node.attrs.level), text: String(node.attrs.title ?? ''), pos });
    }
    return node.type.name === 'doc' || node.type.name === 'columns' || node.type.name === 'column' || node.type.name === 'toggle';
  });
  return found.filter((heading) => heading.text.trim());
}

function TocView({ editor }: NodeViewProps) {
  const [headings, setHeadings] = useState(() => liveHeadings(editor));
  useEffect(() => {
    const update = () => setHeadings(liveHeadings(editor));
    editor.on('update', update);
    return () => {
      editor.off('update', update);
    };
  }, [editor]);
  const top = Math.min(...headings.map((h) => h.level), 3);
  return (
    <NodeViewWrapper className="oa-toc" contentEditable={false}>
      {headings.length === 0 ? (
        <p className="oa-toc-empty">Add headings and they will be listed here.</p>
      ) : (
        <ul>
          {headings.map((heading) => (
            <li key={heading.pos} data-level={heading.level - top + 1}>
              <button type="button" onClick={() => scrollToPos(editor, heading.pos)}>
                {heading.text}
              </button>
            </li>
          ))}
        </ul>
      )}
    </NodeViewWrapper>
  );
}

export function scrollToPos(editor: NodeViewProps['editor'], pos: number) {
  const dom = editor.view.nodeDOM(pos);
  if (dom instanceof HTMLElement) {
    dom.scrollIntoView({ behavior: 'smooth', block: 'start' });
    flash(dom);
  }
}


// ---------------------------------------------------------------------------
// Embeds and bookmarks
// ---------------------------------------------------------------------------

function EmbedView({ node }: NodeViewProps) {
  const url = webUrl(node.attrs.url);
  const target = url ? embedFor(url) : null;
  if (!url || !target) return <BookmarkCard url={String(node.attrs.url ?? '')} />;
  return (
    <NodeViewWrapper className="oa-embed-block" contentEditable={false} data-drag-handle="">
      <div className="oa-embed" style={{ ['--ratio' as string]: `${(target.aspect * 100).toFixed(2)}%` }}>
        <iframe
          src={withBase(embedPagePath(url))}
          title={target.provider}
          loading="lazy"
          sandbox="allow-scripts allow-same-origin allow-popups allow-presentation allow-forms"
          allow="fullscreen; encrypted-media; picture-in-picture"
        />
      </div>
      <a className="oa-embed-caption" href={url} target="_blank" rel="noopener noreferrer nofollow">
        <span aria-hidden="true">⧉</span> {target.provider} · {hostOf(url)}
      </a>
    </NodeViewWrapper>
  );
}

function BookmarkView({ node }: NodeViewProps) {
  return (
    <BookmarkCard
      url={String(node.attrs.url ?? '')}
      title={node.attrs.title as string | null}
      description={node.attrs.description as string | null}
    />
  );
}

function BookmarkCard({ url, title, description }: { url: string; title?: string | null; description?: string | null }) {
  // Only http(s) becomes a link: a live doc reaches others before the server
  // can clean it, so a javascript: address must never get an href.
  const href = webUrl(url);
  if (!href) {
    return (
      <NodeViewWrapper className="oa-bookmark-block" contentEditable={false}>
        <span className="oa-bookmark oa-bookmark-invalid">
          <span className="oa-bookmark-title">{title || 'Link removed'}</span>
          <span className="oa-bookmark-desc">This address isn’t a web link, so it isn’t opened.</span>
        </span>
      </NodeViewWrapper>
    );
  }
  return (
    <NodeViewWrapper className="oa-bookmark-block" contentEditable={false}>
      <a className="oa-bookmark" href={href} target="_blank" rel="noopener noreferrer nofollow">
        <span className="oa-bookmark-title">{title || hostOf(url)}</span>
        {description && <span className="oa-bookmark-desc">{description}</span>}
        <span className="oa-bookmark-url">🌐 {hostOf(url)}</span>
      </a>
    </NodeViewWrapper>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

// ---------------------------------------------------------------------------
// Links to docs, sub-pages and embedded artifacts
// ---------------------------------------------------------------------------

/** Title and address of a doc, fetched once per id and shared between cards. */
const known = new Map<string, Promise<{ slug: string; title: string; type: string } | null>>();

/** A dashboard in a doc draws live, read-only; its code loads only when one is embedded. */
const EmbeddedDashboard = lazy(() => import('../dashboard/page/EmbeddedDashboard'));
const EmbeddedDeck = lazy(() => import('../deck/EmbeddedDeck'));
function lookUp(id: string) {
  let found = known.get(id);
  if (!found) {
    found = endpoints
      .artifactById(id)
      .then((artifact) => ({ slug: artifact.slug, title: artifact.title, type: artifact.type }))
      .catch(() => null);
    known.set(id, found);
  }
  return found;
}

function useLinked(id: string, fallbackTitle: string | null) {
  const [linked, setLinked] = useState<{ slug: string; title: string; type: string } | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    if (!id) setLinked(null);
    else void lookUp(id).then((found) => live && setLinked(found));
    return () => {
      live = false;
    };
  }, [id]);
  return { linked, title: linked?.title ?? fallbackTitle ?? (linked === null ? 'A doc you can’t open' : 'Loading…') };
}

function DocLinkView({ node }: NodeViewProps) {
  const id = String(node.attrs.id ?? '');
  const { linked, title } = useLinked(id, node.attrs.title as string | null);
  const sub = node.type.name === 'subPage';
  const { navigate } = useRouter();
  const to = (linked && artifactPath(linked.slug)) || undefined;
  return (
    <NodeViewWrapper className="oa-doclink-block" contentEditable={false}>
      <a
        className={`oa-doclink${linked ? '' : ' oa-doclink-missing'}`}
        data-kind={node.type.name}
        href={to && withBase(to)}
        onClick={(event) => {
          if (!to || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
          event.preventDefault();
          navigate(to);
        }}
      >
        <span className="oa-doclink-icon" aria-hidden="true">
          {sub ? '▤' : '↗'}
        </span>
        <span>{title}</span>
      </a>
    </NodeViewWrapper>
  );
}

function ArtifactEmbedView({ node, updateAttributes, editor }: NodeViewProps) {
  const id = String(node.attrs.id ?? '');
  const { linked, title } = useLinked(id, null);
  const height = Number(node.attrs.height ?? 420);
  const contentPath = artifactContentPath(node.attrs.slug ?? linked?.slug);
  const linkedPath = linked ? artifactPath(linked.slug) : null;
  return (
    <NodeViewWrapper className="oa-artifact-embed" contentEditable={false}>
      {linked?.type === 'dashboard' ? (
        <Suspense fallback={<p className="oa-embed-missing">Loading…</p>}>
          <EmbeddedDashboard artifactId={id} slug={linked.slug} title={linked.title} live height={height} />
        </Suspense>
      ) : linked?.type === 'deck' ? (
        <Suspense fallback={<p className="oa-embed-missing">Loading…</p>}>
          <EmbeddedDeck artifactId={id} />
        </Suspense>
      ) : contentPath ? (
        <iframe src={contentPath} title={title} style={{ height }} sandbox="allow-scripts allow-popups allow-forms" loading="lazy" />
      ) : (
        <p className="oa-embed-missing">{linked === undefined ? 'Loading…' : 'This artifact isn’t available to you.'}</p>
      )}
      <div className="oa-embed-caption">
        <span aria-hidden="true">⧉</span>
        {linkedPath ? <a href={withBase(linkedPath)}>{title}</a> : <span>{title}</span>}
        {editor.isEditable && linked?.type !== 'deck' && (
          <span className="oa-embed-size">
            <button type="button" onClick={() => updateAttributes({ height: Math.max(200, height - 120) })} aria-label="Shorter">
              −
            </button>
            <button type="button" onClick={() => updateAttributes({ height: Math.min(1600, height + 120) })} aria-label="Taller">
              +
            </button>
          </span>
        )}
      </div>
    </NodeViewWrapper>
  );
}

// ---------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------

function MediaView({ node, updateAttributes, editor }: NodeViewProps) {
  const src = String(node.attrs.src ?? '');
  const name = String(node.attrs.name ?? 'File');
  const caption = (node.attrs.caption as string | null) ?? '';
  if (!isSafeMediaSrc(src)) return <NodeViewWrapper />;
  let body: ReactNode;
  switch (node.type.name) {
    case 'video':
      body = <video src={withBase(src)} controls preload="metadata" />;
      break;
    case 'audio':
      body = <audio src={withBase(src)} controls preload="metadata" />;
      break;
    case 'pdf':
      // Only this instance's own files are framed (no sandbox attribute: Chrome
      // will not show a PDF in a sandboxed frame; the asset route sends its own
      // CSP sandbox header). A PDF elsewhere
      // is a link: framing any https page would let a collaborator put a
      // look-alike sign-in page inside the doc.
      if (!isAssetPath(src)) {
        return (
          <NodeViewWrapper className="oa-file-block" contentEditable={false}>
            <a className="oa-file" href={src} target="_blank" rel="noopener noreferrer nofollow">
              <span aria-hidden="true">📄</span> {name}
            </a>
          </NodeViewWrapper>
        );
      }
      body = <iframe className="oa-pdf" src={withBase(src)} title={name} loading="lazy" referrerPolicy="no-referrer" />;
      break;
    default:
      return (
        <NodeViewWrapper className="oa-file-block" contentEditable={false}>
          <a className="oa-file" href={withBase(src)} download={name}>
            <span aria-hidden="true">📎</span> {name}
            {node.attrs.size ? <span className="oa-file-size">{formatSize(Number(node.attrs.size))}</span> : null}
          </a>
        </NodeViewWrapper>
      );
  }
  return (
    <NodeViewWrapper className="oa-media" contentEditable={false}>
      {body}
      <Caption value={caption} editable={editor.isEditable} onChange={(value) => updateAttributes({ caption: value || null })} />
    </NodeViewWrapper>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function Caption({ value, editable, onChange }: { value: string; editable: boolean; onChange: (value: string) => void }) {
  if (!editable) return value ? <figcaption>{value}</figcaption> : null;
  return (
    <input
      className="oa-caption"
      value={value}
      placeholder="Add a caption"
      aria-label="Caption"
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

// ---------------------------------------------------------------------------
// Images: resize, align and caption
// ---------------------------------------------------------------------------

const ALIGNMENTS = [
  { value: 'left', label: 'Align left', glyph: '⇤' },
  { value: 'center', label: 'Centre', glyph: '↔' },
  { value: 'right', label: 'Align right', glyph: '⇥' },
  { value: 'full', label: 'Full width', glyph: '⬌' },
] as const;

function ImageView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const frame = useRef<HTMLDivElement>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const align = (node.attrs.align as string | null) ?? 'center';
  const width = dragWidth ?? (typeof node.attrs.width === 'number' ? node.attrs.width : null);
  const editable = editor.isEditable;
  const safeSrc = imageSrc(node.attrs.src);
  // A drag still in progress when the image goes away (deleted by someone
  // else, the doc closed) must not leave its window listeners behind.
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);

  const startResize = (event: React.PointerEvent, side: 1 | -1) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = frame.current?.getBoundingClientRect().width ?? 400;
    const max = frame.current?.parentElement?.getBoundingClientRect().width ?? 760;
    let latest = startWidth;
    const move = (e: PointerEvent) => {
      // Centred images grow from both sides, so the pointer moves half as far.
      const delta = (e.clientX - startX) * side * (align === 'center' ? 2 : 1);
      latest = Math.round(Math.min(max, Math.max(80, startWidth + delta)));
      setDragWidth(latest);
    };
    const detach = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      stopDrag.current = null;
    };
    const cancel = () => {
      detach();
      setDragWidth(null);
    };
    const up = () => {
      detach();
      setDragWidth(null);
      updateAttributes({ width: latest, align: align === 'full' ? 'center' : align });
    };
    stopDrag.current?.();
    stopDrag.current = detach;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  };

  return (
    <NodeViewWrapper className={`oa-image${selected ? ' is-selected' : ''}`} data-align={align} data-drag-handle="">
      <div ref={frame} className="oa-image-frame" style={width && align !== 'full' ? { width } : undefined}>
        {safeSrc ? <img src={safeSrc} alt={String(node.attrs.alt ?? '')} draggable={false} /> : <span className="oa-image-missing">Image removed: its address isn’t safe to show.</span>}
        {editable && (
          <>
            <span className="oa-image-handle oa-image-handle-left" onPointerDown={(e) => startResize(e, -1)} aria-hidden="true" />
            <span className="oa-image-handle oa-image-handle-right" onPointerDown={(e) => startResize(e, 1)} aria-hidden="true" />
            <div className="oa-image-tools" contentEditable={false}>
              {ALIGNMENTS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={align === option.value ? 'is-on' : undefined}
                  aria-label={option.label}
                  title={option.label}
                  onClick={() => updateAttributes({ align: option.value, width: option.value === 'full' ? null : node.attrs.width })}
                >
                  {option.glyph}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      <Caption
        value={(node.attrs.title as string | null) ?? ''}
        editable={editable}
        onChange={(value) => updateAttributes({ title: value || null })}
      />
    </NodeViewWrapper>
  );
}

// ---------------------------------------------------------------------------
// Maths
// ---------------------------------------------------------------------------

type KatexModule = typeof katex;
let katexModule: KatexModule | null = null;
let katexPromise: Promise<KatexModule> | null = null;

function loadKatex(): Promise<KatexModule> {
  if (katexModule) return Promise.resolve(katexModule);
  if (!katexPromise) {
    katexPromise = Promise.all([
      import('katex'),
      // @ts-expect-error Vite bundles dynamic CSS imports without a .d.ts shim.
      import('katex/dist/katex.min.css'),
    ]).then(([mod]) => {
      katexModule = mod.default;
      return katexModule;
    });
  }
  return katexPromise;
}

function renderLatexWith(katex: KatexModule, latex: string, displayMode: boolean): string {
  return katex.renderToString(latex || '\\square', { displayMode, throwOnError: false, strict: 'ignore', trust: false });
}

function MathView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const display = node.type.name === 'blockMath';
  const latex = String(node.attrs.latex ?? '');
  const [editing, setEditing] = useState(false);
  const [katex, setKatex] = useState<KatexModule | null>(() => katexModule);

  useEffect(() => {
    if (katex) return;
    let live = true;
    void loadKatex().then((loaded) => {
      if (live) setKatex(() => loaded);
    });
    return () => {
      live = false;
    };
  }, [katex]);

  const html = useMemo(() => (katex ? renderLatexWith(katex, latex, display) : null), [katex, latex, display]);
  const open = editing || (selected && editor.isEditable && display);
  return (
    <NodeViewWrapper as={display ? 'div' : 'span'} className={display ? 'oa-math' : 'oa-math-inline'} contentEditable={false}>
      <span
        className="oa-math-render"
        role={editor.isEditable ? 'button' : undefined}
        tabIndex={editor.isEditable ? 0 : undefined}
        onClick={() => editor.isEditable && setEditing(true)}
        {...(html !== null ? { dangerouslySetInnerHTML: { __html: html } } : { children: latex || '□' })}
      />
      {open && (
        <span className="oa-math-edit">
          <textarea
            autoFocus={editing}
            value={latex}
            rows={display ? 2 : 1}
            spellCheck={false}
            aria-label="LaTeX"
            placeholder="LaTeX, such as x^2 + y^2 = z^2"
            onChange={(event) => updateAttributes({ latex: event.target.value })}
            onBlur={() => setEditing(false)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey)) {
                event.preventDefault();
                setEditing(false);
                editor.commands.focus();
              }
            }}
          />
        </span>
      )}
    </NodeViewWrapper>
  );
}

// ---------------------------------------------------------------------------
// Code, with a language picker and a live Mermaid preview
// ---------------------------------------------------------------------------

export const CODE_LANGUAGES = [
  ['', 'Plain text'],
  ['bash', 'Bash'],
  ['c', 'C'],
  ['cpp', 'C++'],
  ['csharp', 'C#'],
  ['css', 'CSS'],
  ['diff', 'Diff'],
  ['go', 'Go'],
  ['graphql', 'GraphQL'],
  ['xml', 'HTML / XML'],
  ['java', 'Java'],
  ['javascript', 'JavaScript'],
  ['json', 'JSON'],
  ['kotlin', 'Kotlin'],
  ['markdown', 'Markdown'],
  ['mermaid', 'Mermaid diagram'],
  ['php', 'PHP'],
  ['python', 'Python'],
  ['ruby', 'Ruby'],
  ['rust', 'Rust'],
  ['scss', 'SCSS'],
  ['shell', 'Shell'],
  ['sql', 'SQL'],
  ['swift', 'Swift'],
  ['typescript', 'TypeScript'],
  ['yaml', 'YAML'],
] as const;

function CodeView({ node, updateAttributes, editor }: NodeViewProps) {
  const language = (node.attrs.language as string | null) ?? '';
  const [copied, setCopied] = useState(false);
  const [showCode, setShowCode] = useState(() => !node.textContent.trim());
  const [hasError, setHasError] = useState(false);
  const [docEditable, setDocEditable] = useState(() => editor.isEditable);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const known = CODE_LANGUAGES.some(([value]) => value === language);
  const isMermaid = language === 'mermaid';

  useEffect(() => {
    if (!isMermaid) return;
    const host = wrapperRef.current?.closest<HTMLElement>('.oa-doc');
    if (!host) {
      setDocEditable(editor.isEditable);
      return;
    }
    const sync = () => {
      const next = editor.isEditable && host.dataset.docEditable !== 'false';
      setDocEditable(next);
      if (!next) setShowCode(false);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(host, { attributes: true, attributeFilter: ['data-doc-editable'] });
    return () => observer.disconnect();
  }, [editor, isMermaid]);

  if (isMermaid) {
    const canEdit = editor.isEditable && docEditable;
    const codeVisible = canEdit && (showCode || hasError || !node.textContent.trim());
    return (
      <NodeViewWrapper
        ref={wrapperRef}
        className={`oa-code oa-mermaid-block${codeVisible ? ' is-editing-code' : ''}${canEdit ? '' : ' is-readonly'}`}
        data-language="mermaid"
      >
        <div className={`oa-mermaid-source${codeVisible ? '' : ' is-hidden'}`}>
          <div className="oa-code-head" contentEditable={false}>
            <select
              value={language}
              aria-label="Language"
              onChange={(event) => updateAttributes({ language: event.target.value || null })}
            >
              {CODE_LANGUAGES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <div className="oa-mermaid-head-actions">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(node.textContent).then(() => {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1400);
                  });
                }}
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button type="button" onClick={() => setShowCode(false)}>
                Done
              </button>
            </div>
          </div>
          <pre>
            <NodeViewContent<'code'> as="code" className="hljs language-mermaid" />
          </pre>
        </div>
        <MermaidPreview
          source={node.textContent}
          canEdit={canEdit}
          codeVisible={codeVisible}
          onToggleCode={() => setShowCode((v) => !v)}
          onErrorChange={setHasError}
        />
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper className="oa-code" data-language={language || undefined}>
      <div className="oa-code-head" contentEditable={false}>
        {editor.isEditable ? (
          <select value={language} aria-label="Language" onChange={(event) => updateAttributes({ language: event.target.value || null })}>
            {!known && <option value={language}>{language}</option>}
            {CODE_LANGUAGES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        ) : (
          <span>{CODE_LANGUAGES.find(([value]) => value === language)?.[1] ?? language}</span>
        )}
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(node.textContent).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1400);
            });
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>
        <NodeViewContent<'code'> as="code" className={language ? `hljs language-${language}` : 'hljs'} />
      </pre>
    </NodeViewWrapper>
  );
}

export function MermaidPreview({
  source,
  canEdit = false,
  codeVisible = false,
  onToggleCode,
  onErrorChange,
}: {
  source: string;
  canEdit?: boolean;
  codeVisible?: boolean;
  onToggleCode?: () => void;
  onErrorChange?: (hasError: boolean) => void;
}) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [themeTick, setThemeTick] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);

  useEffect(() => observeMermaidTheme(() => setThemeTick((t) => t + 1)), []);

  useEffect(() => {
    let live = true;
    const trimmed = source.trim();
    if (!trimmed) {
      setSvg(null);
      setError(null);
      onErrorChange?.(false);
      return;
    }
    const timer = window.setTimeout(() => {
      void renderMermaid(trimmed).then(
        (drawn) => {
          if (!live) return;
          setSvg(drawn);
          setError(null);
          onErrorChange?.(false);
        },
        (failure) => {
          if (!live) return;
          setError(failure instanceof Error ? failure.message.split('\n')[0] ?? 'Could not draw this.' : 'Could not draw this.');
          onErrorChange?.(true);
        },
      );
    }, 180);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [source, themeTick, onErrorChange]);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  return (
    <div className="oa-mermaid-preview" contentEditable={false}>
      {(canEdit || svg) && (
        <div className="oa-mermaid-toolbar">
          {canEdit && onToggleCode && (
            <button type="button" onClick={onToggleCode}>
              {codeVisible ? 'Hide code' : 'Edit'}
            </button>
          )}
          {svg && (
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setExpanded(true);
              }}
              aria-label="Expand diagram"
            >
              Expand
            </button>
          )}
        </div>
      )}
      {svg && <div className="oa-mermaid-svg" dangerouslySetInnerHTML={{ __html: svg }} />}
      {!svg && !error && source.trim() && <div className="oa-mermaid-loading" aria-hidden="true" />}
      {error && <p className="oa-mermaid-error">{error}</p>}

      {expanded && svg && (
        <div
          className="oa-mermaid-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="Diagram preview"
          onClick={() => setExpanded(false)}
        >
          <div className="oa-mermaid-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <div className="oa-mermaid-lightbox-bar">
              <span className="oa-mermaid-lightbox-title">Diagram</span>
              <div className="oa-mermaid-lightbox-controls">
                <button type="button" onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.2).toFixed(2))))} aria-label="Zoom out">
                  −
                </button>
                <button type="button" onClick={() => setZoom(1)}>
                  {Math.round(zoom * 100)}%
                </button>
                <button type="button" onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.2).toFixed(2))))} aria-label="Zoom in">
                  +
                </button>
                <button type="button" onClick={() => setExpanded(false)} aria-label="Close">
                  Close
                </button>
              </div>
            </div>
            <div className="oa-mermaid-lightbox-stage">
              <div
                className="oa-mermaid-svg"
                style={{ transform: `scale(${zoom})`, transformOrigin: 'center top' }}
                dangerouslySetInnerHTML={{ __html: svg }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Node views for the editor, by node name. */
export const DOC_NODE_VIEWS: Record<string, () => NodeViewRenderer> = {
  callout: view(CalloutView),
  toggle: view(ToggleView),
  toc: view(TocView),
  embed: view(EmbedView),
  bookmark: view(BookmarkView),
  docLink: view(DocLinkView),
  subPage: view(DocLinkView),
  artifactEmbed: view(ArtifactEmbedView),
  video: view(MediaView),
  audio: view(MediaView),
  file: view(MediaView),
  pdf: view(MediaView),
  image: view(ImageView),
  blockMath: view(MathView),
  inlineMath: view(MathView),
  codeBlock: view(CodeView),
};
