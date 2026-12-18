/**
 * Dashboards in the web app. The page should load these lazily, the viewer
 * and the editor as separate chunks (PRD §8):
 *
 *   const DashboardView = lazy(() => import('./dashboard/viewer').then((m) => ({ default: m.DashboardView })));
 *   const DashboardEditor = lazy(() => import('./dashboard/editor').then((m) => ({ default: m.DashboardEditor })));
 *
 * This file only re-exports, so importing a type from it costs nothing.
 */

export type { DashboardViewProps, DashboardFiltersProp } from './DashboardView';
export type { DashboardEditorProps } from './editor/DashboardEditor';
export type { DatasetLoader, DatasetState, DatasetStatus } from './data';
export type { ComputeClient } from './compute/client';
export type { DashboardFiltersApi } from './filters/useDashboardFilters';
