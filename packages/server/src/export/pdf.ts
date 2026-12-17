/**
 * A doc as a PDF, printed by headless Chromium from the standalone HTML.
 *
 * Only instances with Chromium installed (CHROMIUM_PATH) can do this; the web
 * app falls back to the browser's own print dialog elsewhere. The page is
 * printed with every network request refused: images are already inlined, and
 * a doc must never make the server fetch an address on its behalf.
 */

import { chromium, type Browser } from 'playwright-core';
import { ApiError } from '../errors.js';
import { createLimiter } from '../import/limit.js';
import type { PageSize } from './html.js';

/** How long one print may take, start to finish. */
const PRINT_TIMEOUT_MS = 30_000;

/** Chromium prints two docs at a time; a few more wait, the rest are turned away. */
const printer = createLimiter(2, 8, 'PDF export is busy. Try again in a minute.');

let browser: Promise<Browser> | null = null;

function launch(executablePath: string): Promise<Browser> {
  if (browser) return browser;
  const current: Promise<Browser> = chromium
    .launch({ executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
    .then(
      (instance) => {
        // A browser that crashed or was closed is never handed out again: the
        // next export launches a fresh one.
        instance.on('disconnected', () => {
          if (browser === current) browser = null;
        });
        return instance;
      },
      (error: unknown) => {
        if (browser === current) browser = null;
        throw error;
      },
    );
  browser = current;
  return current;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ApiError('validation_failed', 'That doc took too long to print. Use your browser\'s Print instead.')), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export async function htmlToPdf(
  html: string,
  options: { chromiumPath: string | null; pageSize: PageSize; pageNumbers: boolean },
): Promise<Uint8Array> {
  if (!options.chromiumPath) {
    throw new ApiError('unsupported_type', 'This instance cannot make PDFs. Use your browser\'s Print and choose "Save as PDF".');
  }
  const chromiumPath = options.chromiumPath;
  return printer.run(() => print(html, { ...options, chromiumPath }));
}

async function print(
  html: string,
  options: { chromiumPath: string; pageSize: PageSize; pageNumbers: boolean },
): Promise<Uint8Array> {
  let instance: Browser;
  try {
    instance = await launch(options.chromiumPath);
  } catch {
    throw new ApiError('unsupported_type', 'PDF export is not working on this instance right now. Use your browser\'s Print instead.');
  }
  let context: Awaited<ReturnType<Browser['newContext']>>;
  try {
    context = await instance.newContext({ javaScriptEnabled: false });
  } catch {
    // The browser died between launch and now; the next export starts a new one.
    throw new ApiError('unsupported_type', 'PDF export is not working on this instance right now. Use your browser\'s Print instead.');
  }
  try {
    const page = await context.newPage();
    await page.route('**/*', (route) => route.abort());
    await page.setContent(html, { waitUntil: 'load', timeout: 20_000 });
    const pdf = await withTimeout(page.pdf({
      format: options.pageSize,
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: options.pageNumbers,
      headerTemplate: '<span></span>',
      footerTemplate: options.pageNumbers
        ? '<div style="width:100%;font:9px -apple-system,Segoe UI,Arial,sans-serif;color:#8A96A6;text-align:center;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>'
        : '<span></span>',
    }), PRINT_TIMEOUT_MS);
    return new Uint8Array(pdf);
  } finally {
    await context.close().catch(() => undefined);
  }
}

/** Closes the shared browser, for a clean shutdown. */
export async function closePdfBrowser(): Promise<void> {
  const current = browser;
  browser = null;
  if (current) await (await current.catch(() => null))?.close().catch(() => undefined);
}
