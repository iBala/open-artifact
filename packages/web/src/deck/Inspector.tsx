/** The panel on the right: the chosen object's settings, or the slide's and the deck's. */

import { useEffect, useState, type ReactNode } from 'react';
import {
  COLOR_TOKENS, FONTS, FONT_KEYS, LAYOUTS, LAYOUT_NAMES, PRESETS, PRESET_NAMES, SHAPES, SLIDE_H, SLIDE_W, colorOf, emptyDeck, lookOf, paletteOf, resolveTheme,
  type Deck, type DeckOp, type Element, type ElementOf, type FontKey, type Palette, type Slide, type Style,
} from '@open-artifact/deck';
import { endpoints, type Brand } from '../api';
import { SlideView } from './SlideView';
import { Icon } from './icons';
import { align, type Alignment } from './geometry';
import { newSlideOp } from './commands';
import { deckApi, problemOf } from './api';

type Apply = (ops: DeckOp[]) => boolean;

export function Inspector({ deck, slide, chosen, apply, artifactId, live, onPickImage, onPickBackground, onProblem }: {
  deck: Deck;
  slide: Slide;
  chosen: Element[];
  apply: Apply;
  artifactId: string;
  /** Changes go straight in, so what the server does (a brand) may be offered. */
  live: boolean;
  onPickImage: (id: string) => void;
  onPickBackground: () => void;
  onProblem: (problem: string) => void;
}) {
  const palette = paletteOf(deck, slide);
  return (
    <aside className="oa-deck-panel oa-scroll" aria-label="Settings">
      {chosen.length === 0 && <SlideSettings {...{ deck, slide, apply, palette, artifactId, live, onPickBackground, onProblem }} />}
      {chosen.length === 1 && <ObjectSettings key={chosen[0]!.id} {...{ deck, slide, apply, palette, onPickImage }} el={chosen[0]!} />}
      {chosen.length > 1 && (
        <Section title={`${chosen.length} objects`}>
          <AlignButtons items={chosen} apply={apply} />
        </Section>
      )}
    </aside>
  );
}

// --- small controls -----------------------------------------------------------

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="oa-deck-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="oa-deck-row">
      <span>{label}</span>
      <div>{children}</div>
    </div>
  );
}

/** A number typed and then kept, on Enter or on leaving. */
function NumberField({ label, value, onChange, min, max, step = 1 }: { label: string; value: number; onChange: (value: number) => void; min?: number; max?: number; step?: number }) {
  const shown = String(Math.round(value * 100) / 100);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const keep = () => {
    const next = Number(text);
    if (!text.trim() || !Number.isFinite(next)) return setText(shown);
    const held = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next));
    setText(String(held));
    if (String(held) !== shown) onChange(held);
  };
  return <input className="oa-deck-number" type="number" aria-label={label} title={label} value={text} min={min} max={max} step={step} onChange={(event) => setText(event.target.value)} onBlur={keep} onKeyDown={(event) => event.key === 'Enter' && keep()} />;
}
function TextField({ label, value, onChange, placeholder, area, maxLength }: { label: string; value: string; onChange: (value: string) => void; placeholder?: string; area?: boolean; maxLength?: number }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const keep = () => text !== value && onChange(text);
  const common = { 'aria-label': label, value: text, placeholder, maxLength, onBlur: keep, className: 'oa-deck-field' };
  return area ? <textarea rows={3} {...common} onChange={(event) => setText(event.target.value)} /> : <input {...common} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && keep()} />;
}
function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<readonly [T, ReactNode, string?]>; onChange: (value: T) => void }) {
  return (
    <div className="oa-deck-choice" role="radiogroup" aria-label={label}>
      {options.map(([key, shown, title]) => (
        <button key={key} type="button" role="radio" aria-checked={value === key} aria-label={title ?? (typeof shown === 'string' ? shown : key)} title={title} onClick={() => onChange(key)}>{shown}</button>
      ))}
    </div>
  );
}
function Select<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange: (value: T) => void }) {
  return (
    <select className="oa-deck-field" aria-label={label} value={value} onChange={(event) => onChange(event.target.value as T)}>
      {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
  );
}
function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="oa-deck-check">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

const TOKEN_NAMES: Record<string, string> = { background: 'Background', surface: 'Panel', text: 'Text', muted: 'Quiet text', accent: 'Accent', accent2: 'Second accent', on_accent: 'On accent', line: 'Line' };

/** The theme's colours by name, and any other colour. */
export function ColorField({ label, value, palette, onChange, none }: { label: string; value: string | undefined; palette: Palette; onChange: (color: string | null) => void; none?: string }) {
  const custom = value?.startsWith('#') ? value : null;
  return (
    <div className="oa-deck-colors" role="group" aria-label={label}>
      {none !== undefined && <button type="button" className="is-none" aria-pressed={value === undefined} title={none} aria-label={none} onMouseDown={(event) => event.preventDefault()} onClick={() => onChange(null)} />}
      {COLOR_TOKENS.filter((token) => !token.startsWith('chart')).map((token) => (
        <button key={token} type="button" aria-pressed={value === token} title={TOKEN_NAMES[token] ?? token} aria-label={TOKEN_NAMES[token] ?? token} style={{ background: palette[token] }} onMouseDown={(event) => event.preventDefault()} onClick={() => onChange(token)} />
      ))}
      <ColorPicker label={`${label}: another colour`} value={custom ?? colorOf(value, palette, palette.accent)} pressed={custom !== null} onChange={onChange} />
    </div>
  );
}
/** The browser's picker reports every shade passed over; only the last one is kept. */
function ColorPicker({ label, value, pressed, onChange }: { label: string; value: string; pressed?: boolean; onChange: (color: string) => void }) {
  const [shade, setShade] = useState(value);
  useEffect(() => setShade(value), [value]);
  useEffect(() => {
    if (shade === value) return;
    const timer = window.setTimeout(() => onChange(shade), 250);
    return () => window.clearTimeout(timer);
  }, [shade]);
  return <input type="color" className={pressed ? 'is-pressed' : ''} aria-label={label} title={label} value={shade} onChange={(event) => setShade(event.target.value)} />;
}

const ALIGNMENTS: Array<[Alignment, string, string]> = [['left', 'left', 'Align left'], ['center', 'center', 'Align centre'], ['right', 'right', 'Align right'], ['top', 'top', 'Align top'], ['middle', 'middle', 'Align middle'], ['bottom', 'bottom', 'Align bottom']];
function AlignButtons({ items, apply }: { items: Element[]; apply: Apply }) {
  const go = (how: Alignment) => {
    const moved = align(items, how);
    if (moved.length) apply([{ op: 'set_frames', items: moved }]);
  };
  return (
    <>
      <div className="oa-deck-buttons">
        {ALIGNMENTS.map(([how, icon, title]) => <button key={how} type="button" title={title} aria-label={title} onClick={() => go(how)}><Icon name={icon} /></button>)}
      </div>
      {items.length > 2 && (
        <div className="oa-deck-buttons">
          <button type="button" onClick={() => go('spread-x')}>Spread across</button>
          <button type="button" onClick={() => go('spread-y')}>Spread down</button>
        </div>
      )}
    </>
  );
}

// --- one object -----------------------------------------------------------------

function ObjectSettings({ deck, slide, el, apply, palette, onPickImage }: { deck: Deck; slide: Slide; el: Element; apply: Apply; palette: Palette; onPickImage: (id: string) => void }) {
  const look = lookOf(deck, slide, el, palette);
  const style = (patch: { [K in keyof Style]?: Style[K] | null }) => apply([{ op: 'update_element', id: el.id, style: patch }]);
  const props = (patch: Record<string, unknown>) => apply([{ op: 'update_element', id: el.id, props: patch }]);
  const frame = (patch: Partial<Element['frame']>) => apply([{ op: 'update_element', id: el.id, frame: patch }]);
  const wordy = el.type === 'text' || el.type === 'shape';
  return (
    <>
      {el.type === 'shape' && (
        <Section title="Shape">
          <Select label="Shape" value={el.props.shape} options={SHAPES.map((name) => [name, name[0]!.toUpperCase() + name.slice(1)] as const)} onChange={(shape) => props({ shape })} />
        </Section>
      )}
      {el.type === 'image' && (
        <Section title="Picture">
          <button type="button" className="oa-deck-wide" onClick={() => onPickImage(el.id)}>{el.props.src ? 'Replace' : 'Choose a picture'}</button>
          <Row label="Fit"><Choice label="Fit" value={el.props.fit} options={[['cover', 'Fill'], ['contain', 'Whole']]} onChange={(fit) => props({ fit })} /></Row>
          <TextField label="Description for people who cannot see it" placeholder="Describe the picture" value={el.props.alt} maxLength={1000} area onChange={(alt) => props({ alt })} />
        </Section>
      )}
      {el.type === 'chart' && <ChartSettings el={el} props={props} />}
      {el.type === 'table' && <TableSettings el={el} props={props} />}
      {el.type === 'stat' && (
        <Section title="Big number">
          <TextField label="Number" value={el.props.value} maxLength={60} onChange={(value) => value.trim() && props({ value })} />
          <TextField label="What it measures" placeholder="What it measures" value={el.props.label} maxLength={200} onChange={(label) => props({ label })} />
          <TextField label="Change" placeholder="Change, such as +12%" value={el.props.delta ?? ''} maxLength={60} onChange={(delta) => props({ delta: delta || null })} />
          {el.props.delta && <Row label="Change is"><Choice label="Change is" value={el.props.trend ?? 'flat'} options={[['good', 'Good'], ['bad', 'Bad'], ['flat', 'Neither']]} onChange={(trend) => props({ trend })} /></Row>}
        </Section>
      )}
      {el.type === 'line' && (
        <Section title="Line">
          <Row label="Starts with"><Select label="Starts with" value={el.props.start} options={ENDS} onChange={(start) => props({ start })} /></Row>
          <Row label="Ends with"><Select label="Ends with" value={el.props.end} options={ENDS} onChange={(end) => props({ end })} /></Row>
        </Section>
      )}
      {el.type !== 'line' && el.type !== 'image' && (
        <Section title="Text">
          <Row label="Size"><NumberField label="Text size" value={look.size} min={8} max={500} step={2} onChange={(size) => style({ size })} /></Row>
          {el.type !== 'chart' && <ColorField label="Text colour" value={el.style?.color} palette={palette} none="Automatic" onChange={(color) => style({ color })} />}
          {el.type !== 'chart' && el.type !== 'code' && (
            <Row label="Font"><Select label="Font" value={el.style?.font ?? 'auto'} options={[['auto', 'Theme'], ['heading', 'Heading'], ['body', 'Body'], ['mono', 'Mono']]} onChange={(font) => style({ font: font === 'auto' ? null : font })} /></Row>
          )}
          {(wordy || el.type === 'stat') && (
            <Row label="Align"><Choice label="Align text" value={look.align} options={[['left', <Icon key="i" name="left" />, 'Left'], ['center', <Icon key="i" name="center" />, 'Centre'], ['right', <Icon key="i" name="right" />, 'Right']]} onChange={(value) => style({ align: value })} /></Row>
          )}
          {wordy && (
            <>
              <Row label="Position"><Choice label="Position in the box" value={look.valign} options={[['top', <Icon key="i" name="top" />, 'Top'], ['middle', <Icon key="i" name="middle" />, 'Middle'], ['bottom', <Icon key="i" name="bottom" />, 'Bottom']]} onChange={(valign) => style({ valign })} /></Row>
              <Row label="Line height"><NumberField label="Line height" value={look.lineHeight} min={0.8} max={3} step={0.1} onChange={(line_height) => style({ line_height })} /></Row>
              <Check label="Shrink to fit the box" checked={look.shrink} onChange={(on) => style({ fit: on ? null : 'none' })} />
            </>
          )}
        </Section>
      )}
      {el.type !== 'image' && el.type !== 'chart' && el.type !== 'table' && el.type !== 'stat' && (
        <Section title={el.type === 'line' ? 'Colour' : 'Fill and outline'}>
          {el.type !== 'line' && <ColorField label="Fill" value={el.style?.fill} palette={palette} none={el.type === 'text' ? 'No fill' : 'Automatic'} onChange={(fill) => style({ fill })} />}
          {el.type !== 'line' && <span className="oa-deck-label">Outline</span>}
          <ColorField label={el.type === 'line' ? 'Line colour' : 'Outline'} value={el.style?.stroke} palette={palette} none={el.type === 'line' ? 'Automatic' : 'No outline'} onChange={(stroke) => style({ stroke })} />
          {(el.type === 'line' || look.stroke) && (
            <>
              <Row label="Thickness"><NumberField label="Thickness" value={look.strokeWidth} min={1} max={80} onChange={(stroke_width) => style({ stroke_width })} /></Row>
              {el.type !== 'text' && <Row label="Dashes"><Select label="Dashes" value={look.dash} options={[['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']]} onChange={(dash) => style({ dash })} /></Row>}
            </>
          )}
          {(el.type === 'text' || el.type === 'code' || (el.type === 'shape' && el.props.shape === 'rectangle')) && <Row label="Corners"><NumberField label="Corners" value={look.radius} min={0} max={960} step={4} onChange={(radius) => style({ radius })} /></Row>}
        </Section>
      )}
      {el.type === 'image' && (
        <Section title="Shape"><Row label="Corners"><NumberField label="Corners" value={look.radius} min={0} max={960} step={4} onChange={(radius) => style({ radius })} /></Row></Section>
      )}
      <Section title="Position">
        <div className="oa-deck-grid">
          <label>X<NumberField label="X" value={el.frame.x} onChange={(x) => frame({ x })} min={-SLIDE_W} max={2 * SLIDE_W} /></label>
          <label>Y<NumberField label="Y" value={el.frame.y} onChange={(y) => frame({ y })} min={-SLIDE_H} max={2 * SLIDE_H} /></label>
          <label>W<NumberField label="Width" value={el.frame.w} onChange={(w) => frame({ w })} min={0} max={2 * SLIDE_W} /></label>
          <label>H<NumberField label="Height" value={el.frame.h} onChange={(h) => frame({ h })} min={0} max={2 * SLIDE_H} /></label>
          {el.type !== 'line' && <label>Turn<NumberField label="Turn, in degrees" value={el.rotation ?? 0} onChange={(rotation) => apply([{ op: 'update_element', id: el.id, rotation }])} min={-360} max={360} /></label>}
          <label>Opacity<NumberField label="Opacity, in per cent" value={look.opacity * 100} onChange={(value) => style({ opacity: value === 100 ? null : value / 100 })} min={0} max={100} step={5} /></label>
        </div>
        <AlignButtons items={[el]} apply={apply} />
        <div className="oa-deck-buttons">
          {(['front', 'forward', 'backward', 'back'] as const).map((to) => <button key={to} type="button" onClick={() => apply([{ op: 'arrange_element', id: el.id, to }])}>{{ front: 'To front', forward: 'Forward', backward: 'Back one', back: 'To back' }[to]}</button>)}
        </div>
      </Section>
    </>
  );
}
const ENDS = [['none', 'Nothing'], ['arrow', 'Arrow'], ['dot', 'Dot']] as const;

function ChartSettings({ el, props }: { el: ElementOf<'chart'>; props: (patch: Record<string, unknown>) => boolean }) {
  const { kind, categories, series, stacked, horizontal, show_values, legend, format } = el.props;
  const put = (nextCategories: string[], nextSeries: typeof series) => props({ categories: nextCategories, series: nextSeries });
  /** A block copied from a spreadsheet: names across the top, categories down the side. */
  const paste = (text: string): boolean => {
    const rows = text.trim().split(/\r?\n/).map((line) => line.split('\t'));
    if (rows.length < 2 || rows[0]!.length < 2) return false;
    const number = (cell: string | undefined) => { const n = Number((cell ?? '').replace(/[,\s%$€£₹]/g, '')); return cell?.trim() && Number.isFinite(n) ? n : null; };
    const names = rows[0]!.slice(1, 7);
    return put(rows.slice(1, 61).map((row) => row[0]!.slice(0, 120)), names.map((name, i) => ({ name: name.slice(0, 120) || `Series ${i + 1}`, values: rows.slice(1, 61).map((row) => number(row[i + 1])) })));
  };
  return (
    <Section title="Chart">
      <Choice label="Kind of chart" value={kind} options={[['bar', 'Bar'], ['line', 'Line'], ['area', 'Area'], ['donut', 'Donut']]} onChange={(next) => props({ kind: next })} />
      <div className="oa-deck-data oa-scroll" onPaste={(event) => { if (paste(event.clipboardData.getData('text/plain'))) event.preventDefault(); }}>
        <table>
          <thead>
            <tr>
              <th aria-label="Categories" />
              {series.map((s, j) => (
                <th key={j}><TextField label={`Series ${j + 1} name`} value={s.name} onChange={(name) => put(categories, series.map((one, k) => (k === j ? { ...one, name } : one)))} /></th>
              ))}
            </tr>
          </thead>
          <tbody>
            {categories.map((category, i) => (
              <tr key={i}>
                <th><TextField label={`Category ${i + 1}`} value={category} onChange={(name) => put(categories.map((c, k) => (k === i ? name : c)), series)} /></th>
                {series.map((s, j) => (
                  <td key={j}>
                    <TextField
                      label={`${s.name}, ${category}`}
                      value={s.values[i] == null ? '' : String(s.values[i])}
                      onChange={(text) => {
                        const value = text.trim() === '' ? null : Number(text.replace(/,/g, ''));
                        if (value === null || Number.isFinite(value)) put(categories, series.map((one, k) => (k === j ? { ...one, values: categories.map((_, n) => (n === i ? value : (one.values[n] ?? null))) } : one)));
                      }}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="oa-deck-buttons">
        <button type="button" disabled={categories.length >= 60} onClick={() => put([...categories, `Item ${categories.length + 1}`], series.map((s) => ({ ...s, values: [...categories.map((_, n) => s.values[n] ?? null), null] })))}>Add row</button>
        <button type="button" disabled={categories.length < 2} onClick={() => put(categories.slice(0, -1), series.map((s) => ({ ...s, values: s.values.slice(0, categories.length - 1) })))}>Remove row</button>
        <button type="button" disabled={series.length >= 6} onClick={() => put(categories, [...series, { name: `Series ${series.length + 1}`, values: categories.map(() => null) }])}>Add series</button>
        <button type="button" disabled={series.length < 2} onClick={() => put(categories, series.slice(0, -1))}>Remove series</button>
      </div>
      <p className="oa-deck-note">Paste cells from a spreadsheet to fill it.</p>
      {kind === 'bar' && <Check label="Bars run sideways" checked={horizontal} onChange={(on) => props({ horizontal: on })} />}
      {(kind === 'bar' || kind === 'area') && series.length > 1 && <Check label="Stacked" checked={stacked} onChange={(on) => props({ stacked: on })} />}
      <Check label="Show values" checked={show_values} onChange={(on) => props({ show_values: on })} />
      <Check label="Show legend" checked={legend ?? (series.length > 1 || kind === 'donut')} onChange={(on) => props({ legend: on })} />
      <div className="oa-deck-grid">
        <label>Before<TextField label="Before each value" placeholder="$" value={format?.prefix ?? ''} maxLength={8} onChange={(prefix) => props({ format: { ...format, prefix } })} /></label>
        <label>After<TextField label="After each value" placeholder="%" value={format?.suffix ?? ''} maxLength={12} onChange={(suffix) => props({ format: { ...format, suffix } })} /></label>
      </div>
    </Section>
  );
}

function TableSettings({ el, props }: { el: ElementOf<'table'>; props: (patch: Record<string, unknown>) => boolean }) {
  const { rows, header, column_widths, align: columns } = el.props;
  const wide = Math.max(...rows.map((row) => row.length));
  return (
    <Section title="Table">
      <div className="oa-deck-buttons">
        <button type="button" disabled={rows.length >= 60} onClick={() => props({ rows: [...rows, Array<string>(wide).fill('')] })}>Add row</button>
        <button type="button" disabled={rows.length < 2} onClick={() => props({ rows: rows.slice(0, -1) })}>Remove row</button>
        <button type="button" disabled={wide >= 20} onClick={() => props({ rows: rows.map((row) => [...row, '']), column_widths: null, align: columns ? [...columns, 'left'] : null })}>Add column</button>
        <button type="button" disabled={wide < 2} onClick={() => props({ rows: rows.map((row) => row.slice(0, wide - 1)), column_widths: null, align: columns ? columns.slice(0, wide - 1) : null })}>Remove column</button>
      </div>
      <Check label="First row is a header" checked={header} onChange={(on) => props({ header: on })} />
      <span className="oa-deck-label">Columns</span>
      {Array.from({ length: wide }, (_, i) => (
        <Row key={i} label={(rows[0]?.[i] || `Column ${i + 1}`).slice(0, 18)}>
          <Choice label={`Align column ${i + 1}`} value={columns?.[i] ?? 'left'} options={[['left', <Icon key="i" name="left" />, 'Left'], ['center', <Icon key="i" name="center" />, 'Centre'], ['right', <Icon key="i" name="right" />, 'Right']]} onChange={(value) => props({ align: Array.from({ length: wide }, (_, n) => (n === i ? value : (columns?.[n] ?? 'left'))) })} />
          <NumberField label={`Width of column ${i + 1}`} value={column_widths?.[i] ?? 1} min={0.1} max={100} step={0.5} onChange={(value) => props({ column_widths: Array.from({ length: wide }, (_, n) => (n === i ? value : (column_widths?.[n] ?? 1))) })} />
        </Row>
      ))}
    </Section>
  );
}

// --- the slide and the deck -------------------------------------------------------

/** Small drawings of the layouts, in the deck's own look. */
export function LayoutGrid({ deck, current, onChoose }: { deck: Pick<Deck, 'theme' | 'settings'>; current?: string | undefined; onChoose: (layout: (typeof LAYOUT_NAMES)[number]) => void }) {
  return (
    <div className="oa-deck-layouts">
      {LAYOUT_NAMES.map((name) => (
        <button key={name} type="button" aria-label={LAYOUTS[name].label} aria-pressed={current === undefined ? undefined : current === name} onClick={() => onChoose(name)} title={LAYOUTS[name].use}>
          <SlideView deck={deck} slide={sampleOf(name)} width={100} placeholders inert />
          <span>{LAYOUTS[name].label}</span>
        </button>
      ))}
    </div>
  );
}
const samples = new Map<string, Slide>();
function sampleOf(layout: (typeof LAYOUT_NAMES)[number]): Slide {
  let slide = samples.get(layout);
  if (!slide) {
    const { op } = newSlideOp(layout, null);
    const content = (op as { content: Record<string, Element> }).content;
    slide = { id: `s:${layout}`, layout, notes: '', elements: LAYOUTS[layout].slots.map((slot) => ({ ...content[slot.role]!, role: slot.role, frame: slot.frame, props: content[slot.role]!.type === 'image' ? { src: null, alt: '', fit: 'cover' } : { text: '' } }) as Element) };
    samples.set(layout, slide);
  }
  return slide;
}

function SlideSettings({ deck, slide, apply, palette, artifactId, live, onPickBackground, onProblem }: { deck: Deck; slide: Slide; apply: Apply; palette: Palette; artifactId: string; live: boolean; onPickBackground: () => void; onProblem: (problem: string) => void }) {
  const { theme, settings } = deck;
  const resolved = resolveTheme(theme);
  const bg = slide.background;
  const background = (patch: { color?: string | null; image?: string | null; dim?: number }) => {
    const next = Object.fromEntries(Object.entries({ ...bg, ...patch }).filter(([, value]) => value !== null && value !== undefined));
    apply([{ op: 'update_slide', id: slide.id, background: Object.keys(next).length ? next : null }]);
  };
  const setTheme = (patch: Record<string, unknown>) => apply([{ op: 'set_theme', theme: patch }]);
  return (
    <>
      <Section title="Layout">
        <LayoutGrid deck={deck} current={slide.layout} onChoose={(layout) => apply([{ op: 'change_layout', id: slide.id, layout, ...(live ? { placeholders: true } : {}) }])} />
      </Section>
      <Section title="Background">
        <ColorField label="Background" value={bg?.color} palette={palette} none="The theme’s" onChange={(color) => background({ color })} />
        <div className="oa-deck-buttons">
          <button type="button" onClick={onPickBackground}>{bg?.image ? 'Replace picture' : 'Use a picture'}</button>
          {bg?.image && <button type="button" onClick={() => background({ image: null, dim: 0 })}>Remove picture</button>}
        </div>
        {bg?.image && <Row label="Darken, %"><NumberField label="Darken the picture, in per cent" value={(bg.dim ?? 0) * 100} min={0} max={100} step={10} onChange={(value) => background({ dim: value / 100 })} /></Row>}
        <Check label="Skip this slide when presenting" checked={slide.hidden === true} onChange={(hidden) => apply([{ op: 'update_slide', id: slide.id, hidden }])} />
      </Section>
      <Section title="Theme">
        <div className="oa-deck-themes">
          {PRESET_NAMES.map((preset) => (
            <button key={preset} type="button" aria-pressed={theme.preset === preset} onClick={() => setTheme({ preset })}>
              <SlideView deck={THEME_DECKS[preset]!} slide={THEME_SAMPLE} width={100} inert />
              <span>{PRESETS[preset].label}</span>
            </button>
          ))}
        </div>
        {live && <Brands artifactId={artifactId} onProblem={onProblem} />}
        <Row label="Headings"><Select label="Heading font" value={resolved.heading} options={FONT_OPTIONS} onChange={(heading_font) => setTheme({ heading_font })} /></Row>
        <Row label="Text"><Select label="Text font" value={resolved.body} options={FONT_OPTIONS} onChange={(body_font) => setTheme({ body_font })} /></Row>
        {(['background', 'text', 'accent', 'accent2', 'cover_background', 'cover_text'] as const).map((key) => (
          <Row key={key} label={{ background: 'Background', text: 'Text', accent: 'Accent', accent2: 'Second accent', cover_background: 'Cover', cover_text: 'Cover text' }[key]}>
            <ColorPicker label={`Theme colour: ${key.replace('_', ' ')}`} value={resolved.colors[key]} onChange={(color) => setTheme({ colors: { [key]: color } })} />
          </Row>
        ))}
        {(theme.colors || theme.heading_font || theme.body_font || theme.logo) && <button type="button" className="oa-deck-wide" onClick={() => apply([{ op: 'set_theme', theme: { preset: theme.preset }, replace: true }])}>Reset to {PRESETS[theme.preset].label}</button>}
      </Section>
      <Section title="Every slide">
        <TextField label="Footer" placeholder="Footer text" value={settings.footer} maxLength={200} onChange={(footer) => apply([{ op: 'set_settings', footer }])} />
        <Check label="Slide numbers" checked={settings.slide_numbers} onChange={(slide_numbers) => apply([{ op: 'set_settings', slide_numbers }])} />
        <Row label="Between slides"><Select label="Between slides" value={settings.transition} options={[['none', 'Nothing'], ['fade', 'Fade'], ['slide', 'Slide']]} onChange={(transition) => apply([{ op: 'set_settings', transition }])} /></Row>
      </Section>
    </>
  );
}
const FONT_OPTIONS = FONT_KEYS.map((key: FontKey) => [key, FONTS[key].label] as const);
const THEME_DECKS = Object.fromEntries(PRESET_NAMES.map((preset) => [preset, { ...emptyDeck('Theme'), theme: { preset } }]));
const THEME_SAMPLE: Slide = {
  id: 's:theme', layout: 'title', notes: '',
  elements: [
    { id: 'e:theme1', type: 'text', role: 'title', frame: { x: 120, y: 300, w: 1600, h: 340 }, props: { text: 'Title' }, style: { size: 260 } },
    { id: 'e:theme2', type: 'text', role: 'subtitle', frame: { x: 120, y: 720, w: 1600, h: 160 }, props: { text: 'And text' }, style: { size: 120 } },
  ],
};

function Brands({ artifactId, onProblem }: { artifactId: string; onProblem: (problem: string) => void }) {
  const [brands, setBrands] = useState<Brand[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    endpoints.brands().then((answer) => live && setBrands(answer.brands), () => undefined);
    return () => { live = false; };
  }, []);
  if (!brands.length) return null;
  return (
    <Row label="Brand">
      <select
        className="oa-deck-field"
        aria-label="Apply a brand"
        value=""
        disabled={busy}
        onChange={(event) => {
          setBusy(true);
          deckApi.brand(artifactId, event.target.value).catch((error: unknown) => onProblem(problemOf(error, 'The brand was not applied.'))).finally(() => setBusy(false));
        }}
      >
        <option value="" disabled>Apply…</option>
        {brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name}</option>)}
      </select>
    </Row>
  );
}
