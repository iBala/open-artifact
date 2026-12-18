/**
 * Making a new, empty dashboard and opening it, from anywhere in the shell.
 * It opens ready to build: an empty dashboard starts in editing mode.
 */

import { useCallback, useState } from 'react';
import { api, ApiError } from '../../api.js';
import { useRouter } from '../../router.jsx';
import { useFolders } from './FoldersProvider.js';

export function useNewDashboard(onCreated: () => void): {
  create: (folderId?: string | null) => Promise<void>;
  busy: boolean;
  error: string | null;
} {
  const { navigate } = useRouter();
  const folders = useFolders();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = useCallback(
    async (folderId: string | null = null) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        const made = await api<{ id: string; url: string }>('/api/v1/dashboards', {
          method: 'POST',
          body: JSON.stringify({ title: 'Untitled dashboard' }),
        });
        if (folderId) folders.fileArtifact(made.id, folderId);
        onCreated();
        const slug = /\/a\/([A-Za-z0-9_-]+)/.exec(made.url)?.[1];
        if (slug) navigate(`/a/${slug}`);
      } catch (failure) {
        setError(failure instanceof ApiError ? failure.message : 'The dashboard was not made. Try again.');
      } finally {
        setBusy(false);
      }
    },
    [busy, folders, navigate, onCreated],
  );

  return { create, busy, error };
}
