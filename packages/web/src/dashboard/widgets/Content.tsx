/** Content widgets: text, callout, heading, divider, embed, and the "not yet" card. */

import { useEffect, useState } from 'react';
import type { Widget } from '@open-artifact/dashboard';
import type { ViewContext } from './types';

const cache = new Map<string, string>();
let renderer: Promise<(md: string) => string> | null = null;

/** The Markdown renderer, loaded once on first use. */
function loadRenderer(): Promise<(md: string) => string> {
  renderer ??= import('../markdown').then((m) => m.markdownToHtml);
  return renderer;
}

/** Markdown as docs render it. Until the renderer arrives, the source shows as plain text. */
export function Markdown({ source, className, render }: { source: string; className?: string; render?: ViewContext['renderMarkdown'] }) {
  const [html, setHtml] = useState<string | null>(() => (render ? null : (cache.get(source) ?? null)));
  useEffect(() => {
    const known = render ? undefined : cache.get(source);
    if (known !== undefined) {
      setHtml(known);
      return;
    }
    let live = true;
    const renderer = render ? Promise.resolve(render) : loadRenderer();
    renderer
      .then((fn) => fn(source))
      .then(
        (out) => {
          if (!render) {
            if (cache.size > 200) cache.clear();
            cache.set(source, out);
          }
          if (live) setHtml(out);
        },
        () => undefined, // Unreadable Markdown, or no renderer: it stays as plain text.
      );
    return () => {
      live = false;
    };
  }, [source, render]);
  if (html === null) return <div className={`oa-dash-md is-plain ${className ?? ''}`}>{source}</div>;
  return <div className={`oa-dash-md oa-doc-prose ${className ?? ''}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function TextWidget({ widget, context }: { widget: Widget; context: ViewContext }) {
  return <Markdown source={String(widget.props.markdown ?? '')} render={context.renderMarkdown} />;
}

const TONE_ICON: Record<string, string> = { info: 'ℹ', success: '✓', warning: '!', danger: '!', neutral: '•' };

export function CalloutWidget({ widget, context }: { widget: Widget; context: ViewContext }) {
  const tone = String(widget.props.tone ?? 'info');
  const icon = typeof widget.props.icon === 'string' && widget.props.icon ? widget.props.icon : TONE_ICON[tone];
  return (
    <div className={`oa-dash-callout is-${tone}`} role="note">
      <span className="oa-dash-callout-icon" aria-hidden="true">
        {icon}
      </span>
      <Markdown source={String(widget.props.text ?? '')} render={context.renderMarkdown} />
    </div>
  );
}

export function HeadingWidget({ widget }: { widget: Widget }) {
  const level = Number(widget.props.level ?? 2);
  const text = String(widget.props.text ?? '');
  // The dashboard's title is the page's h1, so heading levels start at h2.
  if (level === 1) return <h2 className="oa-dash-heading is-1">{text}</h2>;
  if (level === 3) return <h4 className="oa-dash-heading is-3">{text}</h4>;
  return <h3 className="oa-dash-heading is-2">{text}</h3>;
}

export function DividerWidget() {
  return <hr className="oa-dash-divider" />;
}

export function EmbedWidget({ widget, context }: { widget: Widget; context: ViewContext }) {
  const id = String(widget.props.artifact_id ?? '');
  if (context.renderEmbed) return <div className="oa-dash-embed">{context.renderEmbed(id, widget)}</div>;
  return (
    <div className="oa-dash-embed is-placeholder">
      <span className="oa-dash-muted">Embedded artifact</span>
      <code>{id}</code>
    </div>
  );
}

export function UnsupportedWidget({ widget }: { widget: Widget }) {
  return (
    <div className="oa-dash-state is-unsupported" role="note">
      <strong>{widget.type}</strong> widgets are not supported yet. They arrive in a coming release; the widget and its settings are kept.
    </div>
  );
}
