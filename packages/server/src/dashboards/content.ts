/**
 * A dashboard's text snapshot: what artifacts.content and every version row
 * hold for it.
 *
 * It is Markdown, so everything that reads text (titles, link previews, the
 * CLI, search) keeps working: a "# Title" heading, the description, and the
 * words people wrote in sections, widget titles and text widgets. At the end
 * sits a fenced block with the whole structure as canonical JSON, which is
 * what a restore puts back.
 *
 * The structure in the snapshot leaves out each dataset's pointer (version,
 * row_count, as_of). Those change with every refresh, and a refresh that keeps
 * the data's shape must not make a new version (DASHBOARDS_PRD.md §3). Which
 * data a version showed is recorded in blob_refs instead (see datasets.ts).
 */

import { parseStructure, readingOrder, TEXT_PROP, canonicalJson, type DashboardStructure } from '@open-artifact/dashboard';

export const STRUCTURE_FENCE_INFO = 'oa-dashboard';

/** The structure without what a refresh changes. */
export function stableStructure(structure: DashboardStructure): Record<string, unknown> {
  return {
    ...structure,
    datasets: structure.datasets.map((dataset) => {
      const rest: Record<string, unknown> = { ...dataset };
      delete rest.version;
      delete rest.row_count;
      delete rest.as_of;
      return rest;
    }),
  };
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** The readable part: title, description, sections, widget titles and text. */
export function dashboardText(structure: DashboardStructure): string {
  const lines: string[] = [`# ${oneLine(structure.title) || 'Untitled dashboard'}`, ''];
  const description = structure.meta.description.trim();
  if (description) lines.push(description, '');
  if (structure.meta.tags.length) lines.push(`Tags: ${structure.meta.tags.join(', ')}`, '');

  const widgets = readingOrder(structure);
  const groups: Array<{ title: string | null; ids: string[] }> = [
    { title: null, ids: widgets.filter((w) => !w.section_id).map((w) => w.id) },
    ...structure.sections.map((s) => ({ title: s.title, ids: widgets.filter((w) => w.section_id === s.id).map((w) => w.id) })),
  ];
  const byId = new Map(widgets.map((w) => [w.id, w]));
  for (const group of groups) {
    if (group.title) lines.push(`## ${oneLine(group.title)}`, '');
    for (const id of group.ids) {
      const widget = byId.get(id)!;
      const prop = TEXT_PROP[widget.type];
      const text = prop ? (widget.props as Record<string, unknown>)[prop] : undefined;
      if (widget.title) lines.push(`- ${oneLine(widget.title)}`);
      if (typeof text === 'string' && text.trim()) lines.push('', text.trim(), '');
    }
    if (group.ids.length) lines.push('');
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The full snapshot: readable text, then the structure in a fenced block. */
export function dashboardSnapshot(structure: DashboardStructure): string {
  const json = canonicalJson(stableStructure(structure));
  // A fence longer than any run of backticks inside, so text widgets cannot close it.
  const longest = Math.max(0, ...(json.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${dashboardText(structure)}\n\n${fence}${STRUCTURE_FENCE_INFO}\n${json}\n${fence}\n`;
}

/** The structure a snapshot holds, or null when it holds none (or a broken one). */
export function structureFromSnapshot(content: string): DashboardStructure | null {
  const match = /(^|\n)(`{3,})oa-dashboard\n([\s\S]*?)\n\2\s*$/.exec(content);
  if (!match) return null;
  try {
    const raw = JSON.parse(match[3]!) as { datasets?: Array<Record<string, unknown>> };
    // The pointer is not in the snapshot: no data until something points it again.
    for (const dataset of raw.datasets ?? []) {
      dataset.version ??= 0;
      dataset.row_count ??= 0;
    }
    return parseStructure(raw);
  } catch {
    return null;
  }
}
