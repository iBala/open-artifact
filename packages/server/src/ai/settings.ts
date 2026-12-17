/**
 * The AI settings an admin sets at runtime: the Anthropic key, the model and
 * the limits. Kept in instance_settings; the key is encrypted at rest with a
 * key derived from the session secret, so a copy of the database alone does
 * not hand it over.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { instanceSettings } from '../db/schema.js';
import { nowIso } from '../time.js';

export const DEFAULT_MODEL = 'claude-sonnet-5-5';
export const DEFAULT_USER_DAILY_LIMIT = 50;
export const DEFAULT_INSTANCE_MONTHLY_LIMIT = 5000;

const SETTINGS_KEY = 'ai';

export interface AiSettings {
  /** The key in plain text, only ever held in memory. Null when unset. */
  apiKey: string | null;
  model: string;
  /** Calls one person may make per day (UTC). */
  userDailyLimit: number;
  /** Calls the whole instance may make per calendar month (UTC). */
  instanceMonthlyLimit: number;
}

/** What an admin sees: never the key, only whether there is one and how it ends. */
export interface AiSettingsView {
  hasKey: boolean;
  keyHint: string | null;
  /** True when the key came from ANTHROPIC_API_KEY rather than the settings. */
  keyFromEnvironment: boolean;
  model: string;
  userDailyLimit: number;
  instanceMonthlyLimit: number;
}

interface Stored {
  keyEnc: string | null;
  model?: string;
  userDailyLimit?: number;
  instanceMonthlyLimit?: number;
}

export class AiSettingsStore {
  private readonly db: Db;
  private readonly secretKey: Buffer;
  private readonly envKey: string | null;

  constructor(options: { db: Db; sessionSecret: string; envKey?: string | null }) {
    this.db = options.db;
    this.secretKey = createHash('sha256').update(`open-artifact:ai-key:${options.sessionSecret}`).digest();
    this.envKey = options.envKey ?? null;
  }

  read(): AiSettings {
    const stored = this.stored();
    const fromSettings = stored.keyEnc ? this.decrypt(stored.keyEnc) : null;
    return {
      apiKey: fromSettings ?? this.envKey,
      model: stored.model ?? DEFAULT_MODEL,
      userDailyLimit: stored.userDailyLimit ?? DEFAULT_USER_DAILY_LIMIT,
      instanceMonthlyLimit: stored.instanceMonthlyLimit ?? DEFAULT_INSTANCE_MONTHLY_LIMIT,
    };
  }

  view(): AiSettingsView {
    const stored = this.stored();
    const settings = this.read();
    return {
      hasKey: settings.apiKey !== null,
      keyHint: settings.apiKey ? `…${settings.apiKey.slice(-4)}` : null,
      keyFromEnvironment: !stored.keyEnc && this.envKey !== null,
      model: settings.model,
      userDailyLimit: settings.userDailyLimit,
      instanceMonthlyLimit: settings.instanceMonthlyLimit,
    };
  }

  /** apiKey: a string sets it, null clears it, undefined leaves it alone. */
  write(change: {
    apiKey?: string | null;
    model?: string;
    userDailyLimit?: number;
    instanceMonthlyLimit?: number;
  }): AiSettingsView {
    const stored = this.stored();
    const next: Stored = {
      keyEnc:
        change.apiKey === undefined ? stored.keyEnc : change.apiKey === null ? null : this.encrypt(change.apiKey),
      model: change.model ?? stored.model,
      userDailyLimit: change.userDailyLimit ?? stored.userDailyLimit,
      instanceMonthlyLimit: change.instanceMonthlyLimit ?? stored.instanceMonthlyLimit,
    };
    const value = JSON.stringify(next);
    this.db
      .insert(instanceSettings)
      .values({ key: SETTINGS_KEY, value, updatedAt: nowIso() })
      .onConflictDoUpdate({ target: instanceSettings.key, set: { value, updatedAt: nowIso() } })
      .run();
    return this.view();
  }

  /** The raw stored row, for tests that check the key is not in plain text. */
  rawValue(): string | null {
    return this.db.select().from(instanceSettings).where(eq(instanceSettings.key, SETTINGS_KEY)).get()?.value ?? null;
  }

  private stored(): Stored {
    const raw = this.rawValue();
    if (!raw) return { keyEnc: null };
    try {
      return JSON.parse(raw) as Stored;
    } catch {
      return { keyEnc: null };
    }
  }

  private encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.secretKey, iv);
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join(':');
  }

  private decrypt(value: string): string | null {
    try {
      const [version, iv, tag, body] = value.split(':');
      if (version !== 'v1' || !iv || !tag || !body) return null;
      const decipher = createDecipheriv('aes-256-gcm', this.secretKey, Buffer.from(iv, 'base64'));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
    } catch {
      // The session secret changed since the key was saved. Treat it as unset.
      return null;
    }
  }
}
