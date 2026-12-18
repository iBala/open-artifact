/**
 * A dashboard inside something else: a doc's artifact embed
 * (`::artifact{id=...}`), or an embed widget of another dashboard. Read-only,
 * with its own filters (not in the address: that belongs to the page around
 * it).
 *
 * `live` joins the dashboard's live document, so changes show as they land;
 * that needs a signed-in person. Without it (a signed-out reader, or a
 * dashboard inside a dashboard) the structure is read once.
 */

import { withBase } from '../../base-path';
import { useEffect, useMemo, useState } from 'react';
import type { DashboardStructure, Widget } from '@open-artifact/dashboard';
import { DashboardView } from '../DashboardView';
import { useDatasetLoader } from '../data';
import { useDashboardFilters } from '../filters/useDashboardFilters';
import { dashboardApi } from './api';
import { EmbeddedArtifact } from './EmbeddedArtifact';
import { createRowsLoader } from './rows';
import { useLiveDashboard } from './useLiveDashboard';
import { useServerMarkdown } from './useServerMarkdown';
import './page.css';

export interface EmbeddedDashboardProps {
  artifactId: string;
  slug?: string;
  title?: string;
  live?: boolean;
  /** How deep in embeds this one sits; embeds stop at 2. */
  depth?: number;
  height?: number;
}

export default function EmbeddedDashboard(props: EmbeddedDashboardProps) {
  return props.live ? <LiveEmbed {...props} /> : <StaticEmbed {...props} />;
}

export { EmbeddedDashboard };

function LiveEmbed(props: EmbeddedDashboardProps) {
  const { structure, live } = useLiveDashboard(props.artifactId, null);
  if (live?.status === 'refused') return <Missing />;
  return <Body {...props} structure={structure} />;
}

function StaticEmbed(props: EmbeddedDashboardProps) {
  const [structure, setStructure] = useState<DashboardStructure | null | undefined>(undefined);
  useEffect(() => {
    let current = true;
    dashboardApi.structure(props.artifactId).then(
      (answer) => current && setStructure(answer.structure),
      () => current && setStructure(null),
    );
    return () => {
      current = false;
    };
  }, [props.artifactId]);
  if (structure === null) return <Missing />;
  return <Body {...props} structure={structure ?? null} />;
}

function Missing() {
  return <p className="oa-dpage-embed-missing">This dashboard isn’t available to you.</p>;
}

const NO_DATASETS: DashboardStructure['datasets'] = [];
const NO_FILTERS: DashboardStructure['filters'] = [];

function Body({ artifactId, slug, title, depth = 1, height, structure }: EmbeddedDashboardProps & { structure: DashboardStructure | null }) {
  const loader = useMemo(() => createRowsLoader(artifactId), [artifactId]);
  // Its own filters, not in the address (that belongs to the page around it).
  const filters = useDashboardFilters(structure?.filters ?? NO_FILTERS, { syncUrl: false });
  const { data, status } = useDatasetLoader(structure?.datasets ?? NO_DATASETS, loader, { filters: filters.values });
  const renderMarkdown = useServerMarkdown(artifactId, structure);
  const renderEmbed = useMemo(
    () => (depth < 2 ? (id: string, _widget: Widget) => <EmbeddedArtifact artifactId={id} depth={depth + 1} /> : undefined),
    [depth],
  );
  const link = slug ? withBase(`/a/${slug}`) : null;
  return (
    <div className="oa-dpage-embed" style={height ? { maxHeight: height, overflow: 'auto' } : undefined} data-oa-embedded-dashboard={artifactId}>
      {structure ? (
        <DashboardView structure={structure} data={data} datasetStatus={status} filters={filters} renderMarkdown={renderMarkdown} renderEmbed={renderEmbed} className="is-embedded" />
      ) : (
        <div className="oa-dpage-loading" aria-busy="true" aria-label="Loading the dashboard" />
      )}
      {link && (
        <div className="oa-dpage-embed-caption">
          <span aria-hidden="true">▦</span> <a href={link}>{structure?.title ?? title ?? 'Open the dashboard'}</a>
        </div>
      )}
    </div>
  );
}
