import type { Db } from "@nmbm/db";
import { savedReports, users } from "@nmbm/db";
import { and, desc, eq, isNull, or } from "drizzle-orm";
import {
  REPORT_EXPORT_ROWS,
  REPORT_SCREEN_ROWS,
  reportRequestSchema,
  type Permission,
  type ReportRequest,
  type ReportResult,
  type savedReportCreateSchema,
  type savedReportUpdateSchema,
} from "@nmbm/shared";
import type { z } from "zod";
import { runReport, identifiedColumnsIn, type Visible } from "../../lib/reporting.js";
import { toCsv } from "../../lib/csv.js";
import { writeAudit } from "../../plugins/audit.js";
import { badRequest, forbidden, notFound } from "../../plugins/errors.js";

type Caller = { id: string; held: Set<Permission>; visible: Visible };

// What went into a report, for the audit line: never the rows, and
// never a filter's value (a filter can be a name).
function describe(request: ReportRequest, rows: number) {
  const parts = [
    request.subject,
    request.groupBy.length ? `counts by ${request.groupBy.join(", ")}` : `columns ${request.columns.join(", ")}`,
    request.filters.length ? `filters on ${request.filters.map((f) => f.column).join(", ")}` : null,
    request.from || request.to ? `${request.from ?? "start"} to ${request.to ?? "today"}` : null,
    request.identified ? "with names" : null,
    `${rows} rows`,
  ];
  return parts.filter(Boolean).join("; ");
}

export async function run(db: Db, request: ReportRequest, caller: Caller) {
  const result = await runReport(db, request, { ...caller, limit: REPORT_SCREEN_ROWS });
  // On screen without names stays inside the app, like the caseload
  // screen, and isn't logged per run. With names it's a look at many
  // people's details at once, so it is.
  if (request.identified) {
    await writeAudit(db, {
      actorUserId: caller.id,
      action: "reports.viewed_identified",
      entityType: "user",
      entityId: caller.id,
      detail: describe(request, result.rows.length),
    });
  }
  return result;
}

function csvCellValue(v: ReportResult["rows"][number][string]) {
  if (v === true) return "Yes";
  if (v === false) return "No";
  return v;
}

export async function exportCsv(db: Db, request: ReportRequest, caller: Caller, savedReportId?: string) {
  const result = await runReport(db, request, { ...caller, limit: REPORT_EXPORT_ROWS });
  // A file that silently stops at the limit would be taken for the
  // whole answer. Refuse, and say how to get one that is.
  if (result.truncated) {
    throw badRequest(
      `This report has more than ${REPORT_EXPORT_ROWS.toLocaleString("en-US")} rows. Narrow the dates or add a filter, or count by a column instead.`,
    );
  }
  const mapped = result.rows.map((row) =>
    Object.fromEntries(result.columns.map((c) => [c.label, csvCellValue(row[c.key] ?? null)])),
  );
  // A report with nothing in it is still a file with its columns.
  const csv = mapped.length > 0 ? toCsv(mapped) : toCsv([Object.fromEntries(result.columns.map((c) => [c.label, c.label]))]).split("\r\n")[0]!;
  // On the person who took it out, since the file spans many records.
  await writeAudit(db, {
    actorUserId: caller.id,
    action: request.identified ? "reports.exported_identified" : "reports.exported",
    entityType: savedReportId ? "saved_report" : "user",
    entityId: savedReportId ?? caller.id,
    detail: describe(request, result.rows.length),
  });
  return { csv, rows: result.rows.length };
}

// --- Saved reports ------------------------------------------------------

const view = {
  id: savedReports.id,
  name: savedReports.name,
  description: savedReports.description,
  definition: savedReports.definition,
  shared: savedReports.shared,
  ownerId: savedReports.ownerId,
  ownerName: users.displayName,
  createdAt: savedReports.createdAt,
  updatedAt: savedReports.updatedAt,
};

export async function listSaved(db: Db, callerId: string) {
  return db
    .select(view)
    .from(savedReports)
    .innerJoin(users, eq(users.id, savedReports.ownerId))
    .where(and(isNull(savedReports.retiredAt), or(eq(savedReports.ownerId, callerId), eq(savedReports.shared, true))))
    .orderBy(desc(savedReports.updatedAt));
}

// Somebody else's private report is a 404, not a 403: whether it
// exists isn't theirs to learn. A shared one they can open and run.
async function loadVisible(db: Db, id: string, callerId: string) {
  const [row] = await db.select().from(savedReports).where(eq(savedReports.id, id));
  if (!row || row.retiredAt || (row.ownerId !== callerId && !row.shared)) throw notFound("Saved report not found");
  return row;
}

// Only the owner changes a report, shared or not: a shared report is
// what other people rely on meaning one thing.
async function loadOwned(db: Db, id: string, callerId: string) {
  const row = await loadVisible(db, id, callerId);
  if (row.ownerId !== callerId) throw forbidden("Only the person who saved this report can change it");
  return row;
}

function checkSaveable(definition: ReportRequest, shared: boolean, held: Set<Permission>) {
  if (shared && !held.has("reports.share")) throw forbidden("Sharing a report needs the Share reports permission");
  if (definition.identified && !held.has("reports.identified")) {
    throw forbidden("Including names in a report needs the Names in reports permission");
  }
  if (!definition.identified && identifiedColumnsIn(definition).length > 0) {
    throw badRequest("This report uses columns that identify clients. Turn on names in this report to use them.");
  }
}

export async function createSaved(db: Db, input: z.infer<typeof savedReportCreateSchema>, caller: Caller) {
  checkSaveable(input.definition, input.shared, caller.held);
  const [row] = await db
    .insert(savedReports)
    .values({
      name: input.name,
      description: input.description ?? null,
      definition: input.definition,
      ownerId: caller.id,
      shared: input.shared,
    })
    .returning();
  await writeAudit(db, { actorUserId: caller.id, action: "reports.saved", entityType: "saved_report", entityId: row!.id, detail: row!.name });
  return row!;
}

export async function updateSaved(db: Db, id: string, input: z.infer<typeof savedReportUpdateSchema>, caller: Caller) {
  const existing = await loadOwned(db, id, caller.id);
  const definition = input.definition ?? reportRequestSchema.parse(existing.definition);
  const shared = input.shared ?? existing.shared;
  // Only a change has to be allowed: keeping a report shared that was
  // shared before isn't sharing it again.
  checkSaveable(definition, shared && !existing.shared, caller.held);
  const [row] = await db
    .update(savedReports)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description ?? null } : {}),
      ...(input.definition !== undefined ? { definition: input.definition } : {}),
      ...(input.shared !== undefined ? { shared: input.shared } : {}),
      updatedAt: new Date(),
    })
    .where(eq(savedReports.id, id))
    .returning();
  await writeAudit(db, { actorUserId: caller.id, action: "reports.changed", entityType: "saved_report", entityId: id, detail: row!.name });
  return row!;
}

export async function retireSaved(db: Db, id: string, caller: Caller) {
  await loadOwned(db, id, caller.id);
  const [row] = await db
    .update(savedReports)
    .set({ retiredAt: new Date(), retiredById: caller.id })
    .where(eq(savedReports.id, id))
    .returning();
  await writeAudit(db, { actorUserId: caller.id, action: "reports.retired", entityType: "saved_report", entityId: id, detail: row!.name });
  return row!;
}

// A saved report runs as whoever runs it: their caseload, their
// permissions. The definition is checked again, so a column the catalog
// has since dropped is refused with a reason rather than ignored.
export async function definitionOf(db: Db, id: string, callerId: string): Promise<ReportRequest> {
  const row = await loadVisible(db, id, callerId);
  const parsed = reportRequestSchema.safeParse(row.definition);
  if (!parsed.success) throw badRequest("This saved report no longer matches what reports can hold. Open it and save it again.");
  return parsed.data;
}
