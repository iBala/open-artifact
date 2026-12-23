/**
 * Managing who can see an artifact.
 *
 * Everything in one panel, because "who can see this" is a single question and
 * answering it across three screens would be worse. Adding somebody is one field
 * that takes either an address or a domain, since the difference is an @ and the
 * server can tell.
 *
 * Three things get spelled out rather than assumed. Somebody who has not signed
 * in yet is marked as waiting, so their absence does not look like a failure.
 * The public toggle says what public actually means, because "anybody with the
 * link" is a much bigger step than the size of a toggle suggests. And the
 * deadline is shown as the date it lands on rather than only as the duration
 * that produced it, because "90 days" is not a thing anybody can picture.
 */

import { SHARE_ROLES, DEFAULT_SHARE_ROLE, type ShareRole } from '@open-artifact/shared';
import { useEffect, useState } from 'react';
import { EXPIRY_PRESETS, parseExpiry, isExpired } from '@open-artifact/shared';
import { endpoints, ApiError, type SharedArtifact, type SharingState } from '../api.js';
import { Button, TextInput, Badge, Spinner, ErrorNote, Divider, Dialog } from './primitives.js';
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

  useEffect(() => {
    if (!open) return;
    setProblem(null);
    endpoints.sharing(artifact.id).then(setState).catch(() => setProblem('Could not load sharing.'));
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
      // The first share is what stamps the deadline, so this one has to report
      // back too or the bar never learns the artifact has one.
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
      // Every mutation here reports back, not just the public toggle: the
      // server may have moved the deadline as a side effect of something else.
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

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Share"
      description={artifact.title}
      width={440}
      footer={
        <>
          <Button size="sm" onClick={copyLink}>
            {copied ? 'Link copied' : 'Copy link'}
          </Button>
          <Button size="sm" tone="primary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      <form onSubmit={add} className="flex gap-1.5">
        <TextInput
          value={entry}
          onChange={(event) => setEntry(event.target.value)}
          placeholder="Email address, or a domain like example.com"
          aria-label="Share with an email address or a domain"
          list={candidates.length > 0 ? `share-candidates-${artifact.id}` : undefined}
          disabled={busy}
        />
        <RolePicker value={role} onChange={setRole} disabled={busy} label="Role for who you are adding" />
        <Button type="submit" tone="primary" busy={busy} disabled={!entry.trim()}>
          Share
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

      <div className="mt-3">
        {state === null ? (
          <div className="grid h-16 place-items-center">
            <Spinner className="text-ink-3" />
          </div>
        ) : (
          <>
            {nobodyElse && (
              <p className="px-0.5 py-2 text-[13px] text-ink-3">
                Only you can see this at the moment.
              </p>
            )}

            <ul className="flex flex-col">
              {state.people.map((person) => (
                <Row
                  key={person.id}
                  label={person.email}
                  badge={person.pending ? 'Not signed in yet' : null}
                  role={person.role}
                  onRole={(next) => void run(endpoints.sharePerson(artifact.id, person.email, next))}
                  onRemove={() => void run(endpoints.unsharePerson(artifact.id, person.email))}
                  disabled={busy}
                />
              ))}
              {state.domains.map((domain) => (
                <Row
                  key={domain.id}
                  label={`Everybody at ${domain.domain}`}
                  badge={null}
                  role={domain.role}
                  onRole={(next) => void run(endpoints.shareDomain(artifact.id, domain.domain, next))}
                  onRemove={() => void run(endpoints.unshareDomain(artifact.id, domain.domain))}
                  disabled={busy}
                />
              ))}
            </ul>

            {state.workspace && (
              <WorkspaceRow
                name={state.workspace.name}
                members={state.workspace.members}
                role={state.workspace.role}
                disabled={busy}
                onRole={(next) => void run(endpoints.shareWithWorkspace(artifact.id, next))}
              />
            )}

            {(state.sharedThroughFolders ?? []).length > 0 && (
              <p className="mt-2 rounded-[--radius-sm] bg-sunken px-2.5 py-2 text-[12px] leading-relaxed text-ink-2">
                Also shared through the folder{state.sharedThroughFolders!.length === 1 ? '' : 's'}{' '}
                {state.sharedThroughFolders!.map((folder) => `“${folder.name}”`).join(', ')}. Everybody that folder is
                shared with can reach this too; change that from the folder’s Share option in the sidebar.
              </p>
            )}

            <Divider className="my-3" />

            <label className="flex cursor-pointer items-start gap-2.5">
              <Switch
                checked={state.isPublic}
                disabled={busy || (!!publicBlockedReason && !state.isPublic)}
                onChange={(next) => void togglePublic(next)}
              />
              <span className="flex-1">
                <span className="block text-[13px] font-medium text-ink">
                  Anybody with the link
                </span>
                <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-3">
                  {publicBlockedReason && !state.isPublic
                    ? publicBlockedReason
                    : state.isPublic && state.verification.required
                    ? 'Anyone who has the link can read this once they confirm their email. Only the people above can comment.'
                    : state.isPublic
                    ? 'Anyone who has the link can read this without signing in. Only the people above can comment.'
                    : 'Off. Only the people above can open it, and only after signing in.'}
                </span>
              </span>
            </label>

            {state.isPublic && (
              <VerificationCard artifactId={artifact.id} state={state} disabled={busy} run={run} />
            )}

            {!nobodyElse && (
              <>
                <Divider className="my-3" />
                <ExpiryRow
                  expiresAt={state.expiresAt}
                  disabled={busy}
                  onChange={(token) => void changeExpiry(token)}
                />
              </>
            )}

            {viewOf(artifact.type).ai && (
              <>
                <Divider className="my-3" />
                <AiModeRow artifactId={artifact.id} mode={state.aiEditMode} disabled={busy} run={run} />
                <p className="mt-3 text-[12px] text-ink-3">
                  To link to one part of the doc, use “Copy link to block” from that block’s menu.
                </p>
              </>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

/**
 * When the link stops working.
 *
 * Shows the date it lands on, not only the duration that produced it. "90 days"
 * is not something anybody can picture, and the question people actually have
 * is whether the link will still work when they need it to.
 *
 * The dropdown holds a choice and a separate button applies it. Writing on the
 * select's own change event would have been fewer clicks and a bug: a keyboard
 * user arrowing down the list fires change on every option they pass, so
 * reaching "Forever" from the top would have set the link to an hour, then a
 * day, then a week on the way past — each one a real write, and whichever one
 * they stopped on if they then tabbed away.
 *
 * Nothing is preselected: the stored deadline is an absolute moment, and there
 * is no way back from it to the "30d" somebody picked last week, so showing one
 * as chosen would be a guess.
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
            'h-7 rounded-[--radius] border border-line bg-surface px-1.5',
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
    return 'Never. It keeps working until you remove people or turn off the link.';
  }

  const when = new Date(expiresAt).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  if (gone) return `Nobody but you has been able to open it since ${when}.`;

  const spec = parseExpiry('24h');
  const withinADay =
    spec !== null && new Date(expiresAt).getTime() - Date.now() < (spec.hours ?? 0) * 3_600_000;

  return withinADay
    ? `${when} — under a day away. Everybody but you loses access then.`
    : `${when}. Everybody but you loses access then.`;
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
    <div className="flex items-center gap-2 rounded-[--radius-sm] px-0.5 py-1.5">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-ink">Everyone in {name}</span>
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
          'h-7 shrink-0 rounded-[--radius] border border-line bg-surface px-1.5',
          'text-[12px] text-ink transition-colors duration-100',
          'hover:border-ink-3 focus:border-accent disabled:opacity-50',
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
}: {
  value: ShareRole;
  onChange: (role: ShareRole) => void;
  disabled: boolean;
  label: string;
}) {
  return (
    <select
      value={value}
      disabled={disabled}
      aria-label={label}
      onChange={(event) => onChange(event.target.value as ShareRole)}
      className={[
        'h-7 shrink-0 rounded-[--radius] border border-line bg-surface px-1.5',
        'text-[12px] text-ink transition-colors duration-100',
        'hover:border-ink-3 focus:border-accent disabled:opacity-50',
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
}: {
  label: string;
  badge: string | null;
  role: ShareRole;
  onRole: (role: ShareRole) => void;
  onRemove: () => void;
  disabled: boolean;
}) {
  return (
    <li className="group flex items-center gap-2 rounded-[--radius-sm] px-0.5 py-1.5 hover:bg-sunken">
      <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{label}</span>
      {badge && <Badge>{badge}</Badge>}
      <RolePicker value={role} onChange={onRole} disabled={disabled} label={`What ${label} can do`} />
      <button
        type="button"
        onClick={onRemove}
        disabled={disabled}
        aria-label={`Stop sharing with ${label}`}
        // Visible on hover for a mouse, and always once focused by keyboard.
        className="shrink-0 rounded-[--radius-xs] px-1.5 py-0.5 text-[12px] text-ink-3 opacity-0 transition-opacity hover:text-danger focus-visible:opacity-100 group-hover:opacity-100 disabled:opacity-30"
      >
        Remove
      </button>
    </li>
  );
}
