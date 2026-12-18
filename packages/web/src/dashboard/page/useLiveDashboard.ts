/**
 * The live dashboard: the Y.Doc joined over /realtime (the same connection a
 * doc uses), its structure re-read on every update, and who else is here.
 *
 * The page never writes to the Y.Doc. Every change goes to the server as ops
 * (POST /api/v1/dashboards/:id/ops) and comes back over this connection, so
 * the person who made it and everybody watching see the same thing.
 */

import { useEffect, useState } from 'react';
import type { DashboardStructure } from '@open-artifact/dashboard';
import { caretColorFor, useLiveDoc, type LiveDoc } from '../../doc/live';
import { hasStructure, readStructure } from './read-structure';

export interface LiveDashboard {
  live: LiveDoc | null;
  /** Null until the first sync brings a structure. */
  structure: DashboardStructure | null;
  /** Bumped on every remote change, for tests and anything that waits for one. */
  updates: number;
}

export function useLiveDashboard(artifactId: string, person: { id: string; name: string } | null): LiveDashboard {
  const live = useLiveDoc(artifactId);
  const [state, setState] = useState<{ structure: DashboardStructure | null; updates: number }>({ structure: null, updates: 0 });
  const ydoc = live?.ydoc ?? null;
  const synced = live?.synced ?? false;

  useEffect(() => {
    setState({ structure: null, updates: 0 });
    if (!ydoc) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      if (!hasStructure(ydoc)) return;
      const structure = readStructure(ydoc);
      setState((s) => ({ structure, updates: s.updates + 1 }));
    };
    // Several updates in one frame (a sync, a batch) are read once.
    const schedule = () => {
      if (frame) return;
      frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(read) : (setTimeout(read, 0) as unknown as number);
    };
    ydoc.on('update', schedule);
    read();
    return () => {
      ydoc.off('update', schedule);
      if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    };
  }, [ydoc]);

  // The first sync of an empty-looking doc still settles the page.
  useEffect(() => {
    if (synced && ydoc && hasStructure(ydoc)) setState((s) => (s.structure ? s : { structure: readStructure(ydoc), updates: s.updates + 1 }));
  }, [synced, ydoc]);

  // Who is here, for the faces beside the status.
  const provider = live?.provider ?? null;
  useEffect(() => {
    if (!provider || !person) return;
    provider.setAwarenessField('user', { id: person.id, name: person.name, color: caretColorFor(person.id) });
  }, [provider, person?.id, person?.name]);

  return { live, structure: state.structure, updates: state.updates };
}
