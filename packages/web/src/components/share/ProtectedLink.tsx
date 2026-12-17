/**
 * The share dialog's controls for a public link that readers must verify, and
 * for what connected agents may do to a doc.
 *
 * Verification only means something once the link is public, so its card
 * appears under "Anybody with the link" and nowhere else.
 */

import { useEffect, useState } from 'react';
import { endpoints, type SharingState, type VerifiedReader } from '../../api.js';
import { RelativeTime } from '../primitives.js';

export function VerificationCard({
  artifactId,
  state,
  disabled,
  run,
}: {
  artifactId: string;
  state: SharingState;
  disabled: boolean;
  /** Runs a change and takes the new state, as the dialog does for everything. */
  run: (action: Promise<SharingState>) => Promise<void>;
}) {
  const { verification } = state;
  const [draft, setDraft] = useState('');
  const [adding, setAdding] = useState(false);
  const [showReaders, setShowReaders] = useState(false);

  const setDomains = (domains: string[]) => run(endpoints.setVerification(artifactId, { domains }));

  return (
    <div className="mt-2.5 rounded-[--radius] border border-line">
      <label className="flex cursor-pointer items-start gap-2.5 p-3">
        <Switch
          checked={verification.required}
          disabled={disabled}
          label="Require email verification"
          onChange={(next) => void run(endpoints.setVerification(artifactId, { required: next }))}
        />
        <span className="flex-1">
          <span className="block text-[13px] font-medium text-ink">Require email verification</span>
          <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-3">
            Readers confirm their email with a one-time code before the doc opens. Until then they
            see nothing of it.
          </span>
        </span>
      </label>

      {verification.required && (
        <div className="border-t border-line p-3">
          <p className="text-[12px] font-medium text-ink">
            Only these domains <span className="font-normal text-ink-3">· optional</span>
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {verification.domains.map((domain) => (
              <span
                key={domain}
                className="inline-flex h-6 items-center gap-1 rounded-[--radius-sm] border border-line bg-sunken pl-2 pr-1 text-[12px] text-ink"
              >
                {domain}
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`Allow addresses outside ${domain}`}
                  className="grid size-4 place-items-center rounded-[--radius-xs] text-ink-3 hover:text-ink"
                  onClick={() => void setDomains(verification.domains.filter((d) => d !== domain))}
                >
                  ×
                </button>
              </span>
            ))}
            {adding ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const value = draft.trim();
                  if (value) void setDomains([...verification.domains, value]);
                  setDraft('');
                  setAdding(false);
                }}
              >
                <input
                  autoFocus
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onBlur={() => setAdding(false)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') setAdding(false);
                  }}
                  placeholder="acme.com"
                  aria-label="Domain readers must be at"
                  className="h-6 w-32 rounded-[--radius-sm] border border-accent bg-surface px-2 text-[12px] text-ink outline-none"
                />
              </form>
            ) : (
              <button
                type="button"
                disabled={disabled}
                onClick={() => setAdding(true)}
                className="h-6 rounded-[--radius-sm] border border-dashed border-line px-2 text-[12px] text-ink-3 hover:border-ink-3 hover:text-ink"
              >
                + Add domain
              </button>
            )}
          </div>
          {verification.domains.length === 0 && (
            <p className="mt-1.5 text-[12px] text-ink-3">Any address can verify.</p>
          )}

          <label className="mt-3 flex cursor-pointer items-start gap-2.5">
            <Switch
              checked={verification.blockCopy}
              disabled={disabled}
              label="Discourage copying"
              onChange={(next) => void run(endpoints.setVerification(artifactId, { blockCopy: next }))}
            />
            <span className="flex-1">
              <span className="block text-[12px] font-medium text-ink">Discourage copying</span>
              <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-3">
                Turns off selecting, copying, printing and downloads for readers. A deterrent only: a
                browser cannot truly stop someone copying what they can see.
              </span>
            </span>
          </label>

          <button
            type="button"
            className="mt-3 text-[12px] font-medium text-accent hover:underline disabled:text-ink-3 disabled:no-underline"
            disabled={verification.readerCount === 0}
            onClick={() => setShowReaders((open) => !open)}
            aria-expanded={showReaders}
          >
            {verification.readerCount === 0
              ? 'Nobody has verified yet'
              : `${verification.readerCount} verified ${verification.readerCount === 1 ? 'reader' : 'readers'} ${showReaders ? '▾' : '›'}`}
          </button>
          {showReaders && <ReaderList artifactId={artifactId} />}
        </div>
      )}
    </div>
  );
}

function ReaderList({ artifactId }: { artifactId: string }) {
  const [readers, setReaders] = useState<VerifiedReader[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    endpoints
      .verifiedReaders(artifactId)
      .then((response) => setReaders(response.readers))
      .catch(() => setFailed(true));
  }, [artifactId]);

  if (failed) return <p className="mt-2 text-[12px] text-danger">Could not load who has read it.</p>;
  if (readers === null) return <p className="mt-2 text-[12px] text-ink-3">Loading…</p>;

  return (
    <ul className="mt-2 max-h-48 overflow-y-auto rounded-[--radius-sm] border border-line">
      {readers.map((reader) => (
        <li key={reader.email} className="flex items-center gap-2 border-b border-line px-2.5 py-1.5 last:border-b-0">
          <span className="min-w-0 flex-1 truncate text-[12px] text-ink">{reader.email}</span>
          <span className="shrink-0 text-[11px] text-ink-3">
            <RelativeTime iso={reader.lastOpenedAt} prefix="Opened " />
            {reader.openCount > 1 ? ` · ${reader.openCount} times` : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What connected agents may do to this doc. Suggesting is the default. */
export function AiModeRow({
  artifactId,
  mode,
  disabled,
  run,
}: {
  artifactId: string;
  mode: 'suggest' | 'direct';
  disabled: boolean;
  run: (action: Promise<SharingState>) => Promise<void>;
}) {
  const option = (value: 'suggest' | 'direct', label: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={mode === value}
      disabled={disabled}
      onClick={() => mode !== value && void run(endpoints.setAiEditMode(artifactId, value))}
      className={[
        'h-7 px-2.5 text-[12px] transition-colors duration-100',
        mode === value ? 'bg-surface font-medium text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
      ].join(' ')}
    >
      {label}
    </button>
  );

  return (
    <div className="flex items-start gap-2.5">
      <span className="flex-1">
        <span className="block text-[13px] font-medium text-ink">AI on this doc</span>
        <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-3">
          {mode === 'suggest'
            ? 'Connected agents suggest changes for someone to accept.'
            : 'Connected agents may change the doc directly.'}
        </span>
      </span>
      <div
        role="radiogroup"
        aria-label="How connected agents change this doc"
        className="mt-px flex shrink-0 overflow-hidden rounded-[--radius] border border-line bg-sunken p-0.5"
      >
        {option('suggest', 'Suggest')}
        {option('direct', 'Edit directly')}
      </div>
    </div>
  );
}

/** A switch, because these settings are states rather than actions. */
export function Switch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  label?: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={[
        'mt-px h-[18px] w-[30px] shrink-0 rounded-full border transition-colors duration-150',
        checked ? 'border-transparent bg-accent' : 'border-line bg-sunken',
        'disabled:opacity-50',
      ].join(' ')}
    >
      <span
        className="block size-3.5 rounded-full bg-white shadow-sm transition-transform duration-150"
        style={{ transform: `translateX(${checked ? 13 : 1.5}px)` }}
      />
    </button>
  );
}
