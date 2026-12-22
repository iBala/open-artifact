/**
 * The embed view: {base}/embed/:id?theme=light|dark&filters=…&chrome=none&host=…
 * (DASHBOARDS_PRD.md §7). A dashboard, or a doc read-only, with no app around
 * it, talking to the page that framed it over postMessage (bridge.ts).
 *
 * - `:id` is the artifact's id or its slug.
 * - `theme` forces light or dark; the host can change it with oa:set-theme.
 * - `filters` is a JSON object of filter id → value, the same shape as
 *   oa:set-filters and oa:filters-changed: {"f:region": "North"}.
 * - `chrome=none` drops the dashboard's own title and the "Open" link too.
 * - `host` names the registered host app whose origins may frame this page
 *   and talk to it. Without it, only this instance's own origin may.
 *
 * Signing in: a cookie works when the host proxies Open Artifact under its
 * own origin. Otherwise the host sends oa:launch and the frame keeps the
 * session token in memory (bridge.ts, transport.ts).
 */

import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { DashboardStructure, FilterValue, FilterValues, Widget } from '@open-artifact/dashboard';
import { endpoints, type ArtifactDetail } from '../api';
import { withBase } from '../base-path';
import { DashboardView, type DashboardFiltersProp } from '../dashboard/DashboardView';
import { useDatasetLoader } from '../dashboard/data';
import { readFilterParams, writeFilterParams } from '../dashboard/filters/filter-url';
import { dashboardApi } from '../dashboard/page/api';
import { EmbeddedArtifact } from '../dashboard/page/EmbeddedArtifact';
import { createRowsLoader } from '../dashboard/page/rows';
import { useLiveDashboard } from '../dashboard/page/useLiveDashboard';
import { useServerMarkdown } from '../dashboard/page/useServerMarkdown';
import { useLiveDoc } from '../doc/live';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { EmbedBridge, hostOriginsFromPage, watchHeight, type SessionState } from './bridge';
import { readEmbedParams } from './params';
import '../dashboard/page/page.css';
import './embed.css';

const DeckReader = lazy(() => import('../deck/DeckReader').then((m) => ({ default: m.DeckReader })));
const DocReader = lazy(() => import('../doc/DocReader').then((m) => ({ default: m.DocReader })));

type Loaded = { state: 'loading' } | { state: 'ready'; artifact: Pick<ArtifactDetail, 'id' | 'slug' | 'type' | 'title'> } | { state: 'missing' };

export default function EmbedScreen({ id }: { id: string }) {
  const params = useMemo(() => readEmbedParams(window.location.search), []);
  const bridge = useMemo(
    () => new EmbedBridge({ self: window, parent: window.parent, hostOrigins: hostOriginsFromPage(document, window.location.search) }),
    [],
  );
  const [theme, setTheme] = useState<'light' | 'dark' | null>(params.theme);
  const [session, setSession] = useState<SessionState>('none');
  /** Bumped when a launch signs the frame in, so everything loads again as that person. */
  const [generation, setGeneration] = useState(0);
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const root = useRef<HTMLDivElement>(null);

  // Listen first, then say hello once we know whether a cookie already signs us in.
  useEffect(() => {
    bridge.start();
    const stopSession = bridge.onSession((state) => {
      setSession(state);
      if (state === 'signed-in') setGeneration((n) => n + 1);
    });
    return () => {
      stopSession();
      bridge.stop();
    };
  }, [bridge]);

  // Filters the host set, kept here so a command that lands before the
  // dashboard has loaded still applies once it has.
  const [hostFilters, setHostFilters] = useState<{ filters: Record<string, unknown>; seq: number } | null>(null);
  useEffect(() => {
    const stop = bridge.onCommand((command) => {
      if (command.type === 'oa:set-theme') setTheme(command.theme);
      if (command.type === 'oa:set-filters') setHostFilters((now) => ({ filters: command.filters, seq: (now?.seq ?? 0) + 1 }));
    });
    return () => {
      stop();
    };
  }, [bridge]);

  useEffect(() => {
    if (!theme) return;
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // Who is reading, then what: again after every launch.
  useEffect(() => {
    let current = true;
    setLoaded({ state: 'loading' });
    void (async () => {
      const me = await endpoints.me().then(
        () => true,
        () => false,
      );
      if (!current) return;
      setSignedIn(me);
      if (generation === 0) bridge.post({ type: 'oa:ready', artifactId: id, signedIn: me, protocol: 1 });
      const artifact = await endpoints.artifactById(id).catch(() => endpoints.artifactBySlug(id)).catch(() => null);
      if (!current) return;
      setLoaded(artifact ? { state: 'ready', artifact } : { state: 'missing' });
    })();
    return () => {
      current = false;
    };
  }, [id, generation, bridge]);

  // The frame's height, for the host to size it.
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    return watchHeight(element, (height) => bridge.post({ type: 'oa:resize', height }));
  }, [bridge]);

  const onClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target as Element | null;
      const widget = target?.closest?.('[data-oa-widget-id]');
      if (!widget) return;
      const datum = target?.closest?.('[data-oa-datum-key]');
      const datumKey = datum?.getAttribute('data-oa-datum-key') ?? undefined;
      bridge.post({ type: 'oa:widget-click', widgetId: widget.getAttribute('data-oa-widget-id') ?? '', ...(datumKey ? { datumKey } : {}) });
    },
    [bridge],
  );

  const waitingForHost = bridge.origins.some((origin) => origin !== window.location.origin) && !signedIn;
  let body;
  if (loaded.state === 'loading' || signedIn === null) {
    body = <div className="oa-embed-loading" aria-busy="true" aria-label="Loading" />;
  } else if (loaded.state === 'missing') {
    body = (
      <p className="oa-embed-notice" role="status">
        {waitingForHost && session !== 'signed-in' ? 'Waiting for sign-in…' : 'This isn’t available to you, or it was deleted.'}
      </p>
    );
  } else if (loaded.artifact.type === 'dashboard') {
    body = (
      <EmbedDashboard
        key={generation}
        artifactId={loaded.artifact.id}
        slug={loaded.artifact.slug}
        live={signedIn === true}
        bridge={bridge}
        initialFilters={params.filters}
        hostFilters={hostFilters}
        theme={theme}
        chrome={params.chrome}
      />
    );
  } else {
    body = (
      <EmbedDoc key={generation} artifactId={loaded.artifact.id} slug={loaded.artifact.slug} type={loaded.artifact.type} live={signedIn === true} bridge={bridge} />
    );
  }

  return (
    <div className="oa-embed" ref={root} onClick={onClick} data-oa-embed={id} data-session={session}>
      {session === 'expired' && <p className="oa-embed-notice oa-embed-expired" role="status">Signing you in again…</p>}
      {body}
      {params.chrome && loaded.state === 'ready' && (
        <a className="oa-embed-open" href={withBase(`/a/${loaded.artifact.slug}`)} target="_blank" rel="noopener">
          Open in Open Artifact ↗
        </a>
      )}
    </div>
  );
}

/** Tells the host when a comment is written on what's open (the server announces it live). */
function useCommentAnnouncements(provider: HocuspocusProvider | null, bridge: EmbedBridge): void {
  useEffect(() => {
    if (!provider) return;
    const onStateless = ({ payload }: { payload: string }) => {
      try {
        const message = JSON.parse(payload) as { type?: string; threadId?: string; commentId?: string; isReply?: boolean };
        if (message.type !== 'comment.created' || !message.threadId || !message.commentId) return;
        bridge.post({ type: 'oa:comment-created', threadId: message.threadId, commentId: message.commentId, isReply: message.isReply === true });
      } catch {
        // Not ours.
      }
    };
    provider.on('stateless', onStateless);
    return () => {
      provider.off('stateless', onStateless);
    };
  }, [provider, bridge]);
}

/** Filter values from the host, kept to the shapes the dashboard's filters take. */
function cleanFilters(structure: DashboardStructure | null, values: Record<string, unknown>): FilterValues {
  if (!structure) return {};
  return readFilterParams(writeFilterParams('', structure.filters, values as FilterValues), structure.filters);
}

const NO_DATASETS: DashboardStructure['datasets'] = [];

interface EmbedDashboardProps {
  artifactId: string;
  slug: string;
  live: boolean;
  bridge: EmbedBridge;
  initialFilters: Record<string, unknown>;
  hostFilters: { filters: Record<string, unknown>; seq: number } | null;
  theme: 'light' | 'dark' | null;
  chrome: boolean;
}

function EmbedDashboard(props: EmbedDashboardProps) {
  return props.live ? <LiveDashboard {...props} /> : <FixedDashboard {...props} />;
}

/** Signed in: the live document, so changes show as they land, and comments are heard. */
function LiveDashboard(props: EmbedDashboardProps) {
  const { structure, live } = useLiveDashboard(props.artifactId, null);
  useCommentAnnouncements(live?.provider ?? null, props.bridge);
  if (live?.status === 'refused') return <p className="oa-embed-notice">This dashboard isn’t available to you.</p>;
  return <DashboardBody {...props} structure={structure} />;
}

/** Signed out (a public dashboard): the structure read once. */
function FixedDashboard(props: EmbedDashboardProps) {
  const [structure, setStructure] = useState<DashboardStructure | null | undefined>(undefined);
  useEffect(() => {
    let current = true;
    dashboardApi.structure(props.artifactId).then(
      (answer) => current && setStructure(answer.structure),
      () => current && setStructure(null),
    );
    return () => {
      current = false;
    };
  }, [props.artifactId]);
  if (structure === null) return <p className="oa-embed-notice">This dashboard isn’t available to you.</p>;
  return <DashboardBody {...props} structure={structure ?? null} />;
}

function DashboardBody(props: EmbedDashboardProps & { structure: DashboardStructure | null }) {
  const { artifactId, bridge, structure } = props;
  // Filters: from the address once, then from the viewer and the host.
  const [values, setValues] = useState<FilterValues>({});
  const loader = useMemo(() => createRowsLoader(artifactId), [artifactId]);
  const datasets = structure?.datasets ?? NO_DATASETS;
  // Per-viewer rows are asked for with the filters on screen (the host may narrow them).
  const { data, status, reload } = useDatasetLoader(datasets, loader, { filters: values });
  const renderMarkdown = useServerMarkdown(artifactId, structure);
  const renderEmbed = useMemo(() => (id: string, _widget: Widget) => <EmbeddedArtifact artifactId={id} depth={1} />, []);

  const seeded = useRef(false);
  useEffect(() => {
    if (!structure || seeded.current) return;
    seeded.current = true;
    setValues(cleanFilters(structure, props.hostFilters?.filters ?? props.initialFilters));
  }, [structure, props.initialFilters, props.hostFilters]);
  const applied = useRef(props.hostFilters?.seq ?? 0);
  useEffect(() => {
    if (!structure || !props.hostFilters || props.hostFilters.seq === applied.current) return;
    applied.current = props.hostFilters.seq;
    setValues(cleanFilters(structure, props.hostFilters.filters));
  }, [structure, props.hostFilters]);
  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (!seeded.current) return;
    const key = JSON.stringify(values);
    if (announced.current === null) {
      announced.current = key;
      return;
    }
    if (announced.current === key) return;
    announced.current = key;
    bridge.post({ type: 'oa:filters-changed', filters: values as Record<string, unknown> });
  }, [values, bridge]);
  const filters: DashboardFiltersProp = useMemo(
    () => ({
      values,
      setValue: (filterId: string, value: FilterValue | null | undefined) =>
        setValues((now) => {
          const next = { ...now };
          if (value === undefined) delete next[filterId];
          else next[filterId] = value;
          return next;
        }),
      reset: () => setValues({}),
    }),
    [values],
  );

  // Commands from the host.
  const latest = useRef({ structure, reload, live: props.live, values });
  latest.current = { structure, reload, live: props.live, values };
  useEffect(
    () =>
      bridge.onCommand((command) => {
        const { structure: now, reload: again, live, values: current } = latest.current;
        if (command.type === 'oa:refresh' && now) {
          for (const dataset of now.datasets) {
            if (dataset.source && live) {
              void dashboardApi.pull(artifactId, dataset.id, dataset.access === 'per_viewer' ? current : undefined).then(
                () => again(dataset.id),
                () => again(dataset.id),
              );
            } else again(dataset.id);
          }
        }
      }),
    [bridge, artifactId],
  );

  if (!structure) return <div className="oa-embed-loading" aria-busy="true" aria-label="Loading the dashboard" />;
  return (
    <div className="oa-dpage" data-oa-dashboard-page={artifactId} data-mode="embedded">
      <DashboardView
        structure={structure}
        data={data}
        datasetStatus={status}
        filters={filters}
        renderMarkdown={renderMarkdown}
        renderEmbed={renderEmbed}
        showHeader={props.chrome}
        {...(props.theme ? { appTheme: props.theme } : {})}
      />
    </div>
  );
}

function EmbedDoc(props: { artifactId: string; slug: string; type: string; live: boolean; bridge: EmbedBridge }) {
  const [attempt, setAttempt] = useState(0);
  useEffect(() => props.bridge.onCommand((command) => command.type === 'oa:refresh' && setAttempt((n) => n + 1)), [props.bridge]);
  return (
    <>
      {props.live && props.type === 'doc' && <DocAnnouncements artifactId={props.artifactId} bridge={props.bridge} />}
      <Suspense fallback={<div className="oa-embed-loading" aria-busy="true" />}>
        {props.type === 'deck' ? <DeckReader key={attempt} artifactId={props.artifactId} compact /> : <DocReader key={attempt} slug={props.slug} artifactId={props.artifactId} />}
      </Suspense>
    </>
  );
}

/** Joins the doc's live room only to hear about comments; the page itself is the server's rendering. */
function DocAnnouncements({ artifactId, bridge }: { artifactId: string; bridge: EmbedBridge }) {
  const live = useLiveDoc(artifactId);
  useCommentAnnouncements(live?.provider ?? null, bridge);
  return null;
}
