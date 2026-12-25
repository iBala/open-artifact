/**
 * Core data model and Zod schemas for Open Artifact Spreadsheets (`sheet`).
 * Single source of truth for workbook structure, styles, ops, REST, and MCP.
 */

import { z } from 'zod';

export const SHEET_SCHEMA_VERSION = 1 as const;
export const MAX_SHEETS = 50;
export const MAX_ROWS = 100_000;
export const MAX_COLS = 200;
export const MAX_POPULATED_CELLS = 200_000;
export const MAX_OPS_PER_BATCH = 200;
export const MAX_FORMULA_LENGTH = 8_192;

export const SheetId = z.string().regex(/^sh_[a-zA-Z0-9_-]{1,32}$/, 'a sheet id looks like "sh_1"');

export const NumberFormat = z.strictObject({
  kind: z.enum(['general', 'text', 'number', 'percent', 'currency', 'accounting', 'date', 'datetime']),
  decimals: z.number().int().min(0).max(6).optional(),
  currency: z.enum(['USD', 'INR', 'EUR', 'GBP']).optional(),
  /** Indian grouping (12,34,567) or compact K/M/L/Cr display. */
  compact: z.boolean().optional(),
  dateStyle: z.enum(['iso', 'short', 'medium']).optional(),
});
export type NumberFormat = z.infer<typeof NumberFormat>;

export const BorderSide = z.strictObject({
  style: z.enum(['thin', 'medium', 'double']),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});

export const CellStyle = z.strictObject({
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  strike: z.boolean().optional(),
  fontSize: z.number().int().min(8).max(36).optional(),
  fontFamily: z.enum(['sans', 'mono']).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  bg: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  valign: z.enum(['top', 'middle', 'bottom']).optional(),
  wrap: z.boolean().optional(),
  numFmt: NumberFormat.optional(),
  border: z
    .strictObject({
      top: BorderSide.optional(),
      right: BorderSide.optional(),
      bottom: BorderSide.optional(),
      left: BorderSide.optional(),
    })
    .optional(),
});
export type CellStyle = z.infer<typeof CellStyle>;

export const CellRawValue = z.union([z.string().max(MAX_FORMULA_LENGTH), z.number(), z.boolean(), z.null()]);
export type CellRawValue = z.infer<typeof CellRawValue>;

export const CellRecord = z.strictObject({
  /** Raw input: a formula starting with '=', or a scalar string/number/boolean. */
  raw: z.union([z.string().max(MAX_FORMULA_LENGTH), z.number(), z.boolean()]).optional(),
  /** Reference into workbook.styles (deduplicated). */
  styleId: z.string().max(40).optional(),
});
export type CellRecord = z.infer<typeof CellRecord>;

export const MergeRange = z.strictObject({
  startRow: z.number().int().min(0),
  startCol: z.number().int().min(0),
  endRow: z.number().int().min(0),
  endCol: z.number().int().min(0),
});
export type MergeRange = z.infer<typeof MergeRange>;

export const SheetTab = z.strictObject({
  id: SheetId,
  name: z.string().min(1).max(31),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  hidden: z.boolean().optional(),
  rowCount: z.number().int().min(1).max(MAX_ROWS).default(200),
  colCount: z.number().int().min(1).max(MAX_COLS).default(26),
  frozenRows: z.number().int().min(0).max(50).default(0),
  frozenCols: z.number().int().min(0).max(20).default(0),
  colWidths: z.record(z.string(), z.number().int().min(32).max(800)).default({}),
  rowHeights: z.record(z.string(), z.number().int().min(18).max(400)).default({}),
  /** Sparse cells keyed by "row:col" (0-indexed). */
  cells: z.record(z.string(), CellRecord).default({}),
  merges: z.array(MergeRange).max(1000).default([]),
});
export type SheetTab = z.infer<typeof SheetTab>;

export const SheetSettings = z.strictObject({
  locale: z.enum(['en-US', 'en-IN', 'en-GB']).default('en-US'),
  export_allowed: z.boolean().default(true),
  show_formulas_to_viewers: z.boolean().default(true),
  ai_mode: z.enum(['off', 'suggest', 'direct']).default('suggest'),
});
export type SheetSettings = z.infer<typeof SheetSettings>;

export const SheetWorkbook = z.strictObject({
  schema_version: z.literal(SHEET_SCHEMA_VERSION).default(SHEET_SCHEMA_VERSION),
  title: z.string().min(1).max(300).default('Untitled spreadsheet'),
  settings: SheetSettings.default({
    locale: 'en-US',
    export_allowed: true,
    show_formulas_to_viewers: true,
    ai_mode: 'suggest',
  }),
  styles: z.record(z.string(), CellStyle).default({}),
  sheets: z.array(SheetTab).min(1).max(MAX_SHEETS),
});
export type SheetWorkbook = z.infer<typeof SheetWorkbook>;

// ---------------------------------------------------------------------------
// Atomic Operations (shared by Browser, Server, MCP, and CLI)
// ---------------------------------------------------------------------------

export const SheetOp = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('rename_workbook'), title: z.string().min(1).max(300) }),
  z.strictObject({
    op: z.literal('set_settings'),
    locale: z.enum(['en-US', 'en-IN', 'en-GB']).optional(),
    export_allowed: z.boolean().optional(),
    show_formulas_to_viewers: z.boolean().optional(),
    ai_mode: z.enum(['off', 'suggest', 'direct']).optional(),
  }),
  z.strictObject({
    op: z.literal('add_sheet'),
    id: SheetId.optional(),
    name: z.string().min(1).max(31),
    index: z.number().int().min(0).optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  }),
  z.strictObject({
    op: z.literal('rename_sheet'),
    sheet: SheetId,
    name: z.string().min(1).max(31),
  }),
  z.strictObject({
    op: z.literal('delete_sheet'),
    sheet: SheetId,
  }),
  z.strictObject({
    op: z.literal('duplicate_sheet'),
    sheet: SheetId,
    id: SheetId.optional(),
    name: z.string().min(1).max(31).optional(),
  }),
  z.strictObject({
    op: z.literal('reorder_sheets'),
    order: z.array(SheetId).min(1).max(MAX_SHEETS),
  }),
  z.strictObject({
    op: z.literal('set_sheet_props'),
    sheet: SheetId,
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
    frozenRows: z.number().int().min(0).max(50).optional(),
    frozenCols: z.number().int().min(0).max(20).optional(),
    hidden: z.boolean().optional(),
  }),
  z.strictObject({
    op: z.literal('set_cells'),
    sheet: SheetId,
    /** Map of A1 address ("B4") -> raw value (formula string starting with '=', scalar, or null to clear value). */
    cells: z.record(z.string(), CellRawValue),
  }),
  z.strictObject({
    op: z.literal('clear_range'),
    sheet: SheetId,
    range: z.string().min(1).max(40),
    clearFormat: z.boolean().optional(),
  }),
  z.strictObject({
    op: z.literal('set_format'),
    sheet: SheetId,
    range: z.string().min(1).max(40),
    style: CellStyle,
    replace: z.boolean().optional(),
  }),
  z.strictObject({
    op: z.literal('insert_rows'),
    sheet: SheetId,
    at: z.number().int().min(0),
    count: z.number().int().min(1).max(500).default(1),
  }),
  z.strictObject({
    op: z.literal('delete_rows'),
    sheet: SheetId,
    at: z.number().int().min(0),
    count: z.number().int().min(1).max(500).default(1),
  }),
  z.strictObject({
    op: z.literal('insert_cols'),
    sheet: SheetId,
    at: z.number().int().min(0),
    count: z.number().int().min(1).max(50).default(1),
  }),
  z.strictObject({
    op: z.literal('delete_cols'),
    sheet: SheetId,
    at: z.number().int().min(0),
    count: z.number().int().min(1).max(50).default(1),
  }),
  z.strictObject({
    op: z.literal('set_col_width'),
    sheet: SheetId,
    col: z.number().int().min(0).max(MAX_COLS - 1),
    width: z.number().int().min(32).max(800),
  }),
  z.strictObject({
    op: z.literal('set_row_height'),
    sheet: SheetId,
    row: z.number().int().min(0).max(MAX_ROWS - 1),
    height: z.number().int().min(18).max(400),
  }),
  z.strictObject({
    op: z.literal('merge_cells'),
    sheet: SheetId,
    range: z.string().min(1).max(40),
  }),
  z.strictObject({
    op: z.literal('unmerge_cells'),
    sheet: SheetId,
    range: z.string().min(1).max(40),
  }),
]);
export type SheetOp = z.infer<typeof SheetOp>;
