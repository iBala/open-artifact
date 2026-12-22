/**
 * Another artifact inside a dashboard's embed widget. A dashboard draws as a
 * dashboard (two levels deep at most) and a deck as its slides; anything else loads its own content in
 * a sandboxed frame, exactly as a doc's artifact embed does.
 */

import { withBase } from '../../base-path';
import { Suspense, lazy, useEffect, useState } from 'react';
import { endpoints } from '../../api';
import EmbeddedDashboard from './EmbeddedDashboard';

const EmbeddedDeck = lazy(() => import('../../deck/EmbeddedDeck'));

type Found = { slug: string; title: string; type: string } | null;

const known = new Map<string, Promise<Found>>();

function lookUp(id: string): Promise<Found> {
  let found = known.get(id);
  if (!found) {
    found = endpoints.artifactById(id).then(
      (artifact) => ({ slug: artifact.slug, title: artifact.title, type: artifact.type }),
      () => null,
    );
    known.set(id, found);
  }
  return found;
}

export function EmbeddedArtifact({ artifactId, depth = 1 }: { artifactId: string; depth?: number }) {
  const [found, setFound] = useState<Found | undefined>(undefined);
  useEffect(() => {
    let live = true;
    if (!artifactId) setFound(null);
    else void lookUp(artifactId).then((answer) => live && setFound(answer));
    return () => {
      live = false;
    };
  }, [artifactId]);

  if (found === undefined) return <div className="oa-dpage-loading" aria-busy="true" />;
  if (found === null) return <p className="oa-dpage-embed-missing">This artifact isn’t available to you.</p>;
  if (found.type === 'dashboard') {
    if (depth > 2) return <EmbedLink found={found} />;
    return <EmbeddedDashboard artifactId={artifactId} slug={found.slug} title={found.title} depth={depth} />;
  }
  if (found.type === 'deck') {
    return (
      <Suspense fallback={<div className="oa-dpage-loading" aria-busy="true" />}>
        <EmbeddedDeck artifactId={artifactId} slug={found.slug} />
      </Suspense>
    );
  }
  return (
    <div className="oa-dpage-frame">
      <iframe src={withBase(`/a/${encodeURIComponent(found.slug)}/content`)} title={found.title} sandbox="allow-scripts allow-popups allow-forms" loading="lazy" />
      <EmbedLink found={found} />
    </div>
  );
}

function EmbedLink({ found }: { found: NonNullable<Found> }) {
  return (
    <div className="oa-dpage-embed-caption">
      <span aria-hidden="true">⧉</span> <a href={withBase(`/a/${found.slug}`)}>{found.title}</a>
    </div>
  );
}
