// Ids
export { newId, newWidgetId, newFilterId, newSectionId, newDatasetId, newSuggestionId, isId, kindOfId, ID_PATTERNS, ID_KINDS, type IdKind } from './ids.js';

// Model
export * from './schema.js';
export * from './widgets.js';
export {
  DashboardStructure,
  Meta,
  Settings,
  Section,
  DatasetRef,
  Suggestion,
  OpAuthor,
  RefreshPolicy,
  AI_MODES,
  STRUCTURE_VERSION,
  STRUCTURE_LIMITS,
  emptyDashboard,
  parseStructure,
  readingOrder,
  type StoredFilter,
} from './structure.js';

// Datasets
export { inferSchema, prepareDataset, coerceValue, schemaChanged, removedColumns, utf8Length, DEFAULT_DATASET_LIMITS, MAX_COLUMNS } from './dataset.js';
export type { DatasetLimits, PreparedDataset, PrepareResult } from './dataset.js';

// The engine (also at "@open-artifact/dashboard/engine")
export * from './engine.js';

// Y.Doc
export { writeStructure, structureToYDoc, yDocToStructure, readYDoc, structureRevision, dashboardRevision, canonicalJson, YKEYS, type ReadYDocResult } from './ydoc.js';
export { checkLiveUpdate, type LiveRole, type LiveCheck } from './live.js';

// Operations
export { applyOps, planOps, parseOps, datasetsNeeded, carryProps, DashboardOp, OPS, OP_NAMES, MAX_OPS_PER_BATCH } from './ops.js';
export type { ApplyOptions, ApplyResult, OpError, DatasetWrite, AccessChange, Created, OpName, OpsOrigin } from './ops.js';
export { createDashboard, type CreateInput } from './create.js';

// Validation
export { validateDashboard, columnRefs, markdownProblem, zodMessages, type Issue, type ValidateOptions } from './safety.js';
export { closest, didYouMean } from './didyoumean.js';

// Reads
export { readDashboard, type DashboardRead, type ReadOptions, type ReadWidget, type ReadFilter, type ReadDataset, type ReadValue } from './read.js';
export { headlineSummary, headlineFromValues, type HeadlineOptions } from './headline.js';
export { dashboardGuide, opJsonSchema, DASHBOARD_GUIDE, GUIDE_EXAMPLE, type DashboardGuide, type WidgetGuideEntry } from './guide.js';
