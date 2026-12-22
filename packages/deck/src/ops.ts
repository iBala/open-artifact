/**
 * Everything that can change a deck, as operations. People's editors and
 * agents send the same ones. A batch lands whole or not at all.
 */

import type * as Y from 'yjs';
import { z } from 'zod';
import { didYouMean, zodMessages } from './hints.js';
import { newId } from './ids.js';
import { DEFAULT_SIZE, LAYOUTS, fitsSlot, slotOf, type Slot } from './layouts.js';
import {
  Background,
  ELEMENT_TYPES,
  ElementId,
  Frame,
  LAYOUT_NAMES,
  LIMITS,
  Meta,
  PROPS,
  ROLES,
  SLIDE_H,
  SLIDE_W,
  Settings,
  SlideId,
  Style,
  Theme,
  safeParseDeck,
  slideTitle,
  TEXT_PROP,
  type Deck,
  type Element,
  type ElementType,
  type OpAuthor,
  type Role,
  type Slide,
  type Suggestion,
} from './schema.js';
import { ID_PATTERNS } from './ids.js';
import { checkDeck, type Problem } from './check.js';
import { elementIsEmpty } from './render.js';
import { deckRevision, writeDeck, yDocToDeck } from './ydoc.js';

export const MAX_OPS_PER_BATCH = 300;

/** Every field optional, and null to clear it. */
function patchOf(shape: Record<string, z.ZodType>) {
  return z.strictObject(Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, v.nullable().optional()])));
}
const StylePatch = patchOf(Style.shape).describe('Merged into the style; null clears a field.') as unknown as z.ZodType<Record<string, unknown>>;
const FramePatch = Frame.partial();
const After = SlideId.nullable().optional().describe('The slide it goes after; null for the start. Left out: the end.');
const Rotation = z.number().min(-360).max(360);

/** A new element, as an author writes it. Left loose here so that problems are explained one by one. */
const NewElement = z.record(z.string(), z.unknown());

export const OPS = {
  rename: z.strictObject({ op: z.literal('rename'), title: z.string().trim().min(1).max(300) }),
  set_meta: z.strictObject({ op: z.literal('set_meta'), description: Meta.shape.description.unwrap().optional(), tags: Meta.shape.tags.unwrap().optional() }),
  set_theme: z.strictObject({
    op: z.literal('set_theme'),
    theme: patchOf(Theme.shape).describe('Merged into the theme; null clears a field.'),
    replace: z.boolean().optional().describe('Start from the preset, dropping earlier colours, fonts and logo.'),
  }),
  set_settings: z.strictObject({
    op: z.literal('set_settings'),
    slide_numbers: z.boolean().optional(),
    footer: z.string().max(200).optional(),
    transition: z.enum(['none', 'fade', 'slide']).optional(),
  }),
  add_slide: z.strictObject({
    op: z.literal('add_slide'),
    id: SlideId.optional(),
    after: After,
    layout: z.enum(LAYOUT_NAMES),
    content: z.record(z.string(), z.unknown()).optional().describe('What fills each slot of the layout: text, or an element such as a chart.'),
    elements: z.array(NewElement).max(LIMITS.elements).optional().describe('Anything beyond the slots.'),
    notes: z.string().max(LIMITS.notes).optional(),
    background: Background.optional(),
    hidden: z.boolean().optional(),
    placeholders: z.boolean().optional().describe('Leave prompts in slots not filled, for a person to fill in.'),
  }),
  update_slide: z.strictObject({
    op: z.literal('update_slide'),
    id: SlideId,
    background: Background.nullable().optional().describe('null goes back to the theme’s.'),
    hidden: z.boolean().optional().describe('Skipped when presenting, and not shown to people who can only view.'),
    notes: z.string().max(LIMITS.notes).optional(),
  }),
  change_layout: z.strictObject({ op: z.literal('change_layout'), id: SlideId, layout: z.enum(LAYOUT_NAMES), placeholders: z.boolean().optional() }),
  move_slide: z.strictObject({ op: z.literal('move_slide'), id: SlideId, after: SlideId.nullable() }),
  duplicate_slide: z.strictObject({ op: z.literal('duplicate_slide'), id: SlideId, new_id: SlideId.optional(), element_ids: z.record(z.string(), ElementId).optional() }),
  delete_slide: z.strictObject({ op: z.literal('delete_slide'), id: SlideId }),
  add_element: z.strictObject({ op: z.literal('add_element'), slide: SlideId, element: NewElement, behind: z.boolean().optional().describe('Put it at the back.') }),
  update_element: z.strictObject({
    op: z.literal('update_element'),
    id: ElementId,
    props: z.record(z.string(), z.unknown()).optional().describe('Merged into the props; null clears an optional one.'),
    style: StylePatch.optional(),
    frame: FramePatch.optional(),
    rotation: Rotation.optional(),
    role: z.enum(ROLES).nullable().optional(),
  }),
  set_frames: z.strictObject({
    op: z.literal('set_frames'),
    items: z.array(z.strictObject({ id: ElementId, x: z.number().optional(), y: z.number().optional(), w: z.number().optional(), h: z.number().optional(), rotation: Rotation.optional() })).min(1).max(LIMITS.elements),
  }),
  arrange_element: z.strictObject({ op: z.literal('arrange_element'), id: ElementId, to: z.enum(['front', 'back', 'forward', 'backward']) }),
  duplicate_element: z.strictObject({ op: z.literal('duplicate_element'), id: ElementId, new_id: ElementId.optional(), slide: SlideId.optional().describe('Another slide to put the copy on.') }),
  delete_element: z.strictObject({ op: z.literal('delete_element'), id: ElementId }),
  set_text: z.strictObject({
    op: z.literal('set_text'),
    id: ElementId,
    text: z.string().max(LIMITS.text),
    cell: z.tuple([z.number().int().min(0), z.number().int().min(0)]).optional().describe('For a table: [row, column], from 0.'),
  }),
  replace_text: z.strictObject({
    op: z.literal('replace_text'),
    find: z.string().min(1).max(1000),
    replace: z.string().max(5000),
    slide: SlideId.optional().describe('Only on this slide.'),
    include_notes: z.boolean().optional(),
  }),
  set_notes: z.strictObject({ op: z.literal('set_notes'), slide: SlideId, notes: z.string().max(LIMITS.notes) }),
  accept_suggestion: z.strictObject({ op: z.literal('accept_suggestion'), id: z.string().regex(ID_PATTERNS.sg) }),
  reject_suggestion: z.strictObject({ op: z.literal('reject_suggestion'), id: z.string().regex(ID_PATTERNS.sg) }),
} as const;

export type OpName = keyof typeof OPS;
export const OP_NAMES = Object.keys(OPS) as OpName[];
export const DeckOp = z.discriminatedUnion('op', Object.values(OPS) as never) as unknown as z.ZodType<DeckOp>;
export type DeckOp = { [K in OpName]: z.input<(typeof OPS)[K]> }[OpName];
type AnyOp = { [K in OpName]: z.output<(typeof OPS)[K]> }[OpName];

// --- what authors are shown -------------------------------------------------

/** A new element with every type's props spelled out, for tool schemas and the API reference. */
export const ELEMENT_INPUT = z.discriminatedUnion(
  'type',
  ELEMENT_TYPES.map((type) =>
    z.strictObject({
      type: z.literal(type),
      props: PROPS[type],
      id: ElementId.optional(),
      role: z.enum(ROLES).optional(),
      frame: FramePatch.optional().describe('Slide units: 1920 × 1080. Left out: its slot, or the middle.'),
      rotation: Rotation.optional(),
      style: Style.optional(),
    }),
  ) as never,
) as unknown as z.ZodType;

const SlotContent = z.union([z.string(), ELEMENT_INPUT]);
const CONTENT_INPUT = z.partialRecord(z.enum(ROLES), SlotContent).describe('Slot → slide Markdown, or an element. Each layout’s slots are in the guide.');
/** One slide as create_deck takes it. */
export const SLIDE_INPUT = OPS.add_slide.omit({ op: true, after: true, placeholders: true }).extend({ content: CONTENT_INPUT.optional(), elements: z.array(ELEMENT_INPUT).optional() });
export const OPS_DOCUMENTED = z.discriminatedUnion('op', [
  ...Object.entries(OPS)
    .filter(([name]) => name !== 'add_slide' && name !== 'add_element')
    .map(([, schema]) => schema),
  OPS.add_slide.extend({ content: CONTENT_INPUT.optional(), elements: z.array(ELEMENT_INPUT).optional() }),
  OPS.add_element.extend({ element: ELEMENT_INPUT }),
] as never) as unknown as z.ZodType<DeckOp>;

// --- running a batch ----------------------------------------------------------

export interface OpError {
  /** Position in the batch; -1 for the batch as a whole. */
  index: number;
  op?: string;
  rule: string;
  message: string;
  id?: string;
}

export interface ApplyOptions {
  mode: 'direct' | 'suggest';
  author: OpAuthor;
  thread_id?: string;
  base_revision?: string;
  dry_run?: boolean;
  now?: Date;
}

export interface ApplyResult {
  ok: boolean;
  applied: number;
  errors: OpError[];
  revision: string;
  created: string[];
  /** What each op did, in words. */
  summary: string[];
  suggestion_id?: string;
  /** Layout problems on the slides this batch touched. */
  warnings: Problem[];
  /** Slides this batch touched. */
  slides: string[];
  deck: Deck;
}

class OpFailure extends Error {
  constructor(
    readonly rule: string,
    message: string,
    readonly id?: string,
  ) {
    super(message);
  }
}

export function parseOps(input: unknown): { ops: AnyOp[]; errors: OpError[] } {
  const errors: OpError[] = [];
  const ops: AnyOp[] = [];
  if (!Array.isArray(input)) return { ops, errors: [{ index: -1, rule: 'not_a_list', message: 'ops must be a list of operations.' }] };
  input.forEach((raw: unknown, index) => {
    const name = (raw as { op?: unknown } | null)?.op;
    if (typeof name !== 'string' || !(name in OPS)) {
      const hint = typeof name === 'string' ? didYouMean(name, OP_NAMES, 0) : '';
      errors.push({ index, rule: 'unknown_op', message: `ops[${index}]: ${typeof name === 'string' ? `"${name}" is not an operation${hint}` : 'every operation needs an "op"'}. Operations: ${OP_NAMES.join(', ')}.` });
      return;
    }
    const schema = OPS[name as OpName];
    const parsed = schema.safeParse(raw);
    if (parsed.success) ops.push(parsed.data as AnyOp);
    else {
      const keys = Object.keys(schema.shape);
      for (const message of zodMessages(parsed.error, `ops[${index}] (${name}): `, (path) => (path.length ? undefined : keys))) errors.push({ index, op: name, rule: 'invalid_op', message });
    }
  });
  return { ops, errors };
}

/** Works a batch out on a copy. Nothing is changed; the result carries the deck as it would be. */
export function planOps(current: Deck, rawOps: unknown, options: ApplyOptions): ApplyResult {
  const revision = deckRevision(current);
  const base = { applied: 0, revision, created: [], summary: [], warnings: [], slides: [], deck: current };
  const fail = (errors: OpError[]): ApplyResult => ({ ...base, ok: false, errors });
  if (options.base_revision !== undefined && options.base_revision !== revision) {
    return fail([{ index: -1, rule: 'stale_revision', message: `The deck changed since revision ${options.base_revision}; it is now at ${revision}. Read it again and resend the batch.` }]);
  }
  if (!Array.isArray(rawOps) || rawOps.length === 0) return fail([{ index: -1, rule: 'empty_batch', message: 'Send at least one operation.' }]);
  if (rawOps.length > MAX_OPS_PER_BATCH) return fail([{ index: -1, rule: 'batch_too_large', message: `A batch holds at most ${MAX_OPS_PER_BATCH} operations; this one has ${rawOps.length}. Split it.` }]);
  const { ops, errors } = parseOps(rawOps);
  if (errors.length) return fail(errors);
  if (options.mode === 'suggest') {
    const deciding = ops.findIndex((op) => op.op === 'accept_suggestion' || op.op === 'reject_suggestion');
    if (deciding >= 0) return fail([{ index: deciding, op: ops[deciding]!.op, rule: 'cannot_suggest', message: `ops[${deciding}] (${ops[deciding]!.op}): deciding a suggestion is itself a change to the deck; send it in direct mode.` }]);
  }
  const run = new Run(clone(current));
  for (const [index, op] of ops.entries()) {
    try {
      run.apply(op);
    } catch (error) {
      const failure = error instanceof OpFailure ? error : null;
      return fail([{ index, op: op.op, rule: failure?.rule ?? 'invalid_op', message: `ops[${index}] (${op.op}): ${error instanceof Error ? error.message : String(error)}`, ...(failure?.id ? { id: failure.id } : {}) }]);
    }
  }
  const parsed = safeParseDeck(run.deck);
  if (!parsed.success) return fail(zodMessages(parsed.error, 'The batch would leave the deck invalid: ').map((message) => ({ index: -1, rule: 'invalid_result', message })));
  const next = parsed.data as Deck;
  const slides = [...run.touched].filter((id) => next.slides.some((s) => s.id === id));
  const warnings = checkDeck(next, new Set(slides)).slice(0, 40);
  const done = { ok: true, errors: [], applied: ops.length, created: run.created, warnings, slides };
  if (options.mode === 'suggest') {
    const suggestion: Suggestion = {
      id: newId('sg'),
      author: options.author,
      created_at: (options.now ?? new Date()).toISOString(),
      ...(options.thread_id ? { thread_id: options.thread_id } : {}),
      ops: run.fixed,
      summary: run.summary,
      slides: [...run.touched],
    };
    if (current.suggestions.length >= LIMITS.suggestions) return fail([{ index: -1, rule: 'too_many_suggestions', message: `The deck already has ${LIMITS.suggestions} suggestions waiting. Somebody needs to decide some first.` }]);
    const held = { ...clone(current), suggestions: [...current.suggestions, suggestion] };
    return { ...done, created: [], summary: run.summary, suggestion_id: suggestion.id, deck: held, revision: options.dry_run ? revision : deckRevision(held) };
  }
  return { ...done, summary: run.summary, deck: next, revision: options.dry_run ? revision : deckRevision(next) };
}

/** Applies a batch to a live Y.Doc in one transaction. Never throws for a bad op. */
export function applyOps(ydoc: Y.Doc, ops: unknown, options: ApplyOptions, origin: unknown = { source: 'deck-ops', author: options.author }): ApplyResult {
  const result = planOps(yDocToDeck(ydoc), ops, options);
  if (result.ok && !options.dry_run) writeDeck(ydoc, result.deck, origin);
  return result;
}

/** The deck as it would be with one suggestion accepted, or null when it no longer applies. */
export function previewSuggestion(deck: Deck, id: string): Deck | null {
  const result = planOps(deck, [{ op: 'accept_suggestion', id }], { mode: 'direct', author: { id: 'preview', kind: 'user', name: '' } });
  return result.ok ? result.deck : null;
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const TITLE_LIKE: ReadonlySet<Role> = new Set(['title', 'quote']);

class Run {
  readonly created: string[] = [];
  readonly summary: string[] = [];
  readonly touched = new Set<string>();
  /** The ops with every created id filled in, so a suggestion makes exactly what was previewed. */
  readonly fixed: unknown[] = [];

  constructor(readonly deck: Deck) {}

  apply(op: AnyOp): void {
    let fixed: Record<string, unknown> = { ...op };
    switch (op.op) {
      case 'rename':
        this.deck.title = op.title;
        this.say(`Renamed the deck to "${op.title}"`);
        break;
      case 'set_meta': {
        if (op.description === undefined && op.tags === undefined) throw new OpFailure('empty_op', 'give description, tags, or both');
        this.deck.meta = { description: op.description ?? this.deck.meta.description, tags: op.tags ?? this.deck.meta.tags };
        this.say('Changed the deck’s description');
        break;
      }
      case 'set_theme': {
        const patch = op.theme as Record<string, unknown>;
        // A different preset brings its own colours and fonts; a logo stays.
        const fresh = op.replace || (patch.preset !== undefined && patch.preset !== this.deck.theme.preset);
        const start: Record<string, unknown> = fresh ? { preset: this.deck.theme.preset, ...(this.deck.theme.logo && !op.replace ? { logo: this.deck.theme.logo } : {}) } : { ...this.deck.theme };
        const colors = patch.colors && start.colors ? { ...(start.colors as object), ...(patch.colors as object) } : patch.colors;
        const next = merge(start, { ...patch, ...(patch.colors ? { colors } : {}) });
        if (next.preset === undefined) next.preset = 'studio';
        this.deck.theme = next as unknown as Theme;
        for (const s of this.deck.slides) this.touched.add(s.id);
        this.say(`Changed the theme (${Object.keys(patch).join(', ') || 'reset'})`);
        break;
      }
      case 'set_settings': {
        const patch: Record<string, unknown> = { ...op };
        delete patch.op;
        if (!Object.keys(patch).length) throw new OpFailure('empty_op', 'give at least one of slide_numbers, footer, transition');
        this.deck.settings = Settings.parse({ ...this.deck.settings, ...patch });
        this.say(`Set ${Object.keys(patch).join(', ').replace(/_/g, ' ')}`);
        break;
      }
      case 'add_slide':
        fixed = this.addSlide(op);
        break;
      case 'update_slide': {
        const slide = this.slide(op.id);
        if (op.background === undefined && op.hidden === undefined && op.notes === undefined) throw new OpFailure('empty_op', 'give at least one of background, hidden, notes');
        if (op.background === null) delete slide.background;
        else if (op.background) slide.background = op.background;
        if (op.hidden !== undefined) {
          if (op.hidden) slide.hidden = true;
          else delete slide.hidden;
        }
        if (op.notes !== undefined) slide.notes = op.notes;
        this.touched.add(slide.id);
        this.say(op.hidden !== undefined && op.background === undefined ? `${op.hidden ? 'Skipped' : 'Unskipped'} ${this.name(slide)}` : `Changed ${this.name(slide)}`);
        break;
      }
      case 'change_layout':
        this.changeLayout(op);
        break;
      case 'move_slide': {
        const slide = this.slide(op.id);
        if (op.after === op.id) throw new OpFailure('invalid_move', 'a slide cannot go after itself', op.id);
        if (op.after !== null) this.slide(op.after);
        this.deck.slides = this.deck.slides.filter((s) => s.id !== op.id);
        this.insert(slide, op.after);
        this.touched.add(slide.id);
        this.say(`Moved ${this.name(slide)}`);
        break;
      }
      case 'duplicate_slide': {
        const source = this.slide(op.id);
        const copy = clone(source);
        copy.id = this.fresh('s', op.new_id);
        const map: Record<string, string> = {};
        for (const el of copy.elements) {
          const id = this.fresh('e', op.element_ids?.[el.id]);
          map[el.id] = id;
          el.id = id;
        }
        this.insert(copy, source.id);
        this.created.push(copy.id);
        this.touched.add(copy.id);
        fixed = { op: op.op, id: op.id, new_id: copy.id, element_ids: map };
        this.say(`Duplicated ${this.name(source)}`);
        break;
      }
      case 'delete_slide': {
        const slide = this.slide(op.id);
        this.say(`Deleted ${this.name(slide)}`);
        this.deck.slides = this.deck.slides.filter((s) => s.id !== op.id);
        this.touched.add(op.id);
        break;
      }
      case 'add_element': {
        const slide = this.slide(op.slide);
        const el = this.build(op.element, slide, 'element');
        if (op.behind) slide.elements.unshift(el);
        else slide.elements.push(el);
        this.created.push(el.id);
        this.touched.add(slide.id);
        fixed = { ...op, element: el };
        this.say(`Added ${article(el.type)} to ${this.name(slide)}`);
        break;
      }
      case 'update_element': {
        const { el, slide } = this.element(op.id);
        if (!op.props && !op.style && !op.frame && op.rotation === undefined && op.role === undefined) throw new OpFailure('empty_op', 'give at least one of props, style, frame, rotation, role', op.id);
        if (op.props) this.setProps(el, merge(el.props, op.props));
        if (op.style) {
          const style = merge(el.style ?? {}, op.style);
          if (Object.keys(style).length) el.style = style as Style;
          else delete el.style;
        }
        if (op.frame) el.frame = this.frame({ ...el.frame, ...op.frame }, op.id);
        if (op.rotation !== undefined) this.rotate(el, op.rotation);
        if (op.role === null) delete el.role;
        else if (op.role) {
          this.claim(slide, el, op.role);
        }
        this.touched.add(slide.id);
        this.say(`Changed ${this.describe(el)} on ${this.name(slide)}`);
        break;
      }
      case 'set_frames': {
        const names = new Set<string>();
        for (const { id, rotation, ...patch } of op.items) {
          const { el, slide } = this.element(id);
          el.frame = this.frame({ ...el.frame, ...patch }, id);
          if (rotation !== undefined) this.rotate(el, rotation);
          this.touched.add(slide.id);
          names.add(this.name(slide));
        }
        this.say(`Moved ${op.items.length === 1 ? this.describe(this.element(op.items[0]!.id).el) : `${op.items.length} objects`} on ${[...names].join(', ')}`);
        break;
      }
      case 'arrange_element': {
        const { el, slide } = this.element(op.id);
        const list = slide.elements;
        const at = list.indexOf(el);
        list.splice(at, 1);
        const to = op.to === 'front' ? list.length : op.to === 'back' ? 0 : op.to === 'forward' ? Math.min(list.length, at + 1) : Math.max(0, at - 1);
        list.splice(to, 0, el);
        this.touched.add(slide.id);
        this.say(`Moved ${this.describe(el)} ${op.to === 'front' || op.to === 'back' ? `to the ${op.to}` : op.to} on ${this.name(slide)}`);
        break;
      }
      case 'duplicate_element': {
        const { el, slide } = this.element(op.id);
        const target = op.slide ? this.slide(op.slide) : slide;
        const copy = clone(el);
        copy.id = this.fresh('e', op.new_id);
        delete copy.role;
        // The copy keeps the look its slot gave the original.
        const slot = slotOf(slide.layout, el.role);
        if (slot?.style) copy.style = { ...slot.style, ...copy.style };
        if (target === slide) copy.frame = this.frame({ ...copy.frame, x: copy.frame.x + 40, y: copy.frame.y + 40 }, op.id);
        target.elements.push(copy);
        this.created.push(copy.id);
        this.touched.add(target.id);
        fixed = { ...op, new_id: copy.id };
        this.say(`Duplicated ${this.describe(el)} on ${this.name(target)}`);
        break;
      }
      case 'delete_element': {
        const { el, slide } = this.element(op.id);
        this.say(`Deleted ${this.describe(el)} from ${this.name(slide)}`);
        slide.elements = slide.elements.filter((e) => e !== el);
        this.touched.add(slide.id);
        break;
      }
      case 'set_text': {
        const { el, slide } = this.element(op.id);
        if (el.type === 'table') {
          if (!op.cell) throw new OpFailure('cell_needed', 'a table needs "cell": [row, column], from 0', op.id);
          const [r, c] = op.cell;
          const rows = clone(el.props.rows);
          if (!rows[r] || c >= Math.max(...rows.map((row) => row.length))) throw new OpFailure('unknown_cell', `there is no cell [${r}, ${c}]; the table has ${rows.length} rows and ${Math.max(...rows.map((row) => row.length))} columns`, op.id);
          while (rows[r].length <= c) rows[r].push('');
          rows[r][c] = op.text;
          this.setProps(el, { ...el.props, rows });
        } else {
          const prop = TEXT_PROP[el.type];
          if (!prop) throw new OpFailure('no_text', `${article(el.type)} has no text of its own; change it with update_element`, op.id);
          this.setProps(el, { ...el.props, [prop]: op.text });
        }
        this.touched.add(slide.id);
        this.say(`Changed the text of ${this.describe(el)} on ${this.name(slide)}`);
        break;
      }
      case 'replace_text': {
        let count = 0;
        const swap = (text: string): string => {
          const parts = text.split(op.find);
          count += parts.length - 1;
          return parts.join(op.replace);
        };
        const slides = op.slide ? [this.slide(op.slide)] : this.deck.slides;
        for (const slide of slides) {
          const before = count;
          for (const el of slide.elements) {
            const was = count;
            const next = clone(el.props) as Record<string, unknown>;
            if (el.type === 'table') next.rows = el.props.rows.map((row) => row.map(swap));
            else for (const key of ['text', 'code', 'value', 'label', 'delta']) if (typeof next[key] === 'string') next[key] = swap(next[key]);
            if (count !== was) this.setProps(el, next);
          }
          if (op.include_notes) slide.notes = swap(slide.notes);
          if (count !== before) this.touched.add(slide.id);
        }
        if (!count) throw new OpFailure('not_found', `"${op.find}" is not on ${op.slide ? 'that slide' : 'any slide'}. Case and Markdown marks count.`);
        this.say(`Replaced "${op.find}" with "${op.replace}" in ${count} place${count === 1 ? '' : 's'}`);
        break;
      }
      case 'set_notes': {
        const slide = this.slide(op.slide);
        slide.notes = op.notes;
        this.touched.add(slide.id);
        this.say(`Changed the notes of ${this.name(slide)}`);
        break;
      }
      case 'accept_suggestion': {
        const suggestion = this.suggestion(op.id);
        this.deck.suggestions = this.deck.suggestions.filter((s) => s.id !== op.id);
        const { ops, errors } = parseOps(suggestion.ops);
        try {
          if (errors.length) throw new Error(errors[0]!.message);
          for (const inner of ops) this.apply(inner);
        } catch (error) {
          throw new OpFailure('suggestion_outdated', `that suggestion no longer applies, because the deck changed: ${error instanceof Error ? error.message : String(error)}`, op.id);
        }
        break;
      }
      case 'reject_suggestion':
        this.suggestion(op.id);
        this.deck.suggestions = this.deck.suggestions.filter((s) => s.id !== op.id);
        this.say('Rejected a suggestion');
        break;
    }
    this.fixed.push(clone(fixed));
  }

  private say(line: string): void {
    this.summary.push(line);
  }

  private slide(id: string): Slide {
    const found = this.deck.slides.find((s) => s.id === id);
    if (!found) throw new OpFailure('unknown_slide', `there is no slide ${id}${didYouMean(id, this.deck.slides.map((s) => s.id))}`, id);
    return found;
  }

  private element(id: string): { el: Element; slide: Slide } {
    for (const slide of this.deck.slides) {
      const el = slide.elements.find((e) => e.id === id);
      if (el) return { el, slide };
    }
    throw new OpFailure('unknown_element', `there is no element ${id}${didYouMean(id, this.deck.slides.flatMap((s) => s.elements.map((e) => e.id)))}`, id);
  }

  private suggestion(id: string): Suggestion {
    const found = this.deck.suggestions.find((s) => s.id === id);
    if (!found) throw new OpFailure('unknown_suggestion', `there is no suggestion ${id}; it may have been decided already`, id);
    return found;
  }

  /** "slide 3 "Results"" */
  private name(slide: Slide): string {
    const title = slideTitle(slide);
    const at = this.deck.slides.indexOf(slide);
    return `slide ${at < 0 ? '' : at + 1}${title ? ` "${title.slice(0, 60)}"` : ''}`.replace('  ', ' ');
  }

  private describe(el: Element): string {
    return el.role ? `the ${el.role.replace(/_/g, ' ')}` : `the ${el.type}`;
  }

  private fresh(kind: 's' | 'e', wanted?: string): string {
    const taken = (id: string) => (kind === 's' ? this.deck.slides.some((s) => s.id === id) : this.deck.slides.some((s) => s.elements.some((e) => e.id === id)));
    if (wanted) {
      if (taken(wanted)) throw new OpFailure('duplicate_id', `${wanted} is already used; leave id out to get a new one`, wanted);
      return wanted;
    }
    for (;;) {
      const id = newId(kind);
      if (!taken(id)) return id;
    }
  }

  private insert(slide: Slide, after: string | null | undefined): void {
    if (this.deck.slides.length >= LIMITS.slides) throw new OpFailure('too_many_slides', `a deck holds at most ${LIMITS.slides} slides`);
    const at = after === undefined ? this.deck.slides.length : after === null ? 0 : this.deck.slides.indexOf(this.slide(after)) + 1;
    this.deck.slides.splice(at, 0, slide);
  }

  private frame(frame: Frame, id?: string): Frame {
    const r = (v: number) => Math.round(v * 100) / 100;
    const parsed = Frame.safeParse({ x: r(frame.x), y: r(frame.y), w: r(frame.w), h: r(frame.h) });
    if (!parsed.success) throw new OpFailure('invalid_frame', zodMessages(parsed.error, 'frame ').join('; '), id);
    return parsed.data;
  }

  private rotate(el: Element, rotation: number): void {
    const turned = ((rotation % 360) + 360) % 360;
    if (turned) el.rotation = turned;
    else delete el.rotation;
  }

  private setProps(el: Element, props: Record<string, unknown>): void {
    el.props = this.props(el.type, props, el.id) as never;
  }

  private props(type: ElementType, props: unknown, id?: string): unknown {
    const parsed = PROPS[type].safeParse(props);
    if (parsed.success) return parsed.data;
    const keys = Object.keys(PROPS[type].shape);
    throw new OpFailure('invalid_props', zodMessages(parsed.error, `${type} props `, (path) => (path.length ? undefined : keys)).join('; '), id);
  }

  private build(input: Record<string, unknown>, slide: Slide, where: string, slot?: Slot): Element {
    const { type, id, role, frame, rotation, props, style, ...extra } = input;
    const unknown = Object.keys(extra)[0];
    const FIELDS = ['type', 'props', 'id', 'role', 'frame', 'rotation', 'style'];
    if (unknown) {
      const inProps = typeof type === 'string' && type in PROPS && unknown in PROPS[type as ElementType].shape;
      throw new OpFailure('invalid_element', `${where}: unknown field "${unknown}"${inProps ? `; put it in props: { "props": { "${unknown}": … } }` : didYouMean(unknown, FIELDS)}`);
    }
    if (typeof type !== 'string' || !(type in PROPS)) throw new OpFailure('unknown_type', `${where}: ${type === undefined ? 'needs a "type"' : `"${String(type)}" is not an element type`}${didYouMean(String(type ?? ''), ELEMENT_TYPES, 12)}`);
    const t = type as ElementType;
    if (id !== undefined && !ElementId.safeParse(id).success) throw new OpFailure('invalid_id', `${where}: id must look like "e:chart1"`);
    const el = { id: this.fresh('e', id as string | undefined), type: t, props: this.props(t, props ?? {}, id as string | undefined) } as Element;
    if (style !== undefined) {
      const parsed = Style.safeParse(style);
      if (!parsed.success) throw new OpFailure('invalid_style', zodMessages(parsed.error, `${where} style `, (path) => (path.length ? undefined : Object.keys(Style.shape))).join('; '));
      if (Object.keys(parsed.data).length) el.style = parsed.data;
    }
    let place = slot;
    if (role !== undefined && !slot) {
      if (typeof role !== 'string' || !(ROLES as readonly string[]).includes(role)) throw new OpFailure('unknown_role', `${where}: "${String(role)}" is not a slot${didYouMean(String(role), ROLES, 0)}`);
      place = slotOf(slide.layout, role as Role);
      this.claim(slide, el, role as Role);
    } else if (slot) el.role = slot.role;
    const start = place?.frame ?? this.freeSpot(slide, t);
    const parsed = FramePatch.safeParse(frame ?? {});
    if (!parsed.success) throw new OpFailure('invalid_frame', zodMessages(parsed.error, `${where} frame `, () => ['x', 'y', 'w', 'h']).join('; '));
    el.frame = this.frame({ ...start, ...parsed.data }, id as string | undefined);
    if (rotation !== undefined) this.rotate(el, Rotation.parse(rotation));
    return el;
  }

  /** Gives an element a slot, taking an empty one over. */
  private claim(slide: Slide, el: Element, role: Role): void {
    const holder = slide.elements.find((e) => e !== el && e.role === role);
    if (holder && !elementIsEmpty(holder)) throw new OpFailure('slot_taken', `${slide.id} already has a ${role} (${holder.id}); change that one instead`, holder.id);
    if (holder) slide.elements = slide.elements.filter((e) => e !== holder);
    el.role = role;
  }

  private freeSpot(slide: Slide, type: ElementType): Frame {
    const { w, h } = DEFAULT_SIZE[type];
    const frame = { x: (SLIDE_W - w) / 2, y: (SLIDE_H - h) / 2, w, h };
    while (slide.elements.some((e) => e.frame.x === frame.x && e.frame.y === frame.y) && frame.x < 1400) {
      frame.x += 40;
      frame.y += 40;
    }
    return frame;
  }

  private placeholder(slot: Slot): Element {
    const type = slot.type === 'text' ? 'text' : slot.role === 'image' ? 'image' : 'text';
    return { id: this.fresh('e'), type, role: slot.role, frame: { ...slot.frame }, props: PROPS[type].parse({}) } as Element;
  }

  private addSlide(op: z.output<(typeof OPS)['add_slide']>): Record<string, unknown> {
    const slide: Slide = { id: this.fresh('s', op.id), layout: op.layout, notes: op.notes ?? '', elements: [] };
    if (op.background) slide.background = op.background;
    if (op.hidden) slide.hidden = true;
    const { slots } = LAYOUTS[op.layout];
    // Listed while it is built, so ids are checked against it too.
    this.insert(slide, op.after);
    const content = op.content ?? {};
    for (const key of Object.keys(content)) {
      if (!slots.some((s) => s.role === key)) {
        throw new OpFailure('unknown_slot', `layout "${op.layout}" has no slot "${key}"${slots.length ? `; its slots are ${slots.map((s) => `"${s.role}"`).join(', ')}` : '; use elements instead'}`);
      }
    }
    for (const slot of slots) {
      const given = content[slot.role];
      if (given === undefined || given === null) {
        if (op.placeholders && !(op.elements ?? []).some((e) => e.role === slot.role)) slide.elements.push(this.placeholder(slot));
        continue;
      }
      const input = typeof given === 'string' ? { type: 'text', props: { text: given } } : (given as Record<string, unknown>);
      if (typeof input !== 'object' || Array.isArray(input)) throw new OpFailure('invalid_element', `content.${slot.role} must be text or an element`);
      const rest: Record<string, unknown> = { ...input };
      delete rest.role;
      const el = this.build(rest, slide, `content.${slot.role}`, slot);
      if (!fitsSlot(el.type, slot)) throw new OpFailure('wrong_type', `content.${slot.role} takes ${slot.type === 'text' ? 'text' : slot.type}, not ${article(el.type)}. ${slot.type === 'text' ? 'Layouts "visual" and "image_right" hold charts, tables and pictures; or place it with elements' : ''}`.trim());
      slide.elements.push(el);
    }
    (op.elements ?? []).forEach((input, i) => slide.elements.push(this.build(input, slide, `elements[${i}]`)));
    this.created.push(slide.id, ...slide.elements.map((e) => e.id));
    this.touched.add(slide.id);
    this.say(`Added ${this.name(slide)}`);
    return { op: op.op, id: slide.id, ...(op.after !== undefined ? { after: op.after } : {}), layout: slide.layout, notes: slide.notes, ...(slide.background ? { background: slide.background } : {}), ...(slide.hidden ? { hidden: true } : {}), elements: slide.elements };
  }

  /** Re-places what is on the slide. Nothing with content is ever removed. */
  private changeLayout(op: z.output<(typeof OPS)['change_layout']>): void {
    const slide = this.slide(op.id);
    const from = slide.layout;
    const free = [...LAYOUTS[op.layout].slots];
    const take = (el: Element, slot: Slot) => {
      free.splice(free.indexOf(slot), 1);
      el.role = slot.role;
      el.frame = { ...slot.frame };
    };
    const waiting: Element[] = [];
    for (const el of slide.elements) {
      if (!el.role) continue;
      const slot = free.find((s) => s.role === el.role && fitsSlot(el.type, s));
      if (slot) take(el, slot);
      else waiting.push(el);
    }
    const gone = new Set<Element>();
    for (const el of waiting) {
      if (elementIsEmpty(el)) {
        gone.add(el);
        continue;
      }
      const heading = TITLE_LIKE.has(el.role!);
      const slot = free.find((s) => fitsSlot(el.type, s) && s.role !== 'kicker' && TITLE_LIKE.has(s.role) === heading) ?? (heading ? free.find((s) => fitsSlot(el.type, s) && s.role !== 'kicker') : undefined);
      if (slot) {
        take(el, slot);
        continue;
      }
      // No slot for it here: it stays where it was, looking as it did.
      const look = slotOf(from, el.role)?.style;
      if (look) el.style = { ...look, ...el.style };
      delete el.role;
    }
    slide.elements = slide.elements.filter((e) => !gone.has(e));
    slide.layout = op.layout;
    if (op.placeholders) for (const slot of free) slide.elements.push(this.placeholder(slot));
    this.touched.add(slide.id);
    this.say(`Changed ${this.name(slide)} to the "${LAYOUTS[op.layout].label}" layout`);
  }
}

function merge(base: object, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else if (v !== undefined) out[k] = v;
  }
  // An image's src may really be null.
  if (patch.src === null) out.src = null;
  return out;
}

function article(type: string): string {
  return `${/^[aeiou]/.test(type) ? 'an' : 'a'} ${type}`;
}

