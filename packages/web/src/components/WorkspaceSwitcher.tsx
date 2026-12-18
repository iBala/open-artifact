/**
 * Which workspace this browser is in. Shown only to somebody with more than
 * one; everybody else never sees the word "workspace".
 */

import { withBase } from '../base-path';
import { useEffect, useState } from 'react';
import { endpoints, type WorkspaceListing } from '../api.js';

export function WorkspaceSwitcher() {
  const [listing, setListing] = useState<WorkspaceListing | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    endpoints.workspaces().then(setListing, () => setListing(null));
  }, []);

  if (!listing || !listing.canSwitch) return null;

  const change = async (workspaceId: string) => {
    if (!workspaceId || workspaceId === listing.current) return;
    setBusy(true);
    try {
      await endpoints.switchWorkspace(workspaceId);
      // Everything on screen belongs to the old workspace; start over.
      window.location.assign(withBase('/'));
    } catch {
      setBusy(false);
    }
  };

  return (
    <div className="shrink-0 px-3 pb-2">
      <select
        value={listing.current ?? ''}
        disabled={busy}
        aria-label="Workspace"
        onChange={(event) => void change(event.target.value)}
        className={[
          'h-7 w-full rounded-[--radius] border border-line bg-surface px-1.5',
          'text-[12.5px] text-ink transition-colors duration-100',
          'hover:border-ink-3 focus:border-accent disabled:opacity-50',
        ].join(' ')}
      >
        {listing.current === null && <option value="">Pick a workspace…</option>}
        {listing.workspaces.map((workspace) => (
          <option key={workspace.id} value={workspace.id}>
            {workspace.name}
          </option>
        ))}
      </select>
    </div>
  );
}
