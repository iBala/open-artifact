/**
 * A dashboard's history: every version of its structure, naming one (a named
 * version keeps the data it showed), and restoring one for everybody.
 *
 * Data is versioned separately from the structure (§1). Restoring brings back
 * the layout, widgets and filters, and the data the version showed while that
 * data is still kept; older unnamed data expires, and then the restore says so.
 */

import { useCallback, useEffect, useState } from 'react';
import { ApiError, type VersionSummary } from '../../api';
import { RelativeTime } from '../../components/primitives';
import { dashboardApi } from './api';

const REASONS: Record<string, string> = {
  idle: 'Edited',
  saved: 'Saved',
  restore: 'Restored',
  agent: 'Edited by an agent',
  ai: 'Edited by AI',
  publish: 'Created',
  import: 'Imported',
};

export function DashboardHistory({
  artifactId,
  canEdit,
  onClose,
  onRestored,
}: {
  artifactId: string;
  canEdit: boolean;
  onClose: () => void;
  onRestored?: (message: string | null) => void;
}) {
  const [versions, setVersions] = useState<VersionSummary[] | null>(null);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(
    () =>
      dashboardApi.versions(artifactId).then(
        (answer) => setVersions([...answer.versions].sort((a, b) => b.version - a.version)),
        () => setVersions([]),
      ),
    [artifactId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = async (work: () => Promise<void>, failed: string) => {
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      await work();
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : failed);
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      await dashboardApi.label(artifactId, label.trim() || 'Saved version');
      setLabel('');
      await load();
      setNotice('Saved. A named version keeps the data it shows.');
    }, 'That did not save.');

  const restore = (version: number) =>
    run(async () => {
      const answer = await dashboardApi.restore(artifactId, version);
      setConfirming(null);
      await load();
      const message = answer.message ?? null;
      setNotice(message ?? `Version ${version} is back for everybody.`);
      onRestored?.(message);
    }, 'That did not restore.');

  const current = versions?.find((entry) => entry.current)?.version ?? null;

  return (
    <div className="oa-dpage-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="oa-dpage-history" role="dialog" aria-label="Version history" aria-modal="true">
        <header className="oa-dpage-history-head">
          <h2>Version history</h2>
          <button type="button" className="oa-dpage-icon" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </header>
        {canEdit && (
          <form
            className="oa-dpage-history-save"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Name this version (optional)" aria-label="Version name" maxLength={120} />
            <button type="submit" disabled={busy}>
              Save version
            </button>
          </form>
        )}
        {problem && (
          <p className="oa-dpage-history-problem" role="alert">
            {problem}
          </p>
        )}
        {notice && (
          <p className="oa-dpage-history-notice" role="status">
            {notice}
          </p>
        )}
        <ol className="oa-dpage-history-list oa-scroll">
          {versions === null && <li className="oa-dpage-muted">Loading…</li>}
          {versions?.length === 0 && <li className="oa-dpage-muted">No versions yet.</li>}
          {versions?.map((entry) => (
            <li key={entry.version} className="oa-dpage-history-item" data-version={entry.version}>
              <div className="oa-dpage-history-what">
                <span className="oa-dpage-history-when">
                  Version {entry.version} · <RelativeTime iso={entry.createdAt} />
                  {(entry.current || entry.version === current) && <span className="oa-dpage-tag">Current</span>}
                </span>
                {entry.label && <span className="oa-dpage-history-label">{entry.label}</span>}
                <span className="oa-dpage-muted">
                  {entry.reason ? (REASONS[entry.reason] ?? 'Edited') : entry.version === 1 ? 'Created' : 'Edited'}
                  {entry.author ? ` · ${entry.author.name}` : ''}
                </span>
              </div>
              {canEdit && !(entry.current || entry.version === current) && (
                <div className="oa-dpage-history-actions">
                  {confirming === entry.version ? (
                    <>
                      <button type="button" className="is-primary" disabled={busy} onClick={() => void restore(entry.version)}>
                        Restore for everybody
                      </button>
                      <button type="button" onClick={() => setConfirming(null)}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button type="button" aria-label={`Restore version ${entry.version}`} onClick={() => setConfirming(entry.version)}>
                      Restore
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
