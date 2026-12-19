/**
 * Designing a doc's page: apply a brand, or set the layout, letterhead,
 * footer and watermark by hand. Opened from the page's ⋯ menu, or by clicking
 * the letterhead or footer. Every change shows on the page behind it at once.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  endpoints,
  ApiError,
  type Brand,
  type PageHeader,
  type PageInfo,
  type PageSettingsChange,
} from '../api';
import { useRouter } from '../router';
import { withBase } from '../base-path';
import { BrandEditor, ColourPicker, StylePicker } from '../components/BrandEditor';

export type DesignSection = 'brand' | 'header' | 'footer' | 'watermark';

const WATERMARKS = ['Confidential', 'Draft', 'Internal', 'Sample'];

const BLANK_HEADER: PageHeader = { style: 'modern', logo: null, name: '', tagline: '', details: '', color: '#3141F5' };

export function PageDesignPanel({
  artifactId,
  page,
  focus,
  onChange,
  onApplied,
  onClose,
}: {
  artifactId: string;
  page: PageInfo;
  /** The part to bring into view on opening: the letterhead when it was clicked. */
  focus: DesignSection | null;
  onChange: (settings: PageSettingsChange) => void;
  /** A brand was applied on the server: the page it answered with. */
  onApplied: (page: PageInfo) => void;
  onClose: () => void;
}) {
  const { navigate } = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const [brands, setBrands] = useState<Brand[] | null>(null);
  const [applying, setApplying] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const logoInput = useRef<HTMLInputElement>(null);
  const { settings } = page;
  const header = settings.header;

  useEffect(() => {
    endpoints.brands().then(
      (answer) => setBrands(answer.brands),
      () => setBrands([]),
    );
  }, []);

  useEffect(() => {
    if (!focus) return;
    root.current?.querySelector(`[data-section="${focus}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [focus]);

  // Escape closes; so does a press outside, unless it was on the page's own
  // letterhead or footer, which open this panel.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && !making && onClose();
    const onDown = (event: MouseEvent) => {
      const target = event.target as Element;
      if (making || root.current?.contains(target) || target.closest?.('.oa-lh, .oa-page-footer, .oa-page-settings, dialog')) return;
      onClose();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [onClose, making]);

  const apply = async (brand: Brand) => {
    setApplying(brand.id);
    setProblem(null);
    try {
      onApplied(await endpoints.applyBrand(artifactId, brand.id));
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'The brand could not be applied.');
    } finally {
      setApplying(null);
    }
  };

  const uploadLogo = async (file: File) => {
    setUploading(true);
    setProblem(null);
    try {
      const asset = await endpoints.uploadAsset(artifactId, file, file.name);
      if (!asset.contentType.startsWith('image/')) throw new Error('not an image');
      onChange({ header: { logo: asset.url } });
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'Use a PNG, JPEG, WebP or GIF image for the logo.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div ref={root} className="oa-design-panel" role="dialog" aria-label="Page design">
      <div className="oa-design-head">
        <p>Page design</p>
        <button type="button" className="oa-design-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>

      <div className="oa-design-body">
        <Section id="brand" title="Brand">
          {brands === null ? (
            <p className="oa-design-hint">Loading your brands…</p>
          ) : brands.length === 0 ? (
            <p className="oa-design-hint">Save your company’s logo, colour and details once, then put them on any doc in one click.</p>
          ) : (
            <ul className="oa-brand-list">
              {brands.map((brand) => (
                <li key={brand.id}>
                  <span className="oa-brand-mark" style={{ background: brand.logoUrl ? undefined : brand.color }}>
                    {brand.logoUrl ? <img src={withBase(brand.logoUrl)} alt="" /> : brand.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="oa-brand-name">{brand.name}</span>
                  <button type="button" className="oa-design-button" disabled={applying !== null} onClick={() => void apply(brand)}>
                    {applying === brand.id ? 'Applying…' : 'Apply'}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="oa-design-row">
            <button type="button" className="oa-design-link" onClick={() => setMaking(true)}>
              + New brand
            </button>
            {brands && brands.length > 0 && (
              <button type="button" className="oa-design-link is-quiet" onClick={() => navigate('/settings/brands')}>
                Manage brands
              </button>
            )}
          </div>
        </Section>

        <Section id="layout" title="Layout">
          <div className="oa-segmented" role="radiogroup" aria-label="Layout">
            {(
              [
                ['doc', 'Document', 'Flows like a web page'],
                ['page', 'Printed page', 'A sheet of A4, like a letter'],
              ] as const
            ).map(([key, label, hint]) => (
              <button key={key} type="button" role="radio" aria-checked={settings.layout === key} title={hint} onClick={() => onChange({ layout: key })}>
                {label}
              </button>
            ))}
          </div>
        </Section>

        <Section
          id="header"
          title="Letterhead"
          on={header !== null}
          onToggle={(on) => onChange({ header: on ? { ...BLANK_HEADER } : null })}
        >
          {header && (
            <div className="oa-design-fields">
              <StylePicker value={header.style} color={header.color} onChange={(style) => onChange({ header: { style } })} />
              <div className="oa-logo-row">
                <span className="oa-logo-box">{header.logo ? <img src={withBase(header.logo)} alt="" /> : <span>No logo</span>}</span>
                <button type="button" className="oa-design-button" disabled={uploading} onClick={() => logoInput.current?.click()}>
                  {uploading ? 'Uploading…' : header.logo ? 'Replace logo' : 'Upload logo'}
                </button>
                {header.logo && (
                  <button type="button" className="oa-design-link is-quiet" onClick={() => onChange({ header: { logo: null } })}>
                    Remove
                  </button>
                )}
                <input
                  ref={logoInput}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) void uploadLogo(file);
                  }}
                />
              </div>
              <Text label="Company name" value={header.name} max={120} onCommit={(name) => onChange({ header: { name } })} />
              <Text label="Tagline" value={header.tagline} max={160} onCommit={(tagline) => onChange({ header: { tagline } })} />
              <Text
                label="Details"
                hint="Address, phone, email, website: one per line"
                value={header.details}
                max={400}
                lines={3}
                onCommit={(details) => onChange({ header: { details } })}
              />
              <ColourPicker value={header.color} onChange={(color) => onChange({ header: { color } })} />
            </div>
          )}
        </Section>

        <Section
          id="footer"
          title="Footer"
          on={settings.footer !== null}
          onToggle={(on) =>
            onChange({ footer: on ? { text: header?.name ? [header.name, header.details.split('\n')[0]].filter(Boolean).join(' · ') : '', pageNumbers: true } : null })
          }
        >
          {settings.footer && (
            <div className="oa-design-fields">
              <Text label="Footer text" value={settings.footer.text} max={200} onCommit={(text) => onChange({ footer: { text } })} />
              <label className="oa-check">
                <input type="checkbox" checked={settings.footer.pageNumbers} onChange={(event) => onChange({ footer: { pageNumbers: event.target.checked } })} />
                Number the pages when printed or exported
              </label>
            </div>
          )}
        </Section>

        <Section
          id="watermark"
          title="Watermark"
          on={settings.watermark !== null}
          onToggle={(on) => onChange({ watermark: on ? { text: 'Confidential' } : null })}
        >
          {settings.watermark && (
            <div className="oa-design-fields">
              <div className="oa-chips">
                {WATERMARKS.map((words) => (
                  <button
                    key={words}
                    type="button"
                    aria-pressed={settings.watermark?.text.toLowerCase() === words.toLowerCase()}
                    onClick={() => onChange({ watermark: { text: words } })}
                  >
                    {words}
                  </button>
                ))}
              </div>
              <Text label="Words" value={settings.watermark.text} max={40} onCommit={(text) => text.trim() && onChange({ watermark: { text } })} />
            </div>
          )}
        </Section>

        {problem && <p className="oa-design-problem">{problem}</p>}
      </div>

      {making && (
      <BrandEditor
        open
        brand={null}
        onClose={() => setMaking(false)}
        onSaved={(brand) => {
          setBrands((current) => [...(current ?? []), brand]);
          // Made from a doc: put it on the doc it was made for.
          void apply(brand);
        }}
      />
      )}
    </div>
  );
}

function Section({
  id,
  title,
  on,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  /** For a part that can be switched off: whether it is on. */
  on?: boolean;
  onToggle?: (on: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <section className="oa-design-section" data-section={id}>
      <div className="oa-design-section-head">
        <p className="oa-menu-label">{title}</p>
        {onToggle && (
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={`${title}: ${on ? 'on' : 'off'}`}
            className={`oa-switch${on ? ' is-on' : ''}`}
            onClick={() => onToggle(!on)}
          />
        )}
      </div>
      {children}
    </section>
  );
}

/**
 * A text field that saves when typing pauses or it loses focus, not on every
 * key: each save is a round trip, and the page behind already shows the words.
 */
function Text({
  label,
  hint,
  value,
  max,
  lines,
  onCommit,
}: {
  label: string;
  hint?: string;
  value: string;
  max: number;
  lines?: number;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(onCommit);
  latest.current = onCommit;
  const focused = useRef(false);

  // Someone else's change arrives: take it, unless this field is being typed in.
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const commit = (next: string) => {
    window.clearTimeout(timer.current);
    if (next !== value) latest.current(next);
  };
  const change = (next: string) => {
    setDraft(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => commit(next), 600);
  };
  const common = {
    value: draft,
    maxLength: max,
    'aria-label': label,
    onFocus: () => (focused.current = true),
    onBlur: () => {
      focused.current = false;
      commit(draft);
    },
  };

  return (
    <label className="oa-design-text">
      <span>{label}</span>
      {lines ? (
        <textarea rows={lines} {...common} onChange={(event) => change(event.target.value)} />
      ) : (
        <input {...common} onChange={(event) => change(event.target.value)} />
      )}
      {hint && <small>{hint}</small>}
    </label>
  );
}
