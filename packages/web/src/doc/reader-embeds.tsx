/**
 * Dashboards and decks embedded in a doc, for somebody reading the server's rendering.
 *
 * The server draws every artifact embed as a framed copy of its content. Those
 * two are not pages that can be framed: the app draws them. So once the doc is
 * on screen, each embed that turns out to be one has its frame replaced by the
 * read-only view, loaded on demand.
 */

import { stripBase, withBase } from '../base-path';
import { createElement, lazy, Suspense, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { endpoints } from '../api';

const EmbeddedDashboard = lazy(() => import('../dashboard/page/EmbeddedDashboard'));
const EmbeddedDeck = lazy(() => import('../deck/EmbeddedDeck'));

export function useLiveEmbeds(root: () => HTMLElement | null, ready: boolean): void {
  useEffect(() => {
    const article = root();
    if (!article || !ready) return;
    let live = true;
    const mounted: Root[] = [];
    // The server wrote these under the base path, if there is one.
    const frames = Array.from(article.querySelectorAll<HTMLIFrameElement>(`.oa-artifact-embed iframe[src^="${withBase('/a/')}"]`));
    for (const frame of frames) {
      const slug = /^\/a\/([A-Za-z0-9_-]+)\/content/.exec(stripBase(frame.getAttribute('src') ?? ''))?.[1];
      if (!slug) continue;
      void endpoints.artifactBySlug(slug).then(
        (artifact) => {
          if (!live || (artifact.type !== 'dashboard' && artifact.type !== 'deck') || !frame.isConnected) return;
          const host = document.createElement('div');
          frame.replaceWith(host);
          const reactRoot = createRoot(host);
          mounted.push(reactRoot);
          reactRoot.render(
            createElement(Suspense, { fallback: null }, artifact.type === 'deck'
                ? createElement(EmbeddedDeck, { artifactId: artifact.id, slug: artifact.slug })
                : createElement(EmbeddedDashboard, { artifactId: artifact.id, slug: artifact.slug, title: artifact.title }),
            ),
          );
        },
        () => undefined, // Not readable here: the frame stays, and says so itself.
      );
    }
    return () => {
      live = false;
      // Unmount after this render pass: React warns about unmounting a root while rendering.
      setTimeout(() => mounted.forEach((r) => r.unmount()), 0);
    };
  }, [root, ready]);
}
