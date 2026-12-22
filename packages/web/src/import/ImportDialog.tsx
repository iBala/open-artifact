/**
 * Bringing a document or presentation in as a doc or a deck: a Google link, or
 * files dropped or chosen. Afterwards, a report of what came across and what changed.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Spinner } from '../components/primitives.js';
import { FolderGlyph } from '../components/folders/icons.js';
import { useFolders } from '../components/folders/FoldersProvider.js';
import { CloseButton, UploadIcon } from '../templates/Modal.js';
import { importApi, messageOf, IMPORT_ACCEPT, type ImportResult } from '../templates/api.js';

type Source = 'google' | 'word' | 'powerpoint' | 'markdown';

interface Done {
  file: string;
  result: ImportResult | null;
  error: string | null;
}

export function ImportDialog({
  folderId: initialFolder,
  initialFiles,
  initialAs = 'doc',
  onClose,
  onImported,
  onOpen,
}: {
  folderId: string | null;
  initialFiles: File[];
  /** What Markdown becomes, until somebody says otherwise. */
  initialAs?: 'doc' | 'deck';
  onClose: () => void;
  /** Called after each doc is made, to refresh lists. */
  onImported: (result: ImportResult, folderId: string | null) => void;
  onOpen: (slug: string) => void;
}) {
  const [source, setSource] = useState<Source>('google');
  const [as, setAs] = useState(initialAs);
  const [link, setLink] = useState('');
  const [folderId, setFolderId] = useState<string | null>(initialFolder);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done[]>([]);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const started = useRef(false);

  const run = async (jobs: { label: string; go: () => Promise<ImportResult> }[]) => {
    setError(null);
    const results: Done[] = [];
    for (const job of jobs) {
      setWorking(job.label);
      try {
        const result = await job.go();
        onImported(result, folderId);
        results.push({ file: job.label, result, error: null });
      } catch (failure) {
        results.push({ file: job.label, result: null, error: messageOf(failure, 'It could not be imported.') });
      }
    }
    setWorking(null);
    if (results.length === 1 && results[0]!.error) {
      setError(results[0]!.error);
      return;
    }
    setDone(results);
  };

  const importFiles = (files: File[]) => {
    if (files.length === 0) return;
    void run(files.map((file) => ({ label: file.name, go: () => importApi.file(file, null, as === 'deck' && /\.(md|markdown|txt)$/i.test(file.name) ? 'deck' : undefined) })));
  };

  // Files dropped on the sidebar arrive with the dialog.
  useEffect(() => {
    if (started.current || initialFiles.length === 0) return;
    started.current = true;
    importFiles(initialFiles);
  }, []);

  if (done.length > 0) {
    return (
      <Report
        done={done}
        folderId={folderId}
        onAnother={() => {
          setDone([]);
          setLink('');
        }}
        onOpen={onOpen}
        onClose={onClose}
      />
    );
  }

  const validLink = /^https:\/\/docs\.google\.com\/(document|presentation)\/(u\/\d+\/)?d\/[\w-]{20,}/.test(link.trim());

  return (
    <div className="flex flex-col">
      <header className="flex items-start gap-3 px-6 pb-1 pt-5">
        <div className="min-w-0 flex-1">
          <h2 className="text-[19px] font-semibold tracking-[-0.01em]">Import</h2>
          <p className="mt-1 text-[13px] leading-[1.55] text-ink-2">
            Documents become editable docs and presentations become editable decks, with their tables, links and images.
          </p>
        </div>
        <CloseButton onClick={onClose} />
      </header>

      <div className="px-6 pb-5 pt-4">
        <div role="radiogroup" aria-label="Where from" className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <SourceCard selected={source === 'google'} onSelect={() => setSource('google')} title="Google" detail="Docs or Slides link" icon={<GoogleDocIcon />} />
          <SourceCard
            selected={source === 'word'}
            onSelect={() => {
              setSource('word');
              picker.current?.click();
            }}
            title="Word"
            detail=".docx, .doc, .odt, .rtf"
            icon={<WordIcon />}
          />
          <SourceCard
            selected={source === 'powerpoint'}
            onSelect={() => {
              setSource('powerpoint');
              picker.current?.click();
            }}
            title="PowerPoint"
            detail=".pptx"
            icon={<PowerPointIcon />}
          />
          <SourceCard
            selected={source === 'markdown'}
            onSelect={() => {
              setSource('markdown');
              picker.current?.click();
            }}
            title="Markdown & more"
            detail=".md, .html, .txt"
            icon={<MarkdownIcon />}
          />
        </div>

        {source === 'google' && (
          <form
            className="mt-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!validLink || working) return;
              void run([{ label: 'Google file', go: () => importApi.googleDoc(link.trim(), null) }]);
            }}
          >
            <label htmlFor="oa-gdoc-link" className="mb-1.5 block text-[10.5px] font-semibold uppercase tracking-[0.09em] text-ink-3">
              Google Docs or Slides link
            </label>
            <div className="flex gap-2">
              <input
                id="oa-gdoc-link"
                autoFocus
                value={link}
                onChange={(event) => setLink(event.target.value)}
                placeholder="https://docs.google.com/…/d/…/edit"
                className="h-9 min-w-0 flex-1 rounded-[--radius-sm] border border-line bg-surface px-3 text-[13.5px] text-ink outline-none placeholder:text-ink-3 focus:border-accent focus:shadow-[0_0_0_3px_var(--color-accent-wash)]"
              />
              <button
                type="submit"
                disabled={!validLink || working !== null}
                className="inline-flex h-9 items-center gap-1.5 rounded-[--radius-sm] bg-accent px-3.5 text-[13px] font-medium text-white hover:bg-accent-2 disabled:opacity-50"
              >
                {working === 'Google file' && <Spinner className="text-white" />}
                Import
              </button>
            </div>
            <p className="mt-2 flex items-start gap-1.5 text-[12px] leading-[1.5] text-ink-3">
              <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="mt-[3px] shrink-0">
                <path d="M5 6V4.5a3 3 0 1 1 6 0V6h.5c.83 0 1.5.67 1.5 1.5v5c0 .83-.67 1.5-1.5 1.5h-7A1.5 1.5 0 0 1 3 12.5v-5C3 6.67 3.67 6 4.5 6H5Zm1.5 0h3V4.5a1.5 1.5 0 0 0-3 0V6Z" />
              </svg>
              Works for files shared as “anyone with the link”. For a private one, download it as .docx or .pptx from Google and drop it below.
            </p>
          </form>
        )}

        {error && (
          <p role="alert" className="mt-3 rounded-[--radius-sm] bg-danger-wash px-3 py-2 text-[12.5px] leading-[1.5] text-danger">
            {error}
          </p>
        )}

        <div className="my-4 flex items-center gap-3 text-[12px] text-ink-3">
          <span className="h-px flex-1 bg-line" />
          {source === 'google' ? 'or drop files' : 'drop files'}
          <span className="h-px flex-1 bg-line" />
        </div>

        {source === 'markdown' && (
          <label className="mb-3 flex items-center gap-2 text-[12.5px] text-ink-2">
            <input type="checkbox" checked={as === 'deck'} onChange={(event) => setAs(event.target.checked ? 'deck' : 'doc')} className="accent-accent" />
            Make Markdown into a deck: a new slide at each heading or ---
          </label>
        )}

        <div
          className="oa-dropzone flex flex-col items-center px-6 py-7 text-center"
          data-over={over}
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setOver(false);
            importFiles(Array.from(event.dataTransfer.files));
          }}
        >
          {working && working !== 'Google file' ? (
            <>
              <Spinner />
              <p className="mt-3 text-[13.5px] font-medium">Importing {working}…</p>
              <p className="mt-1 text-[12px] text-ink-3">Big documents with many images take a few seconds.</p>
            </>
          ) : (
            <>
              <span className="grid size-9 place-items-center rounded-full border border-line bg-surface text-ink-2">
                <UploadIcon />
              </span>
              <p className="mt-3 text-[13.5px] font-medium">
                Drag files here, or{' '}
                <button type="button" onClick={() => picker.current?.click()} className="text-accent hover:underline">
                  browse
                </button>
              </p>
              <p className="mt-1 text-[12px] text-ink-3">.docx, .doc, .odt, .rtf, .pptx, .md, .html, .txt · up to 50 MB each · several at once</p>
            </>
          )}
          <input
            ref={picker}
            type="file"
            multiple
            accept={IMPORT_ACCEPT}
            className="hidden"
            onChange={(event) => {
              importFiles(Array.from(event.target.files ?? []));
              event.target.value = '';
            }}
          />
        </div>
      </div>

      <footer className="flex items-center gap-2 border-t border-line bg-sunken px-6 py-3">
        <FolderPicker value={folderId} onChange={setFolderId} />
        <span className="flex-1" />
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-8 items-center rounded-[--radius-sm] border border-line bg-surface px-3 text-[13px] font-medium text-ink hover:bg-canvas"
        >
          Cancel
        </button>
      </footer>
    </div>
  );
}

function Report({
  done,
  folderId,
  onAnother,
  onOpen,
  onClose,
}: {
  done: Done[];
  folderId: string | null;
  onAnother: () => void;
  onOpen: (slug: string) => void;
  onClose: () => void;
}) {
  const folders = useFolders();
  const folder = folders.listing.folders.find((candidate) => candidate.id === folderId) ?? null;
  const succeeded = done.filter((item) => item.result);
  const first = succeeded[0]?.result ?? null;
  const failed = done.filter((item) => item.error);
  const changes = first?.report.changes ?? [];

  return (
    <div className="flex flex-col">
      <header className="flex items-center gap-3 px-6 pb-2 pt-5">
        <span className={['grid size-7 place-items-center rounded-full', first ? 'bg-[color-mix(in_srgb,var(--color-positive)_14%,transparent)] text-positive' : 'bg-danger-wash text-danger'].join(' ')}>
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {first ? <path d="M3.5 8.5 6.5 11.5 12.5 4.5" /> : <path d="M4 4l8 8M12 4l-8 8" />}
          </svg>
        </span>
        <h2 className="flex-1 text-[19px] font-semibold tracking-[-0.01em]">
          {first ? (succeeded.length > 1 ? `${succeeded.length} files imported` : 'Import complete') : 'Nothing was imported'}
        </h2>
        <CloseButton onClick={onClose} />
      </header>

      <div className="oa-scroll max-h-[60dvh] overflow-y-auto px-6 pb-5 pt-2">
        {succeeded.map((item) => (
          <button
            key={item.result!.artifact.id}
            type="button"
            onClick={() => onOpen(item.result!.artifact.slug)}
            className="mb-2 flex w-full items-center gap-3 rounded-[--radius] border border-line px-3.5 py-3 text-left transition-colors hover:bg-sunken"
          >
            <FileBadge name={item.result!.report.source.name} kind={item.result!.report.source.kind} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-medium">{item.result!.artifact.title || item.file}</span>
              <span className="block text-[12px] text-ink-3">
                {formatBytes(item.result!.report.source.bytes)} · {item.result!.report.counts.slides !== undefined ? `${item.result!.report.counts.slides} slides` : `${(item.result!.report.counts.words ?? 0).toLocaleString()} words`}
              </span>
            </span>
            {folder && (
              <span className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
                <FolderGlyph icon={folder.icon} color={folder.color} size={13} />
                {folder.name}
              </span>
            )}
          </button>
        ))}

        {failed.map((item) => (
          <p key={item.file} className="mb-2 rounded-[--radius] border border-[color-mix(in_srgb,var(--color-danger)_30%,var(--color-line))] bg-danger-wash px-3.5 py-2.5 text-[12.5px] text-danger">
            <span className="font-medium">{item.file}:</span> {item.error}
          </p>
        ))}

        {first && succeeded.length === 1 && (
          <>
            <div className="mt-3 grid grid-cols-4 gap-2">
              {(first.report.counts.slides !== undefined
                ? ([['slides', 'slides'], ['tables', 'tables'], ['images', 'images'], ['charts', 'charts']] as const)
                : ([['headings', 'headings'], ['tables', 'tables'], ['images', 'images'], ['links', 'links']] as const)
              ).map(([key, label]) => (
                <div key={key} className="rounded-[--radius] border border-line px-3 py-2.5">
                  <p className="text-[20px] font-semibold tabular-nums leading-tight">{first.report.counts[key] ?? 0}</p>
                  <p className="text-[12px] text-ink-3">{label}</p>
                </div>
              ))}
            </div>

            <div className="mb-2 mt-5 flex items-baseline justify-between">
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.09em] text-ink-3">
                {changes.length === 0
                  ? 'Nothing changed on the way in'
                  : `${changes.length} ${changes.length === 1 ? 'thing' : 'things'} changed on the way in`}
              </p>
              {changes.length > 0 && <p className="text-[12px] text-ink-3">Everything else came over as-is</p>}
            </div>
            {changes.length > 0 && (
              <ul className="divide-y divide-line overflow-hidden rounded-[--radius] border border-line">
                {changes.map((change) => (
                  <li key={`${change.what}-${change.became}`} className="flex items-start gap-3 px-3.5 py-2.5">
                    <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-[#f5a524]" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px]">
                        {change.what}
                        {change.count > 1 && <span className="text-ink-3"> ×{change.count}</span>}
                      </span>
                      <span className="block text-[12px] text-ink-3">{change.became}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      <footer className="flex items-center gap-2 border-t border-line px-6 py-3">
        <button
          type="button"
          onClick={onAnother}
          className="inline-flex h-8 items-center rounded-[--radius-sm] border border-line bg-surface px-3 text-[13px] font-medium text-ink hover:bg-sunken"
        >
          Import another
        </button>
        <span className="flex-1" />
        {first && (
          <button
            type="button"
            autoFocus
            onClick={() => onOpen(first.artifact.slug)}
            className="inline-flex h-8 items-center rounded-[--radius-sm] bg-accent px-3.5 text-[13px] font-medium text-white hover:bg-accent-2"
          >
            {first.report.counts.slides !== undefined ? 'Open deck' : 'Open doc'}
          </button>
        )}
      </footer>
    </div>
  );
}

function SourceCard({
  selected,
  onSelect,
  title,
  detail,
  icon,
}: {
  selected: boolean;
  onSelect: () => void;
  title: string;
  detail: string;
  icon: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={[
        'flex flex-col items-start gap-2 rounded-[--radius] border px-3.5 py-3 text-left transition-colors',
        selected
          ? 'border-accent bg-accent-wash shadow-[0_0_0_3px_var(--color-accent-wash)]'
          : 'border-line bg-surface hover:bg-sunken',
      ].join(' ')}
    >
      {icon}
      <span>
        <span className="block text-[13.5px] font-medium text-ink">{title}</span>
        <span className="block text-[12px] text-ink-3">{detail}</span>
      </span>
    </button>
  );
}

function FolderPicker({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const folders = useFolders();
  const options = useMemo(() => {
    const out: { id: string; name: string; depth: number }[] = [];
    const walk = (parentId: string | null, depth: number) => {
      for (const folder of folders.listing.folders
        .filter((candidate) => candidate.parentId === parentId)
        .sort((a, b) => a.position - b.position)) {
        out.push({ id: folder.id, name: folder.name, depth });
        walk(folder.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [folders.listing.folders]);

  if (options.length === 0) return <span className="text-[12.5px] text-ink-3">Imported files go to Home</span>;
  return (
    <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
      Into
      <select
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value || null)}
        className="h-8 rounded-[--radius-sm] border border-line bg-surface px-2 text-[13px] text-ink outline-none focus:border-accent"
      >
        <option value="">No folder</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {'  '.repeat(option.depth)}
            {option.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function FileBadge({ name, kind }: { name: string; kind: string }) {
  if (kind === 'google-doc') return <GoogleDocIcon />;
  if (kind === 'docx' || kind === 'legacy') return <WordIcon />;
  if (kind === 'pptx' || kind === 'google-slides') return <PowerPointIcon />;
  void name;
  return <MarkdownIcon />;
}

function GoogleDocIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 2h8.5L20 7.5V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z" fill="#4285F4" />
      <path d="M14.5 2 20 7.5h-4A1.5 1.5 0 0 1 14.5 6V2Z" fill="#A1C2FA" />
      <path d="M8 11h8M8 14h8M8 17h5" stroke="#fff" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function WordIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2.5" y="2.5" width="19" height="19" rx="4" fill="#2B579A" />
      <path d="M6.5 8l1.6 8 2-6 1.9 6 1.6-8" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" transform="translate(1.2 0)" />
    </svg>
  );
}

function PowerPointIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2.5" y="2.5" width="19" height="19" rx="4" fill="#B7472A" />
      <path d="M9 17V7.5h3.6a2.9 2.9 0 0 1 0 5.8H9" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function MarkdownIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="1.5" y="5" width="21" height="14" rx="3" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M5 15V9l2.5 3L10 9v6M15.5 9v6m0 0-2-2.2m2 2.2 2-2.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
