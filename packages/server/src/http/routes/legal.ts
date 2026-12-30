/**
 * Serving the two public legal documents: the privacy policy at /privacy and the
 * terms of use at /terms, each with its Markdown source alongside it.
 *
 * Public and unauthenticated, like /setup.md: a privacy policy nobody can read
 * without an account is not a privacy policy, and terms you have to accept before
 * you can read them are worse. Server-rendered rather than pages in the web app,
 * for the reason the leaving interstitial is — they have to be plain pages that
 * work when reached straight from a link, including by a reviewer or a crawler
 * that runs no JavaScript.
 *
 * One source, two representations, for each. The Markdown in setup/privacy-doc.ts
 * and setup/terms-doc.ts is the document; /privacy and /terms are that Markdown
 * rendered, /privacy.md and /terms.md are that Markdown. They cannot drift
 * because there is only one of each.
 */

import type { Context, Hono } from 'hono';
import type { AppContext, AppEnv } from '../app.js';
import { privacyDoc } from '../../setup/privacy-doc.js';
import { termsDoc } from '../../setup/terms-doc.js';
import { renderMarkdown } from '../../render/markdown.js';
import { escapeHtml } from '../../render/escape.js';

export function registerLegalRoutes(app: Hono<AppEnv>, context: AppContext): void {
  const { config } = context;
  const host = hostOf(config.baseUrl);

  // Built once at startup. The documents only depend on configuration, and
  // configuration does not change while the process is running.
  const privacyMarkdown = privacyDoc({
    baseUrl: config.baseUrl,
    contactEmail: config.privacyContactEmail,
    sendsEmail: config.smtp !== null,
  });
  const termsMarkdown = termsDoc({
    baseUrl: config.baseUrl,
    contactEmail: config.privacyContactEmail,
  });

  // No wrapExternalLinks: that interstitial exists because a public artifact is
  // written by a stranger. These documents are written by the operator, so their
  // links are the operator's own and need no warning.
  const privacyHtml = documentPage(
    `Privacy policy — ${host}`,
    renderMarkdown(privacyMarkdown),
  );
  const termsHtml = documentPage(`Terms of use — ${host}`, renderMarkdown(termsMarkdown));

  app.get('/privacy', (c: Context<AppEnv>) => {
    c.header('Cache-Control', 'public, max-age=300');
    return c.html(privacyHtml);
  });

  app.get('/privacy.md', (c: Context<AppEnv>) => {
    c.header('Content-Type', 'text/markdown; charset=utf-8');
    c.header('Cache-Control', 'public, max-age=300');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(privacyMarkdown);
  });

  app.get('/terms', (c: Context<AppEnv>) => {
    c.header('Cache-Control', 'public, max-age=300');
    return c.html(termsHtml);
  });

  app.get('/terms.md', (c: Context<AppEnv>) => {
    c.header('Content-Type', 'text/markdown; charset=utf-8');
    c.header('Cache-Control', 'public, max-age=300');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(termsMarkdown);
  });

  const publicPages = [
    '/',
    '/compare',
    '/compare/claude-projects',
    '/compare/google-workspace',
    '/compare/microsoft-365',
    '/compare/notion',
    '/compare/chatgpt-canvas',
    '/compare/confluence',
    '/privacy',
    '/terms',
  ];
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const sitemapXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...publicPages.map((p) => `  <url><loc>${baseUrl}${p}</loc></url>`),
    '</urlset>',
  ].join('\n');
  const robotsTxt = `User-agent: *\nAllow: /\nSitemap: ${baseUrl}/sitemap.xml\n`;

  app.get('/sitemap.xml', (c: Context<AppEnv>) => {
    c.header('Content-Type', 'application/xml; charset=utf-8');
    c.header('Cache-Control', 'public, max-age=3600');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(sitemapXml);
  });

  app.get('/robots.txt', (c: Context<AppEnv>) => {
    c.header('Content-Type', 'text/plain; charset=utf-8');
    c.header('Cache-Control', 'public, max-age=3600');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(robotsTxt);
  });

  /**
   * Proof to a directory that whoever submitted this server also controls the
   * domain it answers on. The value is handed out by the directory and means
   * nothing here, so it is configuration rather than code: set
   * OPENAI_APPS_CHALLENGE and the address starts answering with exactly it.
   *
   * Unset, the address 404s like any other. That is deliberate — an instance
   * that is not being submitted anywhere should not advertise an empty proof.
   */
  const challenge = config.openaiAppsChallenge;
  app.get('/.well-known/openai-apps-challenge', (c: Context<AppEnv>) => {
    // Registered either way and 404s when unset, rather than being registered
    // conditionally: the address behaves identically from outside, and the
    // route stays visible to the spec that has to describe every endpoint.
    if (challenge === null) return c.notFound();
    c.header('Content-Type', 'text/plain; charset=utf-8');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(challenge);
  });
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/** The shell both legal documents are poured into. */
function documentPage(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${STYLES}</style>
</head><body>
<main class="doc">${body}</main>
</body></html>`;
}

const STYLES = `
  :root { color-scheme: light dark; --edge: color-mix(in srgb, currentColor 14%, transparent); }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 48px 24px 96px;
         font: 16px/1.7 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  .doc { max-width: 680px; margin: 0 auto; }
  h1 { font-size: 30px; letter-spacing: -0.02em; margin: 0 0 8px; }
  h2 { font-size: 19px; letter-spacing: -0.01em; margin: 40px 0 12px;
       padding-top: 20px; border-top: 1px solid var(--edge); }
  p { margin: 0 0 14px; }
  strong { font-weight: 600; }
  a { color: inherit; text-underline-offset: 2px; }
  code { font: 0.9em ui-monospace, SFMono-Regular, Menlo, monospace;
         border: 1px solid var(--edge); border-radius: 5px; padding: 1px 5px; }
  h1 + p { opacity: 0.75; }
`;
