/**
 * Organizations & Workspaces settings: create an org workspace, configure
 * default org-wide sharing for newly created artifacts, set auto-join email
 * domains, and manage members.
 */

import { useEffect, useState } from 'react';
import type { ShareRole } from '@open-artifact/shared';
import { withBase } from '../base-path';
import {
  ApiError,
  endpoints,
  type WorkspaceListing,
  type WorkspaceMemberView,
  type WorkspaceView,
} from '../api.js';
import { Badge, Button, Dialog, ErrorNote, TextInput } from './primitives.js';

const DEFAULT_SHARE_OPTIONS: { value: '' | ShareRole; label: string; short: string }[] = [
  { value: '', label: 'Private (only the creator)', short: 'Private by default' },
  { value: 'viewer', label: 'Everyone in org can view', short: 'Org default: View' },
  { value: 'commenter', label: 'Everyone in org can comment', short: 'Org default: Comment' },
  { value: 'editor', label: 'Everyone in org can edit', short: 'Org default: Edit' },
];

function shortShareLabel(role: ShareRole | null): string {
  return DEFAULT_SHARE_OPTIONS.find((o) => (o.value || null) === role)?.short ?? 'Private by default';
}

function parseDomainsText(raw: string): string[] {
  return raw
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase().replace(/^@+/, ''))
    .filter(Boolean);
}

export function WorkspaceSettings() {
  const [listing, setListing] = useState<WorkspaceListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);

  const load = () => {
    setError(null);
    endpoints
      .workspaces()
      .then((res) => {
        setListing(res);
      })
      .catch(() => setError('Could not load workspaces.'))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  async function switchTo(workspaceId: string) {
    setSwitching(workspaceId);
    try {
      await endpoints.switchWorkspace(workspaceId);
      window.location.assign(withBase('/'));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not switch workspace.');
      setSwitching(null);
    }
  }

  return (
    <section className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[11px] font-medium uppercase tracking-[0.06em] text-ink-3">
            Organizations &amp; Workspaces
          </h2>
          <p className="mt-1 text-[12.5px] text-ink-3">
            Set up an org workspace with default team-wide sharing and automatic email-domain membership.
          </p>
        </div>
        <Button size="sm" tone="primary" onClick={() => setCreating(true)}>
          New organization
        </Button>
      </div>

      {error && (
        <div className="mt-3">
          <ErrorNote onRetry={load}>{error}</ErrorNote>
        </div>
      )}

      <div className="mt-3 divide-y divide-line overflow-hidden rounded-[--radius] border border-line bg-surface">
        {loading && (
          <div className="px-4 py-3 text-[12.5px] text-ink-3">Loading workspaces…</div>
        )}
        {!loading && listing && listing.workspaces.length === 0 && (
          <div className="px-4 py-3 text-[12.5px] text-ink-3">No workspaces yet.</div>
        )}
        {!loading &&
          listing?.workspaces.map((ws) => {
            const isCurrent = listing.current === ws.id;
            const isExpanded = expandedId === ws.id;
            return (
              <div key={ws.id} className="px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] font-medium text-ink">{ws.name}</span>
                      {isCurrent && <Badge tone="accent">Current</Badge>}
                      <Badge>{ws.role === 'admin' ? 'Admin' : 'Member'}</Badge>
                      {ws.isDefault && <Badge>Personal / Default</Badge>}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-ink-3">
                      <span>{shortShareLabel(ws.defaultShareRole)}</span>
                      <span>·</span>
                      <span>{ws.allowPublic ? 'Public links allowed' : 'Internal only'}</span>
                      {ws.autoJoinDomains.length > 0 && (
                        <>
                          <span>·</span>
                          <span>
                            Auto-join: {ws.autoJoinDomains.map((d) => `@${d}`).join(', ')}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {!isCurrent && (
                      <Button
                        size="sm"
                        disabled={switching !== null}
                        onClick={() => void switchTo(ws.id)}
                      >
                        {switching === ws.id ? 'Switching…' : 'Switch'}
                      </Button>
                    )}
                    {ws.role === 'admin' && (
                      <Button
                        size="sm"
                        tone={isExpanded ? 'primary' : 'default'}
                        onClick={() => setExpandedId(isExpanded ? null : ws.id)}
                      >
                        {isExpanded ? 'Done' : 'Manage'}
                      </Button>
                    )}
                  </div>
                </div>

                {isExpanded && ws.role === 'admin' && (
                  <WorkspaceAdminPanel
                    workspace={ws}
                    onUpdated={(updated) => {
                      setListing((prev) =>
                        prev
                          ? {
                              ...prev,
                              workspaces: prev.workspaces.map((one) =>
                                one.id === updated.id ? updated : one,
                              ),
                            }
                          : prev,
                      );
                    }}
                  />
                )}
              </div>
            );
          })}
      </div>

      {creating && (
        <CreateWorkspaceDialog
          onClose={() => setCreating(false)}
          onCreated={async (created, switchNow) => {
            setCreating(false);
            if (switchNow) {
              await switchTo(created.id);
              return;
            }
            load();
            setExpandedId(created.id);
          }}
        />
      )}
    </section>
  );
}

function WorkspaceAdminPanel({
  workspace,
  onUpdated,
}: {
  workspace: WorkspaceView;
  onUpdated: (ws: WorkspaceView) => void;
}) {
  const [name, setName] = useState(workspace.name);
  const [defaultShareRole, setDefaultShareRole] = useState<'' | ShareRole>(workspace.defaultShareRole ?? '');
  const [domainsText, setDomainsText] = useState(workspace.autoJoinDomains.join(', '));
  const [allowPublic, setAllowPublic] = useState(workspace.allowPublic);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  const [members, setMembers] = useState<WorkspaceMemberView[] | null>(null);
  const [memberEmail, setMemberEmail] = useState('');
  const [memberRole, setMemberRole] = useState<'member' | 'admin'>('member');
  const [memberBusy, setMemberBusy] = useState(false);
  const [memberErr, setMemberErr] = useState<string | null>(null);

  useEffect(() => {
    endpoints
      .workspaceMembers(workspace.id)
      .then((res) => setMembers(res.members))
      .catch(() => setMemberErr('Could not load members.'));
  }, [workspace.id]);

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveErr(null);
    setSaveMsg(null);
    try {
      const updated = await endpoints.updateWorkspace(workspace.id, {
        name: name.trim(),
        allowPublic,
        defaultShareRole: defaultShareRole || null,
        autoJoinDomains: parseDomainsText(domainsText),
      });
      onUpdated(updated);
      setSaveMsg('Saved');
      setTimeout(() => setSaveMsg(null), 2000);
    } catch (err) {
      setSaveErr(err instanceof ApiError ? err.message : 'Could not save settings.');
    } finally {
      setSaving(false);
    }
  }

  async function addMember(e: React.FormEvent) {
    e.preventDefault();
    if (!memberEmail.trim()) return;
    setMemberBusy(true);
    setMemberErr(null);
    try {
      const res = await endpoints.addWorkspaceMember(workspace.id, memberEmail.trim(), memberRole);
      setMembers(res.members);
      setMemberEmail('');
    } catch (err) {
      setMemberErr(err instanceof ApiError ? err.message : 'Could not add member.');
    } finally {
      setMemberBusy(false);
    }
  }

  async function changeRole(userId: string, role: 'member' | 'admin') {
    setMemberBusy(true);
    setMemberErr(null);
    try {
      const res = await endpoints.updateWorkspaceMemberRole(workspace.id, userId, role);
      setMembers(res.members);
    } catch (err) {
      setMemberErr(err instanceof ApiError ? err.message : 'Could not change role.');
    } finally {
      setMemberBusy(false);
    }
  }

  async function removeMember(userId: string) {
    setMemberBusy(true);
    setMemberErr(null);
    try {
      const res = await endpoints.removeWorkspaceMember(workspace.id, userId);
      setMembers(res.members);
    } catch (err) {
      setMemberErr(err instanceof ApiError ? err.message : 'Could not remove member.');
    } finally {
      setMemberBusy(false);
    }
  }

  return (
    <div className="mt-3 space-y-4 border-t border-line pt-3">
      <form onSubmit={(e) => void saveSettings(e)} className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="text-[11.5px] font-medium text-ink-2">Workspace name</span>
            <TextInput
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1"
              maxLength={80}
              required
            />
          </label>
          <label className="block">
            <span className="text-[11.5px] font-medium text-ink-2">Default sharing for new artifacts</span>
            <select
              value={defaultShareRole}
              onChange={(e) => setDefaultShareRole(e.target.value as '' | ShareRole)}
              className="mt-1 h-8 w-full rounded-[--radius] border border-line bg-surface px-2.5 text-[13px] text-ink focus:border-accent focus:outline-none"
            >
              {DEFAULT_SHARE_OPTIONS.map((opt) => (
                <option key={opt.value || 'private'} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="block">
          <span className="text-[11.5px] font-medium text-ink-2">
            Auto-join email domains (comma-separated)
          </span>
          <TextInput
            value={domainsText}
            onChange={(e) => setDomainsText(e.target.value)}
            placeholder="company.com, team.io"
            className="mt-1"
          />
          <span className="mt-1 block text-[11.5px] text-ink-3">
            Anyone who signs in with a matching email domain automatically joins this workspace as a member.
          </span>
        </label>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-2">
            <input
              type="checkbox"
              checked={allowPublic}
              onChange={(e) => setAllowPublic(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-line accent-accent"
            />
            Allow public links in this workspace
          </label>
          <div className="flex items-center gap-2">
            {saveMsg && <span className="text-[12px] text-ink-3">{saveMsg}</span>}
            <Button size="sm" tone="primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save settings'}
            </Button>
          </div>
        </div>
        {saveErr && <p className="text-[12px] text-danger">{saveErr}</p>}
      </form>

      <div className="border-t border-line pt-3">
        <div className="text-[11.5px] font-medium text-ink-2">
          Members {members ? `(${members.length})` : ''}
        </div>

        <form onSubmit={(e) => void addMember(e)} className="mt-2 flex flex-wrap items-center gap-2">
          <TextInput
            type="email"
            value={memberEmail}
            onChange={(e) => setMemberEmail(e.target.value)}
            placeholder="teammate@company.com"
            className="min-w-[200px] flex-1"
            required
          />
          <select
            value={memberRole}
            onChange={(e) => setMemberRole(e.target.value as 'member' | 'admin')}
            className="h-8 rounded-[--radius] border border-line bg-surface px-2 text-[12.5px] text-ink"
          >
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
          <Button size="sm" type="submit" disabled={memberBusy}>
            Add member
          </Button>
        </form>

        {memberErr && <p className="mt-1.5 text-[12px] text-danger">{memberErr}</p>}

        {members && members.length > 0 && (
          <div className="mt-2.5 divide-y divide-line rounded-[--radius-sm] border border-line bg-sunken/40">
            {members.map((m) => (
              <div key={m.userId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12.5px]">
                <div className="min-w-0">
                  <span className="font-medium text-ink">{m.name || m.email}</span>
                  {m.name && <span className="ml-2 text-ink-3">{m.email}</span>}
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={m.role}
                    disabled={memberBusy}
                    onChange={(e) => void changeRole(m.userId, e.target.value as 'member' | 'admin')}
                    aria-label={`Role for ${m.email}`}
                    className="h-7 rounded-[--radius-sm] border border-line bg-surface px-2 text-[12px] text-ink"
                  >
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                  </select>
                  {!workspace.isDefault && (
                    <Button
                      size="sm"
                      tone="ghost"
                      disabled={memberBusy}
                      onClick={() => void removeMember(m.userId)}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function CreateWorkspaceDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (ws: WorkspaceView, switchNow: boolean) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [defaultShareRole, setDefaultShareRole] = useState<'' | ShareRole>('viewer');
  const [domainsText, setDomainsText] = useState('');
  const [allowPublic, setAllowPublic] = useState(true);
  const [switchNow, setSwitchNow] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const created = await endpoints.createWorkspace({
        name: name.trim(),
        allowPublic,
        defaultShareRole: defaultShareRole || null,
        autoJoinDomains: parseDomainsText(domainsText),
      });
      await onCreated(created, switchNow);
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Could not create organization.');
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title="New organization workspace">
      <form onSubmit={(e) => void submit(e)} className="space-y-3.5">
        <label className="block">
          <span className="text-[12px] font-medium text-ink-2">Organization name</span>
          <TextInput
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Applied AI Studio"
            className="mt-1"
            maxLength={80}
            required
          />
        </label>

        <label className="block">
          <span className="text-[12px] font-medium text-ink-2">Default sharing for new artifacts</span>
          <select
            value={defaultShareRole}
            onChange={(e) => setDefaultShareRole(e.target.value as '' | ShareRole)}
            className="mt-1 h-8 w-full rounded-[--radius] border border-line bg-surface px-2.5 text-[13px] text-ink focus:border-accent focus:outline-none"
          >
            {DEFAULT_SHARE_OPTIONS.map((opt) => (
              <option key={opt.value || 'private'} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-[11.5px] text-ink-3">
            When enabled, every new doc, dashboard, or deck created in this org (including via AI/MCP) is shared across the org automatically.
          </span>
        </label>

        <label className="block">
          <span className="text-[12px] font-medium text-ink-2">Auto-join email domains (optional)</span>
          <TextInput
            value={domainsText}
            onChange={(e) => setDomainsText(e.target.value)}
            placeholder="company.com"
            className="mt-1"
          />
          <span className="mt-1 block text-[11.5px] text-ink-3">
            Teammates signing in with this email domain automatically join without manual invites.
          </span>
        </label>

        <div className="space-y-2 pt-0.5">
          <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
            <input
              type="checkbox"
              checked={allowPublic}
              onChange={(e) => setAllowPublic(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-line accent-accent"
            />
            Allow public links in this workspace
          </label>
          <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
            <input
              type="checkbox"
              checked={switchNow}
              onChange={(e) => setSwitchNow(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-line accent-accent"
            />
            Switch to this organization right after creating
          </label>
        </div>

        {err && <p className="text-[12px] text-danger">{err}</p>}

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" tone="primary" disabled={busy || !name.trim()}>
            {busy ? 'Creating…' : 'Create organization'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
