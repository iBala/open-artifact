/**
 * A dashboard for somebody signed in: the page the type registry opens.
 *
 * - The structure is the live Y.Doc (useLiveDashboard), re-drawn on every
 *   change from anybody: a person in the editor, an agent's ops, a refresh.
 * - Rows load per dataset version from the rows endpoint (page/rows.ts);
 *   values are computed in the browser.
 * - Filters live in the address.
 * - Reading or Editing, like a doc: editors and owners may switch; commenters
 *   and viewers read. Editing loads its own chunk and sends ops to the server.
 * - Comments on widgets and data points go to the app's comments margin.
 */

import { appUrl, withBase } from '../../base-path';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DashboardStructure, FilterValues, OpAuthor, Widget } from '@open-artifact/dashboard';
import type { LiveEditorProps } from '../../types/registry';
import { ApiError } from '../../api';
import { useRouter } from '../../router';
import { DashboardView } from '../DashboardView';
import { useDatasetLoader } from '../data';
import { useDashboardFilters } from '../filters/useDashboardFilters';
import { dashboardApi, slugOfUrl } from './api';
import { DashboardHistory } from './DashboardHistory';
import { EmbeddedArtifact } from './EmbeddedArtifact';
import { createRowsLoader } from './rows';
import { useLiveDashboard } from './useLiveDashboard';
import { useServerMarkdown } from './useServerMarkdown';
import { useWidgetComments } from './WidgetComments';
import type { LiveDoc } from '../../doc/live';
import './page.css';

const EditingSurface = lazy(() => import('./EditingSurface'));

type Mode = 'reading' | 'editing';

const NO_DATASETS: DashboardStructure['datasets'] = [];
const NO_FILTERS: DashboardStructure['filters'] = [];

export const SENSITIVE_REASON = 'This dashboard is marked sensitive, so it can’t be shared with anybody who has the link.';

export default function DashboardPage(props: LiveEditorProps) {
  const { artifact, person, onTitle, onSharePolicy, onThreadsChanged } = props;
  const canEdit = artifact.youMay?.edit ?? false;
  const { live, structure } = useLiveDashboard(artifact.id, person);
  const [chosen, setChosen] = useState<Mode | null>(null);
  const [history, setHistory] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { navigate } = useRouter();

  // A new, empty dashboard opens ready to build; one with widgets opens to read.
  useEffect(() => {
    if (structure && chosen === null) setChosen(canEdit && structure.widgets.length === 0 ? 'editing' : 'reading');
  }, [structure, chosen, canEdit]);
  const mode: Mode = chosen === 'editing' && canEdit ? 'editing' : 'reading';

  // The bar's title follows renames from anybody.
  const title = structure?.title;
  useEffect(() => {
    if (title) onTitle?.(title);
  }, [title, onTitle]);

  // A sensitive dashboard cannot be public: the share dialog says why.
  const sensitive = structure?.meta.sensitive === true;
  useEffect(() => {
    onSharePolicy?.({ publicBlocked: sensitive ? SENSITIVE_REASON : null });
  }, [sensitive, onSharePolicy]);

  const filters = useDashboardFilters(structure?.filters ?? NO_FILTERS);
  const loader = useMemo(() => createRowsLoader(artifact.id), [artifact.id]);
  // Per-viewer rows are asked for with the current filters (the host may narrow them).
  const { data, status, reload } = useDatasetLoader(structure?.datasets ?? NO_DATASETS, loader, { filters: filters.values });
  const refresh = useRefresh(artifact.id, structure, filters.values, reload, setNotice, canEdit);
  // Rows shown with a caveat: per-viewer rows the host could not refresh.
  const notes = Object.values(status).flatMap((s) => (s.state === 'ready' && s.note ? [s.note] : []));
  const serverMarkdown = useServerMarkdown(artifact.id, structure);

  const comments = useWidgetComments({
    artifactId: artifact.id,
    structure,
    threads: props.threads,
    activeThreadId: props.activeThreadId,
    revealCount: props.revealCount,
    canComment: props.canComment,
    commenting: props.commenting,
    isOwner: props.isOwner,
    datumClicks: mode === 'reading',
    onFocusThread: props.onFocusThread,
    onRevealThread: props.onRevealThread,
    onThreadsChanged,
  });

  // A widget added or deleted elsewhere can attach or detach threads: re-read them once things settle.
  const widgetKey = structure?.widgets.map((w) => w.id).sort().join(',') ?? null;
  const seenKey = useRef<string | null>(null);
  useEffect(() => {
    if (widgetKey === null) return;
    if (seenKey.current === null) {
      seenKey.current = widgetKey;
      return;
    }
    if (seenKey.current === widgetKey) return;
    seenKey.current = widgetKey;
    const timer = window.setTimeout(onThreadsChanged, 2500);
    return () => window.clearTimeout(timer);
  }, [widgetKey, onThreadsChanged]);

  const renderEmbed = useCallback((id: string, _widget: Widget) => <EmbeddedArtifact artifactId={id} depth={1} />, []);
  const author: OpAuthor = useMemo(() => ({ id: person.id, kind: 'user', name: person.name }), [person.id, person.name]);

  if (live?.status === 'refused') {
    return (
      <div className="oa-dpage">
        <p className="oa-dpage-notice" role="alert">
          This dashboard is no longer shared with you, or it was deleted.
        </p>
      </div>
    );
  }

  const view = {
    structure: structure!,
    data,
    datasetStatus: status,
    filters,
    renderEmbed,
    renderWidgetChrome: comments.renderWidgetChrome,
  };

  return (
    <div className="oa-dpage" ref={comments.root} onClick={comments.onClick} data-oa-dashboard-page={artifact.id} data-mode={mode}>
      <StatusBar
        artifactId={artifact.id}
        slug={artifact.slug}
        live={live}
        structure={structure}
        selfId={person.id}
        canEdit={canEdit}
        mode={mode}
        onMode={setChosen}
        onHistory={() => setHistory(true)}
        onDuplicated={(url) => navigate(`/a/${slugOfUrl(url)}`)}
        onNotice={setNotice}
        refresh={refresh}
      />
      {notes.map((note) => (
        <p key={note} className="oa-dpage-notice" role="status">
          {note}
        </p>
      ))}
      {refresh.report && (
        <RefreshReportBanner
          report={refresh.report}
          busy={refresh.busy}
          onRetryFailed={refresh.retryFailed}
          onDismiss={refresh.clearReport}
        />
      )}
      {notice && (
        <p className="oa-dpage-notice" role="status">
          {notice}
          <button type="button" className="oa-dpage-link" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </p>
      )}
      {!structure ? (
        <div className="oa-dpage-loading" aria-busy="true" aria-label="Loading the dashboard" />
      ) : mode === 'editing' && live ? (
        <Suspense fallback={<DashboardView {...view} renderMarkdown={serverMarkdown} />}>
          <EditingSurface {...view} artifactId={artifact.id} ydoc={live.ydoc} author={author} />
        </Suspense>
      ) : (
        <DashboardView {...view} renderMarkdown={serverMarkdown} />
      )}
      {comments.overlay}
      {history && (
        <DashboardHistory
          artifactId={artifact.id}
          canEdit={canEdit}
          onClose={() => setHistory(false)}
          onRestored={(message) => {
            if (message) setNotice(message);
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Above the dashboard
// ---------------------------------------------------------------------------

function StatusBar({
  artifactId,
  slug,
  live,
  structure,
  selfId,
  canEdit,
  mode,
  onMode,
  onHistory,
  onDuplicated,
  onNotice,
  refresh,
}: {
  artifactId: string;
  slug: string;
  live: LiveDoc | null;
  structure: DashboardStructure | null;
  selfId: string;
  canEdit: boolean;
  mode: Mode;
  onMode: (mode: Mode) => void;
  onHistory: () => void;
  onDuplicated: (url: string) => void;
  onNotice: (message: string) => void;
  refresh: Refresh;
}) {
  const waiting = structure?.suggestions.length ?? 0;
  return (
    <div className="oa-dpage-bar">
      {canEdit && (
        <div className="oa-dpage-seg" role="radiogroup" aria-label="Mode">
          {(['reading', 'editing'] as const).map((entry) => (
            <button key={entry} type="button" role="radio" aria-checked={mode === entry} onClick={() => onMode(entry)}>
              {entry === 'reading' ? 'Reading' : 'Editing'}
            </button>
          ))}
        </div>
      )}
      {waiting > 0 && mode === 'reading' && (
        <button type="button" className="oa-dpage-pill" disabled={!canEdit} onClick={() => onMode('editing')} title={canEdit ? 'Review in the editor' : 'An editor can accept or reject them'}>
          {waiting} suggestion{waiting === 1 ? '' : 's'}
        </button>
      )}
      <span className="oa-dpage-spacer" />
      {live && live.status === 'offline' && <span className="oa-dpage-muted">Offline: changes show when you reconnect</span>}
      {live && live.status === 'connecting' && !live.synced && <span className="oa-dpage-muted">Connecting…</span>}
      {live && <Presence live={live} selfId={selfId} />}
      {refresh.available && (
        <>
          {canEdit && refresh.hasConnectionSource ? (
            <RefreshSettingsMenu
              artifactId={artifactId}
              structure={structure}
              scheduleLabel={refresh.scheduleLabel ?? 'Auto: off'}
              onNotice={onNotice}
            />
          ) : (
            refresh.scheduleLabel && (
              <span className="oa-dpage-muted" title="Automatic refresh schedule">
                {refresh.scheduleLabel}
              </span>
            )
          )}
          <button
            type="button"
            className="oa-dpage-link"
            disabled={refresh.busy}
            onClick={refresh.run}
            title="Load fresh data now"
          >
            {refresh.busy ? 'Refreshing…' : 'Refresh'}
          </button>
        </>
      )}
      <button type="button" className="oa-dpage-link" onClick={onHistory}>
        History
      </button>
      <MoreMenu artifactId={artifactId} slug={slug} structure={structure} canEdit={canEdit} onDuplicated={onDuplicated} onNotice={onNotice} />
    </div>
  );
}

interface DatasetRefreshOutcome {
  datasetId: string;
  datasetName: string;
  status: 'ok' | 'skipped' | 'error';
  rowCount?: number;
  asOf?: string;
  message: string;
  remediation?: string;
}

interface RefreshReport {
  finishedAt: string;
  outcomes: DatasetRefreshOutcome[];
}

interface Refresh {
  available: boolean;
  hasConnectionSource: boolean;
  busy: boolean;
  scheduleLabel: string | null;
  report: RefreshReport | null;
  run: () => void;
  retryFailed: () => void;
  clearReport: () => void;
}

function defaultRemediationForError(error: unknown): string {
  if (error instanceof ApiError) {
    if (typeof error.details?.remediation === 'string') return error.details.remediation;
    if (error.status === 401) return 'Sign in again and retry the refresh.';
    if (error.status === 403) return 'Ask an editor or owner to enable viewer refresh or grant you edit access.';
    if (error.status === 429) return 'Wait a moment for the rate-limit cooldown to clear, then try again.';
  }
  return 'Check the data source configuration or try again in a moment.';
}

/**
 * The Refresh button: every dataset with a source asks its host app or data
 * connection for new rows, and records a per-dataset report so the user always
 * sees whether refresh succeeded, what was skipped, or why it failed & how to fix it.
 */
function useRefresh(
  artifactId: string,
  structure: DashboardStructure | null,
  filterValues: FilterValues,
  reload: (datasetId: string) => void,
  onNotice: (message: string | null) => void,
  canEdit: boolean,
): Refresh {
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<RefreshReport | null>(null);
  const datasets = structure?.datasets;
  const sourced = useMemo(() => (datasets ?? []).filter((d) => d.source), [datasets]);
  const scheduleLabel = useMemo(() => {
    for (const d of sourced) {
      const src = d.source;
      if (src && 'schedule' in src && src.schedule) {
        if (src.schedule.cadence === 'daily') return 'Auto: daily';
        if (src.schedule.cadence === 'hourly') return 'Auto: hourly';
        return `Auto: every ${src.schedule.interval_minutes ?? 60}m`;
      }
    }
    return null;
  }, [sourced]);

  const runFor = useCallback(
    (targets: typeof sourced) => {
      if (busy || targets.length === 0) return;
      setBusy(true);
      onNotice(null);
      void (async () => {
        const outcomes: DatasetRefreshOutcome[] = [];
        for (const dataset of targets) {
          try {
            const res = await dashboardApi.pull(
              artifactId,
              dataset.id,
              dataset.access === 'per_viewer' ? filterValues : undefined,
            );
            reload(dataset.id);
            if (res.skipped) {
              outcomes.push({
                datasetId: dataset.id,
                datasetName: dataset.name,
                status: 'skipped',
                rowCount: res.row_count,
                asOf: res.as_of,
                message: res.skip_reason ?? 'Skipped (source returned no updated snapshot).',
                remediation: res.remediation,
              });
            } else {
              outcomes.push({
                datasetId: dataset.id,
                datasetName: dataset.name,
                status: 'ok',
                rowCount: res.row_count,
                asOf: res.as_of,
                message: `${res.row_count.toLocaleString()} rows updated`,
              });
            }
          } catch (error) {
            outcomes.push({
              datasetId: dataset.id,
              datasetName: dataset.name,
              status: 'error',
              message: error instanceof ApiError ? error.message : `Couldn't refresh ${dataset.name}.`,
              remediation: defaultRemediationForError(error),
            });
          }
        }
        setBusy(false);
        setReport({ finishedAt: new Date().toISOString(), outcomes });
      })();
    },
    [busy, artifactId, filterValues, reload, onNotice],
  );

  const run = useCallback(() => runFor(sourced), [runFor, sourced]);
  const retryFailed = useCallback(() => {
    if (!report) return;
    const failedIds = new Set(report.outcomes.filter((o) => o.status === 'error').map((o) => o.datasetId));
    runFor(sourced.filter((d) => failedIds.has(d.id)));
  }, [report, runFor, sourced]);

  const hasConnectionSource = useMemo(
    () => sourced.some((d) => d.source && 'connection_id' in d.source),
    [sourced],
  );
  const viewerAllowed = Boolean(structure?.settings.refresh_policy.viewer_refresh);
  return {
    available: sourced.length > 0 && (canEdit || viewerAllowed),
    hasConnectionSource,
    busy,
    scheduleLabel,
    report,
    run,
    retryFailed,
    clearReport: () => setReport(null),
  };
}

function RefreshReportBanner({
  report,
  busy,
  onRetryFailed,
  onDismiss,
}: {
  report: RefreshReport;
  busy: boolean;
  onRetryFailed: () => void;
  onDismiss: () => void;
}) {
  const okCount = report.outcomes.filter((o) => o.status === 'ok').length;
  const skippedCount = report.outcomes.filter((o) => o.status === 'skipped').length;
  const errorCount = report.outcomes.filter((o) => o.status === 'error').length;
  const total = report.outcomes.length;
  const tone = errorCount > 0 ? 'error' : skippedCount > 0 ? 'warn' : 'ok';
  const [expanded, setExpanded] = useState(errorCount > 0 || skippedCount > 0);

  useEffect(() => {
    setExpanded(errorCount > 0 || skippedCount > 0);
  }, [report.finishedAt, errorCount, skippedCount]);

  const timeLabel = new Date(report.finishedAt).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });

  const headline =
    errorCount > 0
      ? `Couldn't refresh ${errorCount} of ${total} ${total === 1 ? 'dataset' : 'datasets'}`
      : skippedCount > 0
        ? `Refreshed ${okCount} of ${total} datasets (${skippedCount} skipped) · ${timeLabel}`
        : `Refreshed ${okCount} of ${total} ${total === 1 ? 'dataset' : 'datasets'} · ${timeLabel}`;

  return (
    <div className={`oa-dpage-refresh-banner oa-dpage-refresh-banner--${tone}`} role="status">
      <div className="oa-dpage-refresh-head">
        <span className="oa-dpage-refresh-icon" aria-hidden="true">
          {tone === 'error' ? '!' : tone === 'warn' ? '!' : '✓'}
        </span>
        <span className="oa-dpage-refresh-title">{headline}</span>
        <div className="oa-dpage-refresh-actions">
          {errorCount > 0 && (
            <button type="button" className="oa-dpage-link" disabled={busy} onClick={onRetryFailed}>
              Retry failed
            </button>
          )}
          <button type="button" className="oa-dpage-link" onClick={() => setExpanded((v) => !v)}>
            {expanded ? 'Hide details' : 'Details'}
          </button>
          <button type="button" className="oa-dpage-link" onClick={onDismiss}>
            Dismiss
          </button>
        </div>
      </div>

      {expanded && (
        <ul className="oa-dpage-refresh-list">
          {report.outcomes.map((item) => (
            <li key={item.datasetId} className={`oa-dpage-refresh-item oa-dpage-refresh-item--${item.status}`}>
              <div className="oa-dpage-refresh-item-top">
                <strong>{item.datasetName}</strong>
                <span className="oa-dpage-refresh-badge">
                  {item.status === 'ok' ? 'Updated' : item.status === 'skipped' ? 'Skipped' : 'Failed'}
                </span>
                <span className="oa-dpage-refresh-msg">{item.message}</span>
              </div>
              {item.remediation && (
                <p className="oa-dpage-refresh-fix">
                  <strong>How to fix:</strong> {item.remediation}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type ScheduleChoice = 'off' | 'interval_15' | 'interval_30' | 'hourly' | 'daily';

function RefreshSettingsMenu({
  artifactId,
  structure,
  scheduleLabel,
  onNotice,
}: {
  artifactId: string;
  structure: DashboardStructure | null;
  scheduleLabel: string;
  onNotice: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const connectionDatasets = useMemo(
    () => (structure?.datasets ?? []).filter((d) => d.source && 'connection_id' in d.source),
    [structure],
  );

  const initialSchedule = useMemo<{ choice: ScheduleChoice; hourUtc: number }>(() => {
    for (const d of connectionDatasets) {
      const src = d.source;
      if (src && 'schedule' in src && src.schedule) {
        if (src.schedule.cadence === 'daily') return { choice: 'daily', hourUtc: src.schedule.hour_utc ?? 0 };
        if (src.schedule.cadence === 'hourly') return { choice: 'hourly', hourUtc: 0 };
        const mins = src.schedule.interval_minutes ?? 30;
        return { choice: mins <= 15 ? 'interval_15' : 'interval_30', hourUtc: 0 };
      }
    }
    return { choice: 'off', hourUtc: 1 };
  }, [connectionDatasets]);

  const [choice, setChoice] = useState<ScheduleChoice>(initialSchedule.choice);
  const [hourUtc, setHourUtc] = useState<number>(initialSchedule.hourUtc);
  const [viewerRefresh, setViewerRefresh] = useState<boolean>(
    Boolean(structure?.settings.refresh_policy.viewer_refresh),
  );

  useEffect(() => {
    if (!open) return;
    setChoice(initialSchedule.choice);
    setHourUtc(initialSchedule.hourUtc);
    setViewerRefresh(Boolean(structure?.settings.refresh_policy.viewer_refresh));
  }, [open, initialSchedule, structure]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const nextSchedule =
        choice === 'off'
          ? undefined
          : choice === 'hourly'
            ? { cadence: 'hourly' as const }
            : choice === 'interval_15'
              ? { cadence: 'interval' as const, interval_minutes: 15 }
              : choice === 'interval_30'
                ? { cadence: 'interval' as const, interval_minutes: 30 }
                : { cadence: 'daily' as const, hour_utc: hourUtc };

      const ops: unknown[] = connectionDatasets.map((d) => {
        const src = d.source as {
          connection_id: string;
          resource: string;
          params?: Record<string, string | number | boolean | null>;
          rows_path?: string;
        };
        return {
          op: 'set_data_source',
          dataset: d.id,
          source: {
            connection_id: src.connection_id,
            resource: src.resource,
            ...(src.params ? { params: src.params } : {}),
            ...(src.rows_path ? { rows_path: src.rows_path } : {}),
            ...(nextSchedule ? { schedule: nextSchedule } : {}),
          },
        };
      });

      ops.push({
        op: 'set_settings',
        refresh_policy: {
          mode: 'pull',
          viewer_refresh: viewerRefresh,
        },
      });

      await dashboardApi.ops(artifactId, { mode: 'direct', ops });
      setOpen(false);
      onNotice('Auto-refresh settings saved');
    } catch (err) {
      onNotice(err instanceof ApiError ? err.message : 'Could not save refresh settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="oa-dpage-more" ref={box}>
      <button
        type="button"
        className="oa-dpage-link oa-dpage-schedule-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="Configure automatic refresh schedule"
      >
        <span>{scheduleLabel}</span>
        <span aria-hidden="true" className="oa-dpage-caret">▾</span>
      </button>
      {open && (
        <div className="oa-dpage-refresh-pop" role="dialog" aria-label="Auto-refresh settings">
          <div className="oa-dpage-refresh-title">Auto-refresh settings</div>
          <label className="oa-dpage-refresh-field">
            <span>Schedule</span>
            <select value={choice} onChange={(e) => setChoice(e.target.value as ScheduleChoice)}>
              <option value="off">Off (manual only)</option>
              <option value="interval_15">Every 15 minutes</option>
              <option value="interval_30">Every 30 minutes</option>
              <option value="hourly">Hourly</option>
              <option value="daily">Daily</option>
            </select>
          </label>
          {choice === 'daily' && (
            <label className="oa-dpage-refresh-field">
              <span>Time (UTC)</span>
              <select value={hourUtc} onChange={(e) => setHourUtc(Number(e.target.value))}>
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')}:00 UTC
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="oa-dpage-refresh-check">
            <input
              type="checkbox"
              checked={viewerRefresh}
              onChange={(e) => setViewerRefresh(e.target.checked)}
            />
            <span>Allow viewers to click Refresh</span>
          </label>
          <div className="oa-dpage-refresh-actions">
            <button type="button" className="oa-dpage-link" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="oa-dpage-refresh-save"
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Everybody with the dashboard open, by name and colour. */
function Presence({ live, selfId }: { live: LiveDoc; selfId: string }) {
  const awareness = live.provider.awareness;
  const [people, setPeople] = useState<{ key: string; name: string; color: string }[]>([]);
  useEffect(() => {
    if (!awareness) return;
    const read = () => {
      const seen = new Map<string, { key: string; name: string; color: string }>();
      awareness.getStates().forEach((state, key) => {
        if (key === awareness.clientID) return;
        const user = state.user as { name?: string; color?: string; id?: string } | undefined;
        if (!user?.name || user.id === selfId) return;
        seen.set(user.id ?? user.name, { key: user.id ?? String(key), name: user.name, color: user.color ?? '#5E6A7D' });
      });
      setPeople([...seen.values()]);
    };
    read();
    awareness.on('change', read);
    return () => awareness.off('change', read);
  }, [awareness, selfId]);
  if (people.length === 0) return null;
  return (
    <div className="oa-dpage-presence" aria-label={`Also here: ${people.map((p) => p.name).join(', ')}`}>
      {people.slice(0, 4).map((p) => (
        <span key={p.key} className="oa-dpage-face" style={{ background: p.color }} title={p.name}>
          {initials(p.name)}
        </span>
      ))}
      {people.length > 4 && <span className="oa-dpage-muted">+{people.length - 4}</span>}
    </div>
  );
}

function initials(name: string): string {
  const words = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase();
}

/** Copy link, exports, duplicate. Deleting and sharing stay in the app's bar, as for every artifact. */
function MoreMenu({
  artifactId,
  slug,
  structure,
  canEdit,
  onDuplicated,
  onNotice,
}: {
  artifactId: string;
  slug: string;
  structure: DashboardStructure | null;
  canEdit: boolean;
  onDuplicated: (url: string) => void;
  onNotice: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const exportAllowed = canEdit || structure?.settings.export_allowed !== false;
  const datasets = (structure?.datasets ?? []).filter((d) => d.access === 'shared' && d.version > 0);

  const duplicate = async () => {
    setBusy(true);
    try {
      const copy = await dashboardApi.duplicate(artifactId);
      setOpen(false);
      onDuplicated(copy.url);
    } catch (error) {
      onNotice(error instanceof Error ? error.message : 'The copy was not made.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="oa-dpage-more" ref={box}>
      <button type="button" className="oa-dpage-icon" aria-label="More" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        ⋯
      </button>
      {open && (
        <div className="oa-dpage-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void navigator.clipboard?.writeText(appUrl(`/a/${slug}`)).then(
                () => onNotice('Link copied'),
                () => onNotice('Copying did not work in this browser'),
              );
            }}
          >
            Copy link
          </button>
          <a role="menuitem" href={withBase(dashboardApi.exportJsonUrl(artifactId))} download={`${slug}.json`} onClick={() => setOpen(false)}>
            Export as JSON
          </a>
          {exportAllowed && datasets.length > 0 && (
            <>
              <div className="oa-dpage-menu-sep" role="separator" />
              <div className="oa-dpage-menu-heading">Download CSV</div>
              {datasets.map((d) => (
                <a
                  key={d.id}
                  role="menuitem"
                  className="oa-dpage-menu-download"
                  href={withBase(dashboardApi.datasetCsvUrl(artifactId, d.id))}
                  download
                  title={`Download ${d.name} (CSV)`}
                  onClick={() => setOpen(false)}
                >
                  <span className="oa-dpage-menu-label">{d.name}</span>
                  <span className="oa-dpage-menu-badge">CSV</span>
                </a>
              ))}
            </>
          )}
          {exportAllowed && (
            <>
              <div className="oa-dpage-menu-sep" role="separator" />
              <button type="button" role="menuitem" disabled={busy} onClick={() => void duplicate()}>
                {busy ? 'Making a copy…' : 'Duplicate'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
