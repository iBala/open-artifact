/**
 * A doc's page design, drawn: the letterhead header, the footer and the
 * watermark (server/src/pages/design.ts). The editor and the reading view
 * both use these, and the exports draw the same three header styles, so a doc
 * looks the same on screen, printed and sent.
 */

import type { CSSProperties, KeyboardEvent } from 'react';
import type { PageHeader, PageSettings } from '../api';
import { withBase } from '../base-path';

/** Classes the design puts on the doc: the printed-page sheet. */
export function designClasses(settings: PageSettings | undefined): string {
  if (!settings) return '';
  return [settings.layout === 'page' ? 'is-sheet' : '', settings.header ? 'has-letterhead' : ''].filter(Boolean).join(' ');
}

/** Pressing Enter or Space on something that acts as a button. */
function activate(handler?: () => void) {
  return handler
    ? (event: KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          handler();
        }
      }
    : undefined;
}

/**
 * The letterhead. Editors can click it to change it; for everyone else it is
 * just the top of the page.
 */
export function Letterhead({
  header,
  onEdit,
  logoSrc,
}: {
  header: PageHeader;
  onEdit?: () => void;
  /** Draws this logo instead of the header's own: a brand's, or one just chosen. */
  logoSrc?: string | null;
}) {
  const lines = header.details.split('\n').filter(Boolean);
  const src = logoSrc !== undefined ? logoSrc : header.logo;
  const logo = src ? <img className="oa-lh-logo" src={withBase(src)} alt="" /> : null;
  const name = header.name ? <p className="oa-lh-name">{header.name}</p> : null;
  const tagline = header.tagline ? <p className="oa-lh-tagline">{header.tagline}</p> : null;
  const details = lines.length ? (
    <p className="oa-lh-details">
      {lines.map((line, index) => (
        <span key={index}>{line}</span>
      ))}
    </p>
  ) : null;
  const empty = !logo && !name && !tagline && !details;

  return (
    <header
      className={`oa-lh oa-lh-${header.style}${onEdit ? ' is-editable' : ''}`}
      style={{ '--lh-color': header.color } as CSSProperties}
      contentEditable={false}
      {...(onEdit
        ? { role: 'button', tabIndex: 0, 'aria-label': 'Edit the letterhead', onClick: onEdit, onKeyDown: activate(onEdit) }
        : {})}
    >
      {empty ? (
        <p className="oa-lh-empty">Add your company name, logo and details</p>
      ) : header.style === 'classic' ? (
        <>
          {logo}
          {name}
          {tagline}
          {details}
          <div className="oa-lh-rule" aria-hidden="true" />
        </>
      ) : (
        <>
          <div className="oa-lh-identity">
            {logo}
            <div>
              {name}
              {tagline}
            </div>
          </div>
          {details}
        </>
      )}
    </header>
  );
}

export function PageFooterView({ text, onEdit }: { text: string; onEdit?: () => void }) {
  if (!text && !onEdit) return null;
  return (
    <footer
      className={`oa-page-footer${onEdit ? ' is-editable' : ''}`}
      contentEditable={false}
      {...(onEdit
        ? { role: 'button', tabIndex: 0, 'aria-label': 'Edit the footer', onClick: onEdit, onKeyDown: activate(onEdit) }
        : {})}
    >
      {text || <span className="oa-lh-empty">Add footer text</span>}
    </footer>
  );
}

/**
 * Faint diagonal words repeated down the page, about once a printed page. The
 * words are a mask over the text colour, so they read the same in light and
 * dark.
 */
export function Watermark({ text }: { text: string }) {
  const words = text.toUpperCase();
  // Long words get smaller so they still fit across the diagonal.
  const size = Math.round(Math.min(104, 1250 / Math.max(words.length * 0.66, 1)));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1120">` +
    `<text x="400" y="560" text-anchor="middle" dominant-baseline="middle" transform="rotate(-32 400 560)" ` +
    `font-family="Inter, Helvetica, Arial, sans-serif" font-size="${size}" font-weight="700" letter-spacing="${Math.round(size / 12)}">` +
    `${escapeXml(words)}</text></svg>`;
  const image = `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
  return <div className="oa-watermark" aria-hidden="true" style={{ WebkitMaskImage: image, maskImage: image } as CSSProperties} />;
}

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!);
}
