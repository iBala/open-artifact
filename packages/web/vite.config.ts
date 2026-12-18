import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * The dashboard package checks text widgets' Markdown with @open-artifact/doc,
 * which brings the whole doc editor. In the browser that check is only the
 * editor's instant dry run (the server checks every batch for real), so the
 * package's import goes to a stand-in that loads the doc package on first use
 * (src/dashboard/editor/markdown-check.ts). Everything else still imports the
 * doc package directly.
 */
function lazyDocForDashboard(): Plugin {
  const shim = fileURLToPath(new URL('./src/dashboard/editor/markdown-check.ts', import.meta.url));
  return {
    name: 'oa-lazy-doc-for-dashboard',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source !== '@open-artifact/doc' || !importer) return null;
      return /[\\/](packages[\\/]dashboard|@open-artifact[\\/]dashboard)[\\/]/.test(importer) ? shim : null;
    },
  };
}

/** Where the API lives in development. Override when port 3000 is taken. */
const API = process.env.OPEN_ARTIFACT_API ?? 'http://127.0.0.1:3000';

export default defineConfig({
  plugins: [lazyDocForDashboard(), react(), tailwindcss()],
  /*
   * Relative, so one build serves at the root or under any OA_BASE_PATH chosen
   * at deploy time. Chunks find each other relative to themselves; the server
   * turns the document's "./" into the base path as it serves it (web-app.ts),
   * which at the root gives back exactly the absolute "/" addresses of before.
   */
  base: './',
  build: {
    // The server serves this directory, so one container ships both and there is
    // no separate static host to run.
    outDir: '../server/public',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': API,
      '/auth': API,
      '/healthz': API,
      // The page a doc's embeds are framed through (/embed?url=…). Not
      // /embed/:id, the embed view, which is a screen of this app.
      '^/embed\\?': API,
      // Live editing of docs: a websocket, so it needs proxying as one.
      '/realtime': { target: API, ws: true },

      /*
       * Only the artifact's own bytes go to the server. The page at /a/:slug is a
       * screen in this app now, so Vite has to serve it in development just as
       * the app's catch-all does in production. Proxying all of /a would hand the
       * viewer back to the server and the sidebar would never appear.
       */
      '^/a/[^/]+/content$': API,
    },
  },
});
