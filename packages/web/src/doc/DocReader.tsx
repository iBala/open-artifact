/**
 * A doc for somebody who is only reading it, signed out included: the
 * server's rendering of its blocks, in the same page as the editor, with the
 * contents strip and nothing else around it.
 */

import { appFetch } from '../transport';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Backlinks, ContentsStrip, PageTop, SubPages, pageClasses, timeAgo, useBlockAnchor, usePageInfo, type ContentsItem } from './PageChrome';
import { useLiveEmbeds } from './reader-embeds';
import './doc.css';
import './page-design.css';
import { Letterhead, PageFooterView, Watermark, designClasses } from './PageDesign';
import { observeMermaidTheme, renderMermaid } from './mermaid-render';

export function DocReader({ slug, artifactId }: { slug: string; artifactId: string }) {
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [contents, setContents] = useState<ContentsItem[]>([]);
  const article = useRef<HTMLElement>(null);
  const { page } = usePageInfo(artifactId);

  useEffect(() => {
    let live = true;
    appFetch(`/a/${encodeURIComponent(slug)}/content`)
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error(String(response.status)))))
      .then((text) => live && setHtml(text))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [slug]);

  // Once drawn: headings for the strip, the quiet line, and diagrams.
  useEffect(() => {
    const root = article.current;
    if (!root || html === null) return;
    const headings = Array.from(root.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id]')).filter((heading, index) => !(index === 0 && heading.tagName === 'H1' && heading === root.firstElementChild));
    setContents(
      headings.map((heading, index) => ({
        key: heading.id || String(index),
        level: Number(heading.tagName[1]),
        text: heading.textContent ?? '',
        element: () => heading,
      })),
    );

    const diagrams = Array.from(root.querySelectorAll<HTMLElement>('pre.oa-mermaid'));
    const slots: Array<{ host: HTMLElement; source: string }> = [];
    for (const pre of diagrams) {
      const source = (pre.textContent ?? '').trim();
      const host = document.createElement('div');
      host.className = 'oa-mermaid-preview oa-mermaid-reader';
      host.innerHTML = '<div class="oa-mermaid-loading" aria-hidden="true"></div>';
      pre.replaceWith(host);
      slots.push({ host, source });
    }

    let live = true;
    const drawAll = async () => {
      for (const { host, source } of slots) {
        if (!live || !host.isConnected || !source) continue;
        try {
          const svg = await renderMermaid(source);
          if (!live || !host.isConnected) continue;
          host.innerHTML = '';
          const figure = document.createElement('div');
          figure.className = 'oa-mermaid-svg';
          figure.innerHTML = svg;
          host.appendChild(figure);
        } catch {
          if (!live || !host.isConnected) continue;
          host.innerHTML = '<p class="oa-mermaid-error">Could not render diagram.</p>';
        }
      }
    };

    let stopObserver = () => {};
    if (slots.length) {
      void drawAll();
      stopObserver = observeMermaidTheme(() => {
        void drawAll();
      });
    }
    return () => {
      live = false;
      stopObserver();
    };
  }, [html]);

  useEffect(() => {
    const root = article.current;
    const title = root?.firstElementChild;
    if (!root || !page || !title || title.tagName !== 'H1') return;
    let meta = root.querySelector<HTMLElement>(':scope > .oa-doc-meta');
    if (!meta) {
      meta = document.createElement('p');
      meta.className = 'oa-doc-meta';
      title.after(meta);
    }
    meta.textContent = `Updated ${timeAgo(page.updatedAt)}`;
  }, [page, html]);

  const root = useCallback(() => article.current, []);
  useBlockAnchor(root, html !== null);
  useLiveEmbeds(root, html !== null);

  // React re-applies inner HTML whenever it reconciles the element, which would
  // undo the line and diagrams added above. Held stable, it is built once per text.
  const body = useMemo(
    () => <article ref={article} className="oa-doc-prose oa-reader" dangerouslySetInnerHTML={{ __html: html ?? '' }} />,
    [html],
  );

  if (failed) {
    return (
      <div className="oa-doc">
        <div className="oa-doc-page">
          <p className="oa-doc-meta">This doc could not be loaded. Try again in a moment.</p>
        </div>
      </div>
    );
  }
  if (html === null) {
    return (
      <div className="oa-doc" aria-busy="true" aria-label="Loading the doc">
        <div className="oa-doc-page">
          <div className="oa-skel oa-skel-title" />
          <div className="oa-skel" />
          <div className="oa-skel oa-skel-short" />
        </div>
      </div>
    );
  }
  const sheet = page?.settings.layout === 'page';
  return (
    <div className={`oa-doc ${pageClasses(page?.settings)} ${designClasses(page?.settings)}`}>
      <div className="oa-doc-page">
        {page?.settings.watermark && <Watermark text={page.settings.watermark.text} />}
        <ContentsStrip items={contents} />
        {page?.settings.header && <Letterhead header={page.settings.header} />}
        <PageTop page={page} editable={false} onIcon={() => undefined} />
        {body}
        {page && <SubPages pages={page.children} shown={new Set(Array.from(html.matchAll(/data-kind="subPage" href="\/a\/([^"]+)"/g), (m) => m[1]!))} />}
        {page?.settings.footer?.text && <PageFooterView text={page.settings.footer.text} />}
        {page && !sheet && <Backlinks links={page.backlinks} />}
      </div>
      {page && sheet && page.backlinks.length > 0 && (
        <div className="oa-doc-after">
          <Backlinks links={page.backlinks} />
        </div>
      )}
    </div>
  );
}
