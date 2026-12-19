/**
 * The letterhead header, footer and watermark (pages/design.ts) as HTML and
 * CSS, for the standalone HTML export and the PDF printed from it. Drawn to
 * match the editor: three header styles, a quiet footer, a faint diagonal
 * watermark on every printed page.
 */

import type { PageDesign, PageFont, PageHeader } from '../pages/design.js';

export const FONT_STACKS: Record<PageFont, string> = {
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, "Helvetica Neue", Arial, sans-serif',
  serif: '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif',
  mono: '"SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
};

const SERIF = FONT_STACKS.serif;

/** The header, with its logo already inlined (a data: URL) or left out. */
export function headerHtml(header: PageHeader, logoSrc: string | null): string {
  const logo = logoSrc ? `<img class="lh-logo" src="${attr(logoSrc)}" alt="">` : '';
  const name = header.name ? `<p class="lh-name">${text(header.name)}</p>` : '';
  const tagline = header.tagline ? `<p class="lh-tagline">${text(header.tagline)}</p>` : '';
  const lines = header.details.split('\n').filter(Boolean);
  const details = lines.length ? `<p class="lh-details">${lines.map(text).join('<br>')}</p>` : '';
  const identity = `<div class="lh-identity">${logo}<div class="lh-words">${name}${tagline}</div></div>`;
  return `<header class="lh lh-${header.style}" style="--lh-color:${header.color}">${
    header.style === 'classic' ? `${logo}${name}${tagline}${details}<div class="lh-rule"></div>` : `${identity}${details}`
  }</header>`;
}

/** The footer at the end of the HTML file. A PDF prints it on every page instead. */
export function footerHtml(footerText: string): string {
  return `<footer class="lh-footer">${text(footerText)}</footer>`;
}

/** Chromium's footer template for a PDF: the footer text, and the page number. */
export function pdfFooterTemplate(design: PageDesign, fallbackNumbers: boolean): string {
  const footerText = design.footer?.text ?? '';
  const numbers = design.footer ? design.footer.pageNumbers : fallbackNumbers;
  if (!footerText && !numbers) return '<span></span>';
  const style = 'width:100%;margin:0 16mm;display:flex;justify-content:space-between;gap:12px;font:8.5px -apple-system,Segoe UI,Arial,sans-serif;color:#7A8698;';
  const page = numbers ? '<span><span class="pageNumber"></span> / <span class="totalPages"></span></span>' : '';
  // With no text, the number sits in the middle, as it always has.
  if (!footerText) return `<div style="${style}justify-content:center;">${page}</div>`;
  return `<div style="${style}"><span>${text(footerText)}</span>${page}</div>`;
}

export function watermarkHtml(words: string): string {
  return `<div class="lh-watermark" aria-hidden="true"><span>${text(words)}</span></div>`;
}

export function designStyles(font: PageFont): string {
  return `
body { font-family: ${FONT_STACKS[font]}; }
.lh { margin: 0 0 40px; position: relative; }
.lh p { margin: 0; }
.lh-logo { display: block; max-height: 52px; max-width: 220px; width: auto; height: auto; border-radius: 0; object-fit: contain; }
.lh-name { font-weight: 650; color: #111319; letter-spacing: -.01em; }
.lh-tagline { color: #5B6677; font-size: 13px; margin-top: 2px; }
.lh-details { color: #5B6677; font-size: 11.5px; line-height: 1.65; }

.lh-classic { text-align: center; padding-bottom: 6px; }
.lh-classic .lh-logo { margin: 0 auto 14px; }
.lh-classic .lh-name { font-family: ${SERIF}; font-size: 26px; font-weight: 600; letter-spacing: .01em; }
.lh-classic .lh-tagline { font-family: ${SERIF}; font-style: italic; font-size: 14px; margin-top: 4px; }
.lh-classic .lh-details { margin-top: 10px; text-transform: uppercase; letter-spacing: .09em; font-size: 10px; }
.lh-classic .lh-rule { position: relative; height: 1px; background: #DBE1E8; margin-top: 18px; }
.lh-classic .lh-rule::after { content: ""; position: absolute; left: 50%; top: -1px; width: 56px; height: 3px; margin-left: -28px; background: var(--lh-color); }

.lh-modern { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; padding: 18px 0 16px; border-bottom: 1px solid #DBE1E8; }
.lh-modern::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 4px; border-radius: 2px; background: var(--lh-color); }
.lh-modern .lh-identity { display: flex; align-items: center; gap: 14px; }
.lh-modern .lh-logo { max-height: 44px; }
.lh-modern .lh-name { font-size: 20px; }
.lh-modern .lh-details { text-align: right; }

.lh-minimal { display: flex; align-items: baseline; justify-content: space-between; gap: 24px; margin-bottom: 56px; }
.lh-minimal .lh-identity { display: flex; align-items: center; gap: 10px; }
.lh-minimal .lh-logo { max-height: 24px; }
.lh-minimal .lh-name { font-size: 12px; text-transform: uppercase; letter-spacing: .14em; color: var(--lh-color); }
.lh-minimal .lh-tagline { display: none; }
.lh-minimal .lh-details { text-align: right; }

.lh-footer { margin-top: 56px; padding-top: 12px; border-top: 1px solid #DBE1E8; color: #7A8698; font-size: 11.5px; }

.lh-watermark { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; z-index: 0; overflow: hidden; }
.lh-watermark span { transform: rotate(-32deg); font: 700 96px/1 ${FONT_STACKS.sans}; letter-spacing: .08em; text-transform: uppercase; color: rgb(17 19 25 / .055); white-space: nowrap; }
.doc { position: relative; z-index: 1; }
@media print {
  .lh-footer.in-print { display: none; }
}
`;
}

function text(value: string): string {
  return value.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!);
}

function attr(value: string): string {
  return text(value).replace(/'/g, '&#39;');
}
