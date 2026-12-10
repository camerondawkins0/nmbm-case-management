import { z } from "zod";

// The report builder (R7/R8/M25). A report is a subject — clients,
// contacts, referrals, housing work — with columns picked from that
// subject's catalog, filters, a date range, and optionally counts by
// one or more columns. The catalog itself lives in the API
// (lib/reporting.ts), because it's SQL; this is the shape of a request,
// shared so the page and the server agree on it.
//
// Built this way, rather than as a set of fixed reports, because the
// FCHN KPI spec (R7) hasn't arrived: when it does, its reports become
// saved, shared reports here instead of a rewrite.

export const REPORT_COLUMN_TYPES = ["text", "choice", "date", "number", "boolean"] as const;
export type ReportColumnType = (typeof REPORT_COLUMN_TYPES)[number];

export const REPORT_FILTER_OPS = ["eq", "ne", "contains", "gte", "lte", "empty", "not_empty"] as const;
export type ReportFilterOp = (typeof REPORT_FILTER_OPS)[number];

export const REPORT_FILTER_OP_LABELS: Record<ReportFilterOp, string> = {
  eq: "is",
  ne: "is not",
  contains: "contains",
  gte: "is on or after / at least",
  lte: "is on or before / at most",
  empty: "is blank",
  not_empty: "is not blank",
};

// Which filters make sense for which kind of column. The server refuses
// anything else, so a hand-built request can't, say, run ILIKE over a
// number.
export const REPORT_OPS_FOR_TYPE: Record<ReportColumnType, ReportFilterOp[]> = {
  text: ["eq", "ne", "contains", "empty", "not_empty"],
  choice: ["eq", "ne", "empty", "not_empty"],
  date: ["eq", "gte", "lte", "empty", "not_empty"],
  number: ["eq", "ne", "gte", "lte", "empty", "not_empty"],
  boolean: ["eq"],
};

// A report run on screen shows at most this many rows; a download can
// hold more. Past either, the result says it was cut short rather than
// passing off part of the answer as all of it.
export const REPORT_SCREEN_ROWS = 500;
export const REPORT_EXPORT_ROWS = 50_000;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-01-31");

export const reportFilterSchema = z
  .object({
    column: z.string().min(1).max(60),
    op: z.enum(REPORT_FILTER_OPS),
    value: z.string().max(200).optional(),
  })
  .strict();
export type ReportFilter = z.infer<typeof reportFilterSchema>;

// Enough to pick every column of the widest subject (the bed board's
// stays, with the client columns every subject carries). Was 40, until
// the client ID, External ID and tag columns took the widest past it.
export const REPORT_MAX_COLUMNS = 60;

export const reportRequestSchema = z
  .object({
    subject: z.string().min(1).max(60),
    columns: z.array(z.string().min(1).max(60)).max(REPORT_MAX_COLUMNS).default([]),
    filters: z.array(reportFilterSchema).max(20).default([]),
    from: isoDate.optional(),
    to: isoDate.optional(),
    // Counts by these columns instead of one row per record.
    groupBy: z.array(z.string().min(1).max(60)).max(4).default([]),
    // Names, dates of birth, CINs, contact details and typed reasons.
    // Off unless asked for, and asking needs reports.identified.
    identified: z.boolean().default(false),
  })
  .strict()
  .refine((r) => !r.from || !r.to || r.from <= r.to, { message: "The start date is after the end date", path: ["to"] })
  .refine((r) => r.groupBy.length > 0 || r.columns.length > 0, { message: "Pick at least one column", path: ["columns"] });
export type ReportRequest = z.infer<typeof reportRequestSchema>;

export const savedReportCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).nullish(),
    definition: reportRequestSchema,
    shared: z.boolean().default(false),
  })
  .strict();

export const savedReportUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).nullish(),
    definition: reportRequestSchema.optional(),
    shared: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });

// What GET /api/reports/subjects returns: the catalog as the caller may
// use it.
export type ReportColumnInfo = {
  key: string;
  label: string;
  type: ReportColumnType;
  identified: boolean;
  options?: string[];
};
export type ReportSubjectInfo = {
  key: string;
  label: string;
  description: string;
  group: string;
  dateLabel: string | null;
  columns: ReportColumnInfo[];
  defaultColumns: string[];
};
export type ReportResult = {
  columns: { key: string; label: string; type: ReportColumnType }[];
  rows: Record<string, string | number | boolean | null>[];
  truncated: boolean;
  limit: number;
};
