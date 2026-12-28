/**
 * Uploading one or more PDF files from a file picker or OS drag-and-drop,
 * filing them directly into the chosen personal folder, Teamspace, or Unfiled.
 */

import { useCallback, useState } from 'react';
import { ApiError } from '../../api.js';
import { pdfApi, type UploadPdfOptions } from '../../pdf/api.js';
import { useRouter } from '../../router.jsx';
import { useFolders } from './FoldersProvider.js';
import { isArtifactDrag, isFolderDrag, isTeamspaceFolderDrag } from './FolderTree.js';

export function isExternalFileDrag(event: React.DragEvent): boolean {
  if (isArtifactDrag(event) || isFolderDrag(event) || isTeamspaceFolderDrag(event)) return false;
  return Array.from(event.dataTransfer.types).includes('Files');
}

export function extractPdfFiles(event: React.DragEvent): File[] {
  const files = Array.from(event.dataTransfer.files ?? []);
  return files.filter((file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name));
}

export function useUploadPdf(onCreated: () => void): {
  pickAndUpload: (options?: UploadPdfOptions) => void;
  uploadFiles: (files: File[], options?: UploadPdfOptions) => Promise<void>;
  busy: boolean;
  error: string | null;
  dismissError: () => void;
} {
  const { navigate } = useRouter();
  const folders = useFolders();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const uploadFiles = useCallback(
    async (files: File[], options: UploadPdfOptions = {}) => {
      if (busy || files.length === 0) return;
      const pdfs = files.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
      if (pdfs.length === 0) {
        setError('Only PDF files (.pdf) can be dropped here.');
        return;
      }
      setBusy(true);
      setError(null);
      try {
        let lastSlug: string | null = null;
        for (const file of pdfs) {
          const uploaded = await pdfApi.upload(file, options);
          if (options.folderId && !options.teamspaceId) {
            folders.fileArtifact(uploaded.id, options.folderId);
          }
          lastSlug = uploaded.slug;
        }
        onCreated();
        window.dispatchEvent(new Event('oa:folders-changed'));
        if (lastSlug) navigate(`/a/${lastSlug}`);
      } catch (failure) {
        setError(failure instanceof ApiError ? failure.message : 'Could not upload PDF. Try again.');
      } finally {
        setBusy(false);
      }
    },
    [busy, folders, navigate, onCreated],
  );

  const pickAndUpload = useCallback(
    (options: UploadPdfOptions = {}) => {
      if (busy) return;
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.pdf,application/pdf';
      input.multiple = true;
      input.onchange = () => {
        const picked = Array.from(input.files ?? []);
        if (picked.length > 0) void uploadFiles(picked, options);
      };
      input.click();
    },
    [busy, uploadFiles],
  );

  return {
    pickAndUpload,
    uploadFiles,
    busy,
    error,
    dismissError: () => setError(null),
  };
}
