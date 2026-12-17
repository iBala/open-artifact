/**
 * Sub-pages by parent, for nesting them under their doc in the sidebar.
 */

import { useEffect, useState } from 'react';
import { endpoints, type ArtifactSummary, type PageRef } from '../api';

export function usePageTree(refreshKey: unknown): Record<string, PageRef[]> {
  const [tree, setTree] = useState<Record<string, PageRef[]>>({});
  useEffect(() => {
    let live = true;
    endpoints
      .pageTree()
      .then(({ children }) => live && setTree(children))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [refreshKey]);
  return tree;
}

/** Ids that sit under a parent, so the top-level lists can leave them out. */
export function nestedIds(tree: Record<string, PageRef[]>): Set<string> {
  return new Set(Object.values(tree).flatMap((children) => children.map((child) => child.id)));
}

/** Enough of a summary to draw a sidebar row for a sub-page. */
export function summaryOf(ref: PageRef): ArtifactSummary {
  return { id: ref.id, slug: ref.slug, title: ref.title, type: ref.type } as ArtifactSummary;
}
