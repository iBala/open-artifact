/** Suggestions waiting, Ask AI and history: what takes the settings panel's place while it is open. */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { planOps, previewSuggestion, type Deck, type DeckOp, type Slide } from '@open-artifact/deck';
import type { VersionSummary } from '../api';
import { RelativeTime } from '../components/primitives';
import { Icon } from './icons';
import { SlideView } from './SlideView';
import { deckApi, problemOf, type ComposePreview } from './api';

const WIDE = 252;

function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <aside className="oa-deck-panel oa-scroll" aria-label={title}>
      <header className="oa-deck-panel-head">
        <h2>{title}</h2>
        <button type="button" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
      </header>
      {children}
    </aside>
  );
}

/** What a batch would change, slide by slide. */
export function changedSlides(before: Deck, after: Deck): Array<{ id: string; before: Slide | null; after: Slide | null }> {
  const old = new Map(before.slides.map((slide) => [slide.id, slide]));
  const next = new Set(after.slides.map((slide) => slide.id));
  const look = (deck: Deck, slide: Slide) => JSON.stringify([deck.theme, deck.settings, { ...slide, notes: '' }]);
  const changed = after.slides.flatMap((slide) => {
    const was = old.get(slide.id) ?? null;
    return was && look(before, was) === look(after, slide) ? [] : [{ id: slide.id, before: was, after: slide }];
  });
  return [...changed, ...before.slides.filter((slide) => !next.has(slide.id)).map((slide) => ({ id: slide.id, before: slide, after: null }))];
}

export function BeforeAfter({ before, after, onShow }: { before: Deck; after: Deck; onShow?: (id: string) => void }) {
  const changes = useMemo(() => changedSlides(before, after), [before, after]);
  const [all, setAll] = useState(false);
  const shown = all ? changes : changes.slice(0, 3);
  return (
    <div className="oa-deck-changes">
      {shown.map((change) => (
        <div key={change.id}>
          {change.before && (
            <figure>
              <figcaption>{change.after ? 'Before' : 'Deleted'}</figcaption>
              <button type="button" onClick={() => onShow?.(change.id)} aria-label="Go to this slide"><SlideView deck={before} slide={change.before} width={WIDE} inert /></button>
            </figure>
          )}
          {change.after && (
            <figure className="is-after">
              <figcaption>{change.before ? 'After' : 'New slide'}</figcaption>
              <SlideView deck={after} slide={change.after} width={WIDE} inert />
            </figure>
          )}
        </div>
      ))}
      {changes.length > shown.length && <button type="button" className="oa-deck-wide" onClick={() => setAll(true)}>Show {changes.length - shown.length} more slides</button>}
    </div>
  );
}

export function Suggestions({ deck, canDecide, apply, onShow, onClose }: { deck: Deck; canDecide: boolean; apply: (ops: DeckOp[]) => boolean; onShow: (slide: string) => void; onClose: () => void }) {
  return (
    <Panel title="Suggestions" onClose={onClose}>
      {deck.suggestions.length === 0 && <p className="oa-deck-note is-padded">Nothing is waiting.</p>}
      {deck.suggestions.map((suggestion) => {
        const after = previewSuggestion(deck, suggestion.id);
        return (
          <article key={suggestion.id} className="oa-deck-suggestion">
            <p><strong className={suggestion.author.kind === 'user' ? '' : 'oa-ai-name'}>{suggestion.author.name}</strong> · <RelativeTime iso={suggestion.created_at} /></p>
            <ul>{suggestion.summary.slice(0, 8).map((line, i) => <li key={i}>{line}</li>)}{suggestion.summary.length > 8 && <li>and {suggestion.summary.length - 8} more</li>}</ul>
            {after ? <BeforeAfter before={deck} after={after} onShow={onShow} /> : <p className="oa-deck-note">The deck has changed since, and this no longer fits it.</p>}
            {canDecide && (
              <div className="oa-deck-buttons">
                {after && <button type="button" className="oa-deck-primary" onClick={() => apply([{ op: 'accept_suggestion', id: suggestion.id }])}>Accept</button>}
                <button type="button" onClick={() => apply([{ op: 'reject_suggestion', id: suggestion.id }])}>Reject</button>
              </div>
            )}
          </article>
        );
      })}
    </Panel>
  );
}

export function AskAi({ artifactId, deck, slide, apply, onClose }: { artifactId: string; deck: Deck; slide: Slide | null; apply: (ops: DeckOp[]) => boolean; onClose: () => void }) {
  const empty = deck.slides.length === 0;
  const [scope, setScope] = useState<'deck' | 'slide'>('deck');
  const [intent, setIntent] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [answer, setAnswer] = useState<ComposePreview | null>(null);
  // Planned again on the deck as it is now, so the preview is what Apply would do.
  const plan = useMemo(() => (answer ? planOps(deck, answer.ops, { mode: 'direct', author: { id: 'ai', kind: 'ai', name: 'AI' } }) : null), [answer, deck]);

  const ask = async () => {
    setBusy(true);
    setProblem(null);
    setAnswer(null);
    try {
      setAnswer(await deckApi.compose(artifactId, intent.trim(), scope === 'slide' && slide ? [slide.id] : undefined));
    } catch (error) {
      setProblem(problemOf(error, 'The AI could not answer just now.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Ask AI" onClose={onClose}>
      <form
        className="oa-deck-ask"
        onSubmit={(event) => {
          event.preventDefault();
          if (intent.trim() && !busy) void ask();
        }}
      >
        <textarea autoFocus rows={4} maxLength={4000} value={intent} onChange={(event) => setIntent(event.target.value)} aria-label="What should change" placeholder={empty ? 'What is the deck about, and who is it for?' : scope === 'slide' ? 'What should change on this slide?' : 'What should be added or changed?'} onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit(); }} />
        {slide && !empty && (
          <div className="oa-deck-choice" role="radiogroup" aria-label="Change">
            {(['deck', 'slide'] as const).map((one) => <button key={one} type="button" role="radio" aria-checked={scope === one} onClick={() => setScope(one)}>{one === 'deck' ? 'Whole deck' : 'This slide'}</button>)}
          </div>
        )}
        <button type="submit" className="oa-deck-primary" disabled={busy || !intent.trim()}>{busy ? 'Drafting…' : empty ? 'Draft the deck' : 'Preview changes'}</button>
      </form>
      {problem && <p className="oa-deck-problem" role="alert">{problem}</p>}
      {answer && plan && (
        <div className="oa-deck-suggestion">
          {answer.explanation && <p>{answer.explanation}</p>}
          {plan.ok ? <BeforeAfter before={deck} after={plan.deck} /> : <p className="oa-deck-problem">The deck changed meanwhile, and this no longer fits it. Ask again.</p>}
          {answer.ops.length === 0 && <p className="oa-deck-note">There was nothing to change.</p>}
          {plan.ok && plan.warnings.length > 0 && <ul className="oa-deck-warnings">{plan.warnings.slice(0, 5).map((warning, i) => <li key={i}>{warning.message}</li>)}</ul>}
          <div className="oa-deck-buttons">
            {plan.ok && answer.ops.length > 0 && <button type="button" className="oa-deck-primary" onClick={() => { if (apply(answer.ops)) { setAnswer(null); setIntent(''); } }}>Apply</button>}
            <button type="button" onClick={() => setAnswer(null)}>Discard</button>
          </div>
        </div>
      )}
    </Panel>
  );
}

const REASONS: Record<string, string> = { idle: 'Edited', saved: 'Saved', restore: 'Restored', agent: 'Edited by an agent', ai: 'Edited by AI', publish: 'Created', import: 'Imported' };

export function History({ artifactId, canEdit, onPreview, onClose }: { artifactId: string; canEdit: boolean; onPreview: (deck: Deck | null) => void; onClose: () => void }) {
  const [versions, setVersions] = useState<VersionSummary[] | null>(null);
  const [label, setLabel] = useState('');
  const [shown, setShown] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(() => deckApi.versions(artifactId).then((answer) => setVersions([...answer.versions].sort((a, b) => b.version - a.version)), (error: unknown) => { setVersions([]); setProblem(problemOf(error, 'The history could not be loaded.')); }), [artifactId]);
  useEffect(() => void load(), [load]);
  useEffect(() => () => onPreview(null), [onPreview]);

  const run = async (work: () => Promise<unknown>, failed: string) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(problemOf(error, failed));
    } finally {
      setBusy(false);
    }
  };
  const show = (version: number | null) => run(async () => {
    onPreview(version === null ? null : (await deckApi.version(artifactId, version)).deck);
    setShown(version);
  }, 'That version could not be opened.');

  return (
    <Panel title="History" onClose={onClose}>
      {canEdit && (
        <form
          className="oa-deck-ask"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => { await deckApi.label(artifactId, label.trim() || 'Saved version'); setLabel(''); await load(); }, 'That did not save.');
          }}
        >
          <input className="oa-deck-field" value={label} maxLength={120} onChange={(event) => setLabel(event.target.value)} aria-label="Version name" placeholder="Name this version" />
          <button type="submit" disabled={busy}>Save version</button>
        </form>
      )}
      {problem && <p className="oa-deck-problem" role="alert">{problem}</p>}
      <ol className="oa-deck-versions">
        {versions === null && <li className="oa-deck-note">Loading…</li>}
        {versions?.map((entry) => (
          <li key={entry.version} className={shown === entry.version ? 'is-shown' : ''}>
            <button type="button" disabled={busy} aria-pressed={shown === entry.version} onClick={() => void show(shown === entry.version ? null : entry.version)}>
              <strong>{entry.label ?? `Version ${entry.version}`}</strong>
              <span>{(REASONS[entry.reason ?? ''] ?? 'Edited')}{entry.author ? ` · ${entry.author.name}` : ''} · <RelativeTime iso={entry.createdAt} /></span>
            </button>
            {shown === entry.version && canEdit && <button type="button" className="oa-deck-primary" disabled={busy} onClick={() => void run(async () => { await deckApi.restore(artifactId, entry.version); await show(null); await load(); }, 'That did not restore.')}>Restore for everybody</button>}
          </li>
        ))}
      </ol>
    </Panel>
  );
}
