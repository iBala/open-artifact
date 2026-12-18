/**
 * "Ask AI" in the dashboard editor: describe a change, see what the server's
 * composer would do (a dry run: its summary, warnings, broken widgets and the
 * new headline), then apply it as ordinary ops against the revision it was
 * planned on. Nothing changes until the person applies it.
 *
 * Shown only when the server's AI is on for this person; the editor is only
 * open to editors, so viewers never see it.
 */

import { useState } from 'react';
import { api, ApiError } from '../../api';
import { useAiStatus } from '../../doc/collab/useAiStatus';
import { dashboardApi } from './api';

export interface ComposePreview {
  dry_run: boolean;
  mode: 'direct' | 'suggest';
  revision: string;
  ops: unknown[];
  summary: string[];
  explanation?: string;
  warnings: string[];
  broken_widgets: Array<{ id: string; message: string }>;
  headline_summary?: string | null;
}

type State =
  | { kind: 'idle' }
  | { kind: 'thinking' }
  | { kind: 'preview'; preview: ComposePreview; intent: string; widgetId: string | null }
  | { kind: 'applying'; preview: ComposePreview; intent: string; widgetId: string | null }
  | { kind: 'stale'; intent: string; widgetId: string | null }
  | { kind: 'done'; message: string };

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    const listed = error.details?.errors;
    if (Array.isArray(listed) && listed.length) return listed.map((e: { message?: unknown }) => String(e.message ?? '')).join(' ');
    return error.message;
  }
  return fallback;
}

export function AskAiBar({ artifactId, selectedId, selectedLabel }: { artifactId: string; selectedId: string | null; selectedLabel?: string | null }) {
  const ai = useAiStatus();
  const [intent, setIntent] = useState('');
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [problem, setProblem] = useState<string | null>(null);

  if (!ai.available) return null;

  const ask = async (text: string, widgetId: string | null) => {
    if (!text.trim()) return;
    setProblem(null);
    setState({ kind: 'thinking' });
    try {
      const preview = await api<ComposePreview>(`/api/v1/dashboards/${encodeURIComponent(artifactId)}/compose`, {
        method: 'POST',
        body: JSON.stringify({ intent: text.trim(), ...(widgetId ? { widget_id: widgetId } : {}) }),
      });
      setState({ kind: 'preview', preview, intent: text.trim(), widgetId });
    } catch (error) {
      setState({ kind: 'idle' });
      setProblem(messageOf(error, 'The AI could not answer just now.'));
    }
  };

  const apply = async (preview: ComposePreview, text: string, widgetId: string | null) => {
    setProblem(null);
    setState({ kind: 'applying', preview, intent: text, widgetId });
    try {
      await dashboardApi.ops(artifactId, { ops: preview.ops, mode: preview.mode, base_revision: preview.revision });
      setIntent('');
      setState({ kind: 'done', message: preview.mode === 'suggest' ? 'Added as a suggestion to accept or reject.' : 'Applied.' });
    } catch (error) {
      if (error instanceof ApiError && (error.status === 409 || error.code === 'version_conflict')) {
        setState({ kind: 'stale', intent: text, widgetId });
        return;
      }
      setState({ kind: 'preview', preview, intent: text, widgetId });
      setProblem(messageOf(error, 'That was not applied.'));
    }
  };

  const busy = state.kind === 'thinking' || state.kind === 'applying';

  return (
    <div className="oa-dpage-ask" role="region" aria-label="Ask AI">
      <form
        className="oa-dpage-ask-form"
        onSubmit={(event) => {
          event.preventDefault();
          void ask(intent, selectedId);
        }}
      >
        <span aria-hidden="true" className="oa-dpage-ask-spark">
          ✦
        </span>
        <input
          value={intent}
          onChange={(event) => setIntent(event.target.value)}
          placeholder={selectedId ? `Ask AI to change ${selectedLabel ?? selectedId}…` : 'Ask AI to add or change widgets…'}
          aria-label="Ask AI"
          disabled={busy}
          maxLength={2000}
        />
        <button type="submit" disabled={busy || !intent.trim()}>
          {state.kind === 'thinking' ? 'Thinking…' : 'Preview'}
        </button>
      </form>
      {problem && (
        <p className="oa-dpage-ask-problem" role="alert">
          {problem}
        </p>
      )}
      {(state.kind === 'preview' || state.kind === 'applying') && (
        <div className="oa-dpage-ask-preview" aria-label="AI preview">
          {state.preview.explanation && <p>{state.preview.explanation}</p>}
          <ul>
            {state.preview.summary.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
          {state.preview.warnings.length > 0 && (
            <ul className="oa-dpage-ask-warnings">
              {state.preview.warnings.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
          {state.preview.broken_widgets.length > 0 && (
            <ul className="oa-dpage-ask-warnings">
              {state.preview.broken_widgets.map((b) => (
                <li key={b.id}>
                  {b.id}: {b.message}
                </li>
              ))}
            </ul>
          )}
          {state.preview.headline_summary && <p className="oa-dpage-muted">Headline after: {state.preview.headline_summary}</p>}
          <div className="oa-dpage-ask-actions">
            <button type="button" className="is-primary" disabled={busy || state.preview.ops.length === 0} onClick={() => void apply(state.preview, state.intent, state.widgetId)}>
              {state.kind === 'applying' ? 'Applying…' : state.preview.mode === 'suggest' ? 'Add as suggestion' : 'Apply'}
            </button>
            <button type="button" disabled={busy} onClick={() => setState({ kind: 'idle' })}>
              Discard
            </button>
          </div>
        </div>
      )}
      {state.kind === 'stale' && (
        <div className="oa-dpage-ask-preview" role="alert">
          <p>The dashboard changed since this was planned, so it was not applied.</p>
          <div className="oa-dpage-ask-actions">
            <button type="button" className="is-primary" onClick={() => void ask(state.intent, state.widgetId)}>
              Ask again
            </button>
            <button type="button" onClick={() => setState({ kind: 'idle' })}>
              Discard
            </button>
          </div>
        </div>
      )}
      {state.kind === 'done' && (
        <p className="oa-dpage-muted" role="status">
          {state.message}
        </p>
      )}
    </div>
  );
}
