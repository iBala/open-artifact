/**
 * Text and callout widgets for people reading: HTML the server rendered with
 * the doc package's Markdown pipeline and sanitiser (GET .../text), so the
 * viewer never downloads the doc package (~400 KB). The editor renders
 * Markdown itself (it loads the package anyway).
 *
 * renderMarkdown(source) answers from what the server sent. A source it has
 * not seen (somebody just edited the text) waits for the next fetch, which a
 * change to the set of sources starts; if the server still has nothing for it,
 * the widget keeps showing the source as plain text.
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { DashboardStructure } from '@open-artifact/dashboard';
import { dashboardApi } from './api';

const TEXT_PROP: Record<string, string> = { text: 'markdown', callout: 'text' };

export function textSources(structure: DashboardStructure | null): string[] {
  if (!structure) return [];
  const out = new Set<string>();
  for (const widget of structure.widgets) {
    const prop = TEXT_PROP[widget.type];
    const value = prop ? (widget.props as Record<string, unknown>)[prop] : undefined;
    if (typeof value === 'string' && value) out.add(value);
  }
  return [...out].sort();
}

type Waiter = { resolve: (html: string) => void; reject: (error: Error) => void };

export function useServerMarkdown(
  artifactId: string,
  structure: DashboardStructure | null,
  fetchText: (id: string) => Promise<{ widgets: Record<string, { source: string; html: string }> }> = dashboardApi.textHtml,
): (source: string) => string | Promise<string> {
  const known = useRef(new Map<string, string>());
  const waiters = useRef(new Map<string, Waiter[]>());
  const inFlight = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  const sources = textSources(structure);
  const key = sources.join('\u0000');
  const fetcher = useRef(fetchText);
  fetcher.current = fetchText;

  const load = useCallback((): Promise<void> => {
    if (inFlight.current) {
      // Something changed while a fetch was out: fetch once more after it.
      again.current = true;
      return inFlight.current;
    }
    const run = fetcher
      .current(artifactId)
      .then(
        (answer) => {
          for (const { source, html } of Object.values(answer.widgets)) known.current.set(source, html);
        },
        () => undefined,
      )
      .then(() => {
        inFlight.current = null;
        if (again.current) {
          again.current = false;
          return load();
        }
        for (const [source, list] of waiters.current) {
          const html = known.current.get(source);
          for (const waiter of list) {
            if (html === undefined) waiter.reject(new Error('not rendered'));
            else waiter.resolve(html);
          }
        }
        waiters.current.clear();
      });
    inFlight.current = run;
    return run;
  }, [artifactId]);

  useEffect(() => {
    if (!key) return;
    if (sources.every((source) => known.current.has(source))) return;
    void load();
  }, [key, load]);

  // One function for the page's life, so widgets do not re-render for it.
  return useMemo(
    () => (source: string) => {
      const html = known.current.get(source);
      if (html !== undefined) return html;
      return new Promise<string>((resolve, reject) => {
        const list = waiters.current.get(source) ?? [];
        list.push({ resolve, reject });
        waiters.current.set(source, list);
        if (!inFlight.current) void load();
      });
    },
    [load],
  );
}
