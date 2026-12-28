/**
 * Brands: a company's letterhead details, logo, colour, font, footer and
 * watermark, made once and applied to docs.
 *
 * A brand belongs to the person who made it, inside one workspace, so on a
 * shared instance nobody's brand leaks into anybody else's docs. A workspace
 * admin can share a brand with every member of that workspace; members can
 * then apply it but not change it.
 *
 * Applying a brand copies it into the doc's page settings (pages/design.ts)
 * and the logo into the doc's own files. A doc already sent keeps the header
 * it was sent with when the brand changes later, and its logo is served and
 * exported under the doc's own access rules like any other image in it.
 */

import { and, asc, eq, or } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { brands, workspaceMembers, workspaces, type BrandRow, type UserRow } from '../db/schema.js';
import { ApiError, notFound } from '../errors.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { sniffType } from '../assets/service.js';
import {
  DEFAULT_COLOR,
  HEADER_STYLES,
  LIMITS,
  PAGE_FONTS,
  isColor,
  isHeaderStyle,
  type HeaderStyle,
  type PageDesign,
  type PageFont,
} from '../pages/design.js';

/** Logos are kept in the row, so they stay small. */
export const MAX_LOGO_BYTES = 1024 * 1024;
const LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** Per person, per workspace. Plenty for agencies, a stop for scripts. */
const MAX_BRANDS = 50;

export interface BrandView {
  id: string;
  name: string;
  tagline: string;
  address: string;
  contact: string;
  website: string;
  color: string;
  font: PageFont;
  headerStyle: HeaderStyle;
  footerText: string;
  watermarkText: string;
  /** Cache-busted by the brand's last change. */
  logoUrl: string | null;
  shared: boolean;
  /** Made by the caller: they may change and delete it. */
  mine: boolean;
  canEdit: boolean;
  updatedAt: string;
}

const TEXT_FIELDS = {
  name: LIMITS.name,
  tagline: LIMITS.tagline,
  address: 200,
  contact: 200,
  website: 200,
  footerText: LIMITS.footer,
  watermarkText: LIMITS.watermark,
} as const;

type TextField = keyof typeof TEXT_FIELDS;

export class BrandService {
  constructor(
    private readonly db: Db,
    /** Whether this person administers the workspace (WorkspaceService.isAdmin). */
    private readonly isAdmin: (workspaceId: string, user: UserRow) => boolean,
  ) {}

  /** Theirs and the shared ones, in the workspace they are working in. */
  list(user: UserRow, workspaceId: string): BrandView[] {
    return this.db
      .select()
      .from(brands)
      .where(and(eq(brands.workspaceId, workspaceId), or(eq(brands.ownerId, user.id), eq(brands.shared, 1))))
      .orderBy(asc(brands.createdAt))
      .all()
      .map((row) => this.view(row, user));
  }

  /** A brand this person may see, or not found: never "it exists but is not yours". */
  visible(id: string, user: UserRow): BrandRow {
    const row = this.db.select().from(brands).where(eq(brands.id, id)).get();
    if (!row || !this.canSee(row, user)) throw notFound('brand');
    return row;
  }

  create(user: UserRow, workspaceId: string, input: Record<string, unknown>): BrandView {
    const count = this.db
      .select({ id: brands.id })
      .from(brands)
      .where(and(eq(brands.ownerId, user.id), eq(brands.workspaceId, workspaceId)))
      .all().length;
    if (count >= MAX_BRANDS) throw new ApiError('validation_failed', `You can keep up to ${MAX_BRANDS} brands.`);
    if (typeof input.name !== 'string' || !input.name.trim()) {
      throw new ApiError('validation_failed', 'A brand needs a name: the company name as it should appear.');
    }
    const timestamp = nowIso();
    const row: BrandRow = {
      id: newId('brd'),
      ownerId: user.id,
      workspaceId,
      shared: 0,
      name: '',
      tagline: '',
      address: '',
      contact: '',
      website: '',
      color: DEFAULT_COLOR,
      font: 'sans',
      headerStyle: 'modern',
      footerText: '',
      watermarkText: '',
      logo: null,
      logoType: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    Object.assign(row, this.checked(input, row, user));
    this.db.insert(brands).values(row).run();
    return this.view(row, user);
  }

  update(id: string, user: UserRow, input: Record<string, unknown>): BrandView {
    const row = this.editable(id, user);
    const changes = this.checked(input, row, user);
    this.db.update(brands).set({ ...changes, updatedAt: nowIso() }).where(eq(brands.id, id)).run();
    return this.view(this.visible(id, user), user);
  }

  delete(id: string, user: UserRow): void {
    this.editable(id, user);
    this.db.delete(brands).where(eq(brands.id, id)).run();
  }

  setLogo(id: string, user: UserRow, bytes: Uint8Array | null): BrandView {
    this.editable(id, user);
    if (bytes === null) {
      this.db.update(brands).set({ logo: null, logoType: null, updatedAt: nowIso() }).where(eq(brands.id, id)).run();
    } else {
      if (bytes.byteLength === 0) throw new ApiError('validation_failed', 'The file is empty.');
      if (bytes.byteLength > MAX_LOGO_BYTES) {
        throw new ApiError('payload_too_large', 'A logo can be up to 1 MB. Export a smaller PNG.');
      }
      const type = sniffType(bytes);
      // SVG can carry script, so logos are pictures only.
      if (!LOGO_TYPES.has(type)) {
        throw new ApiError('validation_failed', 'A logo must be a PNG, JPEG, WebP or GIF image. Export SVG logos as PNG.');
      }
      this.db
        .update(brands)
        .set({ logo: Buffer.from(bytes), logoType: type, updatedAt: nowIso() })
        .where(eq(brands.id, id))
        .run();
    }
    return this.view(this.visible(id, user), user);
  }

  logo(id: string, user: UserRow): { bytes: Uint8Array; contentType: string; etag: string } {
    const row = this.visible(id, user);
    if (!row.logo || !row.logoType) throw notFound('logo');
    return { bytes: new Uint8Array(row.logo), contentType: row.logoType, etag: `"${row.id}-${row.updatedAt}"` };
  }

  /**
   * What applying the brand sets on a doc, given the logo already copied to
   * the doc (or null). The doc keeps its own watermark when the brand has none.
   */
  designFor(row: BrandRow, logo: string | null): Partial<PageDesign> & { font: PageFont } {
    const details = [row.address, row.contact, row.website].filter(Boolean).join('\n');
    return {
      layout: 'page',
      font: isFont(row.font) ? row.font : 'sans',
      header: {
        style: isHeaderStyle(row.headerStyle) ? row.headerStyle : 'modern',
        logo,
        name: row.name,
        tagline: row.tagline,
        details,
        color: isColor(row.color) ? row.color : DEFAULT_COLOR,
      },
      footer: { text: row.footerText || [row.name, row.address].filter(Boolean).join(' · '), pageNumbers: true },
      ...(row.watermarkText ? { watermark: { text: row.watermarkText } } : {}),
    };
  }

  private canSee(row: BrandRow, user: UserRow): boolean {
    if (row.ownerId === user.id) return true;
    if (row.shared !== 1) return false;
    if (this.isAdmin(row.workspaceId, user)) return true;
    const member = this.db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, row.workspaceId), eq(workspaceMembers.userId, user.id)))
      .get();
    if (member) return true;
    if (user.hostId) return false;
    const workspace = this.db
      .select({ openMembership: workspaces.openMembership, autoJoinDomains: workspaces.autoJoinDomains })
      .from(workspaces)
      .where(eq(workspaces.id, row.workspaceId))
      .get();
    if (!workspace) return false;
    if (workspace.openMembership === 1) return true;
    if (workspace.autoJoinDomains) {
      const at = user.email.lastIndexOf('@');
      if (at >= 0) {
        const domain = user.email.slice(at + 1).toLowerCase();
        try {
          const domains = JSON.parse(workspace.autoJoinDomains) as unknown;
          if (Array.isArray(domains) && domains.some((d) => typeof d === 'string' && d.toLowerCase() === domain)) {
            return true;
          }
        } catch {
          // Malformed JSON is treated as no auto-join domains.
        }
      }
    }
    return false;
  }

  private canEdit(row: BrandRow, user: UserRow): boolean {
    return row.ownerId === user.id || (row.shared === 1 && this.isAdmin(row.workspaceId, user));
  }

  private editable(id: string, user: UserRow): BrandRow {
    const row = this.visible(id, user);
    if (!this.canEdit(row, user)) {
      throw new ApiError('forbidden', 'Only the person who made this brand, or a workspace admin, can change it.');
    }
    return row;
  }

  /** The changes in this input, checked, with errors that say what to send. */
  private checked(input: Record<string, unknown>, row: BrandRow, user: UserRow): Partial<BrandRow> {
    if (!input || typeof input !== 'object') throw new ApiError('validation_failed', 'Send the brand as a JSON object.');
    const changes: Partial<BrandRow> = {};
    for (const [key, max] of Object.entries(TEXT_FIELDS) as [TextField, number][]) {
      if (!(key in input)) continue;
      const value = input[key];
      if (typeof value !== 'string') throw new ApiError('validation_failed', `${key} must be text.`);
      const cleaned = value.replace(/\s+/g, ' ').trim();
      if ([...cleaned].length > max) throw new ApiError('validation_failed', `${key} must be at most ${max} characters.`);
      if (key === 'name' && !cleaned) throw new ApiError('validation_failed', 'A brand needs a name.');
      changes[key] = cleaned;
    }
    if ('color' in input) {
      if (!isColor(input.color)) throw new ApiError('validation_failed', 'color must be a hex colour like #3141F5.');
      changes.color = input.color.toUpperCase();
    }
    if ('font' in input) {
      if (!isFont(input.font)) throw new ApiError('validation_failed', `font must be one of ${PAGE_FONTS.join(', ')}.`);
      changes.font = input.font;
    }
    if ('headerStyle' in input) {
      if (!isHeaderStyle(input.headerStyle)) {
        throw new ApiError('validation_failed', `headerStyle must be one of ${HEADER_STYLES.join(', ')}.`);
      }
      changes.headerStyle = input.headerStyle;
    }
    if ('shared' in input) {
      if (typeof input.shared !== 'boolean') throw new ApiError('validation_failed', 'shared must be true or false.');
      if (input.shared !== (row.shared === 1) && !this.isAdmin(row.workspaceId, user)) {
        throw new ApiError('forbidden', 'Only a workspace admin can share a brand with the whole workspace.');
      }
      changes.shared = input.shared ? 1 : 0;
    }
    return changes;
  }

  private view(row: BrandRow, user: UserRow): BrandView {
    return {
      id: row.id,
      name: row.name,
      tagline: row.tagline,
      address: row.address,
      contact: row.contact,
      website: row.website,
      color: row.color,
      font: isFont(row.font) ? row.font : 'sans',
      headerStyle: isHeaderStyle(row.headerStyle) ? row.headerStyle : 'modern',
      footerText: row.footerText,
      watermarkText: row.watermarkText,
      logoUrl: row.logo ? `/api/brands/${row.id}/logo?v=${encodeURIComponent(row.updatedAt)}` : null,
      shared: row.shared === 1,
      mine: row.ownerId === user.id,
      canEdit: this.canEdit(row, user),
      updatedAt: row.updatedAt,
    };
  }
}

function isFont(value: unknown): value is PageFont {
  return typeof value === 'string' && (PAGE_FONTS as readonly string[]).includes(value);
}

/**
 * Copies a brand's logo onto a doc as one of its own files, and returns where
 * the doc's header should point. Null when the brand has no logo.
 */
export async function copyLogoToDoc(
  assets: { upload(input: { artifactId: string; uploadedByUserId: string; bytes: Uint8Array; filename: string | null }): Promise<{ id: string }> },
  brand: BrandRow,
  artifactId: string,
  userId: string,
): Promise<string | null> {
  if (!brand.logo) return null;
  const asset = await assets.upload({
    artifactId,
    uploadedByUserId: userId,
    bytes: new Uint8Array(brand.logo),
    filename: `${brand.name} logo`,
  });
  return `/api/assets/${asset.id}`;
}
