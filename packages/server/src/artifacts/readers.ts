/**
 * Readers of links that require email verification.
 *
 * A sensitive doc can be published to the web and still ask each reader to
 * prove their address with a one-time code before anything is sent to them.
 * The code works like a sign-in code (same single use, same attempt budget)
 * but is only ever accepted for this one artifact, never to sign in. Proving it does not sign anybody in or make an account: it
 * hands back a reader pass, a cookie good for this one artifact, and records
 * the read so the owner can see who opened it and when.
 *
 * A signed-in reader already proved their address, so they are let through
 * (subject to the owner's domain limit) and their read is recorded the same way.
 */

import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gt } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { artifacts, readerPasses, verifiedReads, type VerifiedReadRow } from '../db/schema.js';
import { ApiError } from '../errors.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { domainOf, normaliseEmail } from '../auth/email-address.js';
import { isAllowedReader } from './access.js';
import { parseDomains, AI_EDIT_MODES, type AiEditMode } from './sharing.js';

/** How long a reader pass lasts before they are asked again. */
export const READER_PASS_DAYS = 30;

/** At most this many domains on one link, so the gate's hint stays readable. */
const MAX_VERIFY_DOMAINS = 20;

const DOMAIN_PATTERN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function readerCookieName(artifactId: string): string {
  return `oa_reader_${artifactId}`;
}

export interface ReaderView {
  email: string;
  verifiedAt: string;
  lastOpenedAt: string;
  openCount: number;
}

export interface VerificationSettings {
  required?: boolean;
  domains?: string[];
  blockCopy?: boolean;
}

export class ReaderService {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** Owner only (the route checks): turn verification on or off, and its options. */
  updateSettings(artifactId: string, input: VerificationSettings): void {
    const set: Partial<typeof artifacts.$inferInsert> = {};
    if (input.required !== undefined) set.requireVerification = input.required ? 1 : 0;
    if (input.blockCopy !== undefined) set.blockCopy = input.blockCopy ? 1 : 0;
    if (input.domains !== undefined) set.verifyDomains = JSON.stringify(cleanDomains(input.domains));
    if (Object.keys(set).length === 0) return;
    this.db.update(artifacts).set(set).where(eq(artifacts.id, artifactId)).run();

    // A pass is good for the gate as it was when it was issued. Turning the
    // gate off ends every pass, so turning it on again asks everybody afresh;
    // a narrower domain limit ends the passes it now shuts out.
    if (input.required === false) {
      this.endPasses(artifactId);
    } else if (input.domains !== undefined) {
      const domains = cleanDomains(input.domains);
      for (const pass of this.db.select().from(readerPasses).where(eq(readerPasses.artifactId, artifactId)).all()) {
        if (!isAllowedReader(pass.email, { verifyDomains: domains })) {
          this.db.delete(readerPasses).where(eq(readerPasses.tokenHash, pass.tokenHash)).run();
        }
      }
    }
  }

  /** Every reader pass for an artifact stops working. */
  endPasses(artifactId: string): void {
    this.db.delete(readerPasses).where(eq(readerPasses.artifactId, artifactId)).run();
  }

  setAiEditMode(artifactId: string, mode: unknown): AiEditMode {
    if (typeof mode !== 'string' || !(AI_EDIT_MODES as readonly string[]).includes(mode)) {
      throw new ApiError('validation_failed', 'mode must be "suggest" or "direct".');
    }
    this.db.update(artifacts).set({ aiEditMode: mode }).where(eq(artifacts.id, artifactId)).run();
    return mode as AiEditMode;
  }

  /**
   * Refuses an address the owner's domain limit shuts out, before a code is
   * sent, so nobody waits for an email that would not let them in anyway.
   */
  requireAllowed(email: string, domains: string[]): string {
    const address = normaliseEmail(email);
    if (!isAllowedReader(address, { verifyDomains: domains })) {
      throw new ApiError(
        'validation_failed',
        `Only ${listDomains(domains)} addresses can open this. Use your address at one of them.`,
        { domains },
      );
    }
    return address;
  }

  /** Issues a pass for a verified address, and records the read. Returns the cookie value. */
  issuePass(artifactId: string, email: string): { token: string; expiresAt: string } {
    const token = randomBytes(32).toString('base64url');
    const createdAt = nowIso();
    const expiresAt = new Date(Date.now() + READER_PASS_DAYS * 86_400_000).toISOString();
    this.db
      .insert(readerPasses)
      .values({ tokenHash: hashToken(token), artifactId, email, createdAt, expiresAt })
      .run();
    this.recordOpen(artifactId, email);
    return { token, expiresAt };
  }

  /** The address a pass proves, for this artifact only. Null if absent, foreign or expired. */
  emailForPass(artifactId: string, token: string | undefined): string | null {
    if (!token) return null;
    const row = this.db
      .select()
      .from(readerPasses)
      .where(
        and(
          eq(readerPasses.tokenHash, hashToken(token)),
          eq(readerPasses.artifactId, artifactId),
          gt(readerPasses.expiresAt, nowIso()),
        ),
      )
      .get();
    return row?.email ?? null;
  }

  /** Counts an open: the first one records the reader, later ones bump the count. */
  recordOpen(artifactId: string, email: string): void {
    const now = nowIso();
    const existing = this.db
      .select()
      .from(verifiedReads)
      .where(and(eq(verifiedReads.artifactId, artifactId), eq(verifiedReads.email, email)))
      .get();
    if (existing) {
      this.db
        .update(verifiedReads)
        .set({ lastOpenedAt: now, openCount: existing.openCount + 1 })
        .where(eq(verifiedReads.id, existing.id))
        .run();
      return;
    }
    this.db
      .insert(verifiedReads)
      .values({ id: newId('vrd'), artifactId, email, verifiedAt: now, lastOpenedAt: now, openCount: 1 })
      .run();
  }

  list(artifactId: string): ReaderView[] {
    return this.db
      .select()
      .from(verifiedReads)
      .where(eq(verifiedReads.artifactId, artifactId))
      .orderBy(desc(verifiedReads.lastOpenedAt))
      .all()
      .map(toView);
  }

  /** What the gate may show before verification: never the content. */
  gateFacts(artifactId: string): { domains: string[] } {
    const row = this.db
      .select({ domains: artifacts.verifyDomains })
      .from(artifacts)
      .where(eq(artifacts.id, artifactId))
      .get();
    return { domains: parseDomains(row?.domains ?? null) };
  }
}

function toView(row: VerifiedReadRow): ReaderView {
  return {
    email: row.email,
    verifiedAt: row.verifiedAt,
    lastOpenedAt: row.lastOpenedAt,
    openCount: row.openCount,
  };
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function cleanDomains(input: unknown): string[] {
  if (!Array.isArray(input)) {
    throw new ApiError('validation_failed', 'domains must be a list, such as ["acme.com"].');
  }
  const domains = new Set<string>();
  for (const value of input) {
    if (typeof value !== 'string') continue;
    // Accept "@acme.com" and "jo@acme.com" too: people paste what they have.
    const raw = value.trim().toLowerCase();
    const domain = raw.includes('@') ? domainOf(raw) : raw;
    if (!domain) continue;
    if (!DOMAIN_PATTERN.test(domain)) {
      throw new ApiError('validation_failed', `"${value}" is not a domain. Use something like acme.com.`);
    }
    domains.add(domain);
  }
  if (domains.size > MAX_VERIFY_DOMAINS) {
    throw new ApiError('validation_failed', `A link can name at most ${MAX_VERIFY_DOMAINS} domains.`);
  }
  return [...domains];
}

function listDomains(domains: string[]): string {
  if (domains.length <= 1) return domains[0] ?? '';
  return `${domains.slice(0, -1).join(', ')} and ${domains[domains.length - 1]}`;
}
