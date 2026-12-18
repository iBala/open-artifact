/** The editor chunk's entry. Loads the full dashboard package (Zod, planOps, the guide), so only people who edit pay for it. */

export { DashboardEditor, type DashboardEditorProps } from './editor/DashboardEditor';
export { defaultWidget } from './editor/defaults';
export { placeWithPush, moveRect, resizeRect } from './editor/grid-math';
