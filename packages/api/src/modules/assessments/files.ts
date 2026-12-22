import type { Db } from "@nmbm/db";
import { assessmentForms, assessmentFormVersions, assessmentQuestions, assessments, documents } from "@nmbm/db";
import { and, asc, count, eq, inArray } from "drizzle-orm";
import { DOCUMENT_MAX_BYTES, MAX_FILES_PER_ITEM, type FormFileInput } from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { opaqueKey, type StorageProvider } from "../../lib/storage.js";
import * as service from "./service.js";

/* ------------------------------------------------------------------ *
 * Files uploaded on a form (migration 0050).
 *
 * Each goes up as it's chosen, the way an answer saves as it's given: a
 * form can be left half done, on the record, a link or the kiosk, and a
 * file held in the browser until the end wouldn't come back with it.
 * The intake holds its files until it's sent because before admission
 * there is no record to put them on; here there is.
 *
 * One path for staff and the participant. `actorId` is null for the
 * participant, exactly as in saveAnswers, and requireOpen keeps each to
 * their own kind of form. Who may reach the form at all is settled by
 * the caller: the staff routes, or the link's or kiosk's cookie.
 * ------------------------------------------------------------------ */

// Every upload started on one form, whatever became of it. Far past any
// real form, and what stops a link in the wrong hands from filling
// storage with uploads it never finishes.
const MAX_ROWS_PER_FORM = 200;

const REMOVED = "Taken off the form before it was finished";

// Held while files change or the form completes, so a file can't be
// taken off, or a sixth one land, between a check and what it allows.
export async function lockAssessment(tx: Db, id: string) {
  await tx.select({ id: assessments.id }).from(assessments).where(eq(assessments.id, id)).for("update");
}

async function uploadedCount(db: Db, assessmentId: string, itemId: string) {
  const [{ n }] = await db
    .select({ n: count() })
    .from(documents)
    .where(
      and(eq(documents.assessmentId, assessmentId), eq(documents.assessmentItemId, itemId), eq(documents.status, "uploaded")),
    );
  return n;
}

const tooMany = () => unprocessable(`Up to ${MAX_FILES_PER_ITEM} files can go here`);

// Step one: a waiting row and a signed link the browser uploads to.
export async function requestUpload(
  db: Db,
  storage: StorageProvider,
  assessmentId: string,
  input: FormFileInput,
  actorId: string | null,
) {
  const row = await service.requireOpen(db, assessmentId, actorId);
  const [item] = await db
    .select({ kind: assessmentQuestions.kind, prompt: assessmentQuestions.prompt })
    .from(assessmentQuestions)
    .where(and(eq(assessmentQuestions.versionId, row.versionId), eq(assessmentQuestions.stableId, input.itemId)));
  if (!item || item.kind !== "document") throw unprocessable("A file was sent for something that isn't an upload on this form");
  if ((await uploadedCount(db, assessmentId, input.itemId)) >= MAX_FILES_PER_ITEM) throw tooMany();
  const [{ n }] = await db.select({ n: count() }).from(documents).where(eq(documents.assessmentId, assessmentId));
  if (n >= MAX_ROWS_PER_FORM) throw unprocessable("Too many files have been added to this form");

  const storageKey = opaqueKey();
  const [doc] = await db
    .insert(documents)
    .values({
      participantId: row.participantId,
      description: item.prompt.slice(0, 300),
      storageKey,
      originalFilename: input.filename,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      uploadedById: actorId,
      assessmentId,
      assessmentItemId: input.itemId,
    })
    .returning({ id: documents.id });
  return { documentId: doc.id, upload: await storage.createUploadUrl(storageKey, input.contentType, DOCUMENT_MAX_BYTES) };
}

async function own(db: Db, assessmentId: string, documentId: string) {
  const [doc] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.assessmentId, assessmentId)));
  if (!doc) throw notFound("File not found");
  return doc;
}

// The form's name and version, never the item's wording or the file's
// name: the audit log is read by people who can't open a clinical form.
async function formLabel(db: Db, versionId: string) {
  const [v] = await db
    .select({ name: assessmentForms.name, n: assessmentFormVersions.versionNumber })
    .from(assessmentFormVersions)
    .innerJoin(assessmentForms, eq(assessmentForms.id, assessmentFormVersions.formId))
    .where(eq(assessmentFormVersions.id, versionId));
  return `${v.name} v${v.n}`;
}

// Step two: the browser says it's done and the server looks in storage
// rather than taking its word. Only then is the file on the record.
export async function confirmUpload(
  db: Db,
  storage: StorageProvider,
  assessmentId: string,
  documentId: string,
  actorId: string | null,
) {
  const waiting = await own(db, assessmentId, documentId);
  if (waiting.status !== "pending") throw conflict("This upload has already been confirmed");
  const stored = await storage.stat(waiting.storageKey);
  if (!stored) throw conflict("The file hasn't arrived in storage — try the upload again");
  if (stored.size > DOCUMENT_MAX_BYTES) throw unprocessable("File is larger than allowed");

  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    await lockAssessment(tx, assessmentId);
    const row = await service.requireOpen(tx, assessmentId, actorId);
    if ((await uploadedCount(tx, assessmentId, waiting.assessmentItemId!)) >= MAX_FILES_PER_ITEM) throw tooMany();
    const [done] = await tx
      .update(documents)
      .set({ status: "uploaded", uploadedAt: new Date(), sizeBytes: stored.size })
      .where(and(eq(documents.id, documentId), eq(documents.status, "pending")))
      .returning();
    if (!done) throw conflict("This upload has already been confirmed");
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "document.uploaded",
      entityType: "participant",
      entityId: row.participantId,
      detail: `on ${await formLabel(tx, row.versionId)} (${done.contentType}, ${stored.size} bytes)${actorId === null ? ", by the participant" : ""}`,
    });
    return forForm(done);
  });
}

// Taking a file off a form still being filled in: the wrong photo, or a
// blurred one. Voided, never deleted; once the form is finished it's the
// record's document to void, with a reason.
export async function remove(db: Db, assessmentId: string, documentId: string, actorId: string | null) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    await lockAssessment(tx, assessmentId);
    const row = await service.requireOpen(tx, assessmentId, actorId);
    const doc = await own(tx, assessmentId, documentId);
    if (doc.status !== "uploaded") throw conflict("That file isn't on this form any more");
    await tx
      .update(documents)
      .set({ status: "voided", voidedAt: new Date(), voidedById: actorId, voidReason: REMOVED })
      .where(eq(documents.id, documentId));
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "document.voided",
      entityType: "participant",
      entityId: row.participantId,
      detail: `taken off ${await formLabel(tx, row.versionId)}${actorId === null ? " by the participant" : ""}`,
    });
    return { removed: true };
  });
}

function forForm(d: typeof documents.$inferSelect) {
  return {
    id: d.id,
    itemId: d.assessmentItemId!,
    originalFilename: d.originalFilename,
    sizeBytes: d.sizeBytes,
    status: d.status as "uploaded" | "voided",
  };
}

// A form's files as its page shows them: what's there now, and anything
// voided from the record since it was finished, marked. A file taken
// off while it was being filled in was never part of what was filed.
export async function listFor(db: Db, form: { id: string; completedAt: Date | null }) {
  const rows = await db
    .select()
    .from(documents)
    .where(and(eq(documents.assessmentId, form.id), inArray(documents.status, ["uploaded", "voided"])))
    .orderBy(asc(documents.uploadedAt));
  return rows
    .filter((d) => d.status === "uploaded" || (form.completedAt && d.voidedAt && d.voidedAt > form.completedAt))
    .map(forForm);
}

// Which of a form's document items have a file, for the check that a
// required one does.
export async function itemsWithFiles(db: Db, assessmentId: string) {
  const rows = await db
    .selectDistinct({ itemId: documents.assessmentItemId })
    .from(documents)
    .where(and(eq(documents.assessmentId, assessmentId), eq(documents.status, "uploaded")));
  return new Set(rows.map((r) => r.itemId));
}
