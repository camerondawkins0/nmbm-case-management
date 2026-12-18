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
  intakeSignatures,
  users,
} from "@nmbm/db";
import { and, asc, desc, eq, isNull, max, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  addDays,
  ageOn,
  CONSENT_VALID_DAYS,
  foldCoreRules,
  intakeAnswerProblem,
  isAnswerable,
  CHOICE_TYPES,
  isGridType,
  PNG_DATA_URL_PREFIX,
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
import { checkPublishRevision, claimDraft, markPublished, notADraft } from "../../lib/draft-saves.js";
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
    subquestions: r.subquestions,
    showIf: (r.showIf as IntakeItem["showIf"]) ?? null,
    consentType: r.consentType,
    signature: r.signature as IntakeItem["signature"],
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
      revision: intakeFormVersions.revision,
      savedAt: intakeFormVersions.savedAt,
      savedByName: users.displayName,
    })
    .from(intakeFormVersions)
    .innerJoin(intakeForms, eq(intakeForms.id, intakeFormVersions.formId))
    .leftJoin(users, eq(users.id, intakeFormVersions.savedById))
    .where(eq(intakeFormVersions.id, versionId));
  if (!version) throw notFound("Intake form version not found");
  return { ...version, items: await itemsFor(db, versionId) };
}

const PUBLISHED_INTAKE = "A published version can't be changed — start a new draft of the intake form instead";

async function requireDraft(db: Db, versionId: string) {
  const [version] = await db.select().from(intakeFormVersions).where(eq(intakeFormVersions.id, versionId));
  if (!version) throw notFound("Intake form version not found");
  // A published version is what people were asked and what they agreed
  // to. Changing it would put different words beside their answers and
  // their signatures.
  if (version.status !== "draft") throw notADraft(PUBLISHED_INTAKE);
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
        item.kind === "question" && (CHOICE_TYPES.has(item.questionType ?? "") || isGridType(item.questionType))
          ? item.options
          : [],
      subquestions: item.kind === "question" && isGridType(item.questionType) ? (item.subquestions ?? []) : [],
      showIf: item.showIf ?? null,
      consentType: item.kind === "consent" ? item.consentType! : null,
      signature: item.kind === "consent" ? item.signature : "none",
    })),
  );
}

// Saved as the administrator types; see the forms' builder and
// lib/draft-saves.ts for the revision.
export async function saveDraftItems(db: Db, versionId: string, items: IntakeItemInput[], actorId: string, revision?: number) {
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
  await db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const claimed = await claimDraft(tx, intakeFormVersions, versionId, actorId, revision, {
      notFound: "Intake form version not found",
      published: PUBLISHED_INTAKE,
    });
    if (claimed.audit) {
      const [{ formId }] = await tx.select({ formId: intakeFormVersions.formId }).from(intakeFormVersions).where(eq(intakeFormVersions.id, versionId));
      await audit(tx, actorId, "intake_form.draft_saved", formId, `version ${claimed.versionNumber}`);
    }
    await writeItems(tx, versionId, items);
  });
  return getVersion(db, versionId);
}

export async function publish(db: Db, versionId: string, actorId: string, revision?: number) {
  const version = await requireDraft(db, versionId);
  checkPublishRevision(version, revision);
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

  const published = await markPublished(db, intakeFormVersions, versionId, version.revision, actorId);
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

export type PreparedSignature = {
  itemId: string;
  kind: "typed" | "drawn";
  typedName: string | null;
  image: Buffer | null;
};

export type PreparedIntake = {
  formName: string;
  versionId: string;
  versionNumber: number;
  items: IntakeItem[];
  answers: Answers;
  documents: IntakeFormSubmission["documents"];
  signatures: PreparedSignature[];
};

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// The schema checked the data URL's shape and size; the bytes have to
// be a PNG too, or the record would show a broken image as somebody's
// signature.
function signatureBytes(dataUrl: string): Buffer {
  const bytes = Buffer.from(dataUrl.slice(PNG_DATA_URL_PREFIX.length), "base64");
  if (bytes.length < PNG_MAGIC.length || !bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    throw unprocessable("A drawn signature didn't come through as an image. Clear it and sign again.");
  }
  return bytes;
}

// Checked before anything is written: the version, then every answer,
// file and signature against it. Called outside the admission's
// transaction so a refusal costs nothing.
//
// `pinned` is the version an intake under way was opened on. The
// participant (or whoever finishes it) answers the wording they were
// given, even if NMBM have published a newer version or retired the
// form since: what they agreed to is what gets filed.
export async function prepare(
  db: Db,
  submission: IntakeFormSubmission,
  core: IntakeCoreValues,
  pinned?: string,
): Promise<PreparedIntake> {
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
  if (pinned) {
    if (!version || version.id !== pinned) {
      throw new AppError(409, "intake_version_changed", "This intake was started on a different version of the form. Reload it and try again.");
    }
  } else {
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
  }
  const items = await itemsFor(db, version.id);
  const { problems, answers, signatures } = intakeSubmissionProblems(items, submission, core);
  if (problems.length > 0) throw unprocessable(`The intake form isn't complete: ${problems.join("; ")}`);
  return {
    formName: version.formName,
    versionId: version.id,
    versionNumber: version.versionNumber,
    items,
    answers,
    documents: submission.documents,
    signatures: signatures.map((s) => ({
      itemId: s.itemId,
      kind: s.kind,
      typedName: s.kind === "typed" ? s.typedName! : null,
      image: s.kind === "drawn" ? signatureBytes(s.image!) : null,
    })),
  };
}

type Target = { participantId: string; episodeId: string; episodeStartDate: string };

// What finishing an intake files on the record: a consent for each one
// agreed to, its signature, and a waiting document for each file.
// `actorId` is null when the participant finished it themselves: the
// consents and files then name no staff member, as a 'self' form's
// answers don't. Returns the documents so the caller can hand out
// upload links once the transaction commits.
async function fileContents(
  tx: Db,
  intakeId: string,
  prepared: PreparedIntake,
  target: Target,
  actorId: string | null,
  how: string,
) {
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
        intakeId,
        intakeItemId: item.stableId,
      })),
    );
  }
  if (prepared.signatures.length > 0) {
    await tx.insert(intakeSignatures).values(prepared.signatures.map((s) => ({ intakeId, ...s })));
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
              intakeId,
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
      `${prepared.formName} v${prepared.versionNumber} ${how}: ${Object.keys(prepared.answers).length} answers, ` +
      `${agreed.length} consents agreed, ${declined} declined, ${prepared.signatures.length} signatures, ` +
      `${pending.length} files to upload`,
  });
  return { intakeId, pending };
}

// Filled in with staff at admission: written inside the transaction that
// opens the stay, finished from the start.
export async function record(tx: Db, prepared: PreparedIntake, target: Target, actorId: string) {
  const now = new Date();
  const [intake] = await tx
    .insert(intakes)
    .values({
      participantId: target.participantId,
      episodeId: target.episodeId,
      versionId: prepared.versionId,
      answers: prepared.answers,
      startedById: actorId,
      recordedById: actorId,
      completedAt: now,
      mode: "staff",
    })
    .returning();
  return fileContents(tx, intake.id, prepared, target, actorId, "with staff");
}

// Opening one to be finished later: handed to the participant on the
// kiosk or a link, or, at readmission, for staff to fill in on the
// record. Pinned to the form's current version now. Inside the
// transaction that opens the stay, so a stay never exists without one.
export async function open(tx: Db, formId: string, mode: "staff" | "self", target: Target, actorId: string) {
  const [form] = await tx.select().from(intakeForms).where(eq(intakeForms.id, formId));
  const version = form?.active ? await currentVersion(tx, formId) : undefined;
  if (!form || !version) throw unprocessable("That intake form isn't in use");
  const [intake] = await tx
    .insert(intakes)
    .values({
      participantId: target.participantId,
      episodeId: target.episodeId,
      versionId: version.id,
      startedById: actorId,
      mode,
    })
    .returning();
  await writeAudit(tx, {
    actorUserId: actorId,
    action: "intake.opened",
    entityType: "participant",
    entityId: target.participantId,
    detail: `${form.name} v${version.versionNumber}, ${mode === "self" ? "for the participant to fill in" : "for staff to fill in"}`,
  });
  return intake;
}

// Finishing one that was under way. Conditional on still being under
// way, so the participant submitting on the tablet and a worker
// finishing it at the desk at the same moment file it once, not twice.
export async function completePending(
  tx: Db,
  intakeId: string,
  prepared: PreparedIntake,
  actorId: string | null,
  how: string,
) {
  const [done] = await tx
    .update(intakes)
    .set({ answers: prepared.answers, completedAt: new Date(), recordedById: actorId })
    .where(and(eq(intakes.id, intakeId), isNull(intakes.completedAt)))
    .returning();
  if (!done) throw conflict("This intake has already been finished");
  const [episode] = await tx.select().from(episodes).where(eq(episodes.id, done.episodeId));
  return fileContents(
    tx,
    intakeId,
    prepared,
    { participantId: done.participantId, episodeId: done.episodeId, episodeStartDate: episode.startDate },
    actorId,
    how,
  );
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

// Whether admission and readmission have to come with an intake: yes,
// whenever NMBM have an intake form in use (Cameron, 2026-12-09: "An
// intake is always necessary"). Before the first one is published
// there's nothing to fill in, and admission works as it did.
export async function intakeRequired(db: Db) {
  const [row] = await db
    .select({ id: intakeFormVersions.id })
    .from(intakeFormVersions)
    .innerJoin(intakeForms, eq(intakeForms.id, intakeFormVersions.formId))
    .where(and(eq(intakeForms.active, true), eq(intakeFormVersions.status, "published")))
    .limit(1);
  return Boolean(row);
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

// The same, for one intake: its own stay's enrollment date, so an
// intake finished after the stay has moved on still follows the rules
// as they stood when it was opened.
export async function coreForIntake(db: Db, intake: { participantId: string; episodeId: string }): Promise<IntakeCoreValues> {
  const [row] = await db
    .select({ payer: participants.payer, dateOfBirth: participants.dateOfBirth, startDate: episodes.startDate })
    .from(participants)
    .innerJoin(episodes, eq(episodes.id, intake.episodeId))
    .where(eq(participants.id, intake.participantId));
  return { payer: row.payer, age: ageOn(row.dateOfBirth, row.startDate) };
}

// The open stay and its intake, if it has one yet: what the record's
// "complete the intake" page fills in.
export async function openStayIntake(db: Db, participantId: string): Promise<{
  episode: typeof episodes.$inferSelect | null;
  intake: typeof intakes.$inferSelect | null;
}> {
  const [episode] = await db
    .select()
    .from(episodes)
    .where(and(eq(episodes.participantId, participantId), eq(episodes.status, "open")));
  if (!episode) return { episode: null, intake: null };
  const [intake] = await db.select().from(intakes).where(eq(intakes.episodeId, episode.id));
  return { episode, intake: intake ?? null };
}

// Staff finishing an intake on the record: one opened for them at
// readmission, one the participant didn't finish on the kiosk or link
// (their answers so far come with it, and their code or link stops
// working), or a stay from before the intake form that never had one.
export async function recordOnRecord(
  db: Db,
  participantId: string,
  prepared: PreparedIntake,
  actorId: string,
  ending: (tx: Db, intakeId: string) => Promise<unknown>,
) {
  const stay = await openStayIntake(db, participantId);
  const { intake } = stay;
  if (!stay.episode) throw conflict("This record is closed — an intake is filed against an open stay");
  const episode = stay.episode;
  if (intake?.completedAt) throw conflict("This stay already has an intake form");
  try {
    return await db.transaction(async (raw) => {
      const tx = raw as unknown as Db;
      if (intake) {
        await ending(tx, intake.id);
        return completePending(tx, intake.id, prepared, actorId, "with staff");
      }
      return record(tx, prepared, { participantId, episodeId: episode.id, episodeStartDate: episode.startDate }, actorId);
    });
  } catch (e) {
    if ((e as { code?: string; constraint?: string }).code === "23505") {
      throw conflict("This stay already has an intake form");
    }
    throw e;
  }
}

/* ------------------------------------------------------------------ *
 * The participant's side: the kiosk and the link (modules/assessments
 * kiosk.ts and links.ts) decide who is asking, then call these with the
 * one intake their code or link names.
 * ------------------------------------------------------------------ */

// The form as the participant sees it: the items with every rule on the
// health plan or age already decided (foldCoreRules), and their answers
// so far. Nothing else about them or their record.
export async function participantForm(db: Db, intake: typeof intakes.$inferSelect) {
  const version = await getVersion(db, intake.versionId);
  const items = foldCoreRules(version.items, await coreForIntake(db, intake));
  return {
    kind: "intake" as const,
    formName: version.formName,
    items: items.map((i) => ({
      stableId: i.stableId,
      sortOrder: i.sortOrder,
      kind: i.kind,
      questionType: i.questionType ?? null,
      title: i.title,
      body: i.body ?? null,
      required: i.required,
      options: i.options,
      subquestions: i.subquestions ?? [],
      showIf: i.showIf ?? null,
      signature: i.signature,
    })),
    answers: intake.answers,
  };
}

// Answers as the participant goes, so stopping partway keeps them.
// Merged in the database, as the forms' are.
export async function participantSave(db: Db, intake: typeof intakes.$inferSelect, patch: Record<string, unknown>) {
  const items = await itemsFor(db, intake.versionId);
  const byId = new Map(items.map((i) => [i.stableId, i]));
  const set: Answers = {};
  const cleared: string[] = [];
  for (const [id, value] of Object.entries(patch)) {
    const item = byId.get(id);
    if (!item || !isAnswerable(item)) throw unprocessable("An answer was sent for something this intake form doesn't ask");
    if (value === null) {
      cleared.push(id);
      continue;
    }
    const problem = intakeAnswerProblem(item, value as Answers[string]);
    if (problem) throw unprocessable(`"${item.title.slice(0, 60)}" ${problem}`);
    set[id] = value as Answers[string];
  }
  const [updated] = await db
    .update(intakes)
    .set({
      answers: sql`(${intakes.answers} || ${JSON.stringify(set)}::jsonb)
        - array(select jsonb_array_elements_text(${JSON.stringify(cleared)}::jsonb))`,
    })
    .where(and(eq(intakes.id, intake.id), isNull(intakes.completedAt)))
    .returning();
  if (!updated) throw conflict("This intake has already been finished");
  return { answers: updated.answers };
}

// Finishing on the kiosk or link: the saved answers with the files and
// signatures sent now, checked as staff's would be, then filed with no
// staff member named. Returns upload links; the files follow.
export async function participantSubmit(
  db: Db,
  storage: StorageProvider,
  intake: typeof intakes.$inferSelect,
  body: { documents: IntakeFormSubmission["documents"]; signatures: IntakeFormSubmission["signatures"] },
  how: string,
) {
  const prepared = await prepare(
    db,
    { versionId: intake.versionId, answers: intake.answers, documents: body.documents, signatures: body.signatures },
    await coreForIntake(db, intake),
    intake.versionId,
  );
  const { pending } = await db.transaction(async (raw) =>
    completePending(raw as unknown as Db, intake.id, prepared, null, how),
  );
  return { uploads: await uploadLinks(storage, pending) };
}

// The participant's files are in storage: the server checks each before
// the record shows it, as for staff uploads. A file that never arrived
// stays waiting, and the record says so.
export async function participantFinishUploads(db: Db, storage: StorageProvider, intakeId: string) {
  const waiting = await db
    .select()
    .from(documents)
    .where(and(eq(documents.intakeId, intakeId), eq(documents.status, "pending"), isNull(documents.uploadedById)));
  let received = 0;
  for (const doc of waiting) {
    const stored = await storage.stat(doc.storageKey);
    if (!stored || stored.size > DOCUMENT_MAX_BYTES) continue;
    await db
      .update(documents)
      .set({ status: "uploaded", uploadedAt: new Date(), sizeBytes: stored.size })
      .where(and(eq(documents.id, doc.id), eq(documents.status, "pending")));
    await writeAudit(db, {
      actorUserId: null,
      action: "document.uploaded",
      entityType: "participant",
      entityId: doc.participantId,
      detail: `${doc.description} (${doc.contentType}, ${stored.size} bytes), by the participant on their intake`,
    });
    received++;
  }
  return { received, missing: waiting.length - received };
}

/* ------------------------------------------------------------------ *
 * Reading them back.
 * ------------------------------------------------------------------ */

export async function listForParticipant(db: Db, participantId: string) {
  const recorder = alias(users, "recorder");
  return db
    .select({
      id: intakes.id,
      episodeId: intakes.episodeId,
      formName: intakeForms.name,
      versionNumber: intakeFormVersions.versionNumber,
      mode: intakes.mode,
      recordedAt: intakes.recordedAt,
      completedAt: intakes.completedAt,
      recordedByName: recorder.displayName,
      startedByName: users.displayName,
    })
    .from(intakes)
    .innerJoin(intakeFormVersions, eq(intakeFormVersions.id, intakes.versionId))
    .innerJoin(intakeForms, eq(intakeForms.id, intakeFormVersions.formId))
    .innerJoin(users, eq(users.id, intakes.startedById))
    .leftJoin(recorder, eq(recorder.id, intakes.recordedById))
    .where(eq(intakes.participantId, participantId))
    .orderBy(desc(intakes.recordedAt));
}

export async function findIntake(db: Db, id: string) {
  const [row] = await db.select().from(intakes).where(eq(intakes.id, id));
  if (!row) throw notFound("Intake not found");
  return row;
}

// One intake as it was filled in: the version's items, the answers, the
// consents it recorded (with their status now, derived), the signatures
// and the files.
export async function getIntake(db: Db, id: string) {
  const intake = await findIntake(db, id);
  const version = await getVersion(db, intake.versionId);
  const [recorder] = intake.recordedById
    ? await db.select({ name: users.displayName }).from(users).where(eq(users.id, intake.recordedById))
    : [];
  const [starter] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, intake.startedById));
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
  const signatureRows = await db.select().from(intakeSignatures).where(eq(intakeSignatures.intakeId, id));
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
    versionId: intake.versionId,
    mode: intake.mode,
    recordedAt: intake.recordedAt,
    completedAt: intake.completedAt,
    recordedByName: recorder?.name ?? null,
    startedByName: starter?.name ?? null,
    formName: version.formName,
    versionNumber: version.versionNumber,
    items: version.items,
    answers: intake.answers,
    consents: consentRows.map(({ revokedAt, ...c }) => ({
      ...c,
      revokedAt,
      status: effectiveStatus({ revokedAt, expiresDate: c.expiresDate }),
    })),
    signatures: signatureRows.map((s) => ({
      itemId: s.itemId,
      kind: s.kind,
      typedName: s.typedName,
      image: s.image ? `${PNG_DATA_URL_PREFIX}${s.image.toString("base64")}` : null,
      signedAt: s.signedAt,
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
