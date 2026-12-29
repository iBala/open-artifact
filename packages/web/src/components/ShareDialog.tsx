/**
 * Managing who can see an artifact.
 *
 * Designed for fast, low-clutter sharing:
 * 1. Unified invite bar (email/domain + inline role picker + Invite)
 * 2. Clean people & domains list with monograms and ghost role pickers
 * 3. One cohesive "General access" card (public link + workspace)
 * 4. Secondary controls (expiry, AI mode) tucked behind a live-summary disclosure
 */

import { SHARE_ROLES, DEFAULT_SHARE_ROLE, type ShareRole } from '@open-artifact/shared';
import { useEffect, useState } from 'react';
import { EXPIRY_PRESETS, parseExpiry, isExpired } from '@open-artifact/shared';
import { endpoints, ApiError, type SharedArtifact, type SharingState } from '../api.js';
import { Button, Spinner, ErrorNote, Dialog } from './primitives.js';
import { VerificationCard, AiModeRow, Switch } from './share/ProtectedLink.js';
import { viewOf } from '../types/registry';

export function ShareDialog({
  artifact,
  open,
  onClose,
  onChanged,
  publicBlockedReason = null,
}: {
  artifact: SharedArtifact;
  open: boolean;
  onClose: () => void;
  /**
   * Why this artifact cannot be made public, when its content says so (a
   * sensitive dashboard). The switch stays usable to turn public off.
   */
  publicBlockedReason?: string | null;
  /**
   * So the bar's own badges keep up with this panel. Both of them: making an
   * artifact public also shortens its deadline, server-side, so a callback that
   * only carried `isPublic` would leave the bar claiming the old one.
   */
  onChanged: (state: { isPublic: boolean; expiresAt: string | null }) => void;
}) {
  const [state, setState] = useState<SharingState | null>(null);
  const [entry, setEntry] = useState('');
  const [role, setRole] = useState<ShareRole>(DEFAULT_SHARE_ROLE);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [candidates, setCandidates] = useState<{ email: string; name: string | null }[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    setProblem(null);
    setSettingsOpen(false);
    endpoints
      .sharing(artifact.id)
      .then((loaded) => {
        setState(loaded);
        if (isExpired(loaded.expiresAt, new Date().toISOString())) {
          setSettingsOpen(true);
        }
      })
      .catch(() => setProblem('Could not load sharing.'));
    endpoints.shareCandidates(artifact.id).then((found) => setCandidates(found.people), () => setCandidates([]));
  }, [open, artifact.id]);

  /** One field, two meanings. An @ makes it a person; anything else is a domain. */
  async function add(event: React.FormEvent) {
    event.preventDefault();
    const value = entry.trim();
    if (!value) return;

    setBusy(true);
    setProblem(null);
    try {
      const next = value.includes('@')
        ? await endpoints.sharePerson(artifact.id, value, role)
        : await endpoints.shareDomain(artifact.id, value, role);
      setState(next);
      onChanged({ isPublic: next.isPublic, expiresAt: next.expiresAt });
      window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
      setEntry('');
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  }

  async function run(action: Promise<SharingState>) {
    setBusy(true);
    setProblem(null);
    try {
      const next = await action;
      setState(next);
      onChanged({ isPublic: next.isPublic, expiresAt: next.expiresAt });
      window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  }

  async function togglePublic(next: boolean) {
    await run(endpoints.setPublic(artifact.id, next));
  }

  async function changeExpiry(token: string) {
    if (!token) return;
    await run(endpoints.setExpiry(artifact.id, token));
  }

  function copyLink() {
    void navigator.clipboard.writeText(artifact.url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  }

  const nobodyElse =
    state !== null &&
    !state.isPublic &&
    state.people.length === 0 &&
    state.domains.length === 0 &&
    !state.workspace?.role &&
    (state.sharedThroughFolders ?? []).length === 0;

  const hasPeopleOrDomains = state !== null && (state.people.length > 0 || state.domains.length > 0);
  const showAi = viewOf(artifact.type).ai;
  const showExpiry = !nobodyElse;
  const hasSettings = showExpiry || showAi;
  const linkExpired = state !== null && isExpired(state.expiresAt, new Date().toISOString());

  const settingsSummary = (() => {
    if (!state) return '';
    const parts: string[] = [];
    if (showExpiry) {
      if (linkExpired) {
        parts.push('Expired');
      } else if (state.expiresAt) {
        const shortDate = new Date(state.expiresAt).toLocaleDateString(undefined, {
          day: 'numeric',
          month: 'short',
        });
        parts.push(`Expires ${shortDate}`);
      } else {
        parts.push('No expiry');
      }
    }
    if (showAi) {
      parts.push(state.aiEditMode === 'direct' ? 'AI: Direct edit' : 'AI: Suggest');
    }
    return parts.join(' · ');
  })();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Share"
      description={artifact.title}
      width={480}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button size="sm" onClick={copyLink}>
            <span className="inline-flex items-center gap-1.5">
              <LinkIcon />
              {copied ? 'Link copied' : 'Copy link'}
            </span>
          </Button>
          <Button size="sm" tone="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      }
    >
      {/* Unified invite bar */}
      <form onSubmit={add} className="flex items-center gap-2">
        <div className="flex h-9 min-w-0 flex-1 items-center rounded-[--radius] border border-line bg-surface pl-3 pr-1 transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-wash">
          <input
            type="text"
            value={entry}
            onChange={(event) => setEntry(event.target.value)}
            placeholder="Email or domain (e.g. acme.com)"
            aria-label="Share with an email address or a domain"
            list={candidates.length > 0 ? `share-candidates-${artifact.id}` : undefined}
            disabled={busy}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-ink placeholder:text-ink-3 focus:outline-none disabled:opacity-50"
          />
          <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-line" />
          <RolePicker
            value={role}
            onChange={setRole}
            disabled={busy}
            label="Role for who you are adding"
            variant="ghost"
          />
        </div>
        <Button type="submit" tone="primary" busy={busy} disabled={!entry.trim()}>
          Invite
        </Button>
        {candidates.length > 0 && (
          <datalist id={`share-candidates-${artifact.id}`}>
            {candidates.map((person) => (
              <option key={person.email} value={person.email}>
                {person.name ?? undefined}
              </option>
            ))}
          </datalist>
        )}
      </form>

      {problem && (
        <div className="mt-2.5">
          <ErrorNote>{problem}</ErrorNote>
        </div>
      )}

      <div className="mt-4">
        {state === null ? (
          <div className="grid h-20 place-items-center">
            <Spinner className="text-ink-3" />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {/* People & domains */}
            {hasPeopleOrDomains && (
              <div>
                <p className="mb-1.5 text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3">
                  People with access
                </p>
                <ul className="flex flex-col gap-0.5">
                  {state.people.map((person) => (
                    <Row
                      key={person.id}
                      label={person.email}
                      badge={person.pending ? 'Invited' : null}
                      role={person.role}
                      onRole={(next) => void run(endpoints.sharePerson(artifact.id, person.email, next))}
                      onRemove={() => void run(endpoints.unsharePerson(artifact.id, person.email))}
                      disabled={busy}
                    />
                  ))}
                  {state.domains.map((domain) => (
                    <Row
                      key={domain.id}
                      label={`Anyone at ${domain.domain}`}
                      badge={null}
                      isDomain
                      role={domain.role}
                      onRole={(next) => void run(endpoints.shareDomain(artifact.id, domain.domain, next))}
                      onRemove={() => void run(endpoints.unshareDomain(artifact.id, domain.domain))}
                      disabled={busy}
                    />
                  ))}
                </ul>
              </div>
            )}

            {/* General access (unified card) */}
            <div>
              <p className="mb-1.5 text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3">
                General access
              </p>
              <div className="rounded-[--radius] border border-line/80 bg-sunken/35">
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5">
                  <span
                    aria-hidden="true"
                    className={[
                      'grid size-7 shrink-0 place-items-center rounded-full',
                      state.isPublic ? 'bg-accent/15 text-accent' : 'bg-sunken text-ink-3',
                    ].join(' ')}
                  >
                    {state.isPublic ? <GlobeIcon /> : <LockIcon />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium text-ink">Anyone with the link</span>
                    <span className="block truncate text-[12px] text-ink-3">
                      {publicBlockedReason && !state.isPublic
                        ? publicBlockedReason
                        : state.isPublic && state.verification.required
                          ? 'Can view after confirming email'
                          : state.isPublic
                            ? 'Can view without signing in'
                            : 'Only invited people can open'}
                    </span>
                  </span>
                  <Switch
                    checked={state.isPublic}
                    disabled={busy || (!!publicBlockedReason && !state.isPublic)}
                    onChange={(next) => void togglePublic(next)}
                  />
                </label>

                {state.workspace && (
                  <div className="border-t border-line/70 px-3 py-2">
                    <WorkspaceRow
                      name={state.workspace.name}
                      members={state.workspace.members}
                      role={state.workspace.role}
                      disabled={busy}
                      onRole={(next) => void run(endpoints.shareWithWorkspace(artifact.id, next))}
                    />
                  </div>
                )}
              </div>

              {state.isPublic && (
                <VerificationCard artifactId={artifact.id} state={state} disabled={busy} run={run} />
              )}

              {(state.sharedThroughFolders ?? []).length > 0 && (
                <p className="mt-2 px-0.5 text-[12px] text-ink-3">
                  Inherited from folder{state.sharedThroughFolders!.length === 1 ? '' : 's'}{' '}
                  {state.sharedThroughFolders!.map((folder) => `“${folder.name}”`).join(', ')}.
                </p>
              )}
            </div>

            {/* Progressive disclosure for secondary link & AI settings */}
            {hasSettings && (
              <div className="border-t border-line/70 pt-2.5">
                <button
                  type="button"
                  onClick={() => setSettingsOpen((prev) => !prev)}
                  aria-expanded={settingsOpen}
                  className="flex w-full items-center justify-between gap-2 rounded-[--radius-sm] px-1.5 py-1.5 text-left transition-colors hover:bg-sunken/70"
                >
                  <span className="text-[12.5px] font-medium text-ink-2">Link &amp; AI settings</span>
                  <span className="flex items-center gap-1.5 text-[12px]">
                    <span className={linkExpired ? 'font-medium text-danger' : 'text-ink-3'}>
                      {settingsSummary}
                    </span>
                    <span
                      aria-hidden="true"
                      className={[
                        'inline-block text-ink-3 transition-transform duration-150',
                        settingsOpen ? 'rotate-90' : '',
                      ].join(' ')}
                    >
                      ›
                    </span>
                  </span>
                </button>

                {settingsOpen && (
                  <div className="mt-2 flex flex-col gap-3.5 rounded-[--radius] border border-line/80 bg-surface p-3">
                    {showExpiry && (
                      <ExpiryRow
                        expiresAt={state.expiresAt}
                        disabled={busy}
                        onChange={(token) => void changeExpiry(token)}
                      />
                    )}
                    {showExpiry && showAi && <div className="h-px bg-line/70" />}
                    {showAi && (
                      <AiModeRow artifactId={artifact.id} mode={state.aiEditMode} disabled={busy} run={run} />
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/**
 * When the link stops working.
 *
 * Shows the date it lands on, not only the duration that produced it.
 */
export function ExpiryRow({
  expiresAt,
  disabled,
  onChange,
}: {
  expiresAt: string | null;
  disabled: boolean;
  onChange: (token: string) => void;
}) {
  const [picked, setPicked] = useState('');
  const gone = isExpired(expiresAt, new Date().toISOString());

  return (
    <div className="flex items-start gap-2.5">
      <span className="flex-1">
        <span className="block text-[13px] font-medium text-ink">
          {gone ? 'This link has expired' : 'Link expires'}
        </span>
        <span
          className={[
            'mt-0.5 block text-[12px] leading-relaxed',
            gone ? 'text-danger' : 'text-ink-3',
          ].join(' ')}
        >
          {describeDeadline(expiresAt, gone)}
        </span>
      </span>

      <div className="mt-px flex shrink-0 items-center gap-1.5">
        <select
          value={picked}
          disabled={disabled}
          aria-label="How long the link should last"
          onChange={(event) => setPicked(event.target.value)}
          className={[
            'h-7 rounded-[--radius-sm] border border-line bg-surface px-2',
            'text-[12px] text-ink transition-colors duration-100',
            'hover:border-ink-3 focus:border-accent disabled:opacity-50',
          ].join(' ')}
        >
          <option value="">{gone ? 'Reopen for…' : 'Change…'}</option>
          {EXPIRY_PRESETS.map((preset) => (
            <option key={preset.token} value={preset.token}>
              {preset.label}
            </option>
          ))}
        </select>

        {picked !== '' && (
          <Button
            size="sm"
            tone="primary"
            disabled={disabled}
            onClick={() => {
              onChange(picked);
              setPicked('');
            }}
          >
            {gone ? 'Reopen' : 'Set'}
          </Button>
        )}
      </div>
    </div>
  );
}

export function describeDeadline(expiresAt: string | null, gone: boolean): string {
  if (expiresAt === null) {
    return 'Never. Stays active until you remove access.';
  }

  const when = new Date(expiresAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  if (gone) return `Expired on ${when}.`;

  const spec = parseExpiry('24h');
  const withinADay =
    spec !== null && new Date(expiresAt).getTime() - Date.now() < (spec.hours ?? 0) * 3_600_000;

  return withinADay ? `${when} — under a day left.` : `${when}.`;
}

/** Everybody in the artifact's workspace, with one role or none. */
export function WorkspaceRow({
  name,
  members,
  role,
  disabled,
  onRole,
}: {
  name: string;
  members: number | null;
  role: ShareRole | null;
  disabled: boolean;
  onRole: (role: ShareRole | null) => void;
}) {
  return (
    <div className="flex items-center gap-3 py-0.5">
      <span
        aria-hidden="true"
        className="grid size-7 shrink-0 place-items-center rounded-full bg-sunken text-ink-3"
      >
        <UsersIcon />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-ink">Everyone in {name}</span>
        {members !== null && (
          <span className="block text-[12px] text-ink-3">
            {members === 1 ? '1 member' : `${members} members`}
          </span>
        )}
      </span>
      <select
        value={role ?? ''}
        disabled={disabled}
        aria-label={`What everyone in ${name} can do`}
        onChange={(event) => onRole(event.target.value === '' ? null : (event.target.value as ShareRole))}
        className={[
          'h-7 shrink-0 rounded-[--radius-sm] bg-transparent px-2',
          'text-[12.5px] text-ink-2 transition-colors duration-100',
          'hover:bg-sunken hover:text-ink focus:bg-sunken focus:outline-none disabled:opacity-50',
        ].join(' ')}
      >
        <option value="">No access</option>
        {SHARE_ROLES.map((option) => (
          <option key={option} value={option}>
            {ROLE_LABEL[option]}
          </option>
        ))}
      </select>
    </div>
  );
}

const ROLE_LABEL: Record<ShareRole, string> = {
  viewer: 'Can view',
  commenter: 'Can comment',
  editor: 'Can edit',
};

/** Who can do what, picked per share. Each role includes the ones above it. */
export function RolePicker({
  value,
  onChange,
  disabled,
  label,
  variant = 'ghost',
}: {
  value: ShareRole;
  onChange: (role: ShareRole) => void;
  disabled: boolean;
  label: string;
  variant?: 'bordered' | 'ghost';
}) {
  return (
    <select
      value={value}
      disabled={disabled}
      aria-label={label}
      onChange={(event) => onChange(event.target.value as ShareRole)}
      className={[
        'h-7 shrink-0 rounded-[--radius-sm] px-2 text-[12.5px] transition-colors duration-100 disabled:opacity-50',
        variant === 'bordered'
          ? 'border border-line bg-surface text-ink hover:border-ink-3 focus:border-accent'
          : 'bg-transparent text-ink-2 hover:bg-sunken hover:text-ink focus:bg-sunken focus:outline-none',
      ].join(' ')}
    >
      {SHARE_ROLES.map((option) => (
        <option key={option} value={option}>
          {ROLE_LABEL[option]}
        </option>
      ))}
    </select>
  );
}

export function Row({
  label,
  badge,
  role,
  onRole,
  onRemove,
  disabled,
  isDomain = false,
}: {
  label: string;
  badge: string | null;
  role: ShareRole;
  onRole: (role: ShareRole) => void;
  onRemove: () => void;
  disabled: boolean;
  isDomain?: boolean;
}) {
  const initial = (label.trim()[0] ?? '?').toUpperCase();
  return (
    <li className="group flex items-center gap-2.5 rounded-[--radius-sm] px-1.5 py-1.5 transition-colors hover:bg-sunken/60">
      <span
        aria-hidden="true"
        className="grid size-7 shrink-0 place-items-center rounded-full bg-sunken text-[11.5px] font-medium text-ink-2"
      >
        {isDomain ? <GlobeIcon /> : initial}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-ink">{label}</span>
        {badge && <span className="block text-[11.5px] text-ink-3">{badge}</span>}
      </span>
      <RolePicker value={role} onChange={onRole} disabled={disabled} label={`What ${label} can do`} variant="ghost" />
      <button
        type="button"
        onClick={onRemove}
        disabled={disabled}
        aria-label={`Stop sharing with ${label}`}
        title={`Remove ${label}`}
        className="grid size-6 shrink-0 place-items-center rounded-[--radius-xs] text-[14px] leading-none text-ink-3 opacity-0 transition-opacity hover:bg-danger-wash hover:text-danger focus-visible:opacity-100 group-hover:opacity-100 disabled:opacity-30"
      >
        ×
      </button>
    </li>
  );
}

function LinkIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6.8 9.2a3.2 3.2 0 0 0 4.5 0l2-2a3.2 3.2 0 0 0-4.5-4.5l-1.1 1.1" />
      <path d="M9.2 6.8a3.2 3.2 0 0 0-4.5 0l-2 2a3.2 3.2 0 0 0 4.5 4.5l1.1-1.1" />
    </svg>
  );
}

function GlobeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="5.75" />
      <path d="M2.5 8h11M8 2.25c1.6 1.6 2.4 3.55 2.4 5.75S9.6 12.15 8 13.75C6.4 12.15 5.6 10.2 5.6 8S6.4 3.85 8 2.25Z" />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1.5" />
      <path d="M5.5 7.25V5.25a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

function UsersIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="6" cy="5.75" r="2.25" />
      <path d="M2.25 13c.4-2 1.85-3.25 3.75-3.25s3.35 1.25 3.75 3.25" />
      <circle cx="11.25" cy="6.25" r="1.75" />
      <path d="M10.5 9.75c1.45.2 2.65 1.25 3.1 2.75" />
    </svg>
  );
}
