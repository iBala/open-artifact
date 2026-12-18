/**
 * The Y.Doc layout of a dashboard's structure. Dataset rows are never here;
 * they are blobs the structure points at.
 *
 *   Y.Map  "dashboard"      schema_version, title, meta, theme, settings, mobile_layout (JSON values)
 *   Y.Map  "widgets"        widget id → Y.Map of its fields (type, title, layout, query, props, …)
 *   Y.Map  "sections"       section id → Y.Map of its fields
 *   Y.Array "section_order" section ids, top to bottom
 *   Y.Map  "filters"        filter id → Y.Map of its fields
 *   Y.Array "filter_order"  filter ids, in the filter bar's order
 *   Y.Map  "datasets"       dataset id → Y.Map of its fields (schema, version, access, source, …)
 *   Y.Array "dataset_order" dataset ids
 *   Y.Map  "suggestions"    suggestion id → JSON
 *
 * One Y.Map per widget, filter, section and dataset, so two people editing
 * different fields of the same widget both keep their change. Widgets have no
 * order array: their reading order comes from section and position.
 *
 * Writes are minimal diffs: only fields whose JSON changed are set, so an
 * operation on one widget is one small Yjs update.
 */

import * as Y from 'yjs';
import { DatasetRef, DashboardStructure, Section, Suggestion, readingOrder, type DashboardStructure as Structure } from './structure.js';
import { Filter, MobileRect, ThemeOverride } from './schema.js';
import { Meta, Settings } from './structure.js';
import { Widget } from './widgets.js';
import { z } from 'zod';

export const YKEYS = {
  root: 'dashboard',
  widgets: 'widgets',
  sections: 'sections',
  sectionOrder: 'section_order',
  filters: 'filters',
  filterOrder: 'filter_order',
  datasets: 'datasets',
  datasetOrder: 'dataset_order',
  suggestions: 'suggestions',
} as const;

const ROOT_FIELDS = ['schema_version', 'title', 'meta', 'theme', 'settings', 'mobile_layout'] as const;

/** JSON with object keys sorted, so equal values always compare equal. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}

/** Strips undefined so Yjs never sees it. */
function plain<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function writeEntityMap(ydoc: Y.Doc, name: string, entities: Array<{ id: string }>): void {
  const map = ydoc.getMap<Y.Map<unknown>>(name);
  const wanted = new Map(entities.map((e) => [e.id, e]));
  for (const id of [...map.keys()]) if (!wanted.has(id)) map.delete(id);
  for (const [id, entity] of wanted) {
    let ymap = map.get(id);
    if (!(ymap instanceof Y.Map)) {
      ymap = new Y.Map<unknown>();
      map.set(id, ymap);
    }
    const fields = plain(entity) as Record<string, unknown>;
    for (const key of [...ymap.keys()]) if (!(key in fields)) ymap.delete(key);
    for (const [key, value] of Object.entries(fields)) {
      const current = ymap.get(key);
      if (current === undefined || canonicalJson(current) !== canonicalJson(value)) ymap.set(key, value);
    }
  }
}

function writeOrder(ydoc: Y.Doc, name: string, ids: string[]): void {
  const arr = ydoc.getArray<string>(name);
  const current = arr.toArray();
  if (current.length === ids.length && current.every((id, i) => id === ids[i])) return;
  arr.delete(0, arr.length);
  arr.insert(0, ids);
}

/**
 * Writes a structure into a Y.Doc as a minimal diff, in one transaction with
 * the given origin, so listeners can tell who wrote it.
 */
export function writeStructure(ydoc: Y.Doc, structure: Structure, origin: unknown = 'server'): void {
  ydoc.transact(() => {
    const root = ydoc.getMap<unknown>(YKEYS.root);
    for (const field of ROOT_FIELDS) {
      const value = plain(structure[field]);
      const current = root.get(field);
      if (current === undefined || canonicalJson(current) !== canonicalJson(value)) root.set(field, value);
    }
    writeEntityMap(ydoc, YKEYS.widgets, structure.widgets);
    writeEntityMap(ydoc, YKEYS.sections, structure.sections);
    writeOrder(ydoc, YKEYS.sectionOrder, structure.sections.map((s) => s.id));
    writeEntityMap(ydoc, YKEYS.filters, structure.filters);
    writeOrder(ydoc, YKEYS.filterOrder, structure.filters.map((f) => f.id));
    writeEntityMap(ydoc, YKEYS.datasets, structure.datasets);
    writeOrder(ydoc, YKEYS.datasetOrder, structure.datasets.map((d) => d.id));
    const suggestions = ydoc.getMap<unknown>(YKEYS.suggestions);
    const wanted = new Map(structure.suggestions.map((s) => [s.id, s]));
    for (const id of [...suggestions.keys()]) if (!wanted.has(id)) suggestions.delete(id);
    for (const [id, s] of wanted) {
      const current = suggestions.get(id);
      if (current === undefined || canonicalJson(current) !== canonicalJson(s)) suggestions.set(id, plain(s));
    }
  }, origin);
}

/** A new Y.Doc holding a structure. */
export function structureToYDoc(structure: Structure): Y.Doc {
  const ydoc = new Y.Doc();
  writeStructure(ydoc, structure, 'init');
  return ydoc;
}

function entities(ydoc: Y.Doc, name: string, orderName?: string): Array<Record<string, unknown>> {
  const map = ydoc.getMap<unknown>(name);
  const byId = new Map<string, Record<string, unknown>>();
  map.forEach((value, id) => {
    const json = value instanceof Y.Map ? (value.toJSON() as Record<string, unknown>) : (value as Record<string, unknown>);
    if (json && typeof json === 'object') byId.set(id, { ...json, id });
  });
  if (!orderName) return [...byId.values()];
  const order = ydoc.getArray<string>(orderName).toArray();
  const out: Array<Record<string, unknown>> = [];
  const placed = new Set<string>();
  for (const id of order) {
    const e = byId.get(id);
    if (e && !placed.has(id)) {
      out.push(e);
      placed.add(id);
    }
  }
  // Entities missing from the order (e.g. after a concurrent edit) go last, by id.
  for (const id of [...byId.keys()].sort()) if (!placed.has(id)) out.push(byId.get(id)!);
  return out;
}

export interface ReadYDocResult {
  structure: Structure;
  /** Ids (or root fields) that did not parse and were left out. */
  dropped: string[];
}

/**
 * Reads a structure out of a Y.Doc. Lenient: anything that does not parse is
 * left out and listed in `dropped`, so a renderer always gets something to
 * show. The ops pipeline refuses to write such states in the first place.
 */
export function readYDoc(ydoc: Y.Doc): ReadYDocResult {
  const dropped: string[] = [];
  const root = ydoc.getMap<unknown>(YKEYS.root);
  const pick = <S extends z.ZodType>(field: string, schema: S, fallback: z.output<S>): z.output<S> => {
    const raw = root.get(field);
    if (raw === undefined) return fallback;
    const parsed = schema.safeParse(raw);
    if (parsed.success) return parsed.data;
    dropped.push(field);
    return fallback;
  };
  const each = <S extends z.ZodType>(list: Array<Record<string, unknown>>, schema: S): Array<z.output<S>> => {
    const out: Array<z.output<S>> = [];
    for (const item of list) {
      const parsed = schema.safeParse(item);
      if (parsed.success) out.push(parsed.data);
      else dropped.push(String(item.id));
    }
    return out;
  };
  const titleRaw = root.get('title');
  const structure: Structure = {
    schema_version: 1,
    title: typeof titleRaw === 'string' && titleRaw.trim() ? titleRaw : 'Untitled dashboard',
    meta: pick('meta', Meta, Meta.parse({})),
    theme: pick('theme', ThemeOverride, {}),
    settings: pick('settings', Settings, Settings.parse({})),
    sections: each(entities(ydoc, YKEYS.sections, YKEYS.sectionOrder), Section),
    widgets: each(entities(ydoc, YKEYS.widgets), Widget) as Structure['widgets'],
    filters: each(entities(ydoc, YKEYS.filters, YKEYS.filterOrder), Filter),
    datasets: each(entities(ydoc, YKEYS.datasets, YKEYS.datasetOrder), DatasetRef),
    mobile_layout: pick('mobile_layout', z.record(z.string(), MobileRect).nullable(), null),
    suggestions: each(
      [...ydoc.getMap<unknown>(YKEYS.suggestions).values()].filter((s): s is Record<string, unknown> => !!s && typeof s === 'object'),
      Suggestion,
    ).sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0)),
  };
  structure.widgets = readingOrder(structure);
  return { structure, dropped };
}

/** The structure in a Y.Doc (see readYDoc). */
export function yDocToStructure(ydoc: Y.Doc): Structure {
  return readYDoc(ydoc).structure;
}

/** A short fingerprint of a structure, for base_revision. */
export function structureRevision(structure: Structure): string {
  return fnv1a(canonicalJson(structure));
}

/** The revision of the structure in a Y.Doc. */
export function dashboardRevision(ydoc: Y.Doc): string {
  return structureRevision(yDocToStructure(ydoc));
}

/** FNV-1a, 52 bits, as 10 base-36 characters (the same scheme as docs). */
function fnv1a(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = (1n << 64n) - 1n;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return (hash >> 12n).toString(36).padStart(10, '0').slice(-10);
}

export { DashboardStructure };
