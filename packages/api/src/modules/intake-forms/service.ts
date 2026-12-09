import type { Db } from "@nmbm/db";
import {
  consents,
  documents,
  episodes,
  participants,
  intakeFormVersions,
  intakeForms,
  intakeItems,
  intakes,
  users,
} from "@nmbm/db";
import { and, asc, desc, eq, max, ne } from "drizzle-orm";
import {
  addDays,
  CONSENT_VALID_DAYS,
  DOCUMENT_MAX_BYTES,
  intakePublishProblems,
  intakeSubmissionProblems,
  todayInOrg,
  type Answers,
  type IntakeCoreValues,
  type IntakeFormSubmission,
  type IntakeItem,
  type IntakeItemInput,
} from "@nmbm/shared";
import { AppError, conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { opaqueKey, type StorageProvider } from "../../lib/storage.js";
import { effectiveStatus } from "../consents/service.js";
import { exampleIntakeItems } from "./example.js";

/* ------------------------------------------------------------------ *
 * Forms and versions. Shaped like the record's forms
 * (modules/assessments/service.ts) on purpose: the same draft, publish
 * and new-version life, so a builder who knows one knows the other.
 * ------------------------------------------------------------------ */

export async function listForms(db: Db) {
  const forms = await db.select().from(intakeForms).orderBy(desc(intakeForms.isDefault), asc(intakeForms.name));
  const versions = await db
    .select({
      id: intakeFormVersions.id,
      formId: intakeFormVersions.formId,
      versionNumber: intakeFormVersions.versionNumber,
      status: intakeFormVersions.status,
      publishedAt: intakeFormVersions.publishedAt,
    })
    .from(intakeFormVersions);
  const used = await db
    .select({ versionId: intakes.versionId })
    .from(intakes);
  return forms.map((form) => {
    const own = versions.filter((v) => v.formId === form.id);
    const published = own
      .filter((v) => v.status === "published")
      .sort((a, b) => b.versionNumber - a.versionNumber)[0];
    const draft = own.find((v) => v.status === "draft");
    const ownIds = new Set(own.map((v) => v.id));
    return {
      id: form.id,
      name: form.name,
      description: form.description,
      active: form.active,
      isDefault: form.isDefault,
      currentVersionId: published?.id ?? null,
      currentVersionNumber: published?.versionNumber ?? null,
      publishedAt: published?.publishedAt ?? null,
      draftVersionId: draft?.id ?? null,
      intakesRecorded: used.filter((u) => ownIds.has(u.versionId)).length,
    };
  });
}

// The version new intakes use: the highest published one. Derived, as
// for the forms, so there's no "current" marker to forget to move.
async function currentVersion(db: Db, formId: string) {
  const [row] = await db
    .select()
    .from(intakeFormVersions)
    .where(and(eq(intakeFormVersions.formId, formId), eq(intakeFormVersions.status, "published")))
    .orderBy(desc(intakeFormVersions.versionNumber))
    .limit(1);
  return row;
}

async function itemsFor(db: Db, versionId: string): Promise<IntakeItem[]> {
  const rows = await db
    .select()
    .from(intakeItems)
    .where(eq(intakeItems.versionId, versionId))
    .orderBy(asc(intakeItems.sortOrder));
  return rows.map((r) => ({
    stableId: r.stableId,
    sortOrder: r.sortOrder,
    kind: r.kind,
    questionType: r.questionType,
    title: r.title,
    body: r.body,
    required: r.required,
    options: r.options,
    showIf: (r.showIf as IntakeItem["showIf"]) ?? null,
    consentType: r.consentType,
  }));
}

function audit(db: Db, actorId: string, action: string, formId: string, detail: string) {
  return writeAudit(db, { actorUserId: actorId, action, entityType: "intake_form", entityId: formId, detail });
}

export async function createForm(
  db: Db,
  input: { name: string; description?: string | null; fromExample?: boolean },
  actorId: string,
) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const [form] = await tx
      .insert(intakeForms)
      .values({ name: input.name, description: input.description ?? null, createdById: actorId })
      .returning();
    const [draft] = await tx
      .insert(intakeFormVersions)
      .values({ formId: form.id, versionNumber: 1, createdById: actorId })
      .returning();
    if (input.fromExample) await writeItems(tx, draft.id, exampleIntakeItems());
    await audit(tx, actorId, "intake_form.created", form.id, form.name + (input.fromExample ? " (from the example)" : ""));
    return { ...form, draftVersionId: draft.id };
  });
}

export async function getForm(db: Db, formId: string) {
  const [form] = await db.select().from(intakeForms).where(eq(intakeForms.id, formId));
  if (!form) throw notFound("Intake form not found");
  const versions = await db
    .select({
      id: intakeFormVersions.id,
      versionNumber: intakeFormVersions.versionNumber,
      status: intakeFormVersions.status,
      publishedAt: intakeFormVersions.publishedAt,
      publishedByName: users.displayName,
    })
    .from(intakeFormVersions)
    .leftJoin(users, eq(users.id, intakeFormVersions.publishedById))
    .where(eq(intakeFormVersions.formId, formId))
    .orderBy(desc(intakeFormVersions.versionNumber));
  return { ...form, versions };
}

export async function getVersion(db: Db, versionId: string) {
  const [version] = await db
    .select({
      id: intakeFormVersions.id,
      formId: intakeFormVersions.formId,
      formName: intakeForms.name,
      versionNumber: intakeFormVersions.versionNumber,
      status: intakeFormVersions.status,
      publishedAt: intakeFormVersions.publishedAt,
    })
    .from(intakeFormVersions)
    .innerJoin(intakeForms, eq(intakeForms.id, intakeFormVersions.formId))
    .where(eq(intakeFormVersions.id, versionId));
  if (!version) throw notFound("Intake form version not found");
  return { ...version, items: await itemsFor(db, versionId) };
}

async function requireDraft(db: Db, versionId: string) {
  const [version] = await db.select().from(intakeFormVersions).where(eq(intakeFormVersions.id, versionId));
  if (!version) throw notFound("Intake form version not found");
  // A published version is what people were asked and what they agreed
  // to. Changing it would put different words beside their answers and
  // their signatures.
  if (version.status !== "draft") {
    throw conflict("A published version can't be changed — start a new draft of the intake form instead");
  }
  return version;
}

// A draft's rows are authoring state that nobody has been shown, so
// replacing them isn't deleting a record (see the forms' builder).
async function writeItems(tx: Db, versionId: string, items: IntakeItemInput[]) {
  await tx.delete(intakeItems).where(eq(intakeItems.versionId, versionId));
  if (items.length === 0) return;
  await tx.insert(intakeItems).values(
    items.map((item, i) => ({
      versionId,
      stableId: item.stableId,
      sortOrder: i,
      kind: item.kind,
      // Each kind keeps only what belongs to it, so a question changed
      // into a heading doesn't carry stale options into the record.
      questionType: item.kind === "question" ? item.questionType! : null,
      title: item.title,
      body: item.body ?? null,
      required: item.kind === "question" || item.kind === "document" || item.kind === "consent" ? item.required : false,
      options:
        item.kind === "question" && (item.questionType === "single_choice" || item.questionType === "multi_choice")
          ? item.options
          : [],
      showIf: item.showIf ?? null,
      consentType: item.kind === "consent" ? item.consentType! : null,
    })),
  );
}

export async function saveDraftItems(db: Db, versionId: string, items: IntakeItemInput[]) {
  await requireDraft(db, versionId);
  const ids = items.map((i) => i.stableId);
  if (new Set(ids).size !== ids.length) throw unprocessable("Two items have the same id");
  const missing = items.filter(
    (i) => (i.kind === "question" && !i.questionType) || (i.kind === "consent" && !i.consentType),
  );
  if (missing.length > 0) {
    throw unprocessable(
      `${missing.map((i) => `"${i.title.slice(0, 60)}"`).join(", ")} needs ${missing[0].kind === "question" ? "a kind of answer" : "a kind of consent"}`,
    );
  }
  await db.transaction(async (tx) => writeItems(tx as unknown as Db, versionId, items));
  return getVersion(db, versionId);
}

export async function publish(db: Db, versionId: string, actorId: string) {
  const version = await requireDraft(db, versionId);
  const items = await itemsFor(db, versionId);
  const problems = intakePublishProblems(items);

  // Answers key on stable ids across versions, as on the forms: an item
  // that was a date and is now a consent would mix two kinds of answer
  // under one key, and reports across versions would read one as the
  // other.
  const earlier = await db
    .select({ stableId: intakeItems.stableId, kind: intakeItems.kind, questionType: intakeItems.questionType })
    .from(intakeItems)
    .innerJoin(intakeFormVersions, eq(intakeFormVersions.id, intakeItems.versionId))
    .where(and(eq(intakeFormVersions.formId, version.formId), ne(intakeFormVersions.id, versionId)));
  const was = new Map(earlier.map((e) => [e.stableId, `${e.kind}:${e.questionType ?? ""}`]));
  for (const item of items) {
    const before = was.get(item.stableId);
    if (before && before !== `${item.kind}:${item.questionType ?? ""}`) {
      problems.push({
        stableId: item.stableId,
        message: `"${item.title.slice(0, 60)}" changed kind since an earlier version — add it as a new item instead`,
      });
    }
  }
  if (problems.length > 0) {
    throw unprocessable(`This version can't be published yet: ${problems.map((p) => p.message).join("; ")}`);
  }

  const [published] = await db
    .update(intakeFormVersions)
    .set({ status: "published", publishedAt: new Date(), publishedById: actorId })
    .where(and(eq(intakeFormVersions.id, versionId), eq(intakeFormVersions.status, "draft")))
    .returning();
  if (!published) throw conflict("This version was published by somebody else just now");
  const counts = (kind: IntakeItem["kind"]) => items.filter((i) => i.kind === kind).length;
  await audit(
    db,
    actorId,
    "intake_form.published",
    version.formId,
    `version ${version.versionNumber}: ${counts("question")} questions, ${counts("document")} uploads, ${counts("consent")} consents`,
  );
  return published;
}

// Editing a published form: a new draft copied from the current version,
// stable ids and option values kept.
export async function newDraft(db: Db, formId: string, actorId: string) {
  const [form] = await db.select().from(intakeForms).where(eq(intakeForms.id, formId));
  if (!form) throw notFound("Intake form not found");
  const [existing] = await db
    .select()
    .from(intakeFormVersions)
    .where(and(eq(intakeFormVersions.formId, formId), eq(intakeFormVersions.status, "draft")));
  if (existing) throw conflict("This intake form already has a draft — edit that one");
  const source = await currentVersion(db, formId);
  const [{ highest }] = await db
    .select({ highest: max(intakeFormVersions.versionNumber) })
    .from(intakeFormVersions)
    .where(eq(intakeFormVersions.formId, formId));
  try {
    return await db.transaction(async (raw) => {
      const tx = raw as unknown as Db;
      const [draft] = await tx
        .insert(intakeFormVersions)
        .values({ formId, versionNumber: (highest ?? 0) + 1, createdById: actorId })
        .returning();
      if (source) await writeItems(tx, draft.id, await itemsFor(tx, source.id));
      return draft;
    });
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw conflict("This intake form already has a draft — edit that one");
    throw e;
  }
}

export async function setActive(db: Db, formId: string, active: boolean, actorId: string) {
  // A retired form can't stay the default: the new-client page would
  // open on a form it may not use.
  const [form] = await db
    .update(intakeForms)
    .set(active ? { active } : { active, isDefault: false })
    .where(eq(intakeForms.id, formId))
    .returning();
  if (!form) throw notFound("Intake form not found");
  await audit(db, actorId, active ? "intake_form.reactivated" : "intake_form.retired", formId, form.name);
  return form;
}

export async function makeDefault(db: Db, formId: string, actorId: string) {
  const [form] = await db.select().from(intakeForms).where(eq(intakeForms.id, formId));
  if (!form) throw notFound("Intake form not found");
  if (!form.active) throw conflict("A retired intake form can't be the default");
  if (!(await currentVersion(db, formId))) throw conflict("Publish this intake form before making it the default");
  if (form.isDefault) return form;
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    await tx.update(intakeForms).set({ isDefault: false }).where(eq(intakeForms.isDefault, true));
    const [row] = await tx.update(intakeForms).set({ isDefault: true }).where(eq(intakeForms.id, formId)).returning();
    await audit(tx, actorId, "intake_form.made_default", formId, form.name);
    return row;
  });
}

// What the intake page offers: every active form with a published
// version, the default first, each with the items of its current
// version.
export async function formsInUse(db: Db) {
  const forms = (await listForms(db)).filter((f) => f.active && f.currentVersionId);
  return Promise.all(
    forms.map(async (f) => ({
      id: f.id,
      name: f.name,
      description: f.description,
      isDefault: f.isDefault,
      version: {
        id: f.currentVersionId!,
        versionNumber: f.currentVersionNumber!,
        items: await itemsFor(db, f.currentVersionId!),
      },
    })),
  );
}

/* ------------------------------------------------------------------ *
 * Filling one in.
 * ------------------------------------------------------------------ */

export type PreparedIntake = {
  formName: string;
  versionId: string;
  versionNumber: number;
  items: IntakeItem[];
  answers: Answers;
  documents: IntakeFormSubmission["documents"];
};

// Checked before anything is written: the version, then every answer and
// file against it. Called outside the admission's transaction so a
// refusal costs nothing.
export async function prepare(db: Db, submission: IntakeFormSubmission, core: IntakeCoreValues): Promise<PreparedIntake> {
  const [version] = await db
    .select({
      id: intakeFormVersions.id,
      formId: intakeFormVersions.formId,
      status: intakeFormVersions.status,
      versionNumber: intakeFormVersions.versionNumber,
      formName: intakeForms.name,
      active: intakeForms.active,
    })
    .from(intakeFormVersions)
    .innerJoin(intakeForms, eq(intakeForms.id, intakeFormVersions.formId))
    .where(eq(intakeFormVersions.id, submission.versionId));
  if (!version || version.status !== "published") throw unprocessable("That intake form version isn't in use");
  if (!version.active) throw conflict("That intake form has been retired");
  // Published while somebody was mid-intake: say so, rather than file
  // their answers against wording the form no longer uses. The page
  // reloads the new version and keeps every answer that carries over.
  const current = await currentVersion(db, version.formId);
  if (current && current.id !== version.id) {
    throw new AppError(
      409,
      "intake_version_changed",
      "The intake form was updated while you were filling it in. It has been reloaded: check the answers and send it again.",
    );
  }
  const items = await itemsFor(db, version.id);
  const { problems, answers } = intakeSubmissionProblems(items, submission, core);
  if (problems.length > 0) throw unprocessable(`The intake form isn't complete: ${problems.join("; ")}`);
  return {
    formName: version.formName,
    versionId: version.id,
    versionNumber: version.versionNumber,
    items,
    answers,
    documents: submission.documents,
  };
}

// Written inside the transaction that opens the stay (or, on a record
// admitted without one, on its own): the intake, a consent for each one
// agreed to, and a waiting document for each file. Returns the documents
// so the caller can hand out upload links once the transaction commits.
export async function record(
  tx: Db,
  prepared: PreparedIntake,
  target: { participantId: string; episodeId: string; episodeStartDate: string },
  actorId: string,
) {
  const [intake] = await tx
    .insert(intakes)
    .values({
      participantId: target.participantId,
      episodeId: target.episodeId,
      versionId: prepared.versionId,
      answers: prepared.answers,
      recordedById: actorId,
    })
    .returning();

  // Agreeing on the intake is signing the form: the consent is on the
  // record from today, expiring a year from enrollment like any other
  // (M16), and points back at the intake for the words agreed to.
  // Declining records nothing here; the intake keeps the answer.
  const agreed = prepared.items.filter((i) => i.kind === "consent" && prepared.answers[i.stableId] === "agreed");
  if (agreed.length > 0) {
    await tx.insert(consents).values(
      agreed.map((item) => ({
        participantId: target.participantId,
        episodeId: target.episodeId,
        type: item.consentType!,
        formName: item.title,
        signedDate: todayInOrg(),
        expiresDate: addDays(target.episodeStartDate, CONSENT_VALID_DAYS),
        recordedById: actorId,
        intakeId: intake.id,
        intakeItemId: item.stableId,
      })),
    );
  }

  const titles = new Map(prepared.items.map((i) => [i.stableId, i.title]));
  const pending =
    prepared.documents.length === 0
      ? []
      : await tx
          .insert(documents)
          .values(
            prepared.documents.map((d) => ({
              participantId: target.participantId,
              description: titles.get(d.itemId)!,
              storageKey: opaqueKey(),
              originalFilename: d.filename,
              contentType: d.contentType,
              sizeBytes: d.sizeBytes,
              uploadedById: actorId,
              intakeId: intake.id,
              intakeItemId: d.itemId,
            })),
          )
          .returning({
            id: documents.id,
            itemId: documents.intakeItemId,
            filename: documents.originalFilename,
            storageKey: documents.storageKey,
            contentType: documents.contentType,
          });

  const declined = prepared.items.filter((i) => i.kind === "consent" && prepared.answers[i.stableId] === "declined").length;
  await writeAudit(tx, {
    actorUserId: actorId,
    action: "intake.recorded",
    entityType: "participant",
    entityId: target.participantId,
    // The form's own words and counts only: the answers are the
    // participant's, and the audit log isn't where they're read.
    detail:
      `${prepared.formName} v${prepared.versionNumber}: ${Object.keys(prepared.answers).length} answers, ` +
      `${agreed.length} consents agreed, ${declined} declined, ${pending.length} files to upload`,
  });
  return { intakeId: intake.id, pending };
}

// After the commit: a signed link per waiting file. Signing can reach
// Cloud Storage's signer, which is no reason to hold a transaction open.
export async function uploadLinks(
  storage: StorageProvider,
  pending: { id: string; itemId: string | null; filename: string; storageKey: string; contentType: string }[],
) {
  return Promise.all(
    pending.map(async (p) => ({
      documentId: p.id,
      itemId: p.itemId,
      filename: p.filename,
      upload: await storage.createUploadUrl(p.storageKey, p.contentType, DOCUMENT_MAX_BYTES),
    })),
  );
}

// What a rule can follow on a record that already exists: the health
// plan, and the age on the open stay's enrollment date.
export async function participantCore(db: Db, participantId: string) {
  const [row] = await db
    .select({ payer: participants.payer, dateOfBirth: participants.dateOfBirth, startDate: episodes.startDate })
    .from(participants)
    .leftJoin(episodes, and(eq(episodes.participantId, participants.id), eq(episodes.status, "open")))
    .where(eq(participants.id, participantId));
  if (!row) throw notFound("Participant not found");
  return row;
}

// An intake for a stay that was admitted without one: readmission, a
// record from before the intake form, a paper intake typed up later.
export async function recordOnRecord(db: Db, participantId: string, prepared: PreparedIntake, actorId: string) {
  const [episode] = await db
    .select()
    .from(episodes)
    .where(and(eq(episodes.participantId, participantId), eq(episodes.status, "open")));
  if (!episode) throw conflict("This record is closed — an intake is filed against an open stay");
  try {
    return await db.transaction(async (raw) =>
      record(raw as unknown as Db, prepared, { participantId, episodeId: episode.id, episodeStartDate: episode.startDate }, actorId),
    );
  } catch (e) {
    if ((e as { code?: string; constraint?: string }).code === "23505") {
      throw conflict("This stay already has an intake form");
    }
    throw e;
  }
}

/* ------------------------------------------------------------------ *
 * Reading them back.
 * ------------------------------------------------------------------ */

export async function listForParticipant(db: Db, participantId: string) {
  return db
    .select({
      id: intakes.id,
      episodeId: intakes.episodeId,
      formName: intakeForms.name,
      versionNumber: intakeFormVersions.versionNumber,
      recordedAt: intakes.recordedAt,
      recordedByName: users.displayName,
    })
    .from(intakes)
    .innerJoin(intakeFormVersions, eq(intakeFormVersions.id, intakes.versionId))
    .innerJoin(intakeForms, eq(intakeForms.id, intakeFormVersions.formId))
    .innerJoin(users, eq(users.id, intakes.recordedById))
    .where(eq(intakes.participantId, participantId))
    .orderBy(desc(intakes.recordedAt));
}

export async function findIntake(db: Db, id: string) {
  const [row] = await db.select().from(intakes).where(eq(intakes.id, id));
  if (!row) throw notFound("Intake not found");
  return row;
}

// One intake as it was filled in: the version's items, the answers, the
// consents it recorded (with their status now, derived) and the files.
export async function getIntake(db: Db, id: string) {
  const intake = await findIntake(db, id);
  const version = await getVersion(db, intake.versionId);
  const [recorder] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, intake.recordedById));
  const consentRows = await db
    .select({
      id: consents.id,
      itemId: consents.intakeItemId,
      formName: consents.formName,
      type: consents.type,
      signedDate: consents.signedDate,
      expiresDate: consents.expiresDate,
      revokedAt: consents.revokedAt,
      revokedReason: consents.revokedReason,
    })
    .from(consents)
    .where(eq(consents.intakeId, id));
  const docRows = await db
    .select({
      id: documents.id,
      itemId: documents.intakeItemId,
      originalFilename: documents.originalFilename,
      contentType: documents.contentType,
      sizeBytes: documents.sizeBytes,
      status: documents.status,
      uploadedAt: documents.uploadedAt,
      voidReason: documents.voidReason,
    })
    .from(documents)
    .where(eq(documents.intakeId, id))
    .orderBy(asc(documents.createdAt));
  return {
    id: intake.id,
    participantId: intake.participantId,
    episodeId: intake.episodeId,
    recordedAt: intake.recordedAt,
    recordedByName: recorder?.name ?? null,
    formName: version.formName,
    versionNumber: version.versionNumber,
    items: version.items,
    answers: intake.answers,
    consents: consentRows.map(({ revokedAt, ...c }) => ({
      ...c,
      revokedAt,
      status: effectiveStatus({ revokedAt, expiresDate: c.expiresDate }),
    })),
    documents: docRows,
  };
}

// Only the person who filled in the intake finishes its uploads, and
// only that intake's files: the record may already be on somebody
// else's caseload, so this, not the record's documents route, is how
// the files they just chose reach it.
export async function assertOwnIntakeDocument(db: Db, intakeId: string, documentId: string, actorId: string) {
  const intake = await findIntake(db, intakeId);
  const [doc] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.intakeId, intakeId)));
  if (!doc || intake.recordedById !== actorId) throw notFound("Document not found");
  return doc;
}
