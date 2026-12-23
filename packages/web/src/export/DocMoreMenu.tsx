/**
 * The ••• menu of a doc or a deck: copy a link or the Markdown, export (Word
 * for a doc, PowerPoint for a deck), and save it as one of your templates.
 */

import { appUrl, withBase } from '../base-path';
import { useEffect, useRef, useState } from 'react';
import { Popover, MenuItem } from '../components/folders/Menu.js';
import { Glyph } from '../components/folders/icons.js';
import { Dialog, Button, TextInput, Field } from '../components/primitives.js';
import { exportApi, templateApi, messageOf, type TemplateCategoryKey } from '../templates/api.js';
import { DownloadIcon } from '../templates/Modal.js';
import { appFetch } from '../transport';
import { api } from '../api.js';
import { useRouter } from '../router.jsx';

interface DocRef {
  id: string;
  slug: string;
  title: string;
  type: string;
}

export function DocMoreMenu({
  artifact,
  canSaveTemplate,
  onDelete,
}: {
  artifact: DocRef;
  canSaveTemplate: boolean;
  onDelete?: () => void;
}) {
  const isDeck = artifact.type === 'deck';
  const { navigate } = useRouter();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [pageSize, setPageSize] = useState<'A4' | 'Letter'>(() => (navigator.language === 'en-US' ? 'Letter' : 'A4'));
  const [pageNumbers, setPageNumbers] = useState(true);
  const [pdf, setPdf] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) {
      setExporting(false);
      return;
    }
    let live = true;
    // If the server can't say, PDF stays offered and the download explains itself.
    void exportApi.formats().then(
      (formats) => live && setPdf(formats.pdf),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [open]);

  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), 2200);
    return () => window.clearTimeout(timer);
  }, [note]);

  const close = () => setOpen(false);

  const download = (format: 'pdf' | 'docx' | 'pptx' | 'md' | 'html') => {
    close();
    if (format === 'pdf' && !pdf) {
      // No Chromium on this instance: the browser's own print makes the PDF.
      if (!isDeck) {
        window.print();
        return;
      }
      setNote('Preparing the slides…');
      printPage(exportApi.url(artifact.id, 'html')).then(
        () => setNote(null),
        () => setNote('The slides could not be prepared. Try again.'),
      );
      return;
    }
    const link = document.createElement('a');
    link.href = withBase(exportApi.url(artifact.id, format, isDeck ? {} : { pageSize, pageNumbers }));
    link.download = '';
    document.body.append(link);
    link.click();
    link.remove();
    setNote(format === 'pdf' ? 'Making the PDF…' : 'Downloading…');
  };

  const duplicate = async () => {
    close();
    try {
      const made = await api<{ url: string }>(`/api/v1/decks/${artifact.id}/duplicate`, { method: 'POST', body: '{}' });
      window.dispatchEvent(new CustomEvent('oa:artifacts-changed'));
      navigate(`/a/${new URL(made.url, window.location.href).pathname.split('/').pop() ?? ''}`);
    } catch (failure) {
      setNote(messageOf(failure, 'The copy was not made.'));
    }
  };

  const copy = async (what: 'link' | 'markdown') => {
    close();
    try {
      const text = what === 'link' ? appUrl(`/a/${artifact.slug}`) : await exportApi.markdown(artifact.id);
      await navigator.clipboard.writeText(text);
      setNote(what === 'link' ? 'Link copied' : 'Markdown copied');
    } catch {
      setNote('Copying did not work in this browser');
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((shown) => !shown)}
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={open}
        title="More"
        className="grid size-8 place-items-center rounded-[--radius-sm] text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
      >
        <Glyph name="dots" size={16} />
      </button>

      {note && (
        <div role="status" className="oa-pop fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full bg-ink px-3.5 py-1.5 text-[12.5px] font-medium text-canvas shadow-[--shadow-pop]">
          {note}
        </div>
      )}

      <Popover anchor={button.current} open={open} onClose={close} label={isDeck ? 'Deck actions' : 'Doc actions'} side="below" width={272}>
        <ActionItem icon={<LinkIcon />} onSelect={() => void copy('link')}>
          Copy link
        </ActionItem>
        <ActionItem icon={<CopyIcon />} onSelect={() => void copy('markdown')}>
          Copy as Markdown
        </ActionItem>
        <button
          type="button"
          role="menuitem"
          aria-expanded={exporting}
          onClick={() => setExporting((shown) => !shown)}
          className={[
            'mx-1 flex w-[calc(100%-8px)] items-center gap-2.5 rounded-[--radius-sm] px-2 py-[6px] text-left text-[13px] outline-none',
            exporting ? 'bg-accent text-white' : 'text-ink hover:bg-accent hover:text-white focus-visible:bg-accent focus-visible:text-white',
          ].join(' ')}
        >
          <span className="opacity-80">
            <DownloadIcon size={14} />
          </span>
          <span className="flex-1">Export</span>
          <Glyph name="chevron" size={12} className={['opacity-70 transition-transform', exporting ? 'rotate-90' : ''].join(' ')} />
        </button>

        {exporting && (
          <div className="mx-1 mb-1 mt-0.5 rounded-[--radius-sm] bg-sunken pb-1 pt-1">
            <FormatItem
              badge={<span className="grid h-[18px] w-[18px] place-items-center rounded-[3px] bg-[#e5372a] text-[6.5px] font-bold text-white">PDF</span>}
              title="PDF"
              detail={!pdf ? 'Opens your browser’s print dialog' : isDeck ? 'One slide to a page' : 'Print-ready, keeps the layout'}
              onSelect={() => download('pdf')}
            />
            {isDeck ? (
              <FormatItem
                badge={<span className="grid h-[18px] w-[18px] place-items-center rounded-[3px] bg-[#B7472A] text-[10px] font-bold text-white">P</span>}
                title="PowerPoint (.pptx)"
                detail="Editable text, tables and charts"
                onSelect={() => download('pptx')}
              />
            ) : (
              <FormatItem
                badge={<span className="grid h-[18px] w-[18px] place-items-center rounded-[3px] bg-[#2B579A] text-[10px] font-bold text-white">W</span>}
                title="Word (.docx)"
                detail="Editable in Word and Google Docs"
                onSelect={() => download('docx')}
              />
            )}
            <FormatItem
              badge={<span className="grid h-[18px] w-[18px] place-items-center rounded-[3px] border border-ink-2 text-[7px] font-bold text-ink-2">MD</span>}
              title="Markdown"
              detail="Plain .md for any editor"
              onSelect={() => download('md')}
            />
            <FormatItem
              badge={<span className="grid h-[18px] w-[18px] place-items-center text-[12px] font-bold text-[#e5702a]">{'</>'}</span>}
              title="HTML"
              detail="One self-contained file"
              onSelect={() => download('html')}
            />
            {!isDeck && <div className="mx-2 mt-1 border-t border-line pt-2">
              <div className="flex items-center justify-between px-1 py-1 text-[12.5px] text-ink-2">
                Page size
                <span className="flex rounded-[--radius-sm] border border-line bg-surface p-0.5">
                  {(['A4', 'Letter'] as const).map((size) => (
                    <button
                      key={size}
                      type="button"
                      aria-pressed={pageSize === size}
                      onClick={() => setPageSize(size)}
                      className={['rounded-[4px] px-2 py-0.5 text-[12px]', pageSize === size ? 'bg-sunken font-medium text-ink' : 'text-ink-3 hover:text-ink'].join(' ')}
                    >
                      {size}
                    </button>
                  ))}
                </span>
              </div>
              {pdf && (
                <label className="flex cursor-pointer items-center justify-between px-1 py-1 text-[12.5px] text-ink-2">
                  Page numbers
                  <Switch on={pageNumbers} onChange={setPageNumbers} label="Page numbers" />
                </label>
              )}
            </div>}
          </div>
        )}

        {canSaveTemplate && (
          <>
            <div className="mx-2 my-1 border-t border-line" />
            <MenuItem
              icon="star"
              onSelect={() => {
                close();
                setSaving(true);
              }}
            >
              Save as template
            </MenuItem>
            {isDeck && (
              <MenuItem icon="plus" onSelect={() => void duplicate()}>
                Make a copy
              </MenuItem>
            )}
          </>
        )}

        {onDelete && (
          <>
            <div className="mx-2 my-1 border-t border-line" />
            <MenuItem
              icon="trash"
              tone="danger"
              onSelect={() => {
                close();
                onDelete();
              }}
            >
              Delete
            </MenuItem>
          </>
        )}
      </Popover>

      <SaveAsTemplate
        open={saving}
        artifact={artifact}
        onClose={() => setSaving(false)}
        onSaved={() => {
          setSaving(false);
          setNote('Saved to My templates');
        }}
      />
    </>
  );
}

/** Prints an exported page from a frame nobody sees; its own styles set the page size. */
async function printPage(url: string): Promise<void> {
  const response = await appFetch(url);
  if (!response.ok) throw new Error('export failed');
  const frame = document.createElement('iframe');
  // No scripts run in it; same-origin is what lets this page call print() on it.
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1920px;height:1080px;border:0';
  frame.srcdoc = await response.text();
  await new Promise<void>((resolve) => {
    frame.onload = () => resolve();
    document.body.append(frame);
  });
  const inner = frame.contentWindow!;
  await inner.document.fonts?.ready;
  inner.addEventListener('afterprint', () => window.setTimeout(() => frame.remove(), 0));
  inner.focus();
  inner.print();
}

function ActionItem({ icon, children, onSelect }: { icon: React.ReactNode; children: React.ReactNode; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onSelect}
      className="mx-1 flex w-[calc(100%-8px)] items-center gap-2.5 rounded-[--radius-sm] px-2 py-[6px] text-left text-[13px] text-ink outline-none hover:bg-accent hover:text-white focus-visible:bg-accent focus-visible:text-white"
    >
      <span className="opacity-80">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  );
}

function LinkIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M6.75 9.25a2.5 2.5 0 0 0 3.54 0l2.12-2.12a2.5 2.5 0 0 0-3.54-3.54l-.7.7M9.25 6.75a2.5 2.5 0 0 0-3.54 0L3.59 8.87a2.5 2.5 0 0 0 3.54 3.54l.7-.7" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
      <rect x="5.25" y="5.25" width="8.25" height="8.25" rx="1.5" />
      <path d="M10.75 5.25V3.75c0-.69-.56-1.25-1.25-1.25H3.75c-.69 0-1.25.56-1.25 1.25V9.5c0 .69.56 1.25 1.25 1.25h1.5" />
    </svg>
  );
}

function FormatItem({ badge, title, detail, onSelect }: { badge: React.ReactNode; title: string; detail: string; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onSelect}
      className="group/format mx-1 flex w-[calc(100%-8px)] items-center gap-2.5 rounded-[--radius-sm] px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:bg-accent"
    >
      {badge}
      <span className="min-w-0">
        <span className="block text-[13px] text-ink group-hover/format:text-white group-focus-visible/format:text-white">{title}</span>
        <span className="block truncate text-[11.5px] text-ink-3 group-hover/format:text-white/80 group-focus-visible/format:text-white/80">{detail}</span>
      </span>
    </button>
  );
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={['relative h-[18px] w-[30px] rounded-full transition-colors', on ? 'bg-accent' : 'bg-line'].join(' ')}
    >
      <span className={['absolute top-[2px] size-[14px] rounded-full bg-white shadow-sm transition-[left]', on ? 'left-[14px]' : 'left-[2px]'].join(' ')} />
    </button>
  );
}

const CATEGORY_OPTIONS: { key: TemplateCategoryKey; label: string }[] = [
  { key: 'letters', label: 'Business letters' },
  { key: 'finance', label: 'Finance' },
  { key: 'product', label: 'Product' },
  { key: 'engineering', label: 'Engineering' },
  { key: 'business', label: 'Business' },
  { key: 'meetings', label: 'Meetings' },
  { key: 'marketing', label: 'Marketing' },
  { key: 'hr-legal', label: 'HR & legal' },
  { key: 'personal', label: 'Personal & education' },
];

function SaveAsTemplate({
  open,
  artifact,
  onClose,
  onSaved,
}: {
  open: boolean;
  artifact: DocRef;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(artifact.title);
  const [category, setCategory] = useState<TemplateCategoryKey>('business');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTitle(artifact.title);
    setError(null);
  }, [open, artifact.title]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const named = { title: title.trim() || 'Untitled template', description: description.trim() };
      if (artifact.type === 'deck') await api(`/api/v1/decks/${artifact.id}/template`, { method: 'POST', body: JSON.stringify(named) });
      else {
        await templateApi.saveFromDoc(artifact.id, { ...named, category });
        void templateApi.gallery(true);
      }
      onSaved();
    } catch (failure) {
      setError(messageOf(failure, 'The template was not saved.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Save as template"
      description={artifact.type === 'deck' ? 'Only you will see it, under My templates when you start a new deck.' : 'Only you will see it, under My templates. Write {{name}} anywhere in the doc to make a field people fill in.'}
      width={440}
      footer={
        <>
          <Button tone="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" tone="primary" busy={busy} onClick={() => void save()}>
            Save template
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Name" htmlFor="oa-template-title">
          <TextInput id="oa-template-title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} autoFocus />
        </Field>
        {artifact.type !== 'deck' && <Field label="Category" htmlFor="oa-template-category">
          <select
            id="oa-template-category"
            value={category}
            onChange={(event) => setCategory(event.target.value as TemplateCategoryKey)}
            className="h-9 w-full rounded-[--radius-sm] border border-line bg-surface px-2 text-[13px] text-ink outline-none focus:border-accent"
          >
            {CATEGORY_OPTIONS.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>}
        <Field label="Description (optional)" htmlFor="oa-template-description">
          <TextInput
            id="oa-template-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            maxLength={300}
            placeholder="What it's for, in a few words"
          />
        </Field>
        {error && <p className="text-[12.5px] text-danger">{error}</p>}
      </div>
    </Dialog>
  );
}
