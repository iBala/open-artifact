/**
 * Server entry point.
 *
 * Boot order matters: read and validate config, open the database and run
 * migrations, then start listening. A server that has started listening has
 * already proven its configuration and its database are good, so a misconfigured
 * instance fails at startup with a readable message instead of failing on a
 * reader's first request.
 */

import { serve } from '@hono/node-server';
import { loadConfig, ConfigError } from './config.js';
import { openDatabase } from './db/index.js';
import { createApp, contextOf, realtimeOf } from './http/app.js';
import type { Server as HttpServer } from 'node:http';
import { createLogger } from './logging.js';
import { closePdfBrowser } from './export/pdf.js';

export function start(): { stop: () => Promise<void>; port: number } {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`\nOpen Artifact cannot start.\n\n${error.message}\n\n`);
      process.exit(1);
    }
    throw error;
  }

  const logger = createLogger({ level: config.logLevel });
  const database = openDatabase({ path: config.databasePath });
  // Events go to the webhook endpoints each workspace's admins register.
  const app = createApp({ config, database, logger, workspaceWebhookSource: true });

  const server = serve({ fetch: app.fetch, port: config.port });
  const realtime = realtimeOf(app);
  realtime.attach(server as HttpServer);
  logger.info('server started', {
    port: config.port,
    baseUrl: config.baseUrl,
    signupMode: config.signupMode,
    googleSignIn: config.google !== null,
  });

  // Uploaded files no doc uses any more: once at start, then hourly. The
  // timer never keeps the process alive on its own.
  const { assets, webhooks, dashboardScheduler } = contextOf(app);
  // Sends webhook deliveries from the outbox, retrying with backoff.
  webhooks.start();
  // Refreshes dashboard datasets that declare a connection schedule (hourly/daily/interval).
  if (process.env.DASHBOARD_SCHEDULER_ENABLED !== 'false') {
    dashboardScheduler.start();
  }
  const sweep = (): void => {
    assets.sweepOrphans().then(
      (removed) => { if (removed > 0) logger.info('unused uploads removed', { removed }); },
      (error: unknown) => logger.error('upload sweep failed', { error: String(error) }),
    );
  };
  sweep();
  const sweeper = setInterval(sweep, 60 * 60 * 1000);
  sweeper.unref();

  const stop = async (): Promise<void> => {
    clearInterval(sweeper);
    dashboardScheduler.stop();
    await webhooks.stop();
    // Live edits still waiting to be written go to disk before anything closes.
    await realtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    // The PDF printer's Chromium, when one was started.
    await closePdfBrowser();
    database.close();
    logger.info('server stopped');
  };

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      void stop().then(() => process.exit(0));
    });
  }

  return { stop, port: config.port };
}

// Only start when run directly, so tests can import this module freely.
if (process.argv[1]?.endsWith('index.js') || process.argv[1]?.endsWith('index.ts')) {
  start();
}
