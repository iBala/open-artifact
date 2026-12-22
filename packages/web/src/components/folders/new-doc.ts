/**
 * Making a new doc and opening it, from anywhere in the shell.
 *
 * "New doc" opens the gallery (blank, a template, or an import) when the
 * gallery is mounted; createBlank makes an empty doc straight away.
 *
 * Filing it into a folder (when started from one) happens after it exists, as
 * its own request: if that part fails the doc is still there, unfiled, which is
 * the outcome least likely to lose anybody's work.
 */

import { useCallback, useState } from 'react';
import { endpoints, ApiError } from '../../api.js';
import { useRouter } from '../../router.jsx';
import { useFolders } from './FoldersProvider.js';

/** What the gallery needs to start a doc on somebody's behalf. */
export interface NewDocRequest {
  folderId: string | null;
  onCreated: () => void;
  /** Open on the import step, optionally with files already chosen. */
  mode?: 'gallery' | 'import';
  files?: File[];
  /** Import Markdown as a deck rather than a doc. */
  as?: 'deck';
}

export const NEW_DOC_EVENT = 'oa:new-doc';

/** Set while the gallery is on the page to answer NEW_DOC_EVENT. */
export const newDocHost = { mounted: false };

export function requestNewDoc(request: NewDocRequest): boolean {
  if (!newDocHost.mounted) return false;
  window.dispatchEvent(new CustomEvent<NewDocRequest>(NEW_DOC_EVENT, { detail: request }));
  return true;
}

export function useNewDoc(onCreated: () => void): {
  create: (folderId?: string | null) => Promise<void>;
  createBlank: (folderId?: string | null) => Promise<void>;
  busy: boolean;
  error: string | null;
} {
  const { navigate } = useRouter();
  const folders = useFolders();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createBlank = useCallback(
    async (folderId: string | null = null) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        const doc = await endpoints.createDoc();
        if (folderId) folders.fileArtifact(doc.id, folderId);
        onCreated();
        navigate(`/a/${doc.slug}`);
      } catch (failure) {
        setError(failure instanceof ApiError ? failure.message : 'The doc was not made. Try again.');
      } finally {
        setBusy(false);
      }
    },
    [busy, folders, navigate, onCreated],
  );

  const create = useCallback(
    async (folderId: string | null = null) => {
      if (requestNewDoc({ folderId, onCreated })) return;
      await createBlank(folderId);
    },
    [createBlank, onCreated],
  );

  return { create, createBlank, busy, error };
}
