/**
 * A doc as one standalone HTML file: sanitized, styled for reading and print,
 * with its images inlined, so it opens anywhere with nothing else to fetch.
 * The same page is what the PDF export prints.
 */

import { renderMarkdown } from '../render/markdown.js';
import { toPlainMarkdown } from './markdown.js';
import { designStyles, footerHtml, headerHtml, watermarkHtml } from './page-design.js';
import type { PageDesign, PageFont } from '../pages/design.js';

export type PageSize = 'A4' | 'Letter';

export interface HtmlExportOptions {
  title: string;
  /** Replaces each image src with what the file should carry, or null to leave it. */
  inlineImage: (src: string) => Promise<string | null>;
  pageSize?: PageSize;
  /** The doc's letterhead header, footer and watermark. */
  design?: PageDesign;
  font?: PageFont;
  /** Printing to PDF: the footer goes on every page from the printer instead. */
  forPrint?: boolean;
}

export async function docToHtml(markdown: string, options: HtmlExportOptions): Promise<string> {
  // Source positions are for comment anchors in the app; a file has no use for them.
  let body = renderMarkdown(toPlainMarkdown(markdown)).replace(/ data-src-(?:start|end)="\d+"/g, '');
  const sources = new Set([...body.matchAll(/<img[^>]*?\ssrc="([^"]+)"/g)].map((match) => match[1]!));
  for (const src of sources) {
    const inlined = await options.inlineImage(decodeEntities(src)).catch(() => null);
    if (inlined) body = body.split(`src="${src}"`).join(`src="${inlined}"`);
  }
  const design = options.design;
  const logo = design?.header?.logo ? await options.inlineImage(design.header.logo).catch(() => null) : null;
  const header = design?.header ? headerHtml(design.header, logo) : '';
  const footer = design?.footer?.text && !options.forPrint ? footerHtml(design.footer.text) : '';
  const watermark = design?.watermark ? watermarkHtml(design.watermark.text) : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Open Artifact">
<title>${escapeHtml(options.title)}</title>
<style>${STYLES(options.pageSize ?? 'A4')}${designStyles(options.font ?? 'sans')}</style>
</head>
<body>
${watermark}<main class="doc">
${header}${body}${footer}
</main>
</body>
</html>
`;
}

function STYLES(pageSize: PageSize): string {
  return `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #111319; font: 16px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, "Helvetica Neue", Arial, sans-serif; -webkit-font-smoothing: antialiased; }
.doc { max-width: 720px; margin: 0 auto; padding: 56px 24px 96px; }
h1 { font-size: 2.1em; line-height: 1.2; margin: 0 0 .6em; letter-spacing: -.01em; }
h2 { font-size: 1.45em; line-height: 1.3; margin: 1.8em 0 .5em; }
h3 { font-size: 1.15em; line-height: 1.4; margin: 1.5em 0 .4em; }
p, ul, ol, blockquote, pre, table { margin: 0 0 1em; }
a { color: #3141F5; text-decoration: underline; text-underline-offset: 2px; }
ul, ol { padding-left: 1.5em; }
li { margin: .2em 0; }
li > p { margin: 0; }
ul.contains-task-list { list-style: none; padding-left: .3em; }
.task-list-item input { margin: 0 .5em 0 0; }
blockquote { border-left: 3px solid #DBE1E8; padding: .1em 0 .1em 1em; color: #4E5C6E; }
code { font: .88em/1.5 "SF Mono", Menlo, Consolas, monospace; background: #F3F5F8; border-radius: 4px; padding: .1em .35em; }
pre { background: #F3F5F8; border-radius: 8px; padding: 14px 16px; overflow-x: auto; }
pre code { background: none; padding: 0; font-size: .85em; }
hr { border: 0; border-top: 1px solid #DBE1E8; margin: 2em 0; }
img { max-width: 100%; height: auto; border-radius: 6px; }
table { border-collapse: collapse; width: 100%; font-size: .95em; }
th, td { border: 1px solid #DBE1E8; padding: 7px 10px; text-align: left; vertical-align: top; }
th { background: #F7F9FB; font-weight: 600; font-size: .8em; text-transform: uppercase; letter-spacing: .04em; color: #4E5C6E; }
@page { size: ${pageSize}; margin: 18mm 16mm 20mm; }
@media print {
  .doc { max-width: none; padding: 0; }
  h1, h2, h3 { break-after: avoid; }
  tr, img, pre, blockquote { break-inside: avoid; }
  a { color: inherit; }
}
`;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!);
}

function decodeEntities(text: string): string {
  return text.replace(/&amp;/g, '&');
}
