/**
 * How a doc looks as a page: a printed-page layout, a letterhead header, a
 * footer and a watermark. Stored in the doc's page settings beside font, full
 * width and lock, and drawn the same way in the editor, the reading view and
 * every export.
 *
 * A brand (brands/service.ts) is a source of defaults for all of this. Applying
 * one copies its values in, so a doc keeps the header it was sent with even if
 * the brand changes later.
 */

import { ApiError } from '../errors.js';

export const HEADER_STYLES = ['classic', 'modern', 'minimal'] as const;
export type HeaderStyle = (typeof HEADER_STYLES)[number];

export const PAGE_FONTS = ['sans', 'serif', 'mono'] as const;
export type PageFont = (typeof PAGE_FONTS)[number];

export interface PageHeader {
  style: HeaderStyle;
  /** A logo stored on this doc (/api/assets/<id>), or null. */
  logo: string | null;
  name: string;
  tagline: string;
  /** Address, phone, email, website: one item per line. */
  details: string;
  /** The accent the header's rule and band are drawn in. */
  color: string;
}

export interface PageFooter {
  text: string;
  /** Printed and exported pages are numbered. A screen has no pages. */
  pageNumbers: boolean;
}

export interface PageWatermark {
  text: string;
}

export interface PageDesign {
  /** 'page': the doc is drawn as a sheet of paper and prints like a letter. */
  layout: 'doc' | 'page';
  header: PageHeader | null;
  footer: PageFooter | null;
  watermark: PageWatermark | null;
}

export const DEFAULT_COLOR = '#3141F5';

export const DEFAULT_DESIGN: PageDesign = { layout: 'doc', header: null, footer: null, watermark: null };

export const LIMITS = { name: 120, tagline: 160, details: 400, footer: 200, watermark: 40 } as const;

const COLOR = /^#[0-9a-f]{6}$/i;
const ASSET_SRC = /^\/api\/assets\/[A-Za-z0-9_-]+$/;

export function isHeaderStyle(value: unknown): value is HeaderStyle {
  return typeof value === 'string' && (HEADER_STYLES as readonly string[]).includes(value);
}

export function isColor(value: unknown): value is string {
  return typeof value === 'string' && COLOR.test(value);
}

/** The asset id a logo src names, or null when it is not one of ours. */
export function logoAssetId(src: string | null): string | null {
  return src && ASSET_SRC.test(src) ? src.slice('/api/assets/'.length) : null;
}

/** What is stored, read leniently: anything unreadable is left out, never an error. */
export function readDesign(value: Record<string, unknown>): PageDesign {
  return {
    layout: value.layout === 'page' ? 'page' : 'doc',
    header: readHeader(value.header),
    footer: readFooter(value.footer),
    watermark: readWatermark(value.watermark),
  };
}

function readHeader(value: unknown): PageHeader | null {
  if (!value || typeof value !== 'object') return null;
  const given = value as Record<string, unknown>;
  return {
    style: isHeaderStyle(given.style) ? given.style : 'modern',
    logo: typeof given.logo === 'string' && ASSET_SRC.test(given.logo) ? given.logo : null,
    name: text(given.name, LIMITS.name),
    tagline: text(given.tagline, LIMITS.tagline),
    details: text(given.details, LIMITS.details, true),
    color: isColor(given.color) ? given.color : DEFAULT_COLOR,
  };
}

function readFooter(value: unknown): PageFooter | null {
  if (!value || typeof value !== 'object') return null;
  const given = value as Record<string, unknown>;
  return { text: text(given.text, LIMITS.footer), pageNumbers: given.pageNumbers !== false };
}

function readWatermark(value: unknown): PageWatermark | null {
  if (!value || typeof value !== 'object') return null;
  const words = text((value as Record<string, unknown>).text, LIMITS.watermark);
  return words ? { text: words } : null;
}

function text(value: unknown, max: number, multiline = false): string {
  if (typeof value !== 'string') return '';
  const cleaned = multiline
    ? value.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 6).join('\n')
    : value.replace(/\s+/g, ' ').trim();
  return [...cleaned].slice(0, max).join('');
}

/**
 * A change to the design, checked strictly: a caller hears what is wrong
 * rather than having it quietly dropped. Each part is replaced by the given
 * value merged over what is there now; null removes it.
 */
export function applyDesignChange(
  current: PageDesign,
  given: Record<string, unknown>,
  logoBelongsHere: (assetId: string) => boolean,
): PageDesign {
  const next: PageDesign = { ...current };
  if ('layout' in given) {
    if (given.layout !== 'doc' && given.layout !== 'page') {
      throw new ApiError('validation_failed', 'layout must be "doc" or "page".');
    }
    next.layout = given.layout;
  }
  if ('header' in given) {
    if (given.header === null) next.header = null;
    else {
      const change = object(given.header, 'header');
      const base: PageHeader = current.header ?? { style: 'modern', logo: null, name: '', tagline: '', details: '', color: DEFAULT_COLOR };
      if ('style' in change && !isHeaderStyle(change.style)) {
        throw new ApiError('validation_failed', `header.style must be one of ${HEADER_STYLES.join(', ')}.`);
      }
      if ('color' in change && !isColor(change.color)) {
        throw new ApiError('validation_failed', 'header.color must be a hex colour like #3141F5.');
      }
      if ('logo' in change && change.logo !== null) {
        const id = typeof change.logo === 'string' ? logoAssetId(change.logo) : null;
        if (!id || !logoBelongsHere(id)) {
          throw new ApiError('validation_failed', 'header.logo must be an image uploaded to this doc (/api/assets/<id>), or null.');
        }
      }
      for (const key of ['name', 'tagline', 'details'] as const) {
        if (key in change) checkText(change[key], `header.${key}`, LIMITS[key]);
      }
      next.header = readHeader({ ...base, ...change });
    }
  }
  if ('footer' in given) {
    if (given.footer === null) next.footer = null;
    else {
      const change = object(given.footer, 'footer');
      if ('text' in change) checkText(change.text, 'footer.text', LIMITS.footer);
      if ('pageNumbers' in change && typeof change.pageNumbers !== 'boolean') {
        throw new ApiError('validation_failed', 'footer.pageNumbers must be true or false.');
      }
      next.footer = readFooter({ ...(current.footer ?? { text: '', pageNumbers: true }), ...change });
    }
  }
  if ('watermark' in given) {
    if (given.watermark === null) next.watermark = null;
    else {
      const change = object(given.watermark, 'watermark');
      checkText(change.text, 'watermark.text', LIMITS.watermark);
      next.watermark = readWatermark(change);
    }
  }
  return next;
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError('validation_failed', `${name} must be an object, or null to remove it.`);
  }
  return value as Record<string, unknown>;
}

function checkText(value: unknown, name: string, max: number): void {
  if (typeof value !== 'string') throw new ApiError('validation_failed', `${name} must be text.`);
  if ([...value].length > max) throw new ApiError('validation_failed', `${name} must be at most ${max} characters.`);
}
