/**
 * A doc's history: every version, what changed in each, saving one with a
 * name, and restoring an old one for everybody.
 */

import { useEffect, useState } from 'react';
import { endpoints, ApiError, type VersionDiff, type VersionSummary } from '../../api';
import { RelativeTime } from '../../components/primitives';

const REASONS: Record<string, string> = {
  idle: 'Edited',
  saved: 'Saved',
  restore: 'Restored',
  agent: 'Edited by an agent',
  ai: 'Edited by AI',
  publish: 'Created',
  import: 'Imported',
};

export function VersionHistory({
  artifactId,
  canEdit,
  onClose,
}: {
  artifactId: string;
  canEdit: boolean;
  onClose: () => void;
}) {
  const [versions, setVersions] = useState<VersionSummary[] | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [diff, setDiff] = useState<VersionDiff | null>(null);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = () =>
    endpoints
      .versions(artifactId)
      .then((response) => {
        setVersions(response.versions);
        return response.versions;
      })
      .catch(() => {
        setVersions([]);
        return [];
      });

  useEffect(() => {
    let live = true;
    void load().then((list) => {
      // Open on the change most worth seeing: the latest one.
      const latest = list.find((entry) => !entry.current) ? list[0] : null;
      if (live && latest) setChosen(latest.version);
    });
    return () => {
      live = false;
    };
  }, [artifactId]);

  const current = versions?.find((entry) => entry.current)?.version ?? null;

  useEffect(() => {
    setConfirming(false);
    setDiff(null);
    if (chosen === null || !versions) return;
    // Clicking through versions quickly: only the last one asked for is shown.
    let live = true;
    // A version against the one before it: what that version changed.
    const index = versions.findIndex((entry) => entry.version === chosen);
    const previous = versions[index + 1]?.version;
    if (previous === undefined) {
      void endpoints.version(artifactId, chosen).then(
        (v) => live && setDiff({ from: chosen, to: chosen, parts: [{ kind: 'added', text: v.content }] }),
        () => live && setDiff(null),
      );
    } else {
      void endpoints.versionDiff(artifactId, previous, chosen).then(
        (next) => live && setDiff(next),
        () => live && setDiff(null),
      );
    }
    return () => {
      live = false;
    };
  }, [artifactId, chosen, versions]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const saved = await endpoints.saveVersion(artifactId, label);
      setLabel('');
      await load();
      setChosen(saved.version);
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'That did not save.');
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    if (chosen === null) return;
    setBusy(true);
    setProblem(null);
    try {
      const restored = await endpoints.restoreVersion(artifactId, chosen);
      await load();
      setChosen(restored.version);
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'That did not restore.');
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <div className="oa-history-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="oa-history" role="dialog" aria-label="Version history" aria-modal="true">
        <div className="oa-history-main">
          <header className="oa-history-head">
            <h2>{chosen !== null ? (versions?.find((v) => v.version === chosen)?.title ?? 'Version') : 'Version history'}</h2>
            {chosen !== null && chosen !== current && canEdit && (
              <div className="oa-history-restore">
                {confirming ? (
                  <>
                    <span>Put this version back for everybody?</span>
                    <button type="button" className="is-primary" disabled={busy} onClick={() => void restore()}>
                      Restore
                    </button>
                    <button type="button" onClick={() => setConfirming(false)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button type="button" className="is-primary" onClick={() => setConfirming(true)}>
                    Restore this version
                  </button>
                )}
              </div>
            )}
          </header>
          {problem && <p className="oa-history-problem">{problem}</p>}
          <div className="oa-history-diff oa-scroll">
            {!diff ? (
              <p className="oa-history-empty">{versions?.length === 0 ? 'No versions yet.' : 'Loading…'}</p>
            ) : (
              <pre>
                {diff.parts.map((part, index) =>
                  part.kind === 'added' && diff.from !== diff.to ? (
                    <ins key={index}>{part.text}</ins>
                  ) : part.kind === 'removed' ? (
                    <del key={index}>{part.text}</del>
                  ) : (
                    <span key={index}>{part.text}</span>
                  ),
                )}
              </pre>
            )}
          </div>
        </div>

        <aside className="oa-history-list">
          <header>
            <h3>Versions</h3>
            <button type="button" className="oa-history-close" aria-label="Close" onClick={onClose}>
              ×
            </button>
          </header>
          {canEdit && (
            <form
              className="oa-history-save"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <input
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder="Name this version (optional)"
                aria-label="Version name"
                maxLength={120}
              />
              <button type="submit" disabled={busy}>
                Save version
              </button>
            </form>
          )}
          <ol className="oa-scroll">
            {versions?.map((entry) => (
              <li key={entry.version}>
                <button
                  type="button"
                  aria-current={entry.version === chosen}
                  onClick={() => setChosen(entry.version)}
                >
                  <span className="oa-history-when">
                    <RelativeTime iso={entry.createdAt} />
                    {entry.current && <span className="oa-history-tag">Current</span>}
                  </span>
                  {entry.label && <span className="oa-history-label">{entry.label}</span>}
                  <span className="oa-history-meta">
                    {entry.reason ? (REASONS[entry.reason] ?? 'Edited') : entry.version === 1 ? 'Created' : 'Edited'}
                    {entry.author ? ` · ${entry.author.name}` : ''}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </aside>
      </section>
    </div>
  );
}
