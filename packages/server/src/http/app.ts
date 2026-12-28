/**
 * The HTTP application.
 *
 * Built as a factory so tests construct an app over a throwaway database with no
 * network, no ports and no global state. Everything the app needs arrives here as
 * an argument.
 */

import { Hono, type Context, type Next } from 'hono';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib';
import type { Config } from '../config.js';
import type { DatabaseHandle } from '../db/index.js';
import { ArtifactService } from '../artifacts/service.js';
import { ApiError } from '../errors.js';
import { type Logger, silentLogger } from '../logging.js';
import { registerArtifactRoutes } from './routes/artifacts.js';
import { registerViewRoutes } from './routes/view.js';
import { registerLeavingRoutes } from './routes/leaving.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerDeviceRoutes } from './routes/device.js';
import { registerAccountRoutes } from './routes/account.js';
import { registerWebAppRoutes } from './routes/web-app.js';
import { registerSetupRoutes } from './routes/setup.js';
import { registerLegalRoutes } from './routes/legal.js';
import { registerSharingRoutes } from './routes/sharing.js';
import { registerCommentRoutes } from './routes/comments.js';
import { registerNotificationRoutes } from './routes/notifications.js';
import { registerMcpRoutes } from './routes/mcp.js';
import { registerOAuthRoutes } from './routes/oauth.js';
import { registerDocOpsRoutes } from './routes/doc-ops.js';
import { registerFolderRoutes } from './routes/folders.js';
import { FolderService } from '../folders/service.js';
import { FolderSharingService } from '../folders/sharing.js';
import { registerFolderSharingRoutes } from './routes/folder-sharing.js';
import { ReaderService } from '../artifacts/readers.js';
import { registerReaderRoutes } from './routes/readers.js';
import { registerAssetRoutes } from './routes/assets.js';
import { registerPageRoutes } from './routes/pages.js';
import { registerBrandRoutes } from './routes/brands.js';
import { BrandService } from '../brands/service.js';
import { PageService } from '../pages/service.js';
import { AssetService, diskAssetStore, memoryAssetStore } from '../assets/service.js';
import { createRealtime, type Realtime } from '../realtime/server.js';
import { NotificationService } from '../notifications/service.js';
import { CommentService } from '../comments/service.js';
import { SharingService } from '../artifacts/sharing.js';
import { buildOpenApiDocument } from './openapi.js';
import { AuthService } from '../auth/service.js';
import { OAuthService } from '../auth/oauth.js';
import { DeviceFlowService } from '../auth/device-flow.js';
import { createMailer, type Mailer } from '../mail/mailer.js';
import { createGoogleClient, type GoogleClient } from '../auth/google.js';
import { attachUser } from './session.js';
import { createRateLimiter, type RateLimiter } from './rate-limit.js';
import type { UserRow } from '../db/schema.js';
import { sessionCaller, type Caller } from '../auth/caller.js';
import { EventBus } from '../events/bus.js';
import { attachSubscribers } from '../events/subscribers.js';
import { NO_WEBHOOKS, WebhookWorker, attachWebhookOutbox, type WebhookEndpointSource } from '../events/webhooks.js';
import { OpsKernel } from '../types/kernel.js';
import { AiService } from '../ai/service.js';
import type { ModelClientFactory } from '../ai/model.js';
import { CommentResponder } from '../ai/comment-responder.js';
import { VersionService } from '../versions/service.js';
import { registerCollabRoutes } from './routes/collab.js';
import { TemplateService } from '../templates/service.js';
import { ImportService } from '../import/service.js';
import { ExportService } from '../export/service.js';
import { registerTemplateRoutes } from './routes/templates.js';
import { registerImportRoutes } from './routes/import.js';
import { registerExportRoutes } from './routes/export.js';
import { registerDashboardRoutes } from './routes/dashboards.js';
import { composerOf } from '../dashboards/index.js';
import { registerDeckRoutes } from './routes/decks.js';
import { registerSheetRoutes } from './routes/sheets.js';
import { registerPdfRoutes } from './routes/pdfs.js';
import { deckComposerOf } from '../decks/index.js';
import { WorkspaceService } from '../workspaces/service.js';
import { WorkspaceWebhooks } from '../workspaces/webhooks.js';
import { TeamspaceService } from '../teamspaces/service.js';
import { ConnectionService } from '../connections/service.js';
import { DashboardScheduler } from '../dashboards/scheduler.js';
import { HostService, isHostIdentityAddress } from '../hosts/service.js';
import { SigningKeys } from '../hosts/signing-key.js';
import { registerWorkspaceRoutes } from './routes/workspaces.js';
import { registerTeamspaceRoutes } from './routes/teamspaces.js';
import { registerConnectionRoutes } from './routes/connections.js';
import { registerHostRoutes } from './routes/hosts.js';
import { mountUnderBasePath } from './base-path.js';
import { hostCors } from './cors.js';

export interface AppDependencies {
  config: Config;
  database: DatabaseHandle;
  logger?: Logger;
  /** Overridden in tests so no mail leaves the process. */
  mailer?: Mailer;
  /** Overridden in tests so no test ever talks to Google. */
  google?: GoogleClient;
  /**
   * Whether to serve the built web app. Tests that only exercise the API turn
   * this off, so the app's catch-all route does not answer for them.
   */
  serveWebApp?: boolean;
  /** Overridden in tests so no test ever calls the model provider. */
  aiClient?: ModelClientFactory;
  /**
   * Where webhook endpoints come from. None until workspaces configure them;
   * tests pass their own.
   */
  webhookEndpoints?: WebhookEndpointSource;
  /** Send events to the endpoints workspace admins register (index.ts turns this on). */
  workspaceWebhookSource?: boolean;
  /** Overridden in tests so no webhook leaves the process. */
  webhookFetch?: typeof fetch;
  /** Overridden in tests so no JWKS fetch leaves the process. */
  hostFetch?: typeof fetch;
}

export interface AppContext {
  /** Workspaces and membership (DASHBOARDS_PRD.md §4). */
  workspaces: WorkspaceService;
  teamspaces: TeamspaceService;
  /** External Data Connections & dashboard sync run history. */
  connections: ConnectionService;
  /** Background scheduler for scheduled dashboard datasets. Started by index.ts, not tests. */
  dashboardScheduler: DashboardScheduler;
  /** Workspace webhook endpoints and their delivery log (§7). */
  workspaceWebhooks: WorkspaceWebhooks;
  /** Host apps, client credentials, launch tokens (§4). */
  hosts: HostService;
  /** OA's own signing key, published at /.well-known/jwks.json (§5). */
  signingKeys: SigningKeys;
  /** Changes are announced here; follow-ups subscribe (events/subscribers.ts). */
  events: EventBus;
  /** Sends webhook deliveries from the outbox. Started by index.ts, not by tests. */
  webhooks: WebhookWorker;
  /** The ops kernel: one pipeline for every typed artifact's operations. */
  kernel: OpsKernel;
  /** The server's own AI. Hidden everywhere when no key is set. */
  ai: AiService;
  /** Answers @AI in comment threads, after the request that asked returns. */
  responder: CommentResponder;
  versions: VersionService;
  templates: TemplateService;
  imports: ImportService;
  exporter: ExportService;
  config: Config;
  database: DatabaseHandle;
  artifacts: ArtifactService;
  auth: AuthService;
  devices: DeviceFlowService;
  sharing: SharingService;
  folders: FolderService;
  /** Who each folder is shared with, and the folders shared with somebody. */
  folderSharing: FolderSharingService;
  /** Readers of links that require email verification. */
  readers: ReaderService;
  assets: AssetService;
  pages: PageService;
  brands: BrandService;
  realtime: Realtime;
  comments: CommentService;
  notifications: NotificationService;
  oauth: OAuthService;
  rateLimiter: RateLimiter;
  mailer: Mailer;
  google: GoogleClient;
  logger: Logger;
}

/** Values middleware attaches to a request, readable by every handler. */
export type AppEnv = {
  Variables: {
    requestId: string;
    logger: Logger;
    /** The signed-in person, if this request carried a valid credential. */
    user?: UserRow;
    /** Who is calling and what their credential may do (see auth/caller.ts). */
    caller?: Caller;
  };
};

export function createApp({
  config,
  database,
  logger = silentLogger(),
  mailer = createMailer(config.smtp, logger),
  google = config.google ? createGoogleClient(config.google) : unconfiguredGoogleClient(),
  serveWebApp = true,
  aiClient,
  webhookEndpoints: injectedEndpoints = NO_WEBHOOKS,
  workspaceWebhookSource = false,
  webhookFetch,
  hostFetch,
}: AppDependencies): Hono<AppEnv> {
  const events = new EventBus(database.db, logger);
  const workspaces = new WorkspaceService(database.db, (user) => config.adminEmails.includes(user.email.toLowerCase()));
  workspaces.defaultWorkspace();
  // The CRUD behind workspace webhooks always exists; whether events reach the
  // outbox depends on the source index.ts injects (this same class).
  const workspaceWebhooks =
    injectedEndpoints instanceof WorkspaceWebhooks
      ? injectedEndpoints
      : new WorkspaceWebhooks({
          db: database.db,
          sessionSecret: config.sessionSecret,
          baseUrl: config.baseUrl,
          allowInsecureUrls: !config.isProduction,
        });
  const webhookEndpoints: WebhookEndpointSource = workspaceWebhookSource ? workspaceWebhooks : injectedEndpoints;
  const teamspaces = new TeamspaceService(database.db);
  const sharing = new SharingService(database.db, workspaces, teamspaces);
  const comments = new CommentService(database.db);
  // Notifications can share, because the owner tagging somebody new in a
  // comment grants them access in the same breath.
  const notifications = new NotificationService(database.db, sharing);

  const auth = new AuthService({
    db: database.db,
    sessionSecret: config.sessionSecret,
    sessionMaxAgeHours: config.sessionMaxAgeHours,
    oauthTokenMaxAgeHours: config.oauthTokenMaxAgeHours,
    signupMode: config.signupMode,
    signupAllowedDomains: config.signupAllowedDomains,
    // The origin an OAuth access token is bound to, so a token from another
    // instance is refused on /mcp.
    baseUrl: config.baseUrl,
    // Invite-only means "somebody has shared something with this address".
    // Wiring it here is what makes that mode mean anything.
    hasPendingInvite: (email) => sharing.hasPendingInvite(email) || teamspaces.hasPendingInvite(email),
    // The moment somebody proves they own an address, everything waiting for
    // that address becomes theirs.
    onEmailVerified: (userId, email) => {
      sharing.attachPendingInvites(userId, email);
      teamspaces.claimPendingInvites({ id: userId, email, emailVerified: 1 });
    },
  });

  const signingKeys = new SigningKeys(database.db, config.sessionSecret);
  // Made on first start, so /.well-known/jwks.json always has a key to publish.
  signingKeys.ensure();

  const context: AppContext = {
    workspaces,
    workspaceWebhooks,
    hosts: new HostService({
      db: database.db,
      baseUrl: config.baseUrl,
      sessionSecret: config.sessionSecret,
      workspaces,
      allowHs256: config.hosts.allowHs256,
      allowInsecureUrls: !config.isProduction,
      ...(hostFetch ? { fetch: hostFetch } : {}),
    }),
    signingKeys,
    events,
    webhooks: new WebhookWorker({
      db: database.db,
      source: webhookEndpoints,
      logger,
      ...(webhookFetch ? { fetch: webhookFetch } : {}),
    }),
    kernel: undefined as unknown as OpsKernel,
    config,
    database,
    logger,
    // A host's people have reserved .invalid addresses; nothing is ever mailed there.
    mailer: neverToHostAddresses(mailer),
    google,
    artifacts: new ArtifactService({
      db: database.db,
      maxArtifactBytes: config.maxArtifactBytes,
      maxArtifactsPerUser: config.limits.artifactsPerUser,
      maxStorageBytesPerUser: config.limits.storageBytesPerUser,
      markdownPublishesAsDoc: config.markdownPublishesAsDoc,
    }),
    auth,
    sharing,
    teamspaces,
    connections: new ConnectionService(
      database.db,
      config.dataConnectionKey ?? config.sessionSecret,
      !config.isProduction,
      config.hosts.allowPrivateDataEndpoints,
    ),
    dashboardScheduler: undefined as unknown as DashboardScheduler,
    folders: new FolderService(database.db),
    folderSharing: new FolderSharingService(database.db, sharing),
    readers: new ReaderService(database.db),
    assets: new AssetService({
      db: database.db,
      store: config.assetsPath ? diskAssetStore(config.assetsPath) : memoryAssetStore(),
      maxAssetBytes: config.maxAssetBytes,
    }),
    comments,
    notifications,
    oauth: new OAuthService({ db: database.db, auth }),
    rateLimiter: createRateLimiter(),
    // Filled in just below, once the services it needs exist.
    realtime: undefined as unknown as Realtime,
    responder: undefined as unknown as CommentResponder,
    versions: undefined as unknown as VersionService,
    pages: undefined as unknown as PageService,
    brands: new BrandService(database.db, (workspaceId, user) => workspaces.isAdmin(workspaceId, user)),
    templates: undefined as unknown as TemplateService,
    imports: undefined as unknown as ImportService,
    exporter: undefined as unknown as ExportService,
    ai: new AiService({
      db: database.db,
      sessionSecret: config.sessionSecret,
      envKey: config.anthropicApiKey,
      ...(aiClient ? { client: aiClient } : {}),
    }),
    devices: new DeviceFlowService({ db: database.db, auth, baseUrl: config.baseUrl }),
  };

  context.pages = new PageService(database.db, context.artifacts, sharing, context.assets);
  context.dashboardScheduler = new DashboardScheduler(context);
  context.artifacts.events = events;
  // A new artifact with no workspace named lands in its owner's default.
  context.artifacts.workspaceFor = (ownerId) => {
    const owner = context.auth.findUserById(ownerId);
    return owner ? (workspaces.resolve(owner)?.id ?? null) : null;
  };
  context.artifacts.defaultWorkspaceRoleFor = (workspaceId) => workspaces.defaultShareRoleFor(workspaceId);

  context.realtime = createRealtime({
    isLocked: (artifactId) => context.pages.isLocked(artifactId),
    hosts: context.hosts,
    readers: context.readers,
    db: database.db,
    artifacts: context.artifacts,
    sharing,
    auth,
    comments,
    baseUrl: config.baseUrl,
    logger,
    // The live state keeps edit history, so it runs a few times larger than
    // the doc's text: allow four times the artifact limit, up to 16 MB.
    maxStateBytes: Math.min(16 * 1024 * 1024, config.maxArtifactBytes * 4),
  });

  context.responder = new CommentResponder({
    ai: context.ai,
    comments,
    realtime: context.realtime,
    logger,
    artifactType: (id) => context.artifacts.get(id).type,
    isLocked: (id) => context.pages.isLocked(id),
    answerOnDashboard: (thread, askedBy, options) => composerOf(context).answerThread(thread, askedBy, options),
    answerOnDeck: (thread, askedBy) => deckComposerOf(context).answerThread(thread, askedBy),
    kernel: () => context.kernel,
    callerFor: (userId) => {
      const user = context.auth.findUserById(userId);
      return user ? sessionCaller(user) : null;
    },
  });
  attachWebhookOutbox(events, webhookEndpoints);
  attachSubscribers(events, {
    db: database.db,
    artifacts: context.artifacts,
    comments,
    notifications,
    pages: context.pages,
    realtime: () => context.realtime,
    responder: () => context.responder,
    ai: context.ai,
  });
  context.kernel = new OpsKernel({
    db: database.db,
    artifacts: context.artifacts,
    sharing,
    pages: context.pages,
    comments,
    realtime: context.realtime,
  });
  context.versions = new VersionService(database.db, context.artifacts, context.realtime, context.assets.blobs);
  context.templates = new TemplateService({ db: database.db, artifacts: context.artifacts, ai: () => context.ai });
  context.imports = new ImportService({
    artifacts: context.artifacts,
    assets: context.assets,
    folders: context.folders,
    sofficePath: config.sofficePath,
  });
  context.exporter = new ExportService({ assets: context.assets, chromiumPath: config.chromiumPath });

  const app = new Hono<AppEnv>();
  realtimeByApp.set(app, context.realtime);
  contextByApp.set(app, context);

  // Request id first: everything logged for a request, including a crash, carries
  // the same id, so an operator can follow one request through the log.
  app.use('*', async (c, next) => {
    const requestId = c.req.header('x-request-id') ?? randomUUID();
    c.set('requestId', requestId);
    c.set('logger', logger.child({ requestId }));
    c.header('x-request-id', requestId);

    const startedAt = performance.now();
    await next();
    c.get('logger').info('request', {
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      status: c.res.status,
      durationMs: Math.round(performance.now() - startedAt),
    });
  });

  // Compress text/JSON/SVG responses >= 1 KB when the client accepts br or gzip.
  // Registered before denyForeignFrames so its post-next() phase runs after
  // security headers are attached and preserves them on the compressed response.
  app.use('*', compressResponses);

  // Clickjacking: no page of this instance may be framed by another site. The
  // embed view (/embed/:id) is the one exception and names its hosts itself.
  app.use('*', denyForeignFrames);

  // Global security headers (nosniff, Referrer-Policy, Permissions-Policy, HSTS on HTTPS).
  const isHttps = config.baseUrl.startsWith('https://');
  app.use('*', async (c, next) => {
    await next();
    if (!c.res.headers.has('X-Content-Type-Options')) {
      c.res.headers.set('X-Content-Type-Options', 'nosniff');
    }
    if (!c.res.headers.has('Referrer-Policy')) {
      c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    }
    if (!c.res.headers.has('Permissions-Policy')) {
      c.res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    }
    if (isHttps && !c.res.headers.has('Strict-Transport-Security')) {
      c.res.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  });

  // A host's registered origins may call the API with a bearer, never a cookie.
  const ownOrigin = new URL(config.baseUrl).origin;
  app.use('*', hostCors({ ownOrigin, allowedOrigins: () => context.hosts.allAllowedOrigins() }));

  // Identify the caller before any route runs, so every handler can just ask.
  app.use('*', attachUser(context.auth, { workspaces, hosts: context.hosts }));

  // CSRF defense for cookie-authenticated mutations: reject cross-origin/cross-site
  // state-changing requests that rely on the session cookie. Only callers genuinely
  // authenticated via a non-session credential (Bearer/MCP/CLI/host) are exempt.
  app.use('*', async (c, next) => {
    const method = c.req.method;
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      const caller = c.get('caller');
      const isNonSessionCaller = Boolean(caller && caller.via !== 'session');
      const hasCookie = Boolean(c.req.header('cookie'));
      const pathname = new URL(c.req.url).pathname;
      if (!isNonSessionCaller && hasCookie && pathname !== '/auth/host/launch') {
        const origin = c.req.header('origin');
        if (origin && origin !== ownOrigin) {
          throw new ApiError('forbidden', 'Cross-origin cookie requests are not allowed.');
        }
        const fetchSite = c.req.header('sec-fetch-site');
        if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
          throw new ApiError('forbidden', 'Cross-site cookie requests are not allowed.');
        }
      }
    }
    await next();
  });

  // The written-down API. Served so anybody can build their own client, and
  // checked against the registered routes by a test so it cannot quietly go stale.
  app.get('/api/docs', (c) => c.json(buildOpenApiDocument(config.baseUrl)));

  registerHealthRoutes(app, context);
  registerAuthRoutes(app, context);
  registerDeviceRoutes(app, context);
  registerAccountRoutes(app, context);
  registerArtifactRoutes(app, context);
  registerSharingRoutes(app, context);
  registerFolderRoutes(app, context);
  registerFolderSharingRoutes(app, context);
  registerReaderRoutes(app, context);
  registerAssetRoutes(app, context);
  registerPageRoutes(app, context);
  registerBrandRoutes(app, context);
  registerCommentRoutes(app, context);
  registerCollabRoutes(app, context);
  registerDocOpsRoutes(app, context);
  registerDashboardRoutes(app, context);
  registerDeckRoutes(app, context);
  registerSheetRoutes(app, context);
  registerPdfRoutes(app, context);
  registerTemplateRoutes(app, context);
  registerImportRoutes(app, context);
  registerExportRoutes(app, context);
  registerWorkspaceRoutes(app, context);
  registerTeamspaceRoutes(app, context);
  registerConnectionRoutes(app, context);
  registerHostRoutes(app, context);
  registerNotificationRoutes(app, context);
  registerMcpRoutes(app, context);
  registerOAuthRoutes(app, context);
  registerViewRoutes(app, context);
  registerLeavingRoutes(app, context);
  registerSetupRoutes(app, context);
  registerLegalRoutes(app, context);

  // Last: everything the server owns is claimed above, so the app's catch-all
  // only sees addresses that belong to the app.
  if (serveWebApp) registerWebAppRoutes(app, context);

  app.notFound((c) =>
    c.json(
      { error: { code: 'not_found', message: 'No such endpoint.' } },
      404,
    ),
  );

  app.onError((error, c) => {
    if (error instanceof ApiError) {
      // Expected failures. Logged at debug so normal 404s do not fill the log.
      c.get('logger')?.debug('request failed', { code: error.code, status: error.status });

      // Never cached. 404 and 410 are both cacheable by default, which means a
      // browser that once saw "this link has expired" can keep showing it after
      // the owner has turned the link back on — and the person is left pressing
      // a button that already worked. Every refusal here is about who is asking
      // and when, so none of them may be stored.
      c.header('Cache-Control', 'no-store');
      return c.json(error.toResponseBody(), error.status as 400);
    }

    c.get('logger')?.error('unhandled error', {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });

    return c.json(
      {
        error: {
          code: 'internal_error',
          message: 'Something went wrong. The server logs have the details.',
          details: { requestId: c.get('requestId') },
        },
      },
      500,
    );
  });

  // Under OA_BASE_PATH the same app answers with the prefix taken off.
  if (config.basePath) {
    const mounted = mountUnderBasePath(app, config.basePath);
    realtimeByApp.set(mounted, context.realtime);
    contextByApp.set(mounted, context);
    return mounted;
  }

  return app;
}

/**
 * Stands in when the instance has no Google credentials. The routes refuse the
 * request before ever reaching this, so being called at all is a wiring mistake
 * worth hearing about rather than swallowing.
 */
function unconfiguredGoogleClient(): GoogleClient {
  return {
    exchangeCode: () => {
      throw new Error('Google sign-in is not configured on this instance.');
    },
  };
}

function neverToHostAddresses(mailer: Mailer): Mailer {
  return {
    description: mailer.description,
    send: (email) => (isHostIdentityAddress(email.to) ? Promise.resolve() : mailer.send(email)),
  };
}

const realtimeByApp = new WeakMap<Hono<AppEnv>, Realtime>();

/**
 * The live-editing server that belongs to an app. Whoever starts the HTTP
 * server attaches it, so websocket upgrades reach it, and flushes it before
 * the process exits.
 */
export function realtimeOf(app: Hono<AppEnv>): Realtime {
  const realtime = realtimeByApp.get(app);
  if (!realtime) throw new Error('This app was not made by createApp.');
  return realtime;
}

const contextByApp = new WeakMap<Hono<AppEnv>, AppContext>();

/** The services behind an app, for tests that need to wait on background work. */
export function contextOf(app: Hono<AppEnv>): AppContext {
  const context = contextByApp.get(app);
  if (!context) throw new Error('This app was not made by createApp.');
  return context;
}

/**
 * Every HTML response gets `frame-ancestors 'self'` (and X-Frame-Options for
 * older browsers) unless its policy already says who may frame it: the embed
 * view lists its host's origins. Pages this instance frames itself (an
 * artifact's /content, a doc's embed wrapper) are same-origin, so they keep working.
 */
export async function denyForeignFrames(c: Context<AppEnv>, next: Next): Promise<void> {
  await next();
  if (!(c.res.headers.get('Content-Type') ?? '').toLowerCase().startsWith('text/html')) return;
  const policy = c.res.headers.get('Content-Security-Policy');
  if (policy && /(^|;)\s*frame-ancestors\s/i.test(policy)) return;
  const framed = policy ? `${policy.replace(/;\s*$/, '')}; frame-ancestors 'self'` : "frame-ancestors 'self'";
  let headers = c.res.headers;
  try {
    headers.set('Content-Security-Policy', framed);
  } catch {
    // A response whose headers cannot change: copy it.
    c.res = new Response(c.res.body, c.res);
    headers = c.res.headers;
    headers.set('Content-Security-Policy', framed);
  }
  if (!headers.has('X-Frame-Options')) headers.set('X-Frame-Options', 'SAMEORIGIN');
}

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const COMPRESS_MIN_BYTES = 1024;

/**
 * Picks the best supported encoding (`br` preferred over `gzip` on equal q)
 * from an Accept-Encoding header, respecting explicit `q=0` refusals.
 */
export function selectEncoding(acceptEncoding: string | undefined): 'br' | 'gzip' | null {
  if (!acceptEncoding) return null;
  let brQ = 0;
  let gzipQ = 0;

  for (const part of acceptEncoding.split(',')) {
    const [rawName, ...params] = part.trim().toLowerCase().split(';');
    const name = rawName?.trim();
    if (name !== 'br' && name !== 'gzip') continue;
    let q = 1;
    for (const param of params) {
      const [k, v] = param.trim().split('=');
      if (k?.trim() === 'q' && v !== undefined) {
        const parsed = Number.parseFloat(v.trim());
        if (!Number.isNaN(parsed)) q = parsed;
      }
    }
    if (name === 'br') brQ = Math.max(brQ, q);
    else gzipQ = Math.max(gzipQ, q);
  }

  if (brQ <= 0 && gzipQ <= 0) return null;
  return brQ >= gzipQ ? 'br' : 'gzip';
}

function isCompressibleContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const mediaType = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  if (!mediaType || mediaType === 'text/event-stream') return false;
  if (mediaType.startsWith('text/')) return true;
  if (mediaType === 'application/json' || mediaType.endsWith('+json')) return true;
  if (mediaType === 'application/javascript' || mediaType === 'application/ecmascript') return true;
  if (mediaType === 'application/xml' || mediaType.endsWith('+xml')) return true;
  if (mediaType === 'image/svg+xml') return true;
  return false;
}

function appendVary(headers: Headers, token: string): void {
  const existing = headers.get('Vary');
  if (!existing) {
    headers.set('Vary', token);
    return;
  }
  const tokens = existing.split(',').map((t) => t.trim().toLowerCase());
  if (tokens.includes('*') || tokens.includes(token.toLowerCase())) return;
  headers.set('Vary', `${existing}, ${token}`);
}

/**
 * Compresses eligible responses (>= 1 KB, text/JSON/SVG, not already encoded,
 * not SSE or no-transform) using Brotli or Gzip based on Accept-Encoding.
 */
export async function compressResponses(c: Context<AppEnv>, next: Next): Promise<void> {
  await next();
  if (c.req.method === 'HEAD' || c.req.method === 'OPTIONS') return;
  if (!c.res || !c.res.body) return;
  if (c.res.status < 200 || c.res.status === 204 || c.res.status === 206 || c.res.status === 304) return;
  if (c.res.headers.has('Content-Encoding') || c.res.headers.has('Content-Range')) return;
  if (/\bno-transform\b/i.test(c.res.headers.get('Cache-Control') ?? '')) return;
  if (!isCompressibleContentType(c.res.headers.get('Content-Type'))) return;

  const declaredLength = c.res.headers.get('Content-Length');
  const parsedLength = declaredLength !== null ? Number.parseInt(declaredLength, 10) : Number.NaN;
  if (Number.isFinite(parsedLength) && (parsedLength < COMPRESS_MIN_BYTES || parsedLength > 10 * 1024 * 1024)) {
    try {
      appendVary(c.res.headers, 'Accept-Encoding');
    } catch {
      const headers = new Headers(c.res.headers);
      appendVary(headers, 'Accept-Encoding');
      c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers });
    }
    return;
  }

  const encoding = selectEncoding(c.req.header('Accept-Encoding'));
  if (!encoding) {
    try {
      appendVary(c.res.headers, 'Accept-Encoding');
    } catch {
      const headers = new Headers(c.res.headers);
      appendVary(headers, 'Accept-Encoding');
      c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers });
    }
    return;
  }

  const raw = Buffer.from(await c.res.arrayBuffer());
  const headers = new Headers(c.res.headers);
  appendVary(headers, 'Accept-Encoding');

  if (raw.byteLength < COMPRESS_MIN_BYTES) {
    c.res = new Response(raw, { status: c.res.status, statusText: c.res.statusText, headers });
    return;
  }

  const compressed =
    encoding === 'br'
      ? await brotliAsync(raw, {
          params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
            [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
          },
        })
      : await gzipAsync(raw, { level: 6 });

  if (compressed.byteLength >= raw.byteLength) {
    c.res = new Response(raw, { status: c.res.status, statusText: c.res.statusText, headers });
    return;
  }

  headers.set('Content-Encoding', encoding);
  headers.set('Content-Length', String(compressed.byteLength));
  c.res = new Response(new Uint8Array(compressed), {
    status: c.res.status,
    statusText: c.res.statusText,
    headers,
  });
}

