/**
 * The editor on the dashboard page: DashboardEditor, with every batch sent to
 * the server as ops against the revision this browser is showing. Its own
 * chunk, with the full dashboard package (Zod, planOps), so people who only
 * read never load it.
 *
 * No optimistic apply: the change comes back over the live connection, the
 * same way everybody else sees it.
 */

import { useCallback } from 'react';
import type * as Y from 'yjs';
import { dashboardRevision, planOps, yDocToStructure, type DashboardOp, type OpAuthor } from '@open-artifact/dashboard';
import { DashboardEditor } from '../editor/DashboardEditor';
import type { DashboardViewProps } from '../DashboardView';
import { dashboardApi } from './api';
import { AskAiBar } from './AskAiBar';
import { postOps } from './post-ops';

export interface EditingSurfaceProps extends DashboardViewProps {
  artifactId: string;
  ydoc: Y.Doc;
  author: OpAuthor;
}

/** Resolves on the live document's next change, or after a short wait if none comes. */
function nextChange(ydoc: Y.Doc, waitMs = 800): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      ydoc.off('update', done);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(done, waitMs);
    ydoc.on('update', done);
  });
}

export default function EditingSurface({ artifactId, ydoc, author, ...view }: EditingSurfaceProps) {
  const onOps = useCallback(
    (ops: DashboardOp[]) =>
      postOps(ops, {
        send: (request) => dashboardApi.ops(artifactId, request),
        revision: () => dashboardRevision(ydoc),
        nextChange: () => nextChange(ydoc),
        recheck: (batch) => {
          const result = planOps(yDocToStructure(ydoc), batch, { mode: 'direct', author, dry_run: true });
          return result.ok ? null : result.errors;
        },
      }),
    [artifactId, ydoc, author],
  );
  const belowToolbar = useCallback(
    ({ selectedId }: { selectedId: string | null }) => {
      const selected = selectedId ? view.structure.widgets.find((w) => w.id === selectedId) : undefined;
      return <AskAiBar artifactId={artifactId} selectedId={selectedId} selectedLabel={selected?.title ?? null} />;
    },
    [artifactId, view.structure],
  );
  return <DashboardEditor {...view} onOps={onOps} author={author} belowToolbar={belowToolbar} />;
}
