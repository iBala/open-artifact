/**
 * A dashboard for somebody reading without an account (a public link): the
 * structure read once, rows from the rows endpoint, values computed in the
 * browser, filters in the address. No editing, no comments, no live socket.
 */

import { useEffect, useMemo, useState } from 'react';
import type { DashboardStructure, Widget } from '@open-artifact/dashboard';
import type { ReaderProps } from '../../types/registry';
import { DashboardView } from '../DashboardView';
import { useDatasetLoader } from '../data';
import { useDashboardFilters } from '../filters/useDashboardFilters';
import { dashboardApi } from './api';
import { EmbeddedArtifact } from './EmbeddedArtifact';
import { createRowsLoader } from './rows';
import { useServerMarkdown } from './useServerMarkdown';
import './page.css';

const NO_DATASETS: DashboardStructure['datasets'] = [];
const NO_FILTERS: DashboardStructure['filters'] = [];

export default function DashboardReader({ artifactId }: ReaderProps) {
  const [structure, setStructure] = useState<DashboardStructure | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    dashboardApi.structure(artifactId).then(
      (answer) => live && setStructure(answer.structure),
      () => live && setStructure(null),
    );
    return () => {
      live = false;
    };
  }, [artifactId]);

  const loader = useMemo(() => createRowsLoader(artifactId), [artifactId]);
  const filters = useDashboardFilters(structure?.filters ?? NO_FILTERS);
  const { data, status } = useDatasetLoader(structure?.datasets ?? NO_DATASETS, loader, { filters: filters.values });
  const renderMarkdown = useServerMarkdown(artifactId, structure ?? null);
  const renderEmbed = useMemo(() => (id: string, _widget: Widget) => <EmbeddedArtifact artifactId={id} depth={1} />, []);

  if (structure === null) {
    return (
      <div className="oa-dpage">
        <p className="oa-dpage-notice">This dashboard could not be loaded. Try again in a moment.</p>
      </div>
    );
  }
  return (
    <div className="oa-dpage" data-oa-dashboard-page={artifactId} data-mode="reading">
      {structure ? (
        <DashboardView structure={structure} data={data} datasetStatus={status} filters={filters} renderMarkdown={renderMarkdown} renderEmbed={renderEmbed} />
      ) : (
        <div className="oa-dpage-loading" aria-busy="true" aria-label="Loading the dashboard" />
      )}
    </div>
  );
}
