/**
 * Types shared between the server, the CLI and the web app.
 * The HTTP API is the product contract; these types mirror it.
 */

/**
 * The kinds of artifact.
 *
 * 'markdown' and 'html' hold their source as text. 'doc' is edited live: its
 * source of truth is a collaborative document, and the server keeps a Markdown
 * snapshot of it in `content` so everything that reads text keeps working.
 * 'dashboard' is edited live too: its structure is a Y.Doc, its data lives in
 * versioned dataset blobs, and `content` holds a Markdown snapshot. 'deck' is
 * slides, edited live the same way.
 */
export const ARTIFACT_TYPES = ['markdown', 'html', 'doc', 'dashboard', 'deck', 'sheet', 'pdf'] as const;
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];

/** Types a publisher can send as a file or a string. A doc is created empty or from Markdown. */
export const PUBLISHABLE_TYPES = ['markdown', 'html'] as const;
export type PublishableType = (typeof PUBLISHABLE_TYPES)[number];

/**
 * The format of an artifact's `content` text. A doc's content is its Markdown
 * snapshot, so anything that reads text (titles, previews, anchors, rendering)
 * treats it as Markdown. Branch on this, never on `type === 'markdown'`, or a
 * doc silently falls into the HTML path.
 */
export type ContentFormat = 'markdown' | 'html';
export function contentFormatOf(type: ArtifactType): ContentFormat {
  switch (type) {
    case 'html':
      return 'html';
    case 'markdown':
    case 'doc':
    case 'dashboard':
    case 'deck':
    case 'sheet':
    case 'pdf':
      return 'markdown';
  }
}

/**
 * What a share lets somebody do. Each role includes the ones before it:
 * a viewer reads, a commenter also comments, an editor also edits. Sharing,
 * deleting and the AI setting stay with the owner whatever the role.
 */
export const SHARE_ROLES = ['viewer', 'commenter', 'editor'] as const;
export type ShareRole = (typeof SHARE_ROLES)[number];
/** What a share meant before roles existed, and still the default. */
export const DEFAULT_SHARE_ROLE: ShareRole = 'commenter';

export function isShareRole(value: unknown): value is ShareRole {
  return typeof value === 'string' && (SHARE_ROLES as readonly string[]).includes(value);
}

/** The stronger of two roles. */
export function strongerRole(a: ShareRole | null, b: ShareRole | null): ShareRole | null {
  if (a === null) return b;
  if (b === null) return a;
  return SHARE_ROLES.indexOf(a) >= SHARE_ROLES.indexOf(b) ? a : b;
}

/** True for types edited live through the realtime connection. */
export function isLiveType(type: ArtifactType): boolean {
  return type === 'doc' || type === 'dashboard' || type === 'deck';
}

export function isArtifactType(value: unknown): value is ArtifactType {
  return typeof value === 'string' && (ARTIFACT_TYPES as readonly string[]).includes(value);
}

/** Maps a file extension to the artifact type it produces, or null if unsupported. */
export function artifactTypeForExtension(extension: string): ArtifactType | null {
  const normalised = extension.toLowerCase().replace(/^\./, '');
  if (normalised === 'md' || normalised === 'markdown') return 'markdown';
  if (normalised === 'html' || normalised === 'htm') return 'html';
  if (normalised === 'pdf') return 'pdf';
  return null;
}

export * from './api-types.js';
export * from './expiry.js';
