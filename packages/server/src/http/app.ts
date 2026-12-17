/**
 * The HTTP application.
 *
 * Built as a factory so tests construct an app over a throwaway database with no
 * network, no ports and no global state. Everything the app needs arrives here as
 * an argument.
 */

import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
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
import { ReaderService } from '../artifacts/readers.js';
import { registerReaderRoutes } from './routes/readers.js';
import { registerAssetRoutes } from './routes/assets.js';
import { registerPageRoutes } from './routes/pages.js';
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
}

export interface AppContext {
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
  /** Readers of links that require email verification. */
  readers: ReaderService;
  assets: AssetService;
  pages: PageService;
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
}: AppDependencies): Hono<AppEnv> {
  const sharing = new SharingService(database.db);
  const comments = new CommentService(database.db);
  // Notifications can share, because the owner tagging somebody new in a
  // comment grants them access in the same breath.
  const notifications = new NotificationService(database.db, sharing);

  const auth = new AuthService({
    db: database.db,
    sessionSecret: config.sessionSecret,
    signupMode: config.signupMode,
    signupAllowedDomains: config.signupAllowedDomains,
    // The origin an OAuth access token is bound to, so a token from another
    // instance is refused on /mcp.
    baseUrl: config.baseUrl,
    // Invite-only means "somebody has shared something with this address".
    // Wiring it here is what makes that mode mean anything.
    hasPendingInvite: (email) => sharing.hasPendingInvite(email),
    // The moment somebody proves they own an address, everything waiting for
    // that address becomes theirs.
    onEmailVerified: (userId, email) => sharing.attachPendingInvites(userId, email),
  });

  const context: AppContext = {
    config,
    database,
    logger,
    mailer,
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
    folders: new FolderService(database.db),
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

  context.pages = new PageService(database.db, context.artifacts, sharing);
  // Backlinks follow every write of a doc's text, however it was written.
  context.artifacts.onDocWritten = (artifactId, content) => context.pages.syncLinks(artifactId, content);

  context.realtime = createRealtime({
    isLocked: (artifactId) => context.pages.isLocked(artifactId),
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
  });
  context.versions = new VersionService(database.db, context.artifacts, context.realtime);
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

  // Identify the caller before any route runs, so every handler can just ask.
  app.use('*', attachUser(context.auth));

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
  registerReaderRoutes(app, context);
  registerAssetRoutes(app, context);
  registerPageRoutes(app, context);
  registerCommentRoutes(app, context);
  registerCollabRoutes(app, context);
  registerDocOpsRoutes(app, context);
  registerTemplateRoutes(app, context);
  registerImportRoutes(app, context);
  registerExportRoutes(app, context);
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
