/**
 * Answers "New doc" from anywhere in the shell with the gallery: blank, a
 * template (filled in first), or an import. Also takes files dropped onto the
 * sidebar and imports them.
 *
 * Mounted once, inside the router and folders provider. Everything that asks
 * for a new doc goes through requestNewDoc in new-doc.ts.
 */

import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { endpoints } from '../api.js';
import { useRouter } from '../router.jsx';
import { useFolders } from '../components/folders/FoldersProvider.js';
import { NEW_DOC_EVENT, newDocHost, type NewDocRequest } from '../components/folders/new-doc.js';
import { Modal } from './Modal.js';
import { templateApi, messageOf, type TemplateGallery, type TemplateSummary } from './api.js';

const ImportDialog = lazy(() => import('../import/ImportDialog.js').then((m) => ({ default: m.ImportDialog })));
const Gallery = lazy(() => import('./Gallery.js').then((m) => ({ default: m.Gallery })));
const FillStep = lazy(() => import('./FillStep.js').then((m) => ({ default: m.FillStep })));

type Step =
  | { kind: 'closed' }
  | { kind: 'gallery' }
  | { kind: 'fill'; template: TemplateSummary; fields: Record<string, string>; aiFilled: string[] }
  | { kind: 'import'; files: File[]; as?: 'deck' };

export function NewDocHost() {
  const { navigate } = useRouter();
  const folders = useFolders();
  const [step, setStep] = useState<Step>({ kind: 'closed' });
  const [request, setRequest] = useState<NewDocRequest | null>(null);
  const [gallery, setGallery] = useState<TemplateGallery | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dropRect, setDropRect] = useState<DOMRect | null>(null);

  const open = useCallback((next: NewDocRequest) => {
    setRequest(next);
    setError(null);
    setBusy(null);
    setStep(next.mode === 'import' ? { kind: 'import', files: next.files ?? [], ...(next.as ? { as: next.as } : {}) } : { kind: 'gallery' });
    templateApi
      .gallery()
      .then(setGallery)
      .catch((failure: unknown) => setError(messageOf(failure, 'The templates did not load. Blank doc and import still work.')));
  }, []);

  useEffect(() => {
    newDocHost.mounted = true;
    const onRequest = (event: Event) => open((event as CustomEvent<NewDocRequest>).detail);
    window.addEventListener(NEW_DOC_EVENT, onRequest);
    return () => {
      newDocHost.mounted = false;
      window.removeEventListener(NEW_DOC_EVENT, onRequest);
    };
  }, [open]);

  // Files dragged onto the sidebar import into whichever folder they land on.
  useEffect(() => {
    const sidebarOf = (target: EventTarget | null) =>
      target instanceof Element ? target.closest('aside') : null;
    const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
    const onDragOver = (event: DragEvent) => {
      const aside = sidebarOf(event.target);
      if (!aside || !hasFiles(event)) {
        setDropRect(null);
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      setDropRect(aside.getBoundingClientRect());
    };
    const onDrop = (event: DragEvent) => {
      const aside = sidebarOf(event.target);
      setDropRect(null);
      if (!aside || !hasFiles(event)) return;
      event.preventDefault();
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      const folderRow = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-folder-id]') : null;
      open({ folderId: folderRow?.dataset.folderId ?? null, onCreated: () => undefined, mode: 'import', files });
    };
    const onLeave = (event: DragEvent) => {
      if (!event.relatedTarget) setDropRect(null);
    };
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('drop', onDrop);
    document.addEventListener('dragleave', onLeave);
    return () => {
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('drop', onDrop);
      document.removeEventListener('dragleave', onLeave);
    };
  }, [open]);

  const close = useCallback(() => {
    setStep({ kind: 'closed' });
    setBusy(null);
  }, []);

  const finish = (doc: { id: string; slug: string }) => {
    if (request?.folderId) folders.fileArtifact(doc.id, request.folderId);
    // Every list that shows docs reloads on this; onCreated would repeat it.
    window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
    close();
    navigate(`/a/${doc.slug}`);
  };

  const blank = async () => {
    setBusy('blank');
    setError(null);
    try {
      finish(await endpoints.createDoc());
    } catch (failure) {
      setError(messageOf(failure, 'The doc was not made. Try again.'));
      setBusy(null);
    }
  };

  const createFrom = async (template: TemplateSummary, fields: Record<string, string>, brandId: string | null = null) => {
    setBusy(template.id);
    setError(null);
    try {
      finish(await templateApi.use(template.id, fields, null, brandId));
    } catch (failure) {
      setError(messageOf(failure, 'The doc was not made. Try again.'));
      setBusy(null);
    }
  };

  const choose = (template: TemplateSummary, action: 'use' | 'preview') => {
    if (action === 'use' && template.fields.length === 0) {
      void createFrom(template, {});
      return;
    }
    setError(null);
    setStep({ kind: 'fill', template, fields: {}, aiFilled: [] });
  };

  const suggest = async (brief: string) => {
    setBusy('suggest');
    setError(null);
    try {
      const { templateId, fields } = await templateApi.suggest(brief);
      const template = gallery?.templates.find((candidate) => candidate.id === templateId);
      if (!template) throw new Error('missing');
      setStep({ kind: 'fill', template, fields, aiFilled: Object.keys(fields) });
    } catch (failure) {
      setError(messageOf(failure, 'AI could not pick a template. Choose one below.'));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (template: TemplateSummary) => {
    if (!window.confirm(`Delete your “${template.title}” template? Docs made from it stay.`)) return;
    try {
      await templateApi.remove(template.id);
      setGallery(await templateApi.gallery(true));
    } catch (failure) {
      setError(messageOf(failure, 'The template was not deleted.'));
    }
  };

  return (
    <>
      {dropRect && (
        <div
          className="oa-sidebar-drop"
          style={{ left: dropRect.left + 6, top: dropRect.top + 6, width: dropRect.width - 12, height: dropRect.height - 12 }}
        >
          Drop to import
        </div>
      )}

      <Modal
        open={step.kind === 'gallery' || step.kind === 'fill'}
        onClose={close}
        label={step.kind === 'fill' ? `Fill in ${step.template.title}` : 'Start a new doc'}
        width={step.kind === 'fill' ? 1180 : 1100}
        height={step.kind === 'fill' ? 820 : 740}
      >
        <Suspense fallback={null}>
          {step.kind === 'gallery' && (
            <Gallery
            gallery={gallery}
            busy={busy}
            error={error}
            onBlank={() => void blank()}
            onImport={() => setStep({ kind: 'import', files: [] })}
            onChoose={choose}
            onSuggest={(brief) => void suggest(brief)}
            onDelete={(template) => void remove(template)}
            onClose={close}
          />
        )}
        {step.kind === 'fill' && (
          <FillStep
            key={step.template.id}
            template={step.template}
            aiFill={gallery?.aiFill ?? false}
            initial={step.fields}
            aiFilled={step.aiFilled}
            creating={busy === step.template.id}
            error={error}
            onBack={() => {
              setError(null);
              setStep({ kind: 'gallery' });
            }}
            onCreate={(fields, brandId) => void createFrom(step.template, fields, brandId)}
            onClose={close}
          />
        )}
        </Suspense>
      </Modal>

      <Modal open={step.kind === 'import'} onClose={close} label="Import" width={640}>
        <Suspense fallback={null}>
          {step.kind === 'import' && (
            <ImportDialog
              folderId={request?.folderId ?? null}
              initialFiles={step.files}
              initialAs={step.as ?? 'doc'}
              onClose={close}
              onImported={(result, folderId) => {
                if (folderId) folders.fileArtifact(result.artifact.id, folderId);
                window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
              }}
              onOpen={(slug) => {
                close();
                navigate(`/a/${slug}`);
              }}
            />
          )}
        </Suspense>
      </Modal>
    </>
  );
}
