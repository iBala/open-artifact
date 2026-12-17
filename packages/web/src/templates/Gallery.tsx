/**
 * "Start a new doc": blank, import, or a template, with search, categories and
 * thumbnails drawn from each template itself.
 */

import { useMemo, useRef, useState } from 'react';
import { Spinner } from '../components/primitives.js';
import { Glyph } from '../components/folders/icons.js';
import { CloseButton, SparkleIcon, UploadIcon } from './Modal.js';
import type { TemplateCategoryKey, TemplateGallery, TemplateSummary } from './api.js';

export const CATEGORY_LOOK: Record<TemplateCategoryKey, { emoji: string; tint: string }> = {
  letters: { emoji: '✉️', tint: '#2866cf' },
  finance: { emoji: '💷', tint: '#e5702a' },
  product: { emoji: '🚀', tint: '#7a5af5' },
  engineering: { emoji: '🛠️', tint: '#0e8a7e' },
  business: { emoji: '📊', tint: '#1f9d55' },
  meetings: { emoji: '🗓️', tint: '#d92d20' },
  marketing: { emoji: '📣', tint: '#db2777' },
  'hr-legal': { emoji: '⚖️', tint: '#2866cf' },
  personal: { emoji: '🎓', tint: '#e5702a' },
};

const SHORT_LABEL: Partial<Record<TemplateCategoryKey, string>> = {
  letters: 'Letters',
  'hr-legal': 'HR & legal',
  personal: 'Personal',
};

type Filter = { kind: 'all' } | { kind: 'category'; key: TemplateCategoryKey } | { kind: 'mine' };

export function Gallery({
  gallery,
  busy,
  error,
  onBlank,
  onImport,
  onChoose,
  onSuggest,
  onDelete,
  onClose,
}: {
  gallery: TemplateGallery | null;
  busy: string | null;
  error: string | null;
  onBlank: () => void;
  onImport: () => void;
  onChoose: (template: TemplateSummary, action: 'use' | 'preview') => void;
  onSuggest: (brief: string) => void;
  onDelete: (template: TemplateSummary) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>({ kind: 'all' });
  const [brief, setBrief] = useState('');
  const search = useRef<HTMLInputElement>(null);

  const templates = gallery?.templates ?? [];
  const mine = templates.filter((template) => template.source === 'personal');
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let list = templates;
    if (filter.kind === 'category') list = list.filter((template) => template.category === filter.key);
    if (filter.kind === 'mine') list = list.filter((template) => template.source === 'personal');
    if (words.length) {
      list = list.filter((template) => {
        const label = gallery?.categories.find((category) => category.key === template.category)?.label ?? '';
        const haystack = `${template.title} ${template.description} ${label}`.toLowerCase();
        return words.every((word) => haystack.includes(word));
      });
    } else if (filter.kind === 'all') {
      // Popular first, in their order; then everything else by category.
      list = [...list].sort((a, b) => (a.popular ?? 999) - (b.popular ?? 999));
    }
    return list;
  }, [templates, filter, query, gallery]);

  const heading = query.trim()
    ? `Results for “${query.trim()}”`
    : filter.kind === 'mine'
      ? 'My templates'
      : filter.kind === 'category'
        ? (gallery?.categories.find((category) => category.key === filter.key)?.label ?? '')
        : 'Popular';

  return (
    <div className="flex h-full">
      <nav aria-label="Template categories" className="oa-scroll flex w-[232px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line bg-sidebar px-3 py-3">
        <label className="mb-2 flex h-9 items-center gap-2 rounded-[--radius-sm] border border-line bg-surface px-2.5 text-ink-3 focus-within:border-accent">
          <Glyph name="search" size={14} />
          <input
            ref={search}
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !query.trim()) {
                event.preventDefault();
                onBlank();
              }
            }}
            placeholder={`Search ${templates.length || ''} templates`}
            aria-label="Search templates"
            className="min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-ink-3"
          />
        </label>
        <RailButton onClick={onBlank} disabled={busy !== null} hint="↵">
          <Glyph name="doc" size={15} className="text-ink-2" />
          {busy === 'blank' ? 'Making a doc…' : 'Blank doc'}
        </RailButton>
        <RailButton onClick={onImport} disabled={busy !== null}>
          <span className="text-ink-2">
            <UploadIcon size={15} />
          </span>
          Import a file
        </RailButton>

        <p className="mb-1 mt-4 px-2 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-ink-3">Categories</p>
        <RailButton active={filter.kind === 'all' && !query} onClick={() => { setFilter({ kind: 'all' }); setQuery(''); }} count={templates.length - mine.length}>
          <span aria-hidden="true" className="grid size-[18px] place-items-center text-[13px]">✨</span>
          All templates
        </RailButton>
        {gallery?.categories.map((category) => (
          <RailButton
            key={category.key}
            active={filter.kind === 'category' && filter.key === category.key && !query}
            onClick={() => {
              setFilter({ kind: 'category', key: category.key });
              setQuery('');
            }}
            count={category.count}
          >
            <span aria-hidden="true" className="grid size-[18px] place-items-center text-[13px]">
              {CATEGORY_LOOK[category.key].emoji}
            </span>
            {category.label}
          </RailButton>
        ))}

        <p className="mb-1 mt-4 px-2 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-ink-3">Yours</p>
        <RailButton active={filter.kind === 'mine' && !query} onClick={() => { setFilter({ kind: 'mine' }); setQuery(''); }} count={mine.length}>
          <Glyph name="star" size={15} className="text-[#f5a524]" />
          My templates
        </RailButton>
      </nav>

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 px-6 pb-3 pt-5">
          <h2 className="flex-1 text-[19px] font-semibold tracking-[-0.01em]">Start a new doc</h2>
          <CloseButton onClick={onClose} />
        </header>

        {gallery?.aiFill && (
          <form
            className="mx-6 mb-2 flex items-center gap-2.5 rounded-[--radius] border border-[color-mix(in_srgb,var(--color-accent)_22%,var(--color-line))] bg-accent-wash py-1.5 pl-3.5 pr-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (brief.trim()) onSuggest(brief.trim());
            }}
          >
            <span className="text-accent">
              <SparkleIcon size={15} />
            </span>
            <input
              value={brief}
              onChange={(event) => setBrief(event.target.value)}
              placeholder="Describe the doc you need, e.g. an invoice to Harbour & Co for 3 items, due in 30 days"
              aria-label="Describe the doc you need"
              className="min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-ink-2"
            />
            <button
              type="submit"
              disabled={!brief.trim() || busy !== null}
              className="inline-flex h-8 items-center gap-1.5 rounded-[--radius-sm] bg-accent px-3 text-[13px] font-medium text-white transition-colors hover:bg-accent-2 disabled:opacity-50"
            >
              {busy === 'suggest' ? <Spinner className="text-white" /> : <SparkleIcon size={12} />}
              Generate
            </button>
          </form>
        )}

        {error && (
          <p role="alert" className="mx-6 mb-2 rounded-[--radius-sm] bg-danger-wash px-3 py-2 text-[12.5px] text-danger">
            {error}
          </p>
        )}

        <div className="flex items-baseline justify-between px-6 pb-2 pt-3">
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.09em] text-ink-3">{heading}</p>
          {filter.kind === 'all' && !query && <p className="text-[12px] text-ink-3">Most used first</p>}
        </div>

        <div className="oa-scroll min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          {!gallery ? (
            <div className="grid h-40 place-items-center text-ink-3">
              <Spinner />
            </div>
          ) : shown.length === 0 ? (
            <div className="grid h-48 place-items-center text-center text-[13px] text-ink-3">
              {filter.kind === 'mine' && !query ? (
                <p>
                  No templates of your own yet.
                  <br />
                  Open a doc and choose “Save as template” from its ••• menu.
                </p>
              ) : (
                <p>No templates match. Try another word, or start a blank doc.</p>
              )}
            </div>
          ) : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-x-5 gap-y-6">
              {shown.map((template) => (
                <TemplateCard
                  key={template.id}
                  template={template}
                  categoryLabel={gallery.categories.find((category) => category.key === template.category)?.label ?? ''}
                  busy={busy === template.id}
                  onChoose={onChoose}
                  onDelete={onDelete}
                />
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}

function RailButton({
  children,
  onClick,
  active = false,
  disabled = false,
  count,
  hint,
}: {
  children: React.ReactNode;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  count?: number;
  hint?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-current={active ? 'true' : undefined}
      className={[
        'flex h-8 items-center gap-2.5 rounded-[--radius-sm] px-2 text-left text-[13.5px] transition-colors disabled:opacity-60',
        active ? 'bg-accent font-medium text-white' : 'text-ink hover:bg-sidebar-hover',
      ].join(' ')}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2.5 truncate">{children}</span>
      {count !== undefined && <span className={['text-[12px] tabular-nums', active ? 'text-white/80' : 'text-ink-3'].join(' ')}>{count}</span>}
      {hint && (
        <kbd className="rounded-[4px] border border-line bg-surface px-1 text-[10.5px] font-sans text-ink-3">{hint}</kbd>
      )}
    </button>
  );
}

function TemplateCard({
  template,
  categoryLabel,
  busy,
  onChoose,
  onDelete,
}: {
  template: TemplateSummary;
  categoryLabel: string;
  busy: boolean;
  onChoose: (template: TemplateSummary, action: 'use' | 'preview') => void;
  onDelete: (template: TemplateSummary) => void;
}) {
  return (
    <li className="oa-card group">
      <div className="oa-thumb">
        <button
          type="button"
          onClick={() => onChoose(template, 'use')}
          aria-label={`Use the ${template.title} template`}
          className="absolute inset-0 z-0 cursor-pointer"
        />
        <div className="oa-thumb-page" aria-hidden="true">
          {/* Sanitized on the server: rendered by the same pipeline as published pages. */}
          <div className="oa-page-render" dangerouslySetInnerHTML={{ __html: template.preview }} />
        </div>
        <div className="oa-thumb-actions z-10">
          <button
            type="button"
            tabIndex={-1}
            onClick={() => onChoose(template, 'use')}
            className="inline-flex h-8 items-center gap-1.5 rounded-[--radius-sm] bg-accent px-3 text-[13px] font-medium text-white shadow-sm hover:bg-accent-2"
          >
            {busy && <Spinner className="text-white" />}
            Use template
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={() => onChoose(template, 'preview')}
            className="inline-flex h-8 items-center rounded-[--radius-sm] border border-line bg-surface px-3 text-[13px] font-medium text-ink shadow-sm hover:bg-sunken"
          >
            Preview
          </button>
        </div>
        {template.source === 'personal' && (
          <button
            type="button"
            onClick={() => onDelete(template)}
            aria-label={`Delete your ${template.title} template`}
            className="absolute right-2 top-2 z-10 grid size-7 place-items-center rounded-[--radius-sm] border border-line bg-surface text-ink-3 opacity-0 shadow-sm transition-opacity hover:text-danger group-hover:opacity-100 focus-visible:opacity-100"
          >
            <Glyph name="trash" size={13} />
          </button>
        )}
      </div>
      <div className="mt-2.5 flex items-baseline gap-2">
        <p className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">{template.title}</p>
        <p className="shrink-0 text-[10px] font-semibold uppercase tracking-[0.09em] text-ink-3">
          {template.source === 'personal' ? 'Yours' : (SHORT_LABEL[template.category] ?? categoryLabel)}
        </p>
      </div>
      <p className="mt-0.5 line-clamp-1 text-[12.5px] text-ink-2">{template.description}</p>
    </li>
  );
}
