import type { Db } from "@nmbm/db";
import { assessmentForms, assessmentFormVersions, assessments, documents, consents, users } from "@nmbm/db";
import { and, desc, eq, ne } from "drizzle-orm";
import { DOCUMENT_MAX_BYTES, type DocumentUpload } from "@nmbm/shared";
import { conflict, forbidden, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { opaqueKey, type StorageProvider } from "../../lib/storage.js";

// What a record shows: uploaded and voided files, never pending ones —
// a pending row is an upload link that may never have been used.
//
// `restricted`: a file uploaded on a clinical form, for somebody who
// isn't clinical staff. As with the form's answers they see that there
// is one, and when, but not what it's called or what it was asked for.
export async function listForParticipant(db: Db, participantId: string, caller: { clinical: boolean }) {
  const rows = await db
    .select({
      id: documents.id,
      description: documents.description,
      consentId: documents.consentId,
      consentFormName: consents.formName,
      originalFilename: documents.originalFilename,
      contentType: documents.contentType,
      sizeBytes: documents.sizeBytes,
      status: documents.status,
      uploadedAt: documents.uploadedAt,
      uploadedByName: users.displayName,
      voidedAt: documents.voidedAt,
      voidReason: documents.voidReason,
      formName: assessmentForms.name,
      clinical: assessmentForms.clinical,
    })
    .from(documents)
    .leftJoin(assessments, eq(assessments.id, documents.assessmentId))
    .leftJoin(assessmentFormVersions, eq(assessmentFormVersions.id, assessments.versionId))
    .leftJoin(assessmentForms, eq(assessmentForms.id, assessmentFormVersions.formId))
    // No one to name for a file the participant uploaded on their own
    // intake (kiosk or link); the page says "the participant".
    .leftJoin(users, eq(users.id, documents.uploadedById))
    .leftJoin(consents, eq(consents.id, documents.consentId))
    .where(and(eq(documents.participantId, participantId), ne(documents.status, "pending")))
    .orderBy(desc(documents.uploadedAt));
  return rows.map(({ clinical, ...d }) => {
    const restricted = Boolean(clinical) && !caller.clinical;
    if (!restricted) return { ...d, restricted };
    return { ...d, description: "File on a clinical form", originalFilename: null, voidReason: null, restricted };
  });
}

// Opening or voiding one takes what opening the form's answers does.
// Read at request time, so marking a form covers the files already on it.
export async function assertClinicalAllowed(db: Db, doc: { assessmentId: string | null }, caller: { clinical: boolean }) {
  if (!doc.assessmentId || caller.clinical) return;
  if (await fromClinicalForm(db, doc.assessmentId)) {
    throw forbidden("This file is on a clinical form: only clinical staff can open or work on it");
  }
}

export async function fromClinicalForm(db: Db, assessmentId: string) {
  const [form] = await db
    .select({ clinical: assessmentForms.clinical })
    .from(assessments)
    .innerJoin(assessmentFormVersions, eq(assessmentFormVersions.id, assessments.versionId))
    .innerJoin(assessmentForms, eq(assessmentForms.id, assessmentFormVersions.formId))
    .where(eq(assessments.id, assessmentId));
  return Boolean(form?.clinical);
}

export async function findDocument(db: Db, id: string) {
  const [row] = await db.select().from(documents).where(eq(documents.id, id));
  if (!row) throw notFound("Document not found");
  return row;
}

// Step one: a row and a signed link the browser uploads to directly, so
// the upload never passes through this server. The link carries the type
// and size cap, so storage refuses anything else.
export async function requestUpload(
  db: Db,
  storage: StorageProvider,
  participantId: string,
  input: DocumentUpload,
  actorId: string,
) {
  if (input.consentId) {
    const [consent] = await db.select().from(consents).where(eq(consents.id, input.consentId));
    // A scan attached to somebody else's consent would put one person's
    // signature on another's record.
    if (!consent || consent.participantId !== participantId) {
      throw unprocessable("That consent form isn't on this participant's record");
    }
  }
  const storageKey = opaqueKey();
  const [row] = await db
    .insert(documents)
    .values({
      participantId,
      consentId: input.consentId ?? null,
      description: input.description,
      storageKey,
      originalFilename: input.filename,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      uploadedById: actorId,
    })
    .returning({ id: documents.id });
  const upload = await storage.createUploadUrl(storageKey, input.contentType, DOCUMENT_MAX_BYTES);
  return { documentId: row.id, upload };
}

// Step two: the browser says it's done, and the server checks storage
// rather than taking its word. Only then is the file on the record.
export async function confirmUpload(db: Db, storage: StorageProvider, id: string, actorId: string) {
  const doc = await findDocument(db, id);
  if (doc.status !== "pending") throw conflict("This upload has already been confirmed");
  // A form's file is checked in through the form, which is still open
  // and has room for it or not (assessments/files.ts).
  if (doc.assessmentId) throw conflict("This file belongs to a form. Add it from there.");
  if (doc.uploadedById !== actorId) throw conflict("Only the person who started an upload can confirm it");

  const stored = await storage.stat(doc.storageKey);
  if (!stored) throw conflict("The file hasn't arrived in storage — try the upload again");
  if (stored.size > DOCUMENT_MAX_BYTES) throw unprocessable("File is larger than allowed");

  const [row] = await db
    .update(documents)
    .set({ status: "uploaded", uploadedAt: new Date(), sizeBytes: stored.size })
    .where(eq(documents.id, id))
    .returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "document.uploaded",
    entityType: "participant",
    entityId: doc.participantId,
    detail: `${doc.description} (${doc.contentType}, ${stored.size} bytes)`,
  });
  return row;
}

// Opening a client's document is a meaningful access event, so every
// one is written to the audit log — who looked, at what, and when — not
// only changes. Written once the file is in hand: a read that failed
// showed nobody anything.
export async function openFile(db: Db, storage: StorageProvider, id: string, actorId: string) {
  const doc = await findDocument(db, id);
  if (doc.status === "pending") throw notFound("Document not found");
  // Voided usually means "filed against the wrong person". Keeping it
  // openable would keep one client's paperwork viewable on another's
  // record; the file is retained, but not handed out from here.
  if (doc.status === "voided") throw conflict("This document was voided and can't be opened");
  const bytes = await storage.read(doc.storageKey);
  if (!bytes) throw notFound("This file is missing from storage. Report it with Feedback.");
  await writeAudit(db, {
    actorUserId: actorId,
    action: "document.viewed",
    entityType: "participant",
    entityId: doc.participantId,
    detail: doc.description,
  });
  return { bytes, filename: doc.originalFilename, contentType: doc.contentType };
}

export async function voidDocument(db: Db, id: string, reason: string, actorId: string) {
  const doc = await findDocument(db, id);
  if (doc.status !== "uploaded") throw conflict("Only an uploaded document can be voided");
  const [row] = await db
    .update(documents)
    .set({ status: "voided", voidedAt: new Date(), voidedById: actorId, voidReason: reason })
    .where(eq(documents.id, id))
    .returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "document.voided",
    entityType: "participant",
    entityId: doc.participantId,
    detail: `${doc.description}: ${reason}`,
  });
  return row;
}
