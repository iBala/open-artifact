/**
 * The live connection behind an open doc.
 *
 * One Yjs document per open doc, synced with the server over /realtime. The
 * browser's session cookie signs the socket in, so there is no token to keep:
 * the token sent is only there because the protocol expects one.
 */

import { useEffect, useState } from 'react';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';

export type LiveStatus =
  /** Not yet heard back from the server. */
  | 'connecting'
  /** In sync, and every change has reached the server. */
  | 'saved'
  /** In sync, with changes on their way. */
  | 'saving'
  /** The connection dropped. Typing still works and syncs on reconnect. */
  | 'offline'
  /** The server refused: the doc is gone or no longer shared with you. */
  | 'refused';

export interface LiveDoc {
  ydoc: Y.Doc;
  provider: HocuspocusProvider;
  status: LiveStatus;
  /** False until the first full sync, so the editor never shows a half-loaded doc. */
  synced: boolean;
  /** The server's word on this connection: false means changes are not accepted. */
  writable: boolean;
}

export function realtimeUrl(): string {
  const { protocol, host } = window.location;
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}/realtime`;
}

export function useLiveDoc(artifactId: string): LiveDoc | null {
  const [live, setLive] = useState<{ ydoc: Y.Doc; provider: HocuspocusProvider } | null>(null);
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const [synced, setSynced] = useState(false);
  const [writable, setWritable] = useState(false);

  useEffect(() => {
    const ydoc = new Y.Doc();
    const provider = new HocuspocusProvider({
      url: realtimeUrl(),
      name: artifactId,
      document: ydoc,
      token: 'session',
      onAuthenticated: ({ scope }) => setWritable(scope === 'read-write'),
      onAuthenticationFailed: () => setStatus('refused'),
      onSynced: () => {
        setSynced(true);
        setStatus('saved');
      },
      onStatus: ({ status: next }) => {
        if (next === 'disconnected') setStatus((current) => (current === 'refused' ? current : 'offline'));
        if (next === 'connecting') setStatus((current) => (current === 'refused' ? current : 'connecting'));
      },
      onUnsyncedChanges: ({ number }) => {
        setStatus((current) =>
          current === 'refused' || current === 'offline' ? current : number > 0 ? 'saving' : 'saved',
        );
      },
    });
    setLive({ ydoc, provider });
    setSynced(false);
    setStatus('connecting');

    return () => {
      provider.destroy();
      ydoc.destroy();
    };
  }, [artifactId]);

  if (!live) return null;
  return { ...live, status, synced, writable };
}

/** A steady colour per person, from the accessible set used for carets. */
const CARET_COLORS = ['#3141F5', '#C2410C', '#047857', '#7C3AED', '#BE185D', '#0E7490', '#A16207', '#4D7C0F'];

export function caretColorFor(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return CARET_COLORS[hash % CARET_COLORS.length] ?? '#3141F5';
}
