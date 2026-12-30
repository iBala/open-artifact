/**
 * Managing who can see a folder (personal folder or Teamspace folder).
 *
 * The same panel as for an artifact, because it is the same question: who can
 * reach this. What it reaches is spelled out at the top, since a folder is a
 * bigger thing to hand over than one doc: every artifact in it, at any depth,
 * including whatever is filed there later.
 */

import { DEFAULT_SHARE_ROLE, type ShareRole } from '@open-artifact/shared';
import { useEffect, useState } from 'react';
import { endpoints, ApiError, type FolderSharingState } from '../../api.js';
import { withBase } from '../../base-path.js';
import { Button, TextInput, Spinner, ErrorNote, Divider, Dialog } from '../primitives.js';
import { Switch } from '../share/ProtectedLink.js';
import { ExpiryRow, RolePicker, Row, WorkspaceRow } from '../ShareDialog.js';

export function FolderShareDialog({
  folder,
  teamspaceId,
  open,
  onClose,
  onChanged,
}: {
  folder: { id: string; name: string };
  /** When set, shares a Teamspace folder instead of a personal folder. */
  teamspaceId?: string;
  open: boolean;
  onClose: () => void;
  /** So the sidebar can mark the folder as shared, or not. */
  onChanged: () => void;
}) {
  const [state, setState] = useState<FolderSharingState | null>(null);
  const [entry, setEntry] = useState('');
  const [role, setRole] = useState<ShareRole>(DEFAULT_SHARE_ROLE);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const isTeamspace = Boolean(teamspaceId);

  useEffect(() => {
    if (!open) return;
    setProblem(null);
    setState(null);
    setCopied(false);
    const req = teamspaceId
      ? endpoints.teamspaceFolderSharing(teamspaceId, folder.id)
      : endpoints.folderSharing(folder.id);
    req.then(setState).catch(() => setProblem('Could not load sharing.'));
  }, [open, folder.id, teamspaceId]);

  async function run(action: Promise<FolderSharingState>): Promise<boolean> {
    setBusy(true);
    setProblem(null);
    try {
      setState(await action);
      onChanged();
      return true;
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'That did not work.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** One field, two meanings. An @ makes it a person; anything else is a domain. */
  async function add(event: React.FormEvent) {
    event.preventDefault();
    const value = entry.trim();
    if (!value) return;
    const action = teamspaceId
      ? value.includes('@')
        ? endpoints.shareTeamspaceFolderPerson(teamspaceId, folder.id, value, role)
        : endpoints.shareTeamspaceFolderDomain(teamspaceId, folder.id, value, role)
      : value.includes('@')
        ? endpoints.shareFolderPerson(folder.id, value, role)
        : endpoints.shareFolderDomain(folder.id, value, role);
    const done = await run(action);
    if (done) setEntry('');
  }

  async function copyFolderLink() {
    const url = `${window.location.origin}${withBase(`/folder/${folder.id}`)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }

  const nobodyElse =
    state !== null &&
    !state.isPublic &&
    state.people.length === 0 &&
    state.domains.length === 0 &&
    !state.workspace.role;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Share folder"
      description={folder.name}
      width={440}
      footer={
        <>
          <Button size="sm" onClick={() => void copyFolderLink()}>
            {copied ? 'Link copied' : 'Copy link'}
          </Button>
          <Button size="sm" tone="primary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      <p className="mb-3 text-[12px] leading-relaxed text-ink-3">
        {isTeamspace
          ? 'Everybody you add here can open every artifact in this folder and its subfolders, with the role you pick, including anything added here later.'
          : 'Everybody you add here can open every artifact you own in this folder and its subfolders, with the role you pick, including anything you file here later. Items other people own are not shared.'}
        {state !== null && (
          <>
            {' '}
            It covers {state.artifactCount === 1 ? '1 artifact' : `${state.artifactCount} artifacts`} right now.
          </>
        )}
      </p>

      <form onSubmit={add} className="flex gap-1.5">
        <TextInput
          value={entry}
          onChange={(event) => setEntry(event.target.value)}
          placeholder="Email address, or a domain like example.com"
          aria-label="Share the folder with an email address or a domain"
          disabled={busy}
        />
        <RolePicker value={role} onChange={setRole} disabled={busy} label="Role for who you are adding" />
        <Button type="submit" tone="primary" busy={busy} disabled={!entry.trim()}>
          Share
        </Button>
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
            {state.inheritedFrom.length > 0 && (
              <p className="mb-2 rounded-[--radius-sm] bg-sunken px-2.5 py-2 text-[12px] leading-relaxed text-ink-2">
                It sits inside {state.inheritedFrom.map((above) => `\u201c${above.name}\u201d`).join(', ')}, which{' '}
                {state.inheritedFrom.length === 1 ? 'is' : 'are'} shared too. Those people reach this folder as well.
              </p>
            )}

            {nobodyElse && (
              <p className="px-0.5 py-2 text-[13px] text-ink-3">
                {isTeamspace
                  ? 'Shared with Teamspace members only. Add external people or domains above.'
                  : 'Only you can see this folder at the moment.'}
              </p>
            )}

            <ul className="flex flex-col">
              {state.people.map((person) => (
                <Row
                  key={person.id}
                  label={person.email}
                  badge={person.pending ? 'Not signed in yet' : null}
                  role={person.role}
                  onRole={(next) =>
                    void run(
                      teamspaceId
                        ? endpoints.shareTeamspaceFolderPerson(teamspaceId, folder.id, person.email, next)
                        : endpoints.shareFolderPerson(folder.id, person.email, next),
                    )
                  }
                  onRemove={() =>
                    void run(
                      teamspaceId
                        ? endpoints.unshareTeamspaceFolderPerson(teamspaceId, folder.id, person.email)
                        : endpoints.unshareFolderPerson(folder.id, person.email),
                    )
                  }
                  disabled={busy}
                />
              ))}
              {state.domains.map((domain) => (
                <Row
                  key={domain.id}
                  label={`Everybody at ${domain.domain}`}
                  badge={null}
                  role={domain.role}
                  onRole={(next) =>
                    void run(
                      teamspaceId
                        ? endpoints.shareTeamspaceFolderDomain(teamspaceId, folder.id, domain.domain, next)
                        : endpoints.shareFolderDomain(folder.id, domain.domain, next),
                    )
                  }
                  onRemove={() =>
                    void run(
                      teamspaceId
                        ? endpoints.unshareTeamspaceFolderDomain(teamspaceId, folder.id, domain.domain)
                        : endpoints.unshareFolderDomain(folder.id, domain.domain),
                    )
                  }
                  disabled={busy}
                />
              ))}
            </ul>

            {!isTeamspace && (
              <WorkspaceRow
                name={state.workspace.name}
                members={state.workspace.members}
                role={state.workspace.role}
                disabled={busy}
                onRole={(next) => void run(endpoints.shareFolderWithWorkspace(folder.id, next))}
              />
            )}

            <Divider className="my-3" />

            <label className="flex cursor-pointer items-start gap-2.5">
              <Switch
                checked={state.isPublic}
                disabled={busy || (!state.workspace.allowPublic && !state.isPublic)}
                onChange={(next) =>
                  void run(
                    teamspaceId
                      ? endpoints.setTeamspaceFolderPublic(teamspaceId, folder.id, next)
                      : endpoints.setFolderPublic(folder.id, next),
                  )
                }
              />
              <span className="flex-1">
                <span className="block text-[13px] font-medium text-ink">Anybody with a link</span>
                <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-3">
                  {!state.workspace.allowPublic && !state.isPublic
                    ? isTeamspace
                      ? 'This Teamspace or workspace does not allow public links.'
                      : `The workspace \u201c${state.workspace.name}\u201d does not allow public links.`
                    : state.isPublic
                      ? 'Anyone who has the link to an artifact in this folder can read it without signing in.'
                      : 'Off. Only the people above can open what is in it, and only after signing in.'}
                </span>
              </span>
            </label>

            {!nobodyElse && (
              <>
                <Divider className="my-3" />
                <ExpiryRow
                  expiresAt={state.expiresAt}
                  disabled={busy}
                  onChange={(token) =>
                    void run(
                      teamspaceId
                        ? endpoints.setTeamspaceFolderExpiry(teamspaceId, folder.id, token)
                        : endpoints.setFolderExpiry(folder.id, token),
                    )
                  }
                />
              </>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
