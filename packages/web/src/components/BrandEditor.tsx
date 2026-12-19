/**
 * Making or changing a brand: company details, logo, colour, font, letterhead
 * style, footer and watermark, beside a live preview of the letterhead it
 * makes. Used on the Brands page and from a doc's page design panel.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { endpoints, ApiError, type Brand, type BrandInput, type HeaderStyle, type PageFont } from '../api.js';
import { Button, Dialog, ErrorNote, Field, TextInput } from './primitives.js';
import { Letterhead, PageFooterView, Watermark } from '../doc/PageDesign.js';
import { withBase } from '../base-path.js';
import '../doc/doc.css';
import '../doc/page-design.css';

/** A few colours that print well, for people who do not have a hex code to hand. */
export const BRAND_SWATCHES = ['#3141F5', '#0F766E', '#B42318', '#B54708', '#6941C6', '#1D2939', '#0369A1', '#15803D'];

export const HEADER_STYLES: { key: HeaderStyle; label: string; hint: string }[] = [
  { key: 'classic', label: 'Classic', hint: 'Centred, with a serif name' },
  { key: 'modern', label: 'Modern', hint: 'A band of colour, details at right' },
  { key: 'minimal', label: 'Minimal', hint: 'One quiet line' },
];

const EMPTY: Required<Omit<BrandInput, 'shared'>> = {
  name: '',
  tagline: '',
  address: '',
  contact: '',
  website: '',
  color: '#3141F5',
  font: 'sans',
  headerStyle: 'modern',
  footerText: '',
  watermarkText: '',
};

export function BrandEditor({
  brand,
  open,
  onClose,
  onSaved,
}: {
  /** The brand to change, or null to make a new one. */
  brand: Brand | null;
  open: boolean;
  onClose: () => void;
  onSaved: (brand: Brand) => void;
}) {
  const [draft, setDraft] = useState(EMPTY);
  const [logo, setLogo] = useState<{ file: File; url: string } | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(brand ? pick(brand) : EMPTY);
    setLogo(null);
    setRemoveLogo(false);
    setProblem(null);
  }, [open, brand]);

  // The object URL for a chosen file lives as long as the choice does.
  useEffect(() => () => (logo ? URL.revokeObjectURL(logo.url) : undefined), [logo]);

  const set = <K extends keyof typeof EMPTY>(key: K, value: (typeof EMPTY)[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const logoSrc = logo?.url ?? (removeLogo ? null : (brand?.logoUrl ?? null));

  const preview = useMemo(
    () => ({
      style: draft.headerStyle,
      logo: null,
      name: draft.name || 'Your company',
      tagline: draft.tagline,
      details: [draft.address, draft.contact, draft.website].filter(Boolean).join('\n'),
      color: draft.color,
    }),
    [draft],
  );

  const save = async () => {
    if (!draft.name.trim()) {
      setProblem('Give the brand a name: the company name as it should appear.');
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      let saved = brand ? await endpoints.updateBrand(brand.id, draft) : await endpoints.createBrand(draft);
      if (logo) saved = await endpoints.setBrandLogo(saved.id, logo.file);
      else if (removeLogo && brand?.logoUrl) saved = await endpoints.removeBrandLogo(saved.id);
      onSaved(saved);
      onClose();
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'The brand could not be saved. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={920}
      title={brand ? `Edit ${brand.name}` : 'New brand'}
      description="Your company’s letterhead, kept once and applied to any doc. Docs already made keep the look they were sent with."
      footer={
        <>
          <Button tone="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button tone="primary" busy={saving} onClick={() => void save()}>
            {brand ? 'Save brand' : 'Create brand'}
          </Button>
        </>
      }
    >
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <div className="flex flex-col gap-3.5">
          <Field label="Company name" htmlFor="brand-name">
            <TextInput id="brand-name" value={draft.name} maxLength={120} placeholder="Applied AI Studio" onChange={(e) => set('name', e.target.value)} autoFocus />
          </Field>
          <Field label="Tagline" htmlFor="brand-tagline">
            <TextInput id="brand-tagline" value={draft.tagline} maxLength={160} placeholder="Production AI for operations teams" onChange={(e) => set('tagline', e.target.value)} />
          </Field>
          <Field label="Address" htmlFor="brand-address">
            <TextInput id="brand-address" value={draft.address} maxLength={200} placeholder="12 Harbour Street, Bristol BS1 4QA" onChange={(e) => set('address', e.target.value)} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Phone and email" htmlFor="brand-contact">
              <TextInput id="brand-contact" value={draft.contact} maxLength={200} placeholder="hello@company.com" onChange={(e) => set('contact', e.target.value)} />
            </Field>
            <Field label="Website" htmlFor="brand-website">
              <TextInput id="brand-website" value={draft.website} maxLength={200} placeholder="company.com" onChange={(e) => set('website', e.target.value)} />
            </Field>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium text-ink-2">Logo</span>
            <div className="flex items-center gap-2.5">
              <div className="grid h-12 w-24 shrink-0 place-items-center overflow-hidden rounded-[--radius] border border-line bg-sunken">
                {logoSrc ? <img src={withBase(logoSrc)} alt="" className="max-h-10 max-w-[88px] object-contain" /> : <span className="text-[11px] text-ink-3">None</span>}
              </div>
              <Button size="sm" onClick={() => fileInput.current?.click()}>
                {logoSrc ? 'Replace' : 'Upload'}
              </Button>
              {logoSrc && (
                <Button
                  size="sm"
                  tone="ghost"
                  onClick={() => {
                    setLogo(null);
                    setRemoveLogo(true);
                  }}
                >
                  Remove
                </Button>
              )}
              <input
                ref={fileInput}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (!file) return;
                  if (file.size > 1024 * 1024) {
                    setProblem('A logo can be up to 1 MB. Export a smaller PNG.');
                    return;
                  }
                  setRemoveLogo(false);
                  setLogo({ file, url: URL.createObjectURL(file) });
                }}
              />
            </div>
            <span className="text-[11.5px] text-ink-3">PNG with a transparent background looks best. SVG: export it as PNG.</span>
          </div>

          <ColourPicker value={draft.color} onChange={(color) => set('color', color)} />

          <div className="grid grid-cols-2 gap-3">
            <Field label="Font" htmlFor="brand-font">
              <select
                id="brand-font"
                className="h-9 rounded-[--radius] border border-line bg-surface px-2 text-[13px] text-ink"
                value={draft.font}
                onChange={(e) => set('font', e.target.value as PageFont)}
              >
                <option value="sans">Sans (default)</option>
                <option value="serif">Serif</option>
                <option value="mono">Mono</option>
              </select>
            </Field>
            <Field label="Watermark" htmlFor="brand-watermark">
              <TextInput id="brand-watermark" value={draft.watermarkText} maxLength={40} placeholder="None, or Confidential" onChange={(e) => set('watermarkText', e.target.value)} />
            </Field>
          </div>
          <Field label="Footer" htmlFor="brand-footer">
            <TextInput
              id="brand-footer"
              value={draft.footerText}
              maxLength={200}
              placeholder={[draft.name || 'Company', draft.address].filter(Boolean).join(' · ')}
              onChange={(e) => set('footerText', e.target.value)}
            />
          </Field>
          {problem && <ErrorNote>{problem}</ErrorNote>}
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          <StylePicker value={draft.headerStyle} color={draft.color} onChange={(style) => set('headerStyle', style)} />
          <BrandPreview
            header={{ ...preview, logo: null }}
            logoSrc={logoSrc}
            font={draft.font}
            footer={draft.footerText || [draft.name, draft.address].filter(Boolean).join(' · ')}
            watermark={draft.watermarkText}
          />
        </div>
      </div>
    </Dialog>
  );
}

function pick(brand: Brand): typeof EMPTY {
  return {
    name: brand.name,
    tagline: brand.tagline,
    address: brand.address,
    contact: brand.contact,
    website: brand.website,
    color: brand.color,
    font: brand.font,
    headerStyle: brand.headerStyle,
    footerText: brand.footerText,
    watermarkText: brand.watermarkText,
  };
}

export function ColourPicker({ value, onChange, label = 'Colour' }: { value: string; onChange: (color: string) => void; label?: string }) {
  const [typed, setTyped] = useState(value);
  useEffect(() => setTyped(value), [value]);
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12px] font-medium text-ink-2">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={label}>
        {BRAND_SWATCHES.map((swatch) => (
          <button
            key={swatch}
            type="button"
            role="radio"
            aria-checked={value.toUpperCase() === swatch}
            aria-label={swatch}
            onClick={() => onChange(swatch)}
            className="size-6 rounded-full border border-black/10 outline-offset-2 aria-checked:outline aria-checked:outline-2 aria-checked:outline-ink"
            style={{ background: swatch }}
          />
        ))}
        <label className="relative ml-1 flex h-7 items-center gap-1.5 rounded-[--radius-sm] border border-line bg-surface pl-1 pr-2 text-[12px] text-ink-2">
          <input
            type="color"
            aria-label="Choose any colour"
            value={value}
            onChange={(event) => onChange(event.target.value.toUpperCase())}
            className="size-5 cursor-pointer rounded border-0 bg-transparent p-0"
          />
          <input
            aria-label="Colour as hex"
            value={typed}
            maxLength={7}
            onChange={(event) => {
              setTyped(event.target.value);
              if (/^#[0-9a-f]{6}$/i.test(event.target.value)) onChange(event.target.value.toUpperCase());
            }}
            className="w-[62px] bg-transparent font-mono text-[11.5px] uppercase text-ink outline-none"
          />
        </label>
      </div>
    </div>
  );
}

/** Three small drawings of the header styles, to choose by looking. */
export function StylePicker({ value, color, onChange }: { value: HeaderStyle; color: string; onChange: (style: HeaderStyle) => void }) {
  return (
    <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Letterhead style">
      {HEADER_STYLES.map((style) => (
        <button
          key={style.key}
          type="button"
          role="radio"
          aria-checked={value === style.key}
          title={style.hint}
          onClick={() => onChange(style.key)}
          className="oa-style-card"
          style={{ ['--lh-color' as string]: color }}
        >
          <span className={`oa-style-thumb oa-style-${style.key}`} aria-hidden="true">
            <i />
            <b />
            <s />
          </span>
          <span className="text-[12px] font-medium">{style.label}</span>
        </button>
      ))}
    </div>
  );
}

/** The top of a page as the brand would make it. */
export function BrandPreview({
  header,
  logoSrc,
  font,
  footer,
  watermark,
}: {
  header: Parameters<typeof Letterhead>[0]['header'];
  logoSrc: string | null;
  font: PageFont;
  footer: string;
  watermark: string;
}) {
  return (
    <div className={`oa-doc is-sheet oa-brand-preview${font !== 'sans' ? ` is-font-${font}` : ''}`}>
      <div className="oa-doc-page">
        {watermark && <Watermark text={watermark} />}
        <Letterhead header={header} logoSrc={logoSrc} />
        <div className="oa-doc-prose oa-brand-sample">
          <p>19 December 2026</p>
          <p>Dear Sam,</p>
          <p>Thank you for meeting us last week. This letter confirms the scope of the pilot we discussed, and what happens next.</p>
          <p className="oa-brand-lines" aria-hidden="true">
            <span />
            <span />
            <span />
          </p>
        </div>
        <PageFooterView text={footer} />
      </div>
    </div>
  );
}
