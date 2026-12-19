/**
 * Filling in a template before the doc is made: fields on the left, the doc
 * on the right updating as you type, and an optional AI fill from a brief.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Spinner } from '../components/primitives.js';
import { CloseButton, SparkleIcon } from './Modal.js';
import { templateApi, messageOf, type TemplateSummary } from './api.js';
import { endpoints, type Brand } from '../api.js';
import { Letterhead, PageFooterView } from '../doc/PageDesign.js';
import '../doc/doc.css';
import '../doc/page-design.css';

/** Template fields a brand can fill, by the names templates give them. */
const BRAND_FIELDS: Record<string, (brand: Brand) => string> = {
  company: (brand) => brand.name,
  tagline: (brand) => brand.tagline,
  address: (brand) => brand.address,
  company_address: (brand) => brand.address,
  contact: (brand) => brand.contact,
  email: (brand) => /\S+@\S+/.exec(brand.contact)?.[0] ?? brand.contact,
  website: (brand) => brand.website,
};

/** A header or footer line with the fields put in, as the server will (templates/catalog.ts). */
function fillLine(text: string, values: Record<string, string>): string {
  const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const valueOf = (key: string) => (key === 'today' ? today : (values[key]?.replace(/\s+/g, ' ').trim() ?? ''));
  const field = /\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g;
  return text
    .split('\n')
    .map((line) =>
      line
        .split(' · ')
        .filter((part) => {
          const keys = [...part.matchAll(field)].map((match) => match[1]!);
          return keys.length === 0 || keys.some((key) => valueOf(key));
        })
        .map((part) => part.replace(field, (_whole, key: string) => valueOf(key)).trim())
        .filter(Boolean)
        .join(' · '),
    )
    .filter(Boolean)
    .join('\n');
}

export function FillStep({
  template,
  aiFill,
  initial,
  aiFilled,
  creating,
  error,
  onBack,
  onCreate,
  onClose,
}: {
  template: TemplateSummary;
  aiFill: boolean;
  initial: Record<string, string>;
  /** Fields the AI already filled, to mark them. */
  aiFilled: string[];
  creating: boolean;
  error: string | null;
  onBack: () => void;
  onCreate: (fields: Record<string, string>, brandId: string | null) => void;
  onClose: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [byAi, setByAi] = useState<Set<string>>(new Set(aiFilled));
  const [brief, setBrief] = useState('');
  const [filling, setFilling] = useState(false);
  const [fillError, setFillError] = useState<string | null>(null);
  const [html, setHtml] = useState<string>(template.preview);
  const first = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const letterhead = template.page?.header ?? null;
  const [brands, setBrands] = useState<Brand[]>([]);
  const [brandId, setBrandId] = useState<string | null>(null);
  const brand = brands.find((one) => one.id === brandId) ?? null;

  /** A brand's details go into the fields it knows, over whatever was there. */
  const pickBrand = (chosen: Brand | null) => {
    setBrandId(chosen?.id ?? null);
    if (!chosen) return;
    const known = Object.fromEntries(
      template.fields.filter((field) => BRAND_FIELDS[field.key]).map((field) => [field.key, BRAND_FIELDS[field.key]!(chosen)]),
    );
    setValues((current) => ({ ...current, ...known }));
  };

  // A letterhead template starts with your first brand, when you have one.
  useEffect(() => {
    if (!template.page) return;
    let live = true;
    endpoints.brands().then(
      (answer) => {
        if (!live) return;
        setBrands(answer.brands);
        if (answer.brands[0] && Object.keys(initial).length === 0) pickBrand(answer.brands[0]);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
    // Once per template: pickBrand reads the template it was made with.
  }, [template.id]);

  useEffect(() => first.current?.focus(), []);

  // The preview follows the fields, a beat after typing stops.
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      templateApi
        .render(template.id, values)
        .then((rendered) => {
          if (!cancelled) setHtml(rendered.html);
        })
        .catch(() => undefined);
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [template.id, values]);

  // Blank fields show as [Label]; mark them so it is clear what is left to fill.
  const marked = useMemo(() => {
    let out = html;
    for (const field of template.fields) {
      if (values[field.key]?.trim()) continue;
      const token = `[${escapeHtml(field.label)}]`;
      out = out.split(token).join(`<span class="oa-placeholder">${token}</span>`);
    }
    return out;
  }, [html, template.fields, values]);

  const fillWithAi = async () => {
    if (!brief.trim()) return;
    setFilling(true);
    setFillError(null);
    try {
      const { fields } = await templateApi.fill(template.id, brief.trim());
      setValues((current) => ({ ...current, ...fields }));
      setByAi((current) => new Set([...current, ...Object.keys(fields)]));
      if (Object.keys(fields).length === 0) setFillError('The brief did not say enough to fill any fields. Add a little more.');
    } catch (failure) {
      setFillError(messageOf(failure, 'AI could not fill this in. Try again, or fill it in yourself.'));
    } finally {
      setFilling(false);
    }
  };

  const filledCount = template.fields.filter((field) => values[field.key]?.trim()).length;

  return (
    <div className="flex h-full">
      <form
        className="flex w-[360px] shrink-0 flex-col border-r border-line"
        onSubmit={(event) => {
          event.preventDefault();
          onCreate(values, brandId);
        }}
      >
        <header className="flex items-start gap-2 px-5 pb-2 pt-5">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to templates"
            className="-ml-1.5 mt-0.5 grid size-7 shrink-0 place-items-center rounded-[--radius-sm] text-ink-3 hover:bg-sunken hover:text-ink"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M10 3.5 5.5 8l4.5 4.5" />
            </svg>
          </button>
          <div className="min-w-0">
            <h2 className="text-[17px] font-semibold tracking-[-0.01em]">Fill in the {template.title.toLowerCase()}</h2>
            <p className="mt-0.5 text-[12.5px] text-ink-2">The doc updates as you type. Anything left blank stays as a placeholder.</p>
          </div>
        </header>

        <div className="oa-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-2">
          {aiFill && template.fields.length > 0 && (
            <div className="mb-5 rounded-[--radius] border border-[color-mix(in_srgb,var(--color-accent)_22%,var(--color-line))] bg-accent-wash p-3">
              <p className="mb-2 flex items-center gap-1.5 text-[13px] font-medium text-ink">
                <span className="text-accent">
                  <SparkleIcon size={13} />
                </span>
                Fill with AI from a brief
              </p>
              <textarea
                value={brief}
                onChange={(event) => setBrief(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void fillWithAi();
                  }
                }}
                rows={3}
                placeholder={briefExample(template)}
                aria-label="Brief for AI"
                className="w-full resize-none rounded-[--radius-sm] border border-line bg-surface px-2.5 py-2 text-[13px] leading-[1.5] text-ink outline-none placeholder:text-ink-3 focus:border-accent"
              />
              <div className="mt-2 flex items-center justify-between gap-2">
                <p className="text-[11.5px] text-ink-2">Check what it fills before you create the doc.</p>
                <button
                  type="button"
                  onClick={() => void fillWithAi()}
                  disabled={!brief.trim() || filling}
                  className="inline-flex h-7 items-center gap-1.5 rounded-[--radius-sm] bg-accent px-2.5 text-[12.5px] font-medium text-white hover:bg-accent-2 disabled:opacity-50"
                >
                  {filling ? <Spinner className="text-white" /> : <SparkleIcon size={11} />}
                  Fill
                </button>
              </div>
              {fillError && <p className="mt-2 text-[12px] text-danger">{fillError}</p>}
            </div>
          )}

          {template.page && brands.length > 0 && (
            <div className="mb-4 flex flex-col gap-1.5">
              <label htmlFor="oa-fill-brand" className="text-[12.5px] font-medium text-ink-2">
                Brand
              </label>
              <select
                id="oa-fill-brand"
                value={brandId ?? ''}
                onChange={(event) => pickBrand(brands.find((one) => one.id === event.target.value) ?? null)}
                className="h-9 rounded-[--radius-sm] border border-line bg-surface px-2 text-[13px] text-ink outline-none focus:border-accent"
              >
                <option value="">No brand</option>
                {brands.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </select>
              <p className="text-[11.5px] text-ink-3">Fills the company details, and adds its logo, colour and font.</p>
            </div>
          )}

          {template.fields.length === 0 ? (
            <p className="text-[13px] text-ink-2">This template has nothing to fill in. Create the doc and edit it directly.</p>
          ) : (
            <div className="flex flex-col gap-3.5">
              {template.fields.map((field, index) => {
                const id = `oa-field-${field.key}`;
                const long = /address|description|brief|notes|summary|ask/i.test(field.key + field.label);
                const common = {
                  id,
                  value: values[field.key] ?? '',
                  placeholder: field.example ?? '',
                  className:
                    'w-full rounded-[--radius-sm] border border-line bg-surface px-2.5 py-2 text-[13.5px] text-ink outline-none placeholder:text-ink-3 focus:border-accent focus:shadow-[0_0_0_3px_var(--color-accent-wash)]',
                };
                return (
                  <div key={field.key}>
                    <label htmlFor={id} className="mb-1 flex items-center gap-1.5 text-[12.5px] text-ink-2">
                      {field.label}
                      {byAi.has(field.key) && (
                        <span className="inline-flex items-center gap-0.5 text-[11.5px] text-accent">
                          <SparkleIcon size={9} /> filled by AI
                        </span>
                      )}
                    </label>
                    {long ? (
                      <textarea
                        {...common}
                        ref={index === 0 ? (first as React.Ref<HTMLTextAreaElement>) : undefined}
                        rows={2}
                        onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
                      />
                    ) : (
                      <input
                        {...common}
                        ref={index === 0 ? (first as React.Ref<HTMLInputElement>) : undefined}
                        onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {error && (
          <p role="alert" className="mx-5 mb-2 rounded-[--radius-sm] bg-danger-wash px-3 py-2 text-[12.5px] text-danger">
            {error}
          </p>
        )}
        <footer className="flex items-center gap-2 border-t border-line px-5 py-3">
          <p className="flex-1 text-[12px] text-ink-3">
            {template.fields.length > 0 && `${filledCount} of ${template.fields.length} filled`}
          </p>
          {template.fields.length > 0 && (
            <button
              type="button"
              onClick={() => onCreate({}, null)}
              disabled={creating}
              className="inline-flex h-8 items-center rounded-[--radius-sm] border border-line bg-surface px-3 text-[13px] font-medium text-ink hover:bg-sunken disabled:opacity-50"
            >
              Skip
            </button>
          )}
          <button
            type="submit"
            disabled={creating}
            className="inline-flex h-8 items-center gap-1.5 rounded-[--radius-sm] bg-accent px-3.5 text-[13px] font-medium text-white hover:bg-accent-2 disabled:opacity-50"
          >
            {creating && <Spinner className="text-white" />}
            Create doc
          </button>
        </footer>
      </form>

      <section aria-label="Preview" className="relative flex min-w-0 flex-1 flex-col bg-sunken">
        <div className="absolute right-3 top-3 z-10">
          <CloseButton onClick={onClose} />
        </div>
        <div className="oa-scroll min-h-0 flex-1 overflow-y-auto px-8 py-8">
          {template.page ? (
            // Drawn as the doc will be: the sheet, its letterhead and footer.
            <div className={`oa-doc is-sheet oa-fill-sheet${brand && brand.font !== 'sans' ? ` is-font-${brand.font}` : ''}`}>
              <div className="oa-doc-page">
                {letterhead && (
                  <Letterhead
                    header={{
                      style: letterhead.style,
                      logo: null,
                      name: fillLine(letterhead.name, values),
                      tagline: fillLine(letterhead.tagline, values),
                      details: fillLine(letterhead.details, values),
                      color: brand?.color ?? '#3141F5',
                    }}
                    logoSrc={brand?.logoUrl ?? null}
                  />
                )}
                <div className="oa-page-render" dangerouslySetInnerHTML={{ __html: marked }} />
                {template.page.footer && <PageFooterView text={fillLine(template.page.footer, values)} />}
              </div>
            </div>
          ) : (
            <div className="oa-preview-page" data-layout={template.layout ?? 'doc'}>
              {/* Sanitized on the server by the same pipeline as published pages. */}
              <div className="oa-page-render" dangerouslySetInnerHTML={{ __html: marked }} />
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!);
}

function briefExample(template: TemplateSummary): string {
  const examples: Record<string, string> = {
    invoice: 'Invoice Harbour & Co. for the 8-week forecasting pilot, net 30.',
    prd: 'A PRD for letting store managers approve orders from their phone.',
    'meeting-notes': 'Notes for Monday’s product sync with Bala, Maya and Ravi.',
  };
  return examples[template.id] ?? `What is this ${template.title.toLowerCase()} for? One or two sentences.`;
}
