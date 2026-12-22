/**
 * Serving an artifact's own bytes.
 *
 * The threat this file exists to close: an artifact is written by an AI and read
 * by a person who is signed in. If script inside an artifact could reach the
 * reader's session, publishing an artifact would mean handing over an account.
 *
 * The page a reader opens is a screen in the web app. This endpoint serves only
 * the artifact's content, which the app then treats differently by format:
 *
 * - Markdown is rendered and sanitised here. Every script, event handler and
 *   dangerous URL is gone before the HTML exists (see render/markdown.ts), which
 *   is what makes it safe for the app to place in the page. Being in the page
 *   rather than a frame is what lets a reader select a paragraph and comment on
 *   it (Sprint 6).
 *
 * - HTML is the publisher's own document, scripts and all, so it never touches
 *   the app's page. The app loads it in an iframe with `sandbox="allow-scripts"`,
 *   which gives it an opaque origin: no access to cookies, no same-origin API
 *   calls.
 *
 * This endpoint also sends `Content-Security-Policy: sandbox allow-scripts`
 * itself. That matters because somebody can paste the content URL straight into a
 * tab, where there is no iframe to sandbox it. The header makes that tab opaque
 * too. Removing it reopens the hole.
 */

import { prefixRootRelative } from '../base-path.js';
import { contentFormatOf } from '@open-artifact/shared';
import type { Hono } from 'hono';
import type { AppContext, AppEnv } from '../app.js';
import { renderMarkdown } from '../../render/markdown.js';
import { requireAccess, canAccess } from '../../artifacts/access.js';
import { BRIDGE_SCRIPT } from '../../comments/bridge.js';
import { readerFacts } from '../reader-pass.js';
import { docToHtml, embedPagePath, markdownToDoc } from '@open-artifact/doc';
import { escapeHtml } from '../../render/escape.js';
import { callerOf } from '../session.js';
import { readableText } from '../../types/registry.js';
import type { UserRow } from '../../db/schema.js';

/**
 * What artifact content is allowed to do.
 *
 * `connect-src 'none'` blocks fetch and XHR, so script in an artifact cannot call
 * this server's API or send anything anywhere. Images, fonts and media are limited
 * to data: and blob: URLs; an artifact cannot load a remote image, because a
 * remote image request is both a tracking beacon and a way to smuggle data out in
 * a URL. The practical rule for publishers: an artifact must be self-contained.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob:",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  'sandbox allow-scripts',
].join('; ');

export function registerViewRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { artifacts, sharing, config } = context;

  /**
   * The artifact's own bytes. HTML artifacts are loaded from here into a
   * sandboxed frame; Markdown is fetched from here already rendered.
   */
  app.get('/a/:slug/content', (c) => {
    const artifact = artifacts.getBySlug(c.req.param('slug'));
    requireAccess(callerOf(c), readerFacts(c, context, artifact), 'view');

    c.header('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cache-Control', 'private, no-store');
    // Belt and braces with the CSP sandbox directive above, for older browsers.
    c.header('X-Frame-Options', 'SAMEORIGIN');

    const isPublic = artifact.isPublic === 1;

    // A doc renders its blocks: callouts, columns, embeds, maths and the rest,
    // with links to other docs resolved for this reader only.
    if (artifact.type === 'doc') {
      c.header('X-Artifact-Version', String(artifact.version));
      return c.body(renderDocContent(context, c.get('user') ?? null, artifact.content, isPublic), 200, {
        'Content-Type': 'text/html; charset=utf-8',
      });
    }

    // Markdown renders from its source.
    if (contentFormatOf(artifact.type) === 'markdown') {
      /**
       * Which version these bytes were rendered from.
       *
       * The web editor reads the source offsets out of this HTML and the raw
       * source from the API. If the two came from different versions the
       * offsets point at the wrong text, so a save replaces a paragraph the
       * person never touched. The existing baseVersion check cannot catch that,
       * because the version being sent is genuinely the current one. The editor
       * compares this header against the source it holds and reloads both
       * rather than splicing against a range it cannot trust.
       */
      c.header('X-Artifact-Version', String(artifact.version));

      // A public Markdown artifact is read by strangers on this instance's own
      // domain, so its off-site links are rewritten to pass through the /leaving
      // interstitial (see render/markdown.ts). A private artifact renders exactly
      // as before, so this changes nothing for the common case. The render runs
      // per request and nothing caches its result by content, so a public render
      // and a private one can never be served from the same cached string.
      return c.body(
        renderMarkdown(readableText(artifact, canAccess(callerOf(c), sharing.accessFactsFor(artifact), 'comment')), {
          wrapExternalLinks: isPublic ? { baseUrl: config.baseUrl } : undefined,
        }),
        200,
        { 'Content-Type': 'text/html; charset=utf-8' },
      );
    }

    // Known gap: HTML artifacts are served byte for byte and are NOT rewritten,
    // so a public HTML artifact can still carry off-site links straight out.
    // Rewriting them would mean parsing and editing the publisher's own document,
    // which is exactly the thing we deliberately never do to HTML. In the normal
    // path the sandboxed iframe blocks top-window navigation anyway; the residual
    // risk is only someone who pastes this content URL straight into a tab, where
    // there is no frame, and then clicks a link. That case is not covered here.

    // The framed copy carries the comment bridge. Everything else — a pasted
    // URL, an API read, a download — is the publisher's bytes and nothing else,
    // which is what keeps "we do not modify HTML" true everywhere it is checked.
    const mayComment = canAccess(callerOf(c), sharing.accessFactsFor(artifact), 'comment');

    if (c.req.query('frame') === '1' && mayComment) {
      // Appended, never inserted. Appending cannot move the doctype, cannot drop
      // the page into quirks mode, and cannot disturb a byte the publisher wrote.
      // A page whose last bytes sit inside an unterminated script or comment
      // swallows the bridge, and commenting on that page quietly does not work —
      // which is the right way for this to fail.
      return c.body(`${artifact.content}\n${BRIDGE_SCRIPT}\n`, 200, {
        'Content-Type': 'text/html; charset=utf-8',
      });
    }

    return c.body(artifact.content, 200, { 'Content-Type': 'text/html; charset=utf-8' });
  });
}

/**
 * A doc's blocks as HTML for one reader. A linked doc shows its title only to
 * a reader who could open it, so a link never leaks another doc's name.
 */
function renderDocContent(context: AppContext, viewer: UserRow | null, markdown: string, isPublic: boolean): string {
  const { artifacts: service, sharing: shares, config: settings } = context;
  let html: string;
  try {
    html = docToHtml(markdownToDoc(markdown), {
      embedSrc: embedPagePath,
      resolve: (id) => {
        try {
          const target = service.get(id);
          return canAccess(viewer, shares.accessFactsFor(target), 'view') ? { slug: target.slug, title: target.title } : null;
        } catch {
          return null;
        }
      },
    });
  } catch {
    // A snapshot the converter cannot read still shows as text.
    html = `<pre>${escapeHtml(markdown)}</pre>`;
  }
  html = prefixRootRelative(html, settings.basePath);
  if (!isPublic) return html;
  // Strangers leave through the same interstitial as public Markdown.
  const origin = new URL(settings.baseUrl).origin;
  const basePath = new URL(settings.baseUrl).pathname.replace(/\/+$/, '');
  return html.replace(/href="(https?:\/\/[^"]+)"/g, (whole, href: string) => {
    try {
      const target = new URL(href.replace(/&amp;/g, '&'));
      return target.origin === origin ? whole : `href="${basePath}/leaving?to=${encodeURIComponent(target.href)}"`;
    } catch {
      return whole;
    }
  });
}
