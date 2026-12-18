/**
 * Converts Markdown artifacts into docs, once, at launch (M6).
 *
 * Each one is converted only if the conversion loses nothing a reader would
 * notice: every word in the original is still there, and the result reads back
 * to itself (it is stable). Anything else stays Markdown and is listed in the
 * report, with the reason, for a person to look at.
 *
 * A conversion keeps the artifact's id, slug, owner, sharing, history and
 * comments. It records one new version, credited to the conversion, and moves
 * each comment from a passage of text to the block that holds that passage.
 * Running it again is safe: what was converted is no longer Markdown.
 */

import { storedOf } from '../comments/service.js';
import { and, eq, inArray } from 'drizzle-orm';
import * as Y from 'yjs';
import {
  parseMarkdown,
  docToMarkdown,
  markdownToDoc,
  ensureBlockIds,
  docToYDoc,
  plainText,
  type JSONContent,
} from '@open-artifact/doc';
import type { Db } from '../db/index.js';
import { artifacts, artifactVersions, artifactYdocs, commentThreads } from '../db/schema.js';
import { newId } from '../ids.js';
import { nowIso } from '../time.js';

export interface ConvertOptions {
  /** Check and report, write nothing. */
  dryRun: boolean;
  /** At most this many artifacts, oldest first. */
  limit?: number;
  /** Only these artifact ids. */
  ids?: string[];
}

export interface ConvertedItem {
  id: string;
  title: string;
  /** Comment threads moved onto a block. */
  commentsOnBlocks: number;
  /** Comment threads whose passage could not be found, kept on the whole doc. */
  commentsOnDocument: number;
  /** Safe-to-ignore differences, such as an unsafe link that lost its target. */
  notes: string[];
}

export interface SkippedItem {
  id: string;
  title: string;
  reason: string;
}

export interface ConvertReport {
  dryRun: boolean;
  checked: number;
  converted: ConvertedItem[];
  skipped: SkippedItem[];
}

export function convertMarkdownToDocs(db: Db, options: ConvertOptions): ConvertReport {
  const filter = options.ids?.length
    ? and(eq(artifacts.type, 'markdown'), inArray(artifacts.id, options.ids))
    : eq(artifacts.type, 'markdown');
  let rows = db.select().from(artifacts).where(filter).orderBy(artifacts.createdAt).all();
  if (options.limit !== undefined) rows = rows.slice(0, options.limit);

  const report: ConvertReport = { dryRun: options.dryRun, checked: rows.length, converted: [], skipped: [] };

  for (const row of rows) {
    const check = checkConversion(row.content);
    if (!check.ok) {
      report.skipped.push({ id: row.id, title: row.title, reason: check.reason });
      continue;
    }

    const threads = db.select().from(commentThreads).where(eq(commentThreads.artifactId, row.id)).all();
    const anchors = threads.map((thread) => {
      const stored = storedOf(thread);
      const snippet = typeof stored.data.snippet === 'string' ? stored.data.snippet : '';
      return {
        id: thread.id,
        snippet,
        anchor: stored.kind === 'heading' && snippet ? findBlockAnchor(check.doc, snippet) : null,
        wasPositioned: stored.kind !== 'document',
      };
    });
    const item: ConvertedItem = {
      id: row.id,
      title: row.title,
      commentsOnBlocks: anchors.filter((a) => a.anchor).length,
      commentsOnDocument: anchors.filter((a) => a.wasPositioned && !a.anchor).length,
      notes: check.notes,
    };

    if (!options.dryRun) {
      const timestamp = nowIso();
      const version = row.currentVersion + 1;
      const state = Buffer.from(Y.encodeStateAsUpdate(docToYDoc(check.doc)));

      db.transaction((tx) => {
        tx.update(artifacts)
          .set({ type: 'doc', content: check.markdown, currentVersion: version, updatedAt: timestamp })
          // Only if it is still the Markdown that was checked.
          .where(and(eq(artifacts.id, row.id), eq(artifacts.type, 'markdown'), eq(artifacts.currentVersion, row.currentVersion)))
          .run();
        tx.insert(artifactVersions)
          .values({
            id: newId('ver'),
            artifactId: row.id,
            version,
            type: 'doc',
            title: row.title,
            content: check.markdown,
            createdAt: timestamp,
            reason: 'convert',
          })
          .run();
        tx.insert(artifactYdocs)
          .values({ artifactId: row.id, state, updatedAt: timestamp })
          .onConflictDoUpdate({ target: artifactYdocs.artifactId, set: { state, updatedAt: timestamp } })
          .run();
        for (const { id, anchor, wasPositioned, snippet } of anchors) {
          if (anchor) {
            tx.update(commentThreads)
              .set({
                anchorKind: 'block',
                anchorTarget: anchor.blockId,
                anchorData: JSON.stringify({ snippet, from: anchor.from, to: anchor.to }),
              })
              .where(eq(commentThreads.id, id))
              .run();
          } else if (wasPositioned) {
            // The passage is gone or was never text: keep the thread, on the
            // whole doc, with its snippet so readers still see what it was about.
            tx.update(commentThreads).set({ anchorKind: 'document' }).where(eq(commentThreads.id, id)).run();
          }
        }
      });
    }

    report.converted.push(item);
  }

  return report;
}

type Check =
  | { ok: true; doc: JSONContent; markdown: string; notes: string[] }
  | { ok: false; reason: string };

/** Whether Markdown converts to a doc without losing anything a reader would notice. */
export function checkConversion(source: string): Check {
  // A doc has no block for raw HTML: it would show as literal tags, which a
  // reader would notice even though no word is lost.
  const tag = rawHtmlIn(source);
  if (tag) return { ok: false, reason: `It contains raw HTML (${tag}), which would show as literal tags.` };

  let parsed;
  try {
    parsed = parseMarkdown(source);
  } catch (error) {
    return { ok: false, reason: `It does not parse: ${String(error)}` };
  }
  const doc = ensureBlockIds(parsed.doc);
  const markdown = docToMarkdown(doc);

  const before = wordsOf(source);
  const after = wordsOf(markdown);
  const lost = [...before].filter((word) => !after.has(word));
  if (lost.length > 0) {
    return { ok: false, reason: `Words would be lost: ${lost.slice(0, 8).join(', ')}${lost.length > 8 ? ' …' : ''}` };
  }

  // Stable: reading the result back gives the result.
  const again = docToMarkdown(markdownToDoc(markdown));
  if (again !== markdown) return { ok: false, reason: 'The converted text does not read back to itself.' };

  const notes: string[] = [];
  if (parsed.droppedLinks) notes.push(`${parsed.droppedLinks} unsafe link target(s) dropped; their text is kept.`);
  if (parsed.droppedImages) notes.push(`${parsed.droppedImages} unsafe image(s) dropped.`);
  return { ok: true, doc, markdown, notes };
}

/** The first raw HTML tag outside code, or null. */
function rawHtmlIn(markdown: string): string | null {
  const prose = markdown
    .replace(/^(```|~~~)[\s\S]*?^\1/gm, '')
    .replace(/`[^`\n]*`/g, '');
  const match = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/i.exec(prose);
  return match ? match[0].slice(0, 40) : null;
}

/**
 * Words a reader sees, compared as a set: Markdown punctuation, escapes and a
 * bare URL written out as a link all leave the words the same.
 */
function wordsOf(markdown: string): Set<string> {
  // A link's target is not text a reader sees, so it does not count.
  const visible = markdown.replace(/\]\([^)]*\)/g, ']');
  return new Set((visible.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length > 1));
}

/** The top-level block whose text holds a passage, and where in it. */
export function findBlockAnchor(
  doc: JSONContent,
  snippet: string,
): { blockId: string; from: number; to: number } | null {
  const wanted = snippet.replace(/\s+/g, ' ').trim();
  if (!wanted) return null;
  for (const block of doc.content ?? []) {
    const text = plainText({ type: 'doc', content: [block] }).replace(/\s+/g, ' ').trim();
    const at = text.indexOf(wanted);
    const blockId = block.attrs?.blockId as string | undefined;
    if (at >= 0 && blockId) return { blockId, from: at, to: at + wanted.length };
  }
  return null;
}

/** A report a person can read at a glance. */
export function summarise(report: ConvertReport): string {
  const lines = [
    `${report.dryRun ? 'Dry run: nothing was changed.' : 'Converted.'} Checked ${report.checked} Markdown artifact(s).`,
    `${report.dryRun ? 'Would convert' : 'Converted'}: ${report.converted.length}. Left as Markdown: ${report.skipped.length}.`,
  ];
  const moved = report.converted.reduce((sum, item) => sum + item.commentsOnBlocks, 0);
  const kept = report.converted.reduce((sum, item) => sum + item.commentsOnDocument, 0);
  lines.push(`Comments ${report.dryRun ? 'that would move' : 'moved'} onto blocks: ${moved}. Kept on the whole doc: ${kept}.`);
  if (report.skipped.length) {
    lines.push('', 'Left as Markdown:');
    for (const item of report.skipped) lines.push(`  ${item.id}  ${item.title}\n      ${item.reason}`);
  }
  const noted = report.converted.filter((item) => item.notes.length);
  if (noted.length) {
    lines.push('', 'Converted with notes:');
    for (const item of noted) lines.push(`  ${item.id}  ${item.title}\n      ${item.notes.join(' ')}`);
  }
  return lines.join('\n');
}
