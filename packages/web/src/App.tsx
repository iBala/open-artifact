/**
 * The app shell: work out who is signed in, then show them the right thing.
 *
 * Deciding that takes one request, and until it comes back nothing is drawn. A
 * sign-in screen that flashes up and vanishes for somebody who was already
 * signed in is worse than a beat of stillness.
 *
 * The sidebar's contents are loaded here rather than inside the sidebar, because
 * the dashboard shows the same two lists. Loading them once means opening an
 * artifact from the sidebar does not refetch what is already on screen.
 */

import { useEffect, useState, useCallback, createContext, useContext, lazy, Suspense } from 'react';
import { stripBase } from './base-path';
import {
  endpoints,
  ApiError,
  type CurrentUser,
  type ArtifactSummary,
  type SharedArtifact,
  type ExpiredLink,
} from './api.js';
import { Router, useRouter } from './router.jsx';
import { Artifact, PublicArtifact, ExpiredArtifact } from './pages/Artifact.jsx';
import type { ReaderGate as ReaderGateInfo } from './api.js';
import { Home } from './pages/Home.jsx';
import { AppFrame } from './components/Sidebar.jsx';
import { StarsProvider, useStars } from './stars.jsx';
import { FoldersProvider } from './components/folders/FoldersProvider.jsx';
import { NewDocHost } from './templates/NewDocHost.js';
import { NewDeckHost } from './components/folders/new-deck.js';
import { safeDecode } from './doc/safe-urls';

const SignIn = lazy(() => import('./pages/SignIn.jsx').then((m) => ({ default: m.SignIn })));
const ComparePage = lazy(() => import('./pages/Compare.jsx').then((m) => ({ default: m.ComparePage })));
const Unfiled = lazy(() => import('./pages/Unfiled.jsx').then((m) => ({ default: m.Unfiled })));
const FolderViewPage = lazy(() => import('./pages/FolderView.jsx').then((m) => ({ default: m.FolderViewPage })));
const Sessions = lazy(() => import('./pages/Sessions.jsx').then((m) => ({ default: m.Sessions })));
const Brands = lazy(() => import('./pages/Brands.jsx').then((m) => ({ default: m.Brands })));
const NotFound = lazy(() => import('./pages/NotFound.jsx').then((m) => ({ default: m.NotFound })));
const ReaderGate = lazy(() => import('./components/share/ReaderGate.js').then((m) => ({ default: m.ReaderGate })));

interface Account {
  user: CurrentUser;
  signOut: () => Promise<void>;
}

const AccountContext = createContext<Account | null>(null);

export function useAccount(): Account {
  const account = useContext(AccountContext);
  if (!account) throw new Error('useAccount was called outside a signed-in screen');
  return account;
}

type Status = 'checking' | 'signed-in' | 'signed-out';

export function App() {
  // The embed view stands alone: no shell, no sign-in screen, its own chunk.
  const embedId = embedIdOf(stripBase(window.location.pathname));
  if (embedId !== null) {
    return (
      <Suspense fallback={null}>
        <EmbedScreen id={embedId} />
      </Suspense>
    );
  }
  return (
    <Router>
      <Shell />
    </Router>
  );
}

const EmbedScreen = lazy(() => import('./embed/EmbedScreen.js'));

/** The id in /embed/<id>; kept here so the shell needn't load the embed chunk to ask. */
function embedIdOf(path: string): string | null {
  const match = /^\/embed\/([^/]+)\/?$/.exec(path);
  return match?.[1] ? safeDecode(match[1]) : null;
}

function Shell() {
  const [status, setStatus] = useState<Status>('checking');
  const [user, setUser] = useState<CurrentUser | null>(null);
  const { path, search, navigate } = useRouter();

  useEffect(() => {
    endpoints
      .me()
      .then((me) => {
        setUser(me);
        setStatus('signed-in');
      })
      .catch((error: unknown) => {
        // Anything other than "not signed in" means the server is unwell, but
        // the sign-in screen is the only one that works without an account, so
        // it is where we land either way.
        void (error instanceof ApiError);
        setStatus('signed-out');
      });
  }, []);

  const compareMatch = /^\/compare(?:\/([^/]+))?\/?$/.exec(path);
  if (compareMatch) {
    const slug = compareMatch[1] ? safeDecode(compareMatch[1]) : null;
    return (
      <Suspense fallback={<div className="min-h-dvh" />}>
        <ComparePage slug={slug} signedIn={status === 'signed-in' && user !== null} />
      </Suspense>
    );
  }

  if (status === 'checking') {
    // Deliberately blank. Anything here would flash for the fraction of a
    // second the check takes, which is worse than nothing.
    return <div className="min-h-dvh" />;
  }

  if (status === 'signed-out' || !user) {
    // Where they were trying to get to, so signing in takes them there rather
    // than dropping them on the home page.
    const redirectTo =
      search.get('redirectTo') ?? (path === '/' || path === '/login' ? null : path);
    return <SignedOut path={path} redirectTo={redirectTo} />;
  }

  const account: Account = {
    user,
    signOut: async () => {
      await endpoints.signOut().catch(() => undefined);
      setUser(null);
      setStatus('signed-out');
      navigate('/', { replace: true });
    },
  };

  return (
    <AccountContext.Provider value={account}>
      <StarsProvider>
        <FoldersProvider>
          <SignedIn path={path} />
          <NewDocHost />
          <NewDeckHost />
        </FoldersProvider>
      </StarsProvider>
    </AccountContext.Provider>
  );
}

function SignedIn({ path }: { path: string }) {
  const [mine, setMine] = useState<ArtifactSummary[]>([]);
  const [shared, setShared] = useState<SharedArtifact[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const stars = useStars();

  const load = useCallback(() => {
    setFailed(false);
    setLoading(true);

    Promise.all([endpoints.myArtifacts(), endpoints.sharedWithMe()])
      .then(([owned, sharedWithMe]) => {
        setMine(owned.artifacts);
        setShared(sharedWithMe.artifacts);
        // Bring the shared star state into line with what the server just said.
        stars.reconcile(
          [...owned.artifacts, ...sharedWithMe.artifacts].map((artifact) => ({
            id: artifact.id,
            starred: artifact.starred ?? false,
          })),
        );
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [stars]);

  useEffect(load, [load]);

  // A doc made by a template or an import, from anywhere, shows up in the lists.
  useEffect(() => {
    const onTitle = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; title: string }>).detail;
      if (!detail?.id || !detail.title) return;
      const patch = <T extends { id: string; title: string }>(list: T[]) =>
        list.some((item) => item.id === detail.id && item.title !== detail.title)
          ? list.map((item) => (item.id === detail.id ? { ...item, title: detail.title } : item))
          : list;
      setMine(patch);
      setShared(patch);
    };
    window.addEventListener('oa:artifacts-changed', load);
    window.addEventListener('oa:artifact-title', onTitle);
    return () => {
      window.removeEventListener('oa:artifacts-changed', load);
      window.removeEventListener('oa:artifact-title', onTitle);
    };
  }, [load]);

  const artifactSlug = path.startsWith('/a/') ? safeDecode(path.slice(3)) : null;
  const personalFolderMatch = /^\/folder\/([^/]+)\/?$/.exec(path);
  const teamspaceFolderMatch = /^\/teamspace\/([^/]+)\/folder\/([^/]+)\/?$/.exec(path);
  const teamspaceRootMatch = /^\/teamspace\/([^/]+)\/?$/.exec(path);
  const folderTarget = personalFolderMatch?.[1]
    ? ({ kind: 'personal', folderId: safeDecode(personalFolderMatch[1]) } as const)
    : teamspaceFolderMatch?.[1] && teamspaceFolderMatch[2]
      ? ({
          kind: 'teamspace',
          teamspaceId: safeDecode(teamspaceFolderMatch[1]),
          folderId: safeDecode(teamspaceFolderMatch[2]),
        } as const)
      : teamspaceRootMatch?.[1]
        ? ({
            kind: 'teamspace',
            teamspaceId: safeDecode(teamspaceRootMatch[1]),
            folderId: null,
          } as const)
        : null;

  return (
    <AppFrame data={{ mine, shared, loading, refresh: load }} focusMode={artifactSlug !== null}>
      <Suspense fallback={null}>
        {artifactSlug !== null ? (
          <Artifact slug={artifactSlug} />
        ) : path === '/' || path === '/login' ? (
          <Home mine={mine} shared={shared} loading={loading} failed={failed} onRetry={load} />
        ) : path === '/unfiled' ? (
          <Unfiled mine={mine} loading={loading} onRefresh={load} />
        ) : folderTarget !== null ? (
          <FolderViewPage
            target={folderTarget}
            mine={mine}
            shared={shared}
            loading={loading}
            onRefresh={load}
          />
        ) : path === '/settings/sessions' ? (
          <Sessions />
        ) : path === '/settings/brands' ? (
          <Brands />
        ) : (
          <NotFound />
        )}
      </Suspense>
    </AppFrame>
  );
}

/**
 * Somebody with no account.
 *
 * If they are looking at an artifact, it might be public, in which case they
 * should simply read it: asking somebody to sign in to see something they are
 * already allowed to see is how you lose them. So the artifact is tried first,
 * and the sign-in wall is what happens when it comes back as nothing.
 *
 * That request answers identically for a private artifact and one that does not
 * exist, so trying it first gives nothing away.
 */
function SignedOut({ path, redirectTo }: { path: string; redirectTo: string | null }) {
  const slug = path.startsWith('/a/') ? safeDecode(path.slice(3)) : null;

  const [artifact, setArtifact] = useState<SharedArtifact | null>(null);
  const [expired, setExpired] = useState<ExpiredLink | null>(null);
  const [gate, setGate] = useState<ReaderGateInfo | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [checked, setChecked] = useState(slug === null);
  const [wantsToSignIn, setWantsToSignIn] = useState(false);

  useEffect(() => {
    if (slug === null) return;
    // A different link starts from nothing: what the last one said about
    // itself (expired, protected, its content) is not true of this one.
    let current = true;
    setArtifact(null);
    setExpired(null);
    setGate(null);
    setChecked(false);

    endpoints
      .artifactBySlug(slug)
      .then((found) => {
        if (current) setArtifact(found);
      })
      .catch((error: unknown) => {
        if (!current) return;
        // A public link that has run out. Sending them to the sign-in wall
        // instead would be telling them to get an account to fix something an
        // account cannot fix.
        if (error instanceof ApiError) {
          setExpired(error.expiredLink);
          // A protected link: verify an address here, no account needed.
          setGate(error.readerGate);
        }
      })
      .finally(() => {
        if (current) setChecked(true);
      });
    return () => {
      current = false;
    };
  }, [slug, attempt]);

  // Same reasoning as the shell above: nothing is drawn until we know, because a
  // sign-in wall that flashes over a public document is worse than a still page.
  if (!checked) return <div className="min-h-dvh" />;

  if (expired && slug && !wantsToSignIn) {
    return (
      <div className="flex min-h-dvh flex-col">
        <ExpiredArtifact slug={slug} expired={expired} />
      </div>
    );
  }

  if (gate && slug && !wantsToSignIn) {
    return (
      <Suspense fallback={<div className="min-h-dvh" />}>
        <ReaderGate
          slug={slug}
          gate={gate}
          onVerified={() => {
            setGate(null);
            setAttempt((n) => n + 1);
          }}
        />
      </Suspense>
    );
  }

  if (artifact && slug && !wantsToSignIn) {
    return (
      <PublicArtifact slug={slug} artifact={artifact} onSignIn={() => setWantsToSignIn(true)} />
    );
  }

  return (
    <Suspense fallback={<div className="min-h-dvh" />}>
      <SignIn redirectTo={redirectTo} />
    </Suspense>
  );
}
