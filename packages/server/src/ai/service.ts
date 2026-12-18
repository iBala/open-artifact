/**
 * The server's own AI: one place that calls the model, enforces limits and
 * logs usage. Hidden everywhere when no key is set.
 *
 * Limits count calls: so many per person per day, so many for the whole
 * instance per month (both UTC). Every call is logged in ai_usage, with its
 * tokens, whether it succeeded or not.
 */

import { and, eq, gte, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { aiUsage } from '../db/schema.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';
import { ApiError } from '../errors.js';
import { AiSettingsStore } from './settings.js';
import { anthropicClient, type ModelClientFactory, type ModelTool } from './model.js';

export type AiFeature = 'ask' | 'comment' | 'template_fill' | 'draft' | 'compose';

export interface AiCallInput {
  userId: string;
  artifactId?: string | null;
  feature: AiFeature;
  system: string;
  prompt: string;
  maxTokens?: number;
  /** Ask for the answer through this tool (structured output). */
  tool?: ModelTool;
  /** Cache the system prompt (long and stable, like the dashboard guide). */
  cacheSystem?: boolean;
  timeoutMs?: number;
}

export interface AiCallResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /** The tool call's input, when a tool was asked for and the model used it. */
  toolInput?: unknown;
  stopReason?: string | null;
}

export interface AiUsageView {
  usedToday: number;
  dailyLimit: number;
}

export class AiService {
  readonly settings: AiSettingsStore;
  private readonly db: Db;
  private readonly clientFor: ModelClientFactory;

  constructor(options: {
    db: Db;
    sessionSecret: string;
    /** ANTHROPIC_API_KEY, used when no key is set in the admin settings. */
    envKey?: string | null;
    /** Replaced in tests. */
    client?: ModelClientFactory;
  }) {
    this.db = options.db;
    this.settings = new AiSettingsStore({
      db: options.db,
      sessionSecret: options.sessionSecret,
      envKey: options.envKey ?? null,
    });
    this.clientFor = options.client ?? anthropicClient;
  }

  /** True when an admin has set a key and the instance is under its monthly limit. */
  isAvailable(): boolean {
    const settings = this.settings.read();
    if (!settings.apiKey) return false;
    return this.countSince(startOfMonth()) < settings.instanceMonthlyLimit;
  }

  usageFor(userId: string): AiUsageView {
    return { usedToday: this.countSince(startOfDay(), userId), dailyLimit: this.settings.read().userDailyLimit };
  }

  /** Throws ApiError('validation_failed') when the person is over their daily limit. */
  async complete(input: AiCallInput): Promise<AiCallResult> {
    const settings = this.settings.read();
    if (!settings.apiKey) {
      throw new ApiError('validation_failed', 'AI is not set up on this instance.');
    }
    // The limits are checked and the call's usage row written in one step,
    // before the model is called. Checking first and logging afterwards let
    // calls made at the same moment all see the same count and all go through.
    const usageId = this.reserve(input, settings);

    let result: AiCallResult = { text: '', inputTokens: 0, outputTokens: 0 };
    try {
      result = await this.clientFor(settings.apiKey).complete({
        model: settings.model,
        system: input.system,
        prompt: input.prompt,
        maxTokens: input.maxTokens ?? 2048,
        ...(input.tool ? { tool: input.tool } : {}),
        ...(input.cacheSystem ? { cacheSystem: true } : {}),
        ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
      });
      return result;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError('internal_error', 'The AI could not answer just now. Try again in a moment.');
    } finally {
      // A failed call still counts against the limits; it keeps its zero tokens.
      this.db
        .update(aiUsage)
        .set({ inputTokens: result.inputTokens, outputTokens: result.outputTokens })
        .where(eq(aiUsage.id, usageId))
        .run();
    }
  }

  /** Checks both limits and records the call, atomically. Returns the usage row's id. */
  private reserve(input: AiCallInput, settings: { instanceMonthlyLimit: number; userDailyLimit: number; model: string }): string {
    return this.db.transaction(() => {
      if (this.countSince(startOfMonth()) >= settings.instanceMonthlyLimit) {
        throw new ApiError('validation_failed', 'This instance has used all of its AI for the month.');
      }
      const usedToday = this.countSince(startOfDay(), input.userId);
      if (usedToday >= settings.userDailyLimit) {
        throw new ApiError(
          'validation_failed',
          `You have used AI ${usedToday} times today, which is this instance's daily limit. It resets at midnight UTC.`,
        );
      }
      const id = newId('aiu');
      this.db
        .insert(aiUsage)
        .values({
          id,
          userId: input.userId,
          artifactId: input.artifactId ?? null,
          feature: input.feature,
          model: settings.model,
          inputTokens: 0,
          outputTokens: 0,
          createdAt: nowIso(),
        })
        .run();
      return id;
    });
  }

  private countSince(since: string, userId?: string): number {
    const row = this.db
      .select({ count: sql<number>`count(*)` })
      .from(aiUsage)
      .where(
        userId
          ? and(gte(aiUsage.createdAt, since), eq(aiUsage.userId, userId))
          : gte(aiUsage.createdAt, since),
      )
      .get();
    return Number(row?.count ?? 0);
  }
}

function startOfDay(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}

function startOfMonth(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}
