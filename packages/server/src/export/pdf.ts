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
import type { PageSize } from './html.js';

let browser: Promise<Browser> | null = null;

function launch(executablePath: string): Promise<Browser> {
  if (!browser) {
    browser = chromium.launch({ executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] }).catch((error) => {
      browser = null;
      throw error;
    });
  }
  return browser;
}

export async function htmlToPdf(
  html: string,
  options: { chromiumPath: string | null; pageSize: PageSize; pageNumbers: boolean },
): Promise<Uint8Array> {
  if (!options.chromiumPath) {
    throw new ApiError('unsupported_type', 'This instance cannot make PDFs. Use your browser\'s Print and choose "Save as PDF".');
  }
  let instance: Browser;
  try {
    instance = await launch(options.chromiumPath);
  } catch {
    throw new ApiError('unsupported_type', 'PDF export is not working on this instance right now. Use your browser\'s Print instead.');
  }
  const context = await instance.newContext({ javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.route('**/*', (route) => route.abort());
    await page.setContent(html, { waitUntil: 'load', timeout: 20_000 });
    const pdf = await page.pdf({
      format: options.pageSize,
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: options.pageNumbers,
      headerTemplate: '<span></span>',
      footerTemplate: options.pageNumbers
        ? '<div style="width:100%;font:9px -apple-system,Segoe UI,Arial,sans-serif;color:#8A96A6;text-align:center;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>'
        : '<span></span>',
    });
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
