/**
 * The shape of the HTTP API.
 *
 * The API is the product's contract: the CLI, the web app, the skill and any
 * third-party client all speak it. These types are the one written-down version
 * of it, imported by the server that produces the responses and by the clients
 * that consume them, so the two cannot drift apart without the compiler noticing.
 *
 * Every timestamp here is UTC ISO-8601. No exceptions, anywhere.
 */

import type { ArtifactType } from './index.js';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * Every failure the API returns. Clients branch on `code`; `message` is written
 * for people and may be reworded. Adding a code is safe; changing what an
 * existing one means is a breaking change.
 */
export const API_ERROR_CODES = [
  'unauthenticated',
  'forbidden',
  'not_found',
  'gone',
  'validation_failed',
  'unsupported_type',
  'payload_too_large',
  'version_conflict',
  'rate_limited',
  'internal_error',
  /** A dashboard dataset whose rows differ by viewer: they come from the pull protocol, never from stored rows. */
  'per_viewer_dataset',
  /** A dashboard dataset version whose rows have expired (or were never kept). Refresh to load current data. */
  'dataset_expired',
  /** A pull refresh of a dashboard dataset failed. The last data stays on screen with a "Couldn't refresh" note. */
  'refresh_failed',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
}

// ---------------------------------------------------------------------------
// Artifacts
// ---------------------------------------------------------------------------

export interface ArtifactSummary {
  id: string;
  /** The unguessable part of the artifact's URL. */
  slug: string;
  ownerId: string;
  /** 1 when anybody with the link can read it, 0 otherwise. */
  isPublic: number;
  /**
   * When everybody except the owner loses access, UTC ISO-8601. Null means the
   * link never expires. The owner is never subject to it.
   */
  expiresAt: string | null;
  type: ArtifactType;
  title: string;
  /** Increments on every update. Send it back as `baseVersion` when updating. */
  version: number;
  /** The full viewing URL, so no client has to know how to build one. */
  url: string;
  /**
   * True when this artifact is shared with anyone (public link, people, domain,
   * or workspace). Sent on the owner's listing so the UI can show a shared icon.
   */
  shared?: boolean;
  /**
   * Whether the person asking has starred it. Present only on the responses a
   * signed-in person reads in the web app — the two listings and the by-slug
   * read. Absent (undefined) on the CLI and MCP responses, where a private
   * per-person bookmark has no meaning.
   */
  starred?: boolean;
  /** When set, this artifact lives in a shared Teamspace rather than personal folders. */
  teamspaceId?: string | null;
  teamspaceFolderId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ArtifactDetail extends ArtifactSummary {
  content: string;
}

/**
 * What the reader of an artifact is allowed to do with it.
 *
 * Answered by the server rather than worked out by the client, which could not
 * work it out anyway: seeing who an artifact is shared with is itself something
 * only its owner may do.
 */
export interface ArtifactPermissions {
  comment: boolean;
  manage: boolean;
}

export interface CreateArtifactRequest {
  type: ArtifactType;
  content: string;
  /** When given, it is kept as-is and never re-derived by a later update. */
  title?: string;
}

export interface UpdateArtifactRequest {
  content: string;
  type?: ArtifactType;
  title?: string;
  /**
   * The version the caller last read. If it is not the current one the update is
   * refused with `version_conflict`, rather than overwriting somebody's change.
   */
  baseVersion: number;
}

export interface ListArtifactsResponse {
  artifacts: ArtifactSummary[];
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export interface CurrentUser {
  id: string;
  email: string;
  displayName: string | null;
  createdAt: string;
  /**
   * The assistants this person has connected the command line from, by the label
   * each sign-in gave itself. Empty means they have not installed it anywhere, so
   * the web app offers to help; non-empty means they are set up, so it does not.
   */
  connectedApps: string[];
}

export type SignupMode = 'open' | 'invite-only' | 'domain-allowlist';

export interface SignInMethods {
  /** Whether this instance emails sign-in codes. Always true today. */
  /** Always true: an emailed code is how this product signs anybody in. */
  emailCode: boolean;
  /** False when the instance has no Google credentials configured. */
  google: boolean;
  signupMode: SignupMode;
}

/**
 * Signing in by email is two calls: ask for a code, then send back what arrived.
 *
 * There is no link to click. A link in an email opens in the mail client's own
 * browser, which has none of the person's tabs and none of their session, so the
 * sign-in finishes somewhere they never asked to be. Six digits typed back into
 * the tab they started in keeps them there.
 */
export interface RequestSignInCodeRequest {
  email: string;
  /** A path on this instance to return to after signing in. */
  redirectTo?: string | null;
}

/**
 * Identical for every address, on purpose. Whether the address has an account
 * here, and whether it would be allowed one, are not things this says.
 */
export interface RequestSignInCodeResponse {
  sent: true;
  message: string;
}

export interface VerifySignInCodeRequest {
  email: string;
  /** The six digits. Spaces and dashes are ignored, so "428 913" is fine. */
  code: string;
}

export interface VerifySignInCodeResponse {
  /**
   * Where this person asked to end up, taken from the request for the code. Null
   * when they just signed in, and the caller decides where that lands.
   */
  redirectTo: string | null;
}

// ---------------------------------------------------------------------------
// Signing in from a command line
// ---------------------------------------------------------------------------

export interface StartDeviceLoginResponse {
  /** The long secret the client keeps and never shows. */
  deviceCode: string;
  /** The short code the person reads and checks, like WXYZ-2345. */
  userCode: string;
  verificationUrl: string;
  expiresInSeconds: number;
  intervalSeconds: number;
}

export type DeviceLoginState = 'pending' | 'approved' | 'denied' | 'expired';

export interface DeviceTokenResponse {
  state: DeviceLoginState;
  /** Present only when the state is 'approved'. */
  token?: string;
  expiresAt?: string;
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export interface SessionEntry {
  id: string;
  label: string | null;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  /** True for the browser making the request. */
  isCurrent: boolean;
}

export interface ApiTokenEntry {
  id: string;
  label: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  deviceId?: string | null;
  os?: string | null;
  hostname?: string | null;
  clientName?: string | null;
}

/** A hosted assistant connected over MCP. Its credential is never re-shown. */
export interface McpConnectionEntry {
  id: string;
  label: string;
  kind: 'mcp';
  createdAt: string;
  lastSeenAt?: string | null;
  expiresAt?: string | null;
  deviceId?: string | null;
  os?: string | null;
  hostname?: string | null;
  clientName?: string | null;
}

export interface SessionsResponse {
  sessions: SessionEntry[];
  tokens: ApiTokenEntry[];
  mcpConnections: McpConnectionEntry[];
}

/** What minting an MCP token returns. The token appears here once, and never again. */
export interface MintedMcpToken {
  token: string;
  connectionId: string;
  label: string;
  expiresAt: string;
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

export type ThreadStatus = 'open' | 'resolved';

/** A comment about the artifact as a whole. */
export interface DocumentAnchor {
  kind: 'document';
}

/**
 * A comment about a passage.
 *
 * The three things together are what let a comment survive a re-publish: the
 * same text, under the same heading, at the same occurrence. Anything less and
 * a comment could reattach to different words after an edit.
 */
export interface TextAnchor {
  kind: 'text';
  /** The id of the heading it sits under. Null before the first heading. */
  headingId: string | null;
  /** The exact text that was selected. */
  snippet: string;
  /** Which occurrence of that text within the section, from zero. */
  occurrence: number;
}

/**
 * A comment about an element of an HTML artifact.
 *
 * HTML needs a different kind of anchor from Markdown. Rendered Markdown text is
 * near enough its own source, so a passage can be found by matching it. Rendered
 * HTML is not: tags, entities, text split across elements, anything drawn by
 * script. So an HTML comment holds an element, which is a thing an agent can
 * rewrite cleanly and which has a range in the source it edits.
 *
 * `snippet` is here, and is listed before the element fields on purpose. A
 * client written before this kind existed reads `snippet` for any anchor that is
 * not a document anchor. Keeping it filled means such a client shows the right
 * passage and merely ignores the rest, instead of printing "undefined".
 */
export interface ElementAnchor {
  kind: 'element';
  /** What the reader selected, or the element's own words. Never re-matched. */
  snippet: string;
  /** The element's id, when the page offers one worth trusting. */
  elementId: string | null;
  /** Child indices among element siblings, from the document element down. */
  path: string;
  tag: string;
  /** The element's words when it was last found. Used to verify a path match. */
  text: string;
}

/**
 * A comment about a block of a doc, and optionally a range of its text.
 *
 * Block ids are stable through every edit, so the thread stays on its block
 * however the words around it change. from/to are character offsets in the
 * block's text when the comment was made; they are a hint for highlighting,
 * and the snippet is what the thread was about.
 */
export interface BlockAnchor {
  kind: 'block';
  blockId: string;
  from: number | null;
  to: number | null;
  snippet: string;
}

/** A comment about one widget of a dashboard. Widget ids are stable, so it follows the widget. */
export interface WidgetAnchor {
  kind: 'widget';
  widgetId: string;
  /** The widget's title (or type and id) when the comment was made. */
  snippet: string;
}

/** A comment about one data point of a dashboard widget, by the point's key (a category, a date). */
export interface DatumAnchor {
  kind: 'datum';
  widgetId: string;
  key: string;
  snippet: string;
}

/** A comment about a slide of a deck, or one object on it. It follows the object when it moves. */
export interface SlideAnchor {
  kind: 'slide';
  /** The slide it was on when the comment was made. */
  slideId: string;
  /** The object, or null for the slide as a whole. */
  elementId: string | null;
  snippet: string;
}

export interface PdfPageInfo {
  page: number;
  width: number;
  height: number;
}

export interface PdfManifest {
  schema: 1;
  blobSha256: string;
  filename: string;
  sizeBytes: number;
  pageCount: number;
  hasTextLayer: boolean;
  pages: PdfPageInfo[];
  /** Bounded plain text extracted on upload for search and previews. */
  textPreview?: string;
}

export interface PdfAnchorRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A comment anchored to a text selection or an area/pin on a specific PDF page. */
export interface PdfAnchor {
  kind: 'pdf';
  /** 1-indexed page number. */
  page: number;
  /** 'text' for highlighted text selection, 'area' for a dropped pin or box. */
  mode: 'text' | 'area';
  /** Normalized 0..1 coordinates relative to the page width and height. */
  rects: PdfAnchorRect[];
  /** Highlighted quote, or a short label such as "Page 3 area". */
  snippet: string;
  prefix?: string;
  suffix?: string;
}

export type CommentAnchor = DocumentAnchor | TextAnchor | ElementAnchor | BlockAnchor | WidgetAnchor | DatumAnchor | SlideAnchor | PdfAnchor;

/** Who wrote a comment: a person, the server's AI, or a person's connected agent. */
export type CommentAuthorKind = 'user' | 'ai' | 'agent';

export interface CommentReaction {
  emoji: string;
  users: { id: string; name: string }[];
}

/**
 * Where a thread is with the AI. 'asked': the server's AI is answering.
 * 'waiting_agent': it waits for a person's connected agent to pick it up.
 */
export type ThreadAiState = 'none' | 'asked' | 'answered' | 'waiting_agent';

export interface CommentAuthor {
  id: string;
  email: string;
  displayName: string | null;
}

export interface Comment {
  id: string;
  threadId: string;
  /** Null when the author closed their account. Their words stay. */
  author: CommentAuthor | null;
  /** A placeholder rather than what was written, when deleted is true. */
  body: string;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  /** Absent from servers older than docs: read it as 'user'. */
  authorKind?: CommentAuthorKind;
  /** What to call an AI or agent author, such as "Claude Code". */
  authorLabel?: string | null;
  reactions?: CommentReaction[];
}

export interface CommentThread {
  id: string;
  artifactId: string;
  status: ThreadStatus;
  anchor: CommentAnchor;
  /**
   * True when a re-publish could no longer find the passage or element this was
   * about. Shown to the reader, because a comment that silently changes what it
   * is about is worse than one that admits it. The anchor itself is kept, so a
   * later version that restores the passage brings the thread back.
   */
  anchorLost: boolean;
  /**
   * True when an element's id held but the words under it changed. The thread
   * kept its place; what it is about may have moved underneath it.
   */
  anchorDrifted: boolean;
  createdAt: string;
  resolvedAt: string | null;
  /** Oldest first: the first one started the thread, the rest are replies. */
  comments: Comment[];
  /** Absent from servers older than docs. */
  ai?: { state: ThreadAiState; waitingFor: string | null; waitingForUserId: string | null };
}

export interface ListCommentsResponse {
  threads: CommentThread[];
}

export interface StartThreadRequest {
  body: string;
  /** Leave out for a comment about the whole document. */
  position?: {
    headingId: string | null;
    snippet: string;
    occurrence?: number;
  };
}
