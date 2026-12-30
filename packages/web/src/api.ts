/**
 * Talking to the server from the browser.
 *
 * The session lives in an HttpOnly cookie, so there is no token to carry here
 * and nothing on the page for script to leak. Every request just says "same
 * origin, send the cookie".
 *
 * The response shapes come from @open-artifact/shared, which the server imports
 * too, so the app and the server cannot drift apart without the compiler saying
 * so.
 */

import { appFetch } from './transport';
import type { ShareRole } from '@open-artifact/shared';
import type {
  CommentThread,
  Comment,
  CommentReaction,
  ThreadStatus,
  CurrentUser,
  SignInMethods,
  ArtifactSummary,
  ArtifactDetail,
  SessionsResponse,
  MintedMcpToken,
} from '@open-artifact/shared';

export type {
  CommentThread,
  Comment,
  CommentAnchor,
  ThreadStatus,
  CurrentUser,
  SignInMethods,
  ArtifactSummary,
  ArtifactDetail,
  SessionEntry,
  ApiTokenEntry as TokenEntry,
  McpConnectionEntry,
  MintedMcpToken,
  SessionsResponse,
} from '@open-artifact/shared';

export const FOLDER_ICONS = ['folder', 'flag', 'users', 'coin', 'code', 'book', 'star', 'rocket', 'bolt', 'heart'] as const;
export const FOLDER_COLORS = ['gray', 'blue', 'purple', 'green', 'orange', 'red', 'teal', 'pink'] as const;
export type FolderIcon = (typeof FOLDER_ICONS)[number];
export type FolderColor = (typeof FOLDER_COLORS)[number];

export interface FolderView {
  id: string;
  parentId: string | null;
  name: string;
  icon: FolderIcon | null;
  color: FolderColor | null;
  position: number;
  /** Shared with anybody. Sent with the listing only. */
  shared?: boolean;
}

export interface FolderInput {
  name: string;
  parentId: string | null;
  icon: FolderIcon | null;
  color: FolderColor | null;
  position: number;
}

export interface FolderListing {
  folders: FolderView[];
  /** Which of your folders each filed artifact is in. Unfiled artifacts are absent. */
  items: { artifactId: string; folderId: string; position: number }[];
}

export interface AssetView {
  id: string;
  artifactId: string;
  contentType: string;
  bytes: number;
  filename: string | null;
  inline: boolean;
  url: string;
  createdAt: string;
}

export interface ApiFailure {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(status: number, failure: ApiFailure) {
    super(failure.message);
    this.name = 'ApiError';
    this.status = status;
    this.code = failure.code;
    this.details = failure.details;
  }

  get isUnauthenticated(): boolean {
    return this.status === 401;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }

  /**
   * A public link that asks readers to verify their email first: what the gate
   * may show, which is never the content.
   */
  get readerGate(): ReaderGate | null {
    const details = this.details;
    if (this.status !== 403 || details?.verification !== 'required') return null;
    return {
      title: typeof details.title === 'string' ? details.title : 'A protected doc',
      ownerName: typeof details.ownerName === 'string' ? details.ownerName : null,
      domains: Array.isArray(details.domains) ? (details.domains as string[]) : [],
    };
  }

  /** A link that worked and has run out, as opposed to one that was never yours. */
  get isExpiredLink(): boolean {
    return this.status === 410 && this.code === 'gone';
  }

  /**
   * What the expired-link page needs, read off the refusal itself.
   *
   * It travels with the error because a second request for it would have to be
   * refused too. Everything here was already visible to this person while the
   * link worked.
   */
  get expiredLink(): ExpiredLink | null {
    if (!this.isExpiredLink) return null;
    const details = this.details ?? {};
    return {
      title: typeof details.title === 'string' ? details.title : null,
      ownerName: typeof details.ownerName === 'string' ? details.ownerName : null,
      ownerEmail: typeof details.ownerEmail === 'string' ? details.ownerEmail : null,
      expiredAt: typeof details.expiredAt === 'string' ? details.expiredAt : null,
      canRequestAccess: details.canRequestAccess === true,
    };
  }
}

export interface ExpiredLink {
  title: string | null;
  ownerName: string | null;
  ownerEmail: string | null;
  expiredAt: string | null;
  /** False for a signed-out reader, who has no account to file a request as. */
  canRequestAccess: boolean;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await appFetch(path, {
    ...init,
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  });

  if (response.status === 204) return undefined as T;

  if (!response.ok) {
    let failure: ApiFailure = { code: 'unknown', message: `Request failed (${response.status}).` };
    try {
      const body = (await response.json()) as { error?: ApiFailure };
      if (body.error) failure = body.error;
    } catch {
      // Not every failure carries a JSON body; a proxy in front of the instance
      // might not. The status alone still says something useful.
    }
    throw new ApiError(response.status, failure);
  }

  return (await response.json()) as T;
}

// ---------------------------------------------------------------------------
// Shapes specific to this app
// ---------------------------------------------------------------------------

/** An artifact somebody else shared, with enough about them to say who. */
export interface SharedArtifact extends ArtifactSummary {
  ownerName: string | null;
  ownerEmail: string | null;
  /**
   * What this reader may do. Only present on the by-slug response, which is the
   * one the viewer loads.
   */
  youMay?: { comment: boolean; edit: boolean; manage: boolean };
  /**
   * How to show it to this reader. `blockCopy` asks the page to discourage
   * copying, for a public reader of a link whose owner turned that on.
   */
  reading?: { protected: boolean; blockCopy: boolean };
}

/**
 * Where a comment is going. A passage for Markdown, an element for HTML —
 * rendered HTML text is not its source, so a comment on a page holds an element
 * rather than words.
 */
export type CommentPositionInput =
  | { headingId: string | null; snippet: string; occurrence: number }
  | { elementId: string | null; path: string }
  /** A doc: a block, and optionally a range of its text in characters. */
  | { blockId: string; from?: number | null; to?: number | null }
  /** A dashboard: a widget, and optionally one data point of it by its key. */
  | { widgetId: string; key?: string }
  /** A deck: a slide, and optionally one object on it. */
  | { slideId: string; elementId?: string }
  /** A PDF: a 1-indexed page with normalized highlight or area-pin rects. */
  | {
      pdfPage: number;
      mode: 'text' | 'area';
      rects: { x: number; y: number; w: number; h: number }[];
      snippet?: string;
      prefix?: string;
      suffix?: string;
    };

export interface AiStatus {
  available: boolean;
  usedToday: number;
  dailyLimit: number;
  /** May change the AI settings. */
  admin: boolean;
}

export interface AiSettingsView {
  hasKey: boolean;
  keyHint: string | null;
  keyFromEnvironment: boolean;
  model: string;
  userDailyLimit: number;
  instanceMonthlyLimit: number;
}

export interface VersionSummary {
  version: number;
  title: string;
  createdAt: string;
  reason: string | null;
  label: string | null;
  author: { id: string; name: string } | null;
  current: boolean;
}

export interface VersionDiff {
  from: number;
  to: number;
  parts: { kind: 'same' | 'added' | 'removed'; text: string }[];
}

/** What the server says an element anchor resolves to. */
export type AnchorPreview =
  | { found: false; reason: 'not-found' | 'no-source-position' | 'repeated-id' }
  | {
      found: true;
      tag: string;
      elementId: string | null;
      path: string;
      snippet: string;
      startLine: number | null;
      endLine: number | null;
      version: number;
    };

export interface PersonShare {
  id: string;
  email: string;
  /** True until that person has signed in with this address. */
  pending: boolean;
  role: ShareRole;
  createdAt: string;
}

export interface NotificationView {
  id: string;
  type:
    | 'share'
    | 'mention'
    | 'reply'
    | 'access-request'
    | 'comment'
    | 'suggestion'
    | 'assigned'
    | 'deleted'
    | 'permission-change';
  createdAt: string;
  read: boolean;
  actor: { email: string; displayName: string | null } | null;
  artifact: { id: string; slug: string; title: string } | null;
  threadId: string | null;
  /** A short line of what happened, written by the server. */
  summary: string;
}

export interface AccessRequest {
  id: string;
  artifactId: string;
  artifactTitle: string;
  email: string;
  createdAt: string;
}

export interface MentionCandidate {
  email: string;
  displayName: string | null;
  userId: string | null;
}

/** What the tags in a just-sent comment actually did. */
export interface MentionOutcome {
  /** Addresses that were told about it. */
  notified: string[];
  /** Addresses the document was newly shared with, because the owner named them. */
  shared: string[];
  /** Addresses waiting on the owner to let them in. */
  awaitingAccess: string[];
}

export interface SharingState {
  artifactId: string;
  isPublic: boolean;
  people: PersonShare[];
  domains: { id: string; domain: string; role: ShareRole; createdAt: string }[];
  /** When everybody but the owner loses access. Null means never. */
  expiresAt: string | null;
  /** For a public link: whether readers must verify their email first. */
  verification: {
    required: boolean;
    domains: string[];
    blockCopy: boolean;
    readerCount: number;
  };
  /** What connected agents may do to this doc. */
  aiEditMode: 'suggest' | 'direct';
  /** The artifact's workspace, and the role everybody in it gets (null: not shared with it). */
  workspace?: { id: string; name: string; role: ShareRole | null; allowPublic: boolean; members: number | null };
  /** Shared folders it sits in, whose access it inherits on top of its own. */
  sharedThroughFolders?: { id: string; name: string }[];
}

/** Who a folder is shared with. It shares every artifact its owner filed in it, at any depth. */
export interface FolderSharingState {
  folderId: string;
  name: string;
  isPublic: boolean;
  people: PersonShare[];
  domains: { id: string; domain: string; role: ShareRole; createdAt: string }[];
  expiresAt: string | null;
  workspace: { id: string; name: string; role: ShareRole | null; allowPublic: boolean; members: number | null };
  /** How many of your own artifacts it covers, at any depth. */
  artifactCount: number;
  /** Shared folders above it, whose access reaches in here too. */
  inheritedFrom: { id: string; name: string }[];
}

/** Folders other people shared with you, from the top of each shared tree down. */
export interface SharedFolderListing {
  folders: (FolderView & { ownerId: string; ownerName: string | null; ownerEmail: string | null })[];
  items: { artifactId: string; folderId: string; position: number }[];
  artifacts: SharedArtifact[];
}

// ---------------------------------------------------------------------------
// Workspaces, webhooks and host apps
// ---------------------------------------------------------------------------

export interface WorkspaceView {
  id: string;
  name: string;
  isDefault: boolean;
  allowPublic: boolean;
  defaultShareRole: ShareRole | null;
  autoJoinDomains: string[];
  role: 'member' | 'admin';
}

export interface WorkspaceMemberView {
  userId: string;
  email: string;
  name: string | null;
  role: 'member' | 'admin';
  hostId: string | null;
}

export interface WorkspaceInput {
  name?: string;
  allowPublic?: boolean;
  defaultShareRole?: ShareRole | null;
  autoJoinDomains?: string[];
}

export type TeamspaceRole = 'admin' | 'editor' | 'commenter' | 'viewer';

export interface TeamspaceView {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  icon: string | null;
  color: string | null;
  defaultRole: ShareRole;
  autoJoinDomain: string | null;
  allowPublic: boolean;
  role: TeamspaceRole;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TeamspaceFolderView {
  id: string;
  teamspaceId: string;
  parentId: string | null;
  name: string;
  icon: string | null;
  color: string | null;
  position: number;
}

export interface TeamspaceArtifactView {
  id: string;
  slug: string;
  ownerId: string;
  type: ArtifactSummary['type'];
  title: string;
  version: number;
  isPublic: number;
  teamspaceId: string;
  teamspaceFolderId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TeamspaceMemberView {
  id: string;
  email: string;
  userId: string | null;
  name: string | null;
  pending: boolean;
  role: TeamspaceRole;
  createdAt: string;
}

export interface TeamspaceListing {
  teamspaces: TeamspaceView[];
  folders: TeamspaceFolderView[];
  artifacts: TeamspaceArtifactView[];
}

export interface WorkspaceListing {
  current: string | null;
  canSwitch: boolean;
  workspaces: WorkspaceView[];
}

export const WEBHOOK_EVENTS = [
  'artifact.created',
  'artifact.updated',
  'artifact.deleted',
  'comment.created',
  'comment.mentioned',
  'share.changed',
  'data.refreshed',
  'dashboard.updated',
  'dashboard.refreshed',
] as const;

export interface WebhookEndpointView {
  id: string;
  workspaceId: string;
  url: string;
  events: string[];
  active: boolean;
  description: string | null;
  hostId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDeliveryView {
  id: string;
  endpointId: string;
  eventId: string;
  eventType: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  lastStatus: number | null;
  lastError: string | null;
  nextAttemptAt: string;
  createdAt: string;
  deliveredAt: string | null;
  payload: unknown;
}

export interface WebhookInput {
  url?: string;
  events?: string[];
  active?: boolean;
  description?: string | null;
}

export type HostRole = 'member' | 'admin';

export interface HostView {
  hostId: string;
  name: string;
  jwksUrl: string | null;
  publicKey: string | null;
  hasHs256Secret: boolean;
  allowedWorkspaces: string[];
  allowedOrigins: string[];
  dataEndpoint: string | null;
  scopes: string[];
  roleMap: Record<string, HostRole>;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface HostRegistry {
  hosts: HostView[];
  scopes: string[];
  workspaces: { id: string; name: string }[];
  allowHs256: boolean;
  audiences: { clientAssertion: string; launch: string; hostApi: string };
}

export interface HostInput {
  hostId?: string;
  name?: string;
  jwksUrl?: string | null;
  publicKey?: string | null;
  hs256Secret?: string | null;
  allowedWorkspaces?: string[];
  allowedOrigins?: string[];
  dataEndpoint?: string | null;
  scopes?: string[];
  roleMap?: Record<string, HostRole>;
  disabled?: boolean;
}

export interface SigningKeyView {
  kid: string;
  createdAt: string;
  retiredAt: string | null;
  current: boolean;
}

/** Somebody who verified their email to read a protected link. */
export interface VerifiedReader {
  email: string;
  verifiedAt: string;
  lastOpenedAt: string;
  openCount: number;
}

/** What a protected link tells a reader before they verify: never the content. */
export interface ReaderGate {
  title: string;
  ownerName: string | null;
  domains: string[];
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

/** A doc's place among other docs. */
export interface PageRef {
  id: string;
  slug: string;
  title: string;
  type: string;
  icon: string | null;
}

export type HeaderStyle = 'classic' | 'modern' | 'minimal';
export type PageFont = 'sans' | 'serif' | 'mono';

/** A letterhead across the top of the doc. */
export interface PageHeader {
  style: HeaderStyle;
  /** A logo stored on the doc (/api/assets/<id>), or null. */
  logo: string | null;
  name: string;
  tagline: string;
  /** One item per line: address, phone, email, website. */
  details: string;
  color: string;
}

export interface PageFooter {
  text: string;
  pageNumbers: boolean;
}

export interface PageSettings {
  fullWidth: boolean;
  smallText: boolean;
  font: PageFont;
  locked: boolean;
  /** 'page': drawn as a sheet of paper, and printed like a letter. */
  layout: 'doc' | 'page';
  header: PageHeader | null;
  footer: PageFooter | null;
  watermark: { text: string } | null;
}

/** A change to the page settings: header and footer merge over what is there. */
export type PageSettingsChange = Partial<Omit<PageSettings, 'header' | 'footer'>> & {
  header?: Partial<PageHeader> | null;
  footer?: Partial<PageFooter> | null;
};

/** A company's look, kept once and applied to docs. */
export interface Brand {
  id: string;
  name: string;
  tagline: string;
  address: string;
  contact: string;
  website: string;
  color: string;
  font: PageFont;
  headerStyle: HeaderStyle;
  footerText: string;
  watermarkText: string;
  logoUrl: string | null;
  shared: boolean;
  mine: boolean;
  canEdit: boolean;
  updatedAt: string;
}

export type BrandInput = Partial<Omit<Brand, 'id' | 'logoUrl' | 'mine' | 'canEdit' | 'updatedAt'>>;

export interface PageInfo {
  icon: string | null;
  settings: PageSettings;
  parent: PageRef | null;
  children: PageRef[];
  backlinks: PageRef[];
  updatedAt: string;
  updatedBy: { id: string; name: string } | null;
}

export interface SearchHit extends PageRef {
  snippet: string;
}

export const endpoints = {
  // --- Signing in ---
  me: () => api<CurrentUser>('/api/auth/me'),
  signInMethods: () => api<SignInMethods>('/api/auth/methods'),

  /** Sends a six-digit code. Answers the same way for every address. */
  requestCode: (email: string, redirectTo: string | null) =>
    api<{ sent: boolean }>('/api/auth/code', post({ email, redirectTo })),

  verifyCode: (email: string, code: string) =>
    api<{ redirectTo: string | null }>('/api/auth/verify-code', post({ email, code })),

  signOut: () => api<{ signedOut: boolean }>('/api/auth/sign-out', { method: 'POST' }),

  // --- Artifacts ---
  myArtifacts: () => api<{ artifacts: ArtifactSummary[] }>('/api/artifacts'),
  /** A new, empty doc owned by you, opened straight into the editor. */
  createDoc: (content = '') =>
    api<ArtifactDetail & { url: string }>('/api/artifacts', post({ type: 'doc', content })),

  // Pages: icon and settings, sub-pages, backlinks and search.
  page: (artifactId: string) => api<PageInfo>(`/api/artifacts/${artifactId}/page`),
  updatePage: (artifactId: string, input: { icon?: string | null; settings?: PageSettingsChange }) =>
    api<PageInfo>(`/api/artifacts/${artifactId}/page`, { method: 'PATCH', body: JSON.stringify(input) }),
  applyBrand: (artifactId: string, brandId: string) =>
    api<PageInfo>(`/api/artifacts/${artifactId}/page/brand`, post({ brandId })),

  // Brands: yours, and the ones shared with your workspace.
  brands: () => api<{ brands: Brand[] }>('/api/brands'),
  createBrand: (input: BrandInput & { name: string }) => api<Brand>('/api/brands', post(input)),
  updateBrand: (id: string, input: BrandInput) =>
    api<Brand>(`/api/brands/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deleteBrand: (id: string) => api<void>(`/api/brands/${id}`, { method: 'DELETE' }),
  setBrandLogo: (id: string, file: Blob) =>
    api<Brand>(`/api/brands/${id}/logo`, { method: 'PUT', body: file, headers: { 'Content-Type': 'application/octet-stream' } }),
  removeBrandLogo: (id: string) => api<Brand>(`/api/brands/${id}/logo`, { method: 'DELETE' }),
  createSubPage: (parentId: string, title?: string) =>
    api<PageRef & { url: string }>(`/api/artifacts/${parentId}/subpages`, post({ title })),
  pageTree: () => api<{ children: Record<string, PageRef[]> }>('/api/page-tree'),
  search: (query: string) => api<{ results: SearchHit[] }>(`/api/search?q=${encodeURIComponent(query)}`),

  // Folders: yours alone, and they grant nothing.
  folders: () => api<FolderListing>('/api/folders'),
  createFolder: (input: FolderInput & { name: string }) => api<FolderView>('/api/folders', post(input)),
  updateFolder: (id: string, input: Partial<FolderInput>) =>
    api<FolderView>(`/api/folders/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deleteFolder: (id: string) => api<void>(`/api/folders/${id}`, { method: 'DELETE' }),
  fileArtifact: (artifactId: string, folderId: string | null, position?: number) =>
    api<{ folderId: string | null }>(`/api/artifacts/${artifactId}/folder`, {
      method: 'PUT',
      body: JSON.stringify({ folderId, position }),
    }),

  // Sharing a folder shares every artifact you own and filed in it, at any depth.
  folderSharing: (folderId: string) => api<FolderSharingState>(`/api/folders/${folderId}/sharing`),
  shareFolderPerson: (folderId: string, email: string, role?: ShareRole) =>
    api<FolderSharingState>(`/api/folders/${folderId}/sharing/people`, post({ email, role })),
  unshareFolderPerson: (folderId: string, email: string) =>
    api<FolderSharingState>(`/api/folders/${folderId}/sharing/people/${encodeURIComponent(email)}`, { method: 'DELETE' }),
  shareFolderDomain: (folderId: string, domain: string, role?: ShareRole) =>
    api<FolderSharingState>(`/api/folders/${folderId}/sharing/domains`, post({ domain, role })),
  unshareFolderDomain: (folderId: string, domain: string) =>
    api<FolderSharingState>(`/api/folders/${folderId}/sharing/domains/${encodeURIComponent(domain)}`, { method: 'DELETE' }),
  shareFolderWithWorkspace: (folderId: string, role: ShareRole | null) =>
    api<FolderSharingState>(`/api/folders/${folderId}/sharing/workspace`, { method: 'PUT', body: JSON.stringify({ role }) }),
  setFolderPublic: (folderId: string, isPublic: boolean) =>
    api<FolderSharingState>(`/api/folders/${folderId}/sharing/public`, { method: 'PUT', body: JSON.stringify({ isPublic }) }),
  setFolderExpiry: (folderId: string, expiresIn: string) =>
    api<FolderSharingState>(`/api/folders/${folderId}/sharing/expiry`, { method: 'PUT', body: JSON.stringify({ expiresIn }) }),
  sharedFolders: () => api<SharedFolderListing>('/api/shared-folders'),

  // Sharing a Teamspace folder with external people, domains, or public links.
  teamspaceFolderSharing: (teamspaceId: string, folderId: string) =>
    api<FolderSharingState>(`/api/teamspaces/${teamspaceId}/folders/${folderId}/sharing`),
  shareTeamspaceFolderPerson: (teamspaceId: string, folderId: string, email: string, role?: ShareRole) =>
    api<FolderSharingState>(`/api/teamspaces/${teamspaceId}/folders/${folderId}/sharing/people`, post({ email, role })),
  unshareTeamspaceFolderPerson: (teamspaceId: string, folderId: string, email: string) =>
    api<FolderSharingState>(
      `/api/teamspaces/${teamspaceId}/folders/${folderId}/sharing/people/${encodeURIComponent(email)}`,
      { method: 'DELETE' },
    ),
  shareTeamspaceFolderDomain: (teamspaceId: string, folderId: string, domain: string, role?: ShareRole) =>
    api<FolderSharingState>(`/api/teamspaces/${teamspaceId}/folders/${folderId}/sharing/domains`, post({ domain, role })),
  unshareTeamspaceFolderDomain: (teamspaceId: string, folderId: string, domain: string) =>
    api<FolderSharingState>(
      `/api/teamspaces/${teamspaceId}/folders/${folderId}/sharing/domains/${encodeURIComponent(domain)}`,
      { method: 'DELETE' },
    ),
  setTeamspaceFolderPublic: (teamspaceId: string, folderId: string, isPublic: boolean) =>
    api<FolderSharingState>(`/api/teamspaces/${teamspaceId}/folders/${folderId}/sharing/public`, {
      method: 'PUT',
      body: JSON.stringify({ isPublic }),
    }),
  setTeamspaceFolderExpiry: (teamspaceId: string, folderId: string, expiresIn: string) =>
    api<FolderSharingState>(`/api/teamspaces/${teamspaceId}/folders/${folderId}/sharing/expiry`, {
      method: 'PUT',
      body: JSON.stringify({ expiresIn }),
    }),

  /** Uploads a file to an artifact you can edit. The type is worked out from its bytes. */
  uploadAsset: async (artifactId: string, file: Blob, filename: string): Promise<AssetView> => {
    const response = await appFetch(
      `/api/artifacts/${artifactId}/assets?filename=${encodeURIComponent(filename)}`,
      { method: 'POST', body: file },
    );
    if (!response.ok) {
      let failure: ApiFailure = { code: 'unknown', message: `Upload failed (${response.status}).` };
      try {
        const body = (await response.json()) as { error?: ApiFailure };
        if (body.error) failure = body.error;
      } catch {
        // No JSON body; the status says enough.
      }
      throw new ApiError(response.status, failure);
    }
    return (await response.json()) as AssetView;
  },
  sharedWithMe: () => api<{ artifacts: SharedArtifact[] }>('/api/shared-with-me'),

  /** The viewer has a slug from the URL, not an id. */
  /** One artifact by id, for a link card in a doc. */
  artifactById: (id: string) => api<ArtifactDetail>(`/api/artifacts/${id}`),
  artifactBySlug: (slug: string) =>
    api<SharedArtifact>(`/api/artifacts/by-slug/${encodeURIComponent(slug)}?fields=meta`),

  deleteArtifact: (id: string) =>
    api<void>(`/api/artifacts/${id}?confirm=true`, { method: 'DELETE' }),

  /**
   * The artifact's own Markdown, which the editor needs to slice. The viewer
   * shows the rendered form; this is the source behind it.
   */
  artifactSource: (id: string) => api<ArtifactDetail>(`/api/artifacts/${id}`),

  /**
   * Replace the content. `baseVersion` is the version the caller last read; the
   * server refuses with `version_conflict` if the artifact moved on, rather than
   * overwriting somebody else's change.
   */
  updateArtifact: (id: string, content: string, baseVersion: number) =>
    api<ArtifactDetail>(`/api/artifacts/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ content, baseVersion }),
    }),

  /** Star or unstar an artifact for yourself. Both return the state afterwards. */
  starArtifact: (id: string) =>
    api<{ starred: boolean }>(`/api/artifacts/${id}/star`, { method: 'PUT' }),
  unstarArtifact: (id: string) =>
    api<{ starred: boolean }>(`/api/artifacts/${id}/star`, { method: 'DELETE' }),

  // --- Sharing ---
  sharing: (id: string) => api<SharingState>(`/api/artifacts/${id}/sharing`),

  // Protected links: readers verify their email before anything is sent.
  setVerification: (id: string, input: { required?: boolean; domains?: string[]; blockCopy?: boolean }) =>
    api<SharingState>(`/api/artifacts/${id}/sharing/verification`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  setAiEditMode: (id: string, mode: 'suggest' | 'direct') =>
    api<SharingState>(`/api/artifacts/${id}/sharing/ai`, { method: 'PUT', body: JSON.stringify({ mode }) }),
  verifiedReaders: (id: string) => api<{ readers: VerifiedReader[] }>(`/api/artifacts/${id}/sharing/readers`),
  requestReaderCode: (slug: string, email: string) =>
    api<{ sent: boolean; expiresInMinutes: number }>(`/api/artifacts/by-slug/${slug}/reader/code`, post({ email })),
  verifyReader: (slug: string, email: string, code: string) =>
    api<{ verified: boolean }>(`/api/artifacts/by-slug/${slug}/reader/verify`, post({ email, code })),

  /** Sharing again with a different role changes the role. */
  sharePerson: (id: string, email: string, role?: ShareRole) =>
    api<SharingState>(`/api/artifacts/${id}/sharing/people`, post({ email, role })),

  unsharePerson: (id: string, email: string) =>
    api<SharingState>(`/api/artifacts/${id}/sharing/people/${encodeURIComponent(email)}`, {
      method: 'DELETE',
    }),

  shareDomain: (id: string, domain: string, role?: ShareRole) =>
    api<SharingState>(`/api/artifacts/${id}/sharing/domains`, post({ domain, role })),

  unshareDomain: (id: string, domain: string) =>
    api<SharingState>(`/api/artifacts/${id}/sharing/domains/${encodeURIComponent(domain)}`, {
      method: 'DELETE',
    }),

  setPublic: (id: string, isPublic: boolean) =>
    api<SharingState>(`/api/artifacts/${id}/sharing/public`, {
      method: 'PUT',
      body: JSON.stringify({ isPublic }),
    }),

  /** `expiresIn` is a duration like '24h' or '30d', or 'forever'. Never a date. */
  setExpiry: (id: string, expiresIn: string) =>
    api<SharingState>(`/api/artifacts/${id}/sharing/expiry`, {
      method: 'PUT',
      body: JSON.stringify({ expiresIn }),
    }),

  /** Asks the owner to bring an expired link back. Only works if it expired for you. */
  requestAccessAgain: (slug: string) =>
    api<{ requested: boolean; alreadyPending: boolean }>(
      `/api/artifacts/by-slug/${encodeURIComponent(slug)}/access-request`,
      { method: 'POST' },
    ),

  // --- Comments ---
  comments: (artifactId: string, options: { status?: ThreadStatus; since?: string } = {}) => {
    const query = new URLSearchParams();
    if (options.status) query.set('status', options.status);
    if (options.since) query.set('since', options.since);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return api<{ threads: CommentThread[] }>(`/api/artifacts/${artifactId}/comments${suffix}`);
  },

  /** Leave out the position for a comment about the whole document. */
  startThread: (
    artifactId: string,
    body: string,
    position?: CommentPositionInput,
    /**
     * The version the reader was looking at. A positioned comment written while
     * a new version was landing is refused rather than anchored to text that is
     * already gone.
     */
    baseVersion?: number,
  ) =>
    api<CommentThread & { mentions: MentionOutcome }>(
      `/api/artifacts/${artifactId}/comments`,
      post({ body, position, baseVersion }),
    ),

  /**
   * What an element in an HTML artifact resolves to, from the stored source.
   *
   * The frame says which element; it never says what the element contains. The
   * app asks here and shows this answer, so nothing a stranger's page sent is
   * ever drawn in the app's own chrome.
   */
  anchorPreview: (artifactId: string, target: { elementId: string | null; path: string; tag?: string; nearest?: boolean }) =>
    api<AnchorPreview>(`/api/artifacts/${artifactId}/anchor-preview`, post(target)),

  replyToThread: (threadId: string, body: string) =>
    api<Comment & { mentions: MentionOutcome }>(
      `/api/comments/threads/${threadId}/replies`,
      post({ body }),
    ),

  setThreadStatus: (threadId: string, status: ThreadStatus) =>
    api<CommentThread>(`/api/comments/threads/${threadId}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status }),
    }),

  editComment: (commentId: string, body: string) =>
    api<Comment>(`/api/comments/${commentId}`, { method: 'PUT', body: JSON.stringify({ body }) }),

  deleteComment: (commentId: string) =>
    api<{ threadDeleted: boolean }>(`/api/comments/${commentId}`, { method: 'DELETE' }),

  react: (commentId: string, emoji: string, on: boolean) =>
    api<{ reactions: CommentReaction[] }>(`/api/comments/${commentId}/reactions`, {
      method: 'PUT',
      body: JSON.stringify({ emoji, on }),
    }),

  /** "ai": the server's AI answers in the thread. "agent": it waits for your connected agent. */
  askOnThread: (threadId: string, to: 'ai' | 'agent') =>
    api<CommentThread>(`/api/comments/threads/${threadId}/ai`, post({ to })),

  // --- The server's AI ---
  aiStatus: () => api<AiStatus>('/api/ai/status'),

  askAi: (
    artifactId: string,
    request: { action: string; prompt?: string; selection?: string; tone?: string; language?: string },
  ) => api<{ markdown: string }>(`/api/artifacts/${artifactId}/ai/ask`, post(request)),

  aiSettings: () => api<AiSettingsView>('/api/admin/ai'),

  saveAiSettings: (
    change: Partial<{ apiKey: string | null; model: string; userDailyLimit: number; instanceMonthlyLimit: number }>,
  ) => api<AiSettingsView>('/api/admin/ai', { method: 'PUT', body: JSON.stringify(change) }),

  // --- Teamspaces ---
  teamspaces: () => api<TeamspaceListing>('/api/teamspaces'),
  createTeamspace: (input: {
    name: string;
    description?: string;
    icon?: string | null;
    color?: string | null;
    defaultRole?: ShareRole;
    autoJoinDomain?: string | null;
    allowPublic?: boolean;
    members?: { email: string; role: TeamspaceRole }[];
  }) => api<TeamspaceView>('/api/teamspaces', post(input)),
  updateTeamspace: (
    teamspaceId: string,
    input: Partial<{
      name: string;
      description: string;
      icon: string | null;
      color: string | null;
      defaultRole: ShareRole;
      autoJoinDomain: string | null;
      allowPublic: boolean;
    }>,
  ) =>
    api<TeamspaceView>(`/api/teamspaces/${teamspaceId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  deleteTeamspace: (teamspaceId: string) =>
    api<void>(`/api/teamspaces/${teamspaceId}`, { method: 'DELETE' }),
  teamspaceMembers: (teamspaceId: string) =>
    api<{ teamspaceId: string; members: TeamspaceMemberView[] }>(`/api/teamspaces/${teamspaceId}/members`),
  addTeamspaceMember: (teamspaceId: string, email: string, role: TeamspaceRole = 'editor') =>
    api<{ teamspaceId: string; member: TeamspaceMemberView; members: TeamspaceMemberView[] }>(
      `/api/teamspaces/${teamspaceId}/members`,
      post({ email, role }),
    ),
  updateTeamspaceMemberRole: (teamspaceId: string, memberId: string, role: TeamspaceRole) =>
    api<{ teamspaceId: string; members: TeamspaceMemberView[] }>(
      `/api/teamspaces/${teamspaceId}/members/${memberId}`,
      { method: 'PUT', body: JSON.stringify({ role }) },
    ),
  removeTeamspaceMember: (teamspaceId: string, memberId: string) =>
    api<{ teamspaceId: string; members: TeamspaceMemberView[] }>(
      `/api/teamspaces/${teamspaceId}/members/${memberId}`,
      { method: 'DELETE' },
    ),
  createTeamspaceFolder: (teamspaceId: string, input: { name: string; parentId?: string | null }) =>
    api<TeamspaceFolderView>(`/api/teamspaces/${teamspaceId}/folders`, post(input)),
  updateTeamspaceFolder: (
    teamspaceId: string,
    folderId: string,
    input: { name?: string; parentId?: string | null; position?: number },
  ) =>
    api<TeamspaceFolderView>(`/api/teamspaces/${teamspaceId}/folders/${folderId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  deleteTeamspaceFolder: (teamspaceId: string, folderId: string) =>
    api<void>(`/api/teamspaces/${teamspaceId}/folders/${folderId}`, { method: 'DELETE' }),
  moveTeamspaceFolder: (
    teamspaceId: string,
    folderId: string,
    targetTeamspaceId: string | null,
    targetParentId?: string | null,
  ) =>
    api<{ teamspaceId: string | null; folderId: string; movedArtifacts: number }>(
      `/api/teamspaces/${teamspaceId}/folders/${folderId}/move`,
      post({ targetTeamspaceId, targetParentId: targetParentId ?? null }),
    ),
  movePersonalFolderToTeamspace: (folderId: string, teamspaceId: string, parentFolderId?: string | null) =>
    api<{ folder: TeamspaceFolderView; movedArtifacts: number }>(
      `/api/folders/${folderId}/move-to-teamspace`,
      post({ teamspaceId, parentFolderId: parentFolderId ?? null }),
    ),
  moveArtifactToTeamspace: (artifactId: string, teamspaceId: string | null, folderId?: string | null) =>
    api<{ artifactId: string; teamspaceId: string | null; teamspaceFolderId: string | null }>(
      `/api/artifacts/${artifactId}/teamspace`,
      { method: 'PUT', body: JSON.stringify({ teamspaceId, folderId: folderId ?? null }) },
    ),
  createArtifactInTeamspace: (input: {
    type: ArtifactSummary['type'];
    content: string;
    title?: string;
    teamspaceId: string;
    teamspaceFolderId?: string | null;
  }) => api<ArtifactDetail>('/api/artifacts', post(input)),

  // --- Workspaces ---
  workspaces: () => api<WorkspaceListing>('/api/workspaces'),
  createWorkspace: (input: WorkspaceInput & { name: string }) =>
    api<WorkspaceView>('/api/workspaces', post(input)),
  updateWorkspace: (workspaceId: string, input: WorkspaceInput) =>
    api<WorkspaceView>(`/api/workspaces/${workspaceId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  workspaceMembers: (workspaceId: string) =>
    api<{ workspaceId: string; members: WorkspaceMemberView[] }>(`/api/workspaces/${workspaceId}/members`),
  addWorkspaceMember: (workspaceId: string, email: string, role: 'member' | 'admin' = 'member') =>
    api<{ workspaceId: string; members: WorkspaceMemberView[] }>(`/api/workspaces/${workspaceId}/members`, post({ email, role })),
  updateWorkspaceMemberRole: (workspaceId: string, userId: string, role: 'member' | 'admin') =>
    api<{ workspaceId: string; members: WorkspaceMemberView[] }>(`/api/workspaces/${workspaceId}/members/${userId}`, {
      method: 'PUT',
      body: JSON.stringify({ role }),
    }),
  removeWorkspaceMember: (workspaceId: string, userId: string) =>
    api<{ workspaceId: string; members: WorkspaceMemberView[] }>(`/api/workspaces/${workspaceId}/members/${userId}`, {
      method: 'DELETE',
    }),
  switchWorkspace: (workspaceId: string) =>
    api<{ current: string; workspaces: WorkspaceView[] }>('/api/workspaces/current', {
      method: 'PUT',
      body: JSON.stringify({ workspaceId }),
    }),
  shareWithWorkspace: (artifactId: string, role: ShareRole | null) =>
    api<SharingState>(`/api/artifacts/${artifactId}/sharing/workspace`, {
      method: 'PUT',
      body: JSON.stringify({ role }),
    }),
  shareCandidates: (artifactId: string, q = '') =>
    api<{ people: { email: string; name: string | null }[] }>(
      `/api/artifacts/${artifactId}/sharing/candidates?q=${encodeURIComponent(q)}`,
    ),

  // --- Workspace webhooks (workspace admins) ---
  webhooks: (workspaceId: string) =>
    api<{ endpoints: WebhookEndpointView[] }>(`/api/workspaces/${workspaceId}/webhooks`),
  createWebhook: (workspaceId: string, input: WebhookInput) =>
    api<{ endpoint: WebhookEndpointView; secret: string }>(`/api/workspaces/${workspaceId}/webhooks`, post(input)),
  updateWebhook: (workspaceId: string, endpointId: string, input: WebhookInput) =>
    api<WebhookEndpointView>(`/api/workspaces/${workspaceId}/webhooks/${endpointId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  deleteWebhook: (workspaceId: string, endpointId: string) =>
    api<void>(`/api/workspaces/${workspaceId}/webhooks/${endpointId}`, { method: 'DELETE' }),
  rotateWebhookSecret: (workspaceId: string, endpointId: string) =>
    api<{ endpoint: WebhookEndpointView; secret: string }>(
      `/api/workspaces/${workspaceId}/webhooks/${endpointId}/rotate-secret`,
      { method: 'POST' },
    ),
  webhookDeliveries: (workspaceId: string, options: { endpointId?: string; limit?: number } = {}) => {
    const query = new URLSearchParams();
    if (options.endpointId) query.set('endpointId', options.endpointId);
    if (options.limit) query.set('limit', String(options.limit));
    const suffix = query.toString() ? `?${query}` : '';
    return api<{ deliveries: WebhookDeliveryView[] }>(`/api/workspaces/${workspaceId}/webhooks/deliveries${suffix}`);
  },
  retryWebhookDelivery: (workspaceId: string, deliveryId: string) =>
    api<WebhookDeliveryView>(`/api/workspaces/${workspaceId}/webhooks/deliveries/${deliveryId}/retry`, {
      method: 'POST',
    }),

  // --- Host apps (instance admins) ---
  hosts: () => api<HostRegistry>('/api/admin/hosts'),
  createHost: (input: HostInput) => api<HostView>('/api/admin/hosts', post(input)),
  updateHost: (hostId: string, input: HostInput) =>
    api<HostView>(`/api/admin/hosts/${encodeURIComponent(hostId)}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deleteHost: (hostId: string) => api<void>(`/api/admin/hosts/${encodeURIComponent(hostId)}`, { method: 'DELETE' }),
  signingKeys: () => api<{ keys: SigningKeyView[] }>('/api/admin/signing-keys'),
  rotateSigningKey: () =>
    api<{ kid: string; retired: string[]; keys: SigningKeyView[] }>('/api/admin/signing-keys/rotate', { method: 'POST' }),

  // --- Version history ---
  versions: (artifactId: string) =>
    api<{ versions: VersionSummary[] }>(`/api/artifacts/${artifactId}/versions`),

  version: (artifactId: string, version: number) =>
    api<{ version: number; title: string; content: string }>(`/api/artifacts/${artifactId}/versions/${version}`),

  versionDiff: (artifactId: string, from: number, to: number) =>
    api<VersionDiff>(`/api/artifacts/${artifactId}/versions/${from}/diff/${to}`),

  saveVersion: (artifactId: string, label: string) =>
    api<VersionSummary>(`/api/artifacts/${artifactId}/versions`, post({ label })),

  restoreVersion: (artifactId: string, version: number) =>
    api<VersionSummary>(`/api/artifacts/${artifactId}/versions/${version}/restore`, post({})),

  // --- Notifications ---
  notifications: () =>
    api<{ notifications: NotificationView[]; unread: number }>('/api/notifications'),

  markNotificationRead: (id: string) =>
    api<void>(`/api/notifications/${id}/read`, { method: 'POST' }),

  markNotificationsBatchRead: (ids: string[]) =>
    api<{ marked: number }>('/api/notifications/read-batch', post({ ids })),

  markAllNotificationsRead: () =>
    api<{ marked: number }>('/api/notifications/read-all', { method: 'POST' }),

  accessRequests: () => api<{ requests: AccessRequest[] }>('/api/access-requests'),

  decideAccessRequest: (id: string, grant: boolean) =>
    api<{ granted: boolean }>(`/api/access-requests/${id}/decide`, post({ grant })),

  mentionCandidates: (artifactId: string) =>
    api<{ candidates: MentionCandidate[] }>(`/api/artifacts/${artifactId}/mention-candidates`),

  /** Closes the account. Deliberately unforgiving: there is no undo. */
  deleteAccount: () => api<void>('/api/auth/account?confirm=true', { method: 'DELETE' }),

  // --- Sessions ---
  sessions: () => api<SessionsResponse>('/api/auth/sessions'),
  revokeSession: (id: string) => api<void>(`/api/auth/sessions/${id}`, { method: 'DELETE' }),
  revokeToken: (id: string) => api<void>(`/api/auth/tokens/${id}`, { method: 'DELETE' }),

  // --- Hosted assistants (MCP) ---
  mintMcpToken: (label: string) => api<MintedMcpToken>('/api/auth/mcp-tokens', post({ label })),
  revokeMcpConnection: (id: string) =>
    api<void>(`/api/auth/mcp-connections/${id}`, { method: 'DELETE' }),
};
