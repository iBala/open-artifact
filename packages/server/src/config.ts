import { dirname, join } from 'node:path';

/**
 * Boot-time configuration.
 *
 * Self-host failures are almost always environment typos. This module turns them
 * into one readable error at boot instead of a mystery at runtime, and it reports
 * every problem at once so an operator fixes their .env in a single pass.
 *
 * Every supported variable is documented in deploy/env.example.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type SignupMode = 'open' | 'invite-only' | 'domain-allowlist';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string | null;
  password: string | null;
  from: string;
}

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
}

export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  /**
   * Public address of this instance, no trailing slash: BASE_URL, plus
   * OA_BASE_PATH when the instance is served under a sub-path. All links are
   * built from it.
   */
  baseUrl: string;
  /**
   * OA_BASE_PATH: the sub-path every route lives under, such as /artifacts,
   * when a host proxies Open Artifact under its own domain. Empty (the
   * default) serves from the root, as before. No trailing slash.
   */
  basePath: string;
  databasePath: string;
  /**
   * Where uploaded files live. Null keeps them in memory, which only an
   * in-memory database (tests) uses: a file must not outlive the rows that
   * point at it, nor vanish while they remain.
   */
  assetsPath: string | null;
  /** The largest single upload this instance accepts. */
  maxAssetBytes: number;
  /**
   * New Markdown publishes become docs. Turned on once existing Markdown has
   * been converted (see plans/docs-m6-runbook.md). Off by default.
   */
  markdownPublishesAsDoc: boolean;
  sessionSecret: string;
  /** Optional dedicated encryption seed for data connection secrets (DATA_CONNECTION_KEY, >= 32 chars). */
  dataConnectionKey: string | null;
  /** Optional hard max age in hours for browser sessions & CLI device-flow tokens (SESSION_MAX_AGE_HOURS). */
  sessionMaxAgeHours: number | null;
  /** Optional hard max age in hours for MCP OAuth connections & tokens (OAUTH_TOKEN_MAX_AGE_HOURS). */
  oauthTokenMaxAgeHours: number | null;
  logLevel: LogLevel;
  maxArtifactBytes: number;
  signupMode: SignupMode;
  signupAllowedDomains: string[];
  /** Null when Google sign-in is not configured; the login page then offers email codes only. */
  google: GoogleConfig | null;
  /** Null when no mail server is configured; only allowed outside production. */
  smtp: SmtpConfig | null;
  /**
   * Where privacy questions go, shown on /privacy. Null when the operator has not
   * set one, and the policy then says plainly that there is no published address
   * rather than printing one that bounces.
   */
  privacyContactEmail: string | null;
  /**
   * Domain-verification value for the ChatGPT plugins directory, served verbatim
   * at /.well-known/openai-apps-challenge. Null when this instance is not being
   * submitted anywhere, and the address then does not exist at all.
   */
  openaiAppsChallenge: string | null;
  /**
   * Who may change instance settings, such as the AI key (ADMIN_EMAILS, comma
   * separated, lower case). Empty: nobody, and the settings are read-only.
   */
  adminEmails: string[];
  /** ANTHROPIC_API_KEY: the AI key used when an admin has not set one. */
  anthropicApiKey: string | null;
  /**
   * LibreOffice, for importing .doc, .odt and .rtf by converting them to .docx
   * first. Null: those formats are refused with a message saying why.
   */
  sofficePath: string | null;
  /** Chromium, for printing docs to PDF. Null: the web app prints in the browser. */
  chromiumPath: string | null;

  /** Host apps (DASHBOARDS_PRD.md §4). */
  hosts: {
    /**
     * OA_HOST_ALLOW_HS256: accept HS256 shared secrets from hosts. For local
     * development only; refused in production.
     */
    allowHs256: boolean;
    /**
     * OA_COOKIE_PATH: the path the session cookie set by a host launch is
     * scoped to. '/' unless the instance is served under a base path.
     */
    cookiePath: string;
    /**
     * OA_HOST_DATA_ALLOW_PRIVATE: let pull refreshes (§5) reach a host data
     * endpoint on a private, loopback or link-local address. On outside
     * production (development and tests run their hosts locally); off in
     * production unless set, for a host on the same private network.
     */
    allowPrivateDataEndpoints: boolean;
  };

  /**
   * How much one person may keep and how fast they may do things.
   *
   * Defaults are sized for a team instance: generous enough that nobody working
   * normally will ever see them, tight enough that an agent stuck in a loop
   * stops before it fills a disk.
   */
  limits: {
    /** Artifacts one person may have at once. */
    artifactsPerUser: number;
    /** Total bytes of artifact content one person may keep. */
    storageBytesPerUser: number;
    /** Publishes or updates per hour, per person. */
    publishesPerHour: number;
    /** Comments per hour, per person. */
    commentsPerHour: number;
    /** Sign-in codes per hour, per address asking. Sends real email, so tightest. */
    authRequestsPerHour: number;
    /** New shares per hour, per person. Sends real email, so kept low. */
    sharesPerHour: number;
    /** Rows one dashboard dataset may hold (DASHBOARDS_PRD.md §1). Above it, the host aggregates. */
    datasetMaxRows: number;
    /** Uncompressed JSON bytes one dashboard dataset may hold. */
    datasetMaxBytes: number;
  };
}

const LOG_LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error'];
const SIGNUP_MODES: SignupMode[] = ['open', 'invite-only', 'domain-allowlist'];
const NODE_ENVS = ['development', 'test', 'production'] as const;

const MIN_SESSION_SECRET_LENGTH = 32;

export class ConfigError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(
      `Configuration is not valid. Fix the following and start again:\n` +
        problems.map((problem) => `  - ${problem}`).join('\n'),
    );
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

type Env = Record<string, string | undefined>;

/** Collects problems so the operator sees all of them in one boot attempt. */
class Problems {
  private readonly list: string[] = [];

  add(message: string): void {
    this.list.push(message);
  }

  throwIfAny(): void {
    if (this.list.length > 0) throw new ConfigError(this.list);
  }
}

function read(env: Env, key: string): string | undefined {
  const raw = env[key];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

function readInteger(
  env: Env,
  key: string,
  fallback: number,
  problems: Problems,
  bounds: { min: number; max: number },
): number {
  const raw = read(env, key);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value)) {
    problems.add(`${key} must be a whole number, got "${raw}".`);
    return fallback;
  }
  if (value < bounds.min || value > bounds.max) {
    problems.add(`${key} must be between ${bounds.min} and ${bounds.max}, got ${value}.`);
    return fallback;
  }
  return value;
}

function readOptionalPositiveHours(env: Env, key: string, problems: Problems): number | null {
  const raw = read(env, key);
  if (raw === undefined) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 8760) {
    problems.add(`${key} must be a positive number of hours (up to 8760), got "${raw}".`);
    return null;
  }
  return value;
}

function readChoice<T extends string>(
  env: Env,
  key: string,
  choices: readonly T[],
  fallback: T,
  problems: Problems,
): T {
  const raw = read(env, key);
  if (raw === undefined) return fallback;
  if (!(choices as readonly string[]).includes(raw)) {
    problems.add(`${key} must be one of: ${choices.join(', ')}. Got "${raw}".`);
    return fallback;
  }
  return raw as T;
}

function readBoolean(env: Env, key: string, fallback: boolean, problems: Problems): boolean {
  const raw = read(env, key);
  if (raw === undefined) return fallback;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  problems.add(`${key} must be true or false. Got "${raw}".`);
  return fallback;
}

function readBaseUrl(env: Env, problems: Problems): string {
  const raw = read(env, 'BASE_URL');
  if (raw === undefined) {
    problems.add(
      'BASE_URL is required. Set it to the public address of this instance, for example https://artifacts.example.com',
    );
    return '';
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    problems.add(`BASE_URL must be a full URL including http:// or https://. Got "${raw}".`);
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    problems.add(`BASE_URL must use http or https. Got "${parsed.protocol}".`);
    return '';
  }
  return raw.replace(/\/+$/, '');
}

/** OA_BASE_PATH: '' or a path like /artifacts, without a trailing slash. */
function readBasePath(env: Env, problems: Problems): string {
  const raw = read(env, 'OA_BASE_PATH');
  if (raw === undefined) return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (trimmed === '') return '';
  if (!/^(\/[A-Za-z0-9._~-]+)+$/.test(trimmed) || /\/\.{1,2}(\/|$)/.test(trimmed)) {
    problems.add(`OA_BASE_PATH must be a path such as /artifacts: segments of letters, digits, ".", "_", "~" or "-". Got "${raw}".`);
    return '';
  }
  return trimmed;
}

/**
 * BASE_URL names the origin; OA_BASE_PATH the sub-path. BASE_URL may already
 * end in the base path, which is the same thing said twice; any other path on
 * it alongside OA_BASE_PATH is a contradiction worth stopping for. Without a
 * base path BASE_URL is used exactly as given, as it always was.
 */
function withBasePath(baseUrl: string, basePath: string, problems: Problems): string {
  if (!basePath || !baseUrl) return baseUrl;
  const path = new URL(baseUrl).pathname.replace(/\/+$/, '');
  if (path === basePath) return baseUrl;
  if (path !== '') {
    problems.add(`BASE_URL has the path "${path}" but OA_BASE_PATH is "${basePath}". Set BASE_URL to the origin (such as https://example.com) and the path in OA_BASE_PATH.`);
    return baseUrl;
  }
  return `${baseUrl}${basePath}`;
}

function readSignupDomains(env: Env, mode: SignupMode, problems: Problems): string[] {
  const raw = read(env, 'SIGNUP_ALLOWED_DOMAINS');
  const domains = (raw ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  if (mode === 'domain-allowlist' && domains.length === 0) {
    problems.add(
      'SIGNUP_ALLOWED_DOMAINS is required when SIGNUP_MODE is domain-allowlist. Give a comma separated list, for example: example.com,zorp.one',
    );
  }
  return domains;
}

function readGoogle(env: Env, problems: Problems): GoogleConfig | null {
  const clientId = read(env, 'GOOGLE_CLIENT_ID');
  const clientSecret = read(env, 'GOOGLE_CLIENT_SECRET');
  if (clientId === undefined && clientSecret === undefined) return null;
  if (clientId === undefined) {
    problems.add('GOOGLE_CLIENT_ID is required when GOOGLE_CLIENT_SECRET is set.');
    return null;
  }
  if (clientSecret === undefined) {
    problems.add('GOOGLE_CLIENT_SECRET is required when GOOGLE_CLIENT_ID is set.');
    return null;
  }
  return { clientId, clientSecret };
}

function readSmtp(env: Env, isProduction: boolean, problems: Problems): SmtpConfig | null {
  const host = read(env, 'SMTP_HOST');
  if (host === undefined) {
    if (isProduction) {
      problems.add(
        'SMTP_HOST is required in production. Sign-in links and share notifications are sent by email, so the server will not start without a mail server.',
      );
    }
    return null;
  }
  const port = readInteger(env, 'SMTP_PORT', 587, problems, { min: 1, max: 65535 });
  const from = read(env, 'MAIL_FROM');
  if (from === undefined) {
    problems.add(
      'MAIL_FROM is required when SMTP_HOST is set. Use the address emails are sent from, for example: Open Artifact <no-reply@example.com>',
    );
  }
  return {
    host,
    port,
    // Port 465 is implicit TLS; 587 and 25 upgrade with STARTTLS.
    secure: read(env, 'SMTP_SECURE') === 'true' || port === 465,
    user: read(env, 'SMTP_USER') ?? null,
    password: read(env, 'SMTP_PASSWORD') ?? null,
    from: from ?? '',
  };
}

function readSessionSecret(env: Env, problems: Problems): string {
  const secret = read(env, 'SESSION_SECRET');
  if (secret === undefined) {
    problems.add(
      `SESSION_SECRET is required. Generate one with: openssl rand -hex 32 (at least ${MIN_SESSION_SECRET_LENGTH} characters).`,
    );
    return '';
  }
  if (secret.length < MIN_SESSION_SECRET_LENGTH) {
    problems.add(
      `SESSION_SECRET must be at least ${MIN_SESSION_SECRET_LENGTH} characters. Generate one with: openssl rand -hex 32`,
    );
  }
  return secret;
}

function readOptionalDataConnectionKey(env: Env, problems: Problems): string | null {
  const raw = read(env, 'DATA_CONNECTION_KEY');
  if (raw === undefined) return null;
  if (raw.length < MIN_SESSION_SECRET_LENGTH) {
    problems.add(
      `DATA_CONNECTION_KEY must be at least ${MIN_SESSION_SECRET_LENGTH} characters when set.`,
    );
    return null;
  }
  return raw;
}

/**
 * Parses and validates the environment. Throws ConfigError listing every problem.
 * Pure: takes the environment as an argument so tests never touch process.env.
 */
export function loadConfig(env: Env): Config {
  const problems = new Problems();

  const nodeEnv = readChoice(env, 'NODE_ENV', NODE_ENVS, 'development', problems);
  const isProduction = nodeEnv === 'production';
  const signupMode = readChoice(env, 'SIGNUP_MODE', SIGNUP_MODES, 'invite-only', problems);

  const basePath = readBasePath(env, problems);
  const config: Config = {
    nodeEnv,
    isProduction,
    port: readInteger(env, 'PORT', 3000, problems, { min: 1, max: 65535 }),
    baseUrl: withBasePath(readBaseUrl(env, problems), basePath, problems),
    basePath,
    databasePath: read(env, 'DATABASE_PATH') ?? './data/open-artifact.db',
    assetsPath: readAssetsPath(env),
    markdownPublishesAsDoc: readBoolean(env, 'MARKDOWN_PUBLISHES_AS_DOC', false, problems),
    maxAssetBytes: readInteger(env, 'MAX_ASSET_BYTES', 25 * 1024 * 1024, problems, {
      min: 1024,
      max: 2 * 1024 * 1024 * 1024,
    }),
    sessionSecret: readSessionSecret(env, problems),
    dataConnectionKey: readOptionalDataConnectionKey(env, problems),
    sessionMaxAgeHours: readOptionalPositiveHours(env, 'SESSION_MAX_AGE_HOURS', problems),
    oauthTokenMaxAgeHours: readOptionalPositiveHours(env, 'OAUTH_TOKEN_MAX_AGE_HOURS', problems),
    logLevel: readChoice(env, 'LOG_LEVEL', LOG_LEVELS, 'info', problems),
    maxArtifactBytes: readInteger(env, 'MAX_ARTIFACT_BYTES', 5 * 1024 * 1024, problems, {
      min: 1024,
      max: 512 * 1024 * 1024,
    }),
    signupMode,
    signupAllowedDomains: readSignupDomains(env, signupMode, problems),
    google: readGoogle(env, problems),
    smtp: readSmtp(env, isProduction, problems),
    privacyContactEmail: read(env, 'PRIVACY_CONTACT_EMAIL') ?? null,
    openaiAppsChallenge: read(env, 'OPENAI_APPS_CHALLENGE') ?? null,
    adminEmails: (read(env, 'ADMIN_EMAILS') ?? '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.includes('@')),
    anthropicApiKey: read(env, 'ANTHROPIC_API_KEY') ?? null,
    sofficePath: read(env, 'SOFFICE_PATH') ?? null,
    chromiumPath: read(env, 'CHROMIUM_PATH') ?? null,
    hosts: {
      allowHs256: readHs256Flag(env, isProduction, problems),
      cookiePath: readCookiePath(env, basePath, problems),
      allowPrivateDataEndpoints: readBoolean(env, 'OA_HOST_DATA_ALLOW_PRIVATE', !isProduction, problems),
    },
    limits: {
      artifactsPerUser: readInteger(env, 'MAX_ARTIFACTS_PER_USER', 500, problems, {
        min: 1,
        max: 1_000_000,
      }),
      storageBytesPerUser: readInteger(
        env,
        'MAX_STORAGE_BYTES_PER_USER',
        500 * 1024 * 1024,
        problems,
        { min: 1024, max: 1024 * 1024 * 1024 * 100 },
      ),
      publishesPerHour: readInteger(env, 'MAX_PUBLISHES_PER_HOUR', 120, problems, {
        min: 1,
        max: 100_000,
      }),
      commentsPerHour: readInteger(env, 'MAX_COMMENTS_PER_HOUR', 300, problems, {
        min: 1,
        max: 100_000,
      }),
      authRequestsPerHour: readInteger(env, 'MAX_AUTH_REQUESTS_PER_HOUR', 20, problems, {
        min: 1,
        max: 10_000,
      }),
      sharesPerHour: readInteger(env, 'MAX_SHARES_PER_HOUR', 30, problems, {
        min: 1,
        max: 10_000,
      }),
      datasetMaxRows: readInteger(env, 'DASHBOARD_DATASET_MAX_ROWS', 100_000, problems, {
        min: 1,
        max: 10_000_000,
      }),
      datasetMaxBytes: readInteger(env, 'DASHBOARD_DATASET_MAX_BYTES', 20 * 1024 * 1024, problems, {
        min: 1024,
        max: 1024 * 1024 * 1024,
      }),
    },
  };

  problems.throwIfAny();
  return config;
}

function readHs256Flag(env: Env, isProduction: boolean, problems: Problems): boolean {
  const allowed = readBoolean(env, 'OA_HOST_ALLOW_HS256', false, problems);
  if (allowed && isProduction) {
    problems.add('OA_HOST_ALLOW_HS256 is for development only and cannot be set in production. Give hosts an ES256 or EdDSA key instead.');
  }
  return allowed;
}

function readCookiePath(env: Env, basePath: string, problems: Problems): string {
  const path = read(env, 'OA_COOKIE_PATH') ?? (basePath || '/');
  if (!path.startsWith('/') || /[\s;,]/.test(path)) {
    problems.add('OA_COOKIE_PATH must be a path starting with "/", such as /artifacts.');
    return '/';
  }
  return path;
}

/** Next to the database unless set, so one volume and one backup hold everything. */
function readAssetsPath(env: Record<string, string | undefined>): string | null {
  const explicit = read(env, 'ASSETS_PATH');
  if (explicit) return explicit;
  const database = read(env, 'DATABASE_PATH') ?? './data/open-artifact.db';
  if (database === ':memory:') return null;
  return join(dirname(database), 'assets');
}
