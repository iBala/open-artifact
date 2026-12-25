/**
 * Making a new, empty spreadsheet and opening it, from anywhere in the shell.
 */

import { useCallback, useState } from 'react';
import { api, ApiError } from '../../api.js';
import { useRouter } from '../../router.jsx';
import { useFolders } from './FoldersProvider.js';

export function useNewSheet(onCreated: () => void): {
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
        const made = await api<{ id: string; slug: string; url: string }>('/api/v1/sheets', {
          method: 'POST',
          body: JSON.stringify({ title: 'Untitled spreadsheet', ...(folderId ? { folderId } : {}) }),
        });
        if (folderId) folders.fileArtifact(made.id, folderId);
        onCreated();
        navigate(`/a/${made.slug}`);
      } catch (failure) {
        setError(failure instanceof ApiError ? failure.message : 'The spreadsheet was not made. Try again.');
      } finally {
        setBusy(false);
      }
    },
    [busy, folders, navigate, onCreated],
  );

  return { create, busy, error };
}
