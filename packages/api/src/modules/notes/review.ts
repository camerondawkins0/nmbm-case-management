import type { Db } from "@nmbm/db";
import { isDeepStrictEqual } from "node:util";
import { carePlanGoals, noteRevisions, noteTemplates, notes, participants, users } from "@nmbm/db";
import { eq, desc, and, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { ContactResult, NoteRevise, Permission } from "@nmbm/shared";
import { builtNoteContent, versionForNote } from "../config/note-template-builder.js";
import { assertNoteService, assertNoteTemplate, serviceNameSql } from "../config/service.js";
import { followNoteEdit } from "../billing/service.js";
import { assertServiceDate, checkedContactDetails, goalNeeded, noteContent, notifyReviewers, templateContent } from "./service.js";
import { assertNoteGoal } from "../care-plans/goals.js";
import { endEditDraft } from "./drafts.js";
import { lockClient } from "../../lib/client-lock.js";
import { noteWork, syncHousingLog, workLink } from "../housing/work-notes.js";
import { keepVisible } from "../../lib/caseload.js";
import { conflict, badRequest, forbidden, notFound } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { notify } from "../../lib/notify.js";

// U6's other half. Approval columns existed from the first migration,
// but nothing could reach them — notes.approve was granted to the
// Program Manager and Clinical Director and then never checked.

// U6 has two chains: a CHW supervisor signs off CHW notes, the Clinical
// Director signs off interns'. Which one a note is in was fixed when it
// was written (notes.clinical_review); which ones a reviewer may sign is
// what they hold. Each sees only the queue they can act on.
export function reviewableKinds(held: Set<Permission>) {
  const kinds: boolean[] = [];
  if (held.has("notes.approve")) kinds.push(false);
  if (held.has("notes.approve.clinical")) kinds.push(true);
  return kinds;
}

function assertMayReview(note: { clinicalReview: boolean }, held: Set<Permission>) {
  if (reviewableKinds(held).includes(note.clinicalReview)) return;
  throw forbidden(
    note.clinicalReview
      ? "This note goes to clinical review. Someone who can review clinical notes signs it off."
      : "This note is signed off by a CHW supervisor, not by clinical review.",
  );
}

// Counted, not stored: one more than the last each time it's changed.
const revisionSql = sql<number>`(select count(*)::int from "note_revisions" r where r.note_id = "notes"."id")`;

// A note can be changed while it waits, so the decision says which
// version was read, and one about an earlier version is refused.
async function assertReadLatest(tx: Db, id: string, revision: number | undefined) {
  if (revision === undefined) return;
  const [now] = await tx.select({ n: sql<number>`count(*)::int` }).from(noteRevisions).where(eq(noteRevisions.noteId, id));
  if (now!.n !== revision) throw conflict("The author changed this note after you opened it. Read it again before deciding.");
}

export async function listAwaitingReview(db: Db, held: Set<Permission>, visible: Set<string> | "all") {
  const kinds = reviewableKinds(held);
  if (kinds.length === 0) return [];
  const rows = await db
    .select({
      id: notes.id,
      clinicalReview: notes.clinicalReview,
      authorClinical: notes.authorClinical,
      serviceDate: notes.serviceDate,
      // Table spelled out: Drizzle only qualifies columns here because this
      // query has joins, which is too easy to lose.
      serviceName: serviceNameSql(sql`"notes"."service_id"`),
      body: notes.body,
      clinicalForm: notes.clinicalForm,
      clinicalContent: notes.clinicalContent,
      templateVersionId: notes.templateVersionId,
      templateAnswers: notes.templateAnswers,
      contactDetails: notes.contactDetails,
      contactResult: notes.contactResult,
      workMinutes: notes.workMinutes,
      workMethod: notes.workMethod,
      createdAt: notes.createdAt,
      // How many times it has been changed, sent back with the decision.
      revision: revisionSql,
      authorName: users.displayName,
      participantId: participants.id,
      firstName: participants.firstName,
      lastName: participants.lastName,
      // The queue is grouped by whose caseload the client is on today, which
      // is not always the author (an intern, someone covering). A closed case
      // has no case manager and groups on its own. One row each, so a client
      // never shows twice whatever the assignments table holds.
      caseManagerId: sql<string | null>`(select a.worker_id from "assignments" a where a.participant_id = ${participants.id} and a.ended_at is null order by a.started_at desc limit 1)`,
      caseManagerName: sql<string | null>`(select u.display_name from "assignments" a join "users" u on u.id = a.worker_id where a.participant_id = ${participants.id} and a.ended_at is null order by a.started_at desc limit 1)`,
    })
    .from(notes)
    .innerJoin(users, eq(users.id, notes.authorId))
    .innerJoin(participants, eq(participants.id, notes.participantId))
    .where(and(eq(notes.status, "pending_review"), inArray(notes.clinicalReview, kinds)))
    .orderBy(desc(notes.serviceDate), desc(notes.createdAt));
  // Reviewing a note is reading the record it's on.
  return keepVisible(rows, visible);
}

// What the author needs to see: their own work that bounced.
export async function listReturnedToAuthor(db: Db, authorId: string) {
  return db
    .select({
      id: notes.id,
      body: notes.body,
      serviceDate: notes.serviceDate,
      reviewNote: notes.reviewNote,
      createdAt: notes.createdAt,
      participantId: participants.id,
      firstName: participants.firstName,
      lastName: participants.lastName,
    })
    .from(notes)
    .innerJoin(participants, eq(participants.id, notes.participantId))
    .where(and(eq(notes.authorId, authorId), eq(notes.status, "needs_revision")))
    .orderBy(desc(notes.createdAt));
}

export async function findNote(db: Db, id: string) {
  return load(db, id);
}

async function load(db: Db, id: string, { lock = false } = {}) {
  const query = db.select().from(notes).where(eq(notes.id, id));
  const [note] = await (lock ? query.for("no key update") : query);
  if (!note) throw notFound("Note not found");
  return note;
}

export async function approve(db: Db, id: string, reviewerId: string, held: Set<Permission>, revision?: number) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const note = await load(tx, id, { lock: true });
    assertMayReview(note, held);
    if (note.status === "approved") throw conflict("Already approved");
    // A reviewer signing off their own note defeats the point of the
    // chain — U6 describes a supervisor reviewing someone else's work.
    if (note.authorId === reviewerId) {
      throw conflict("A note can't be approved by the person who wrote it");
    }
    await assertReadLatest(tx, id, revision);

    const [row] = await tx
      .update(notes)
      .set({ status: "approved", approvedById: reviewerId, approvedAt: new Date(), reviewNote: null })
      .where(eq(notes.id, id))
      .returning();

    await writeAudit(tx, {
      actorUserId: reviewerId,
      action: "note.approved",
      entityType: "note",
      entityId: id,
    });
    return row;
  });
}

export async function returnForRevision(
  db: Db,
  id: string,
  reviewerId: string,
  reviewNote: string | undefined,
  held: Set<Permission>,
  revision?: number,
) {
  const row = await db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const note = await load(tx, id, { lock: true });
    assertMayReview(note, held);
    if (note.status === "needs_revision") throw conflict("Already returned");
    if (!reviewNote) throw badRequest("Say why the note is being returned");
    await assertReadLatest(tx, id, revision);

    const [returned] = await tx
      .update(notes)
      .set({ status: "needs_revision", reviewNote, approvedById: null, approvedAt: null })
      .where(eq(notes.id, id))
      .returning();

    await writeAudit(tx, {
      actorUserId: reviewerId,
      action: "note.returned",
      entityType: "note",
      entityId: id,
      detail: reviewNote,
    });
    return returned!;
  });
  await notify(db, {
    kind: "note_returned",
    entityId: id,
    participantId: row.participantId,
    actorId: reviewerId,
    to: { userIds: [row.authorId] },
  });
  return row;
}

// Its author's changes to a note already submitted, whatever its review
// says (Cameron, 2026-12-22): the outcome, the day, the service, the goal,
// the template and what it says. Who wrote it, when, and about whom stay.
//
// - What it said before is kept whole in note_revisions, so nothing
//   somebody read, signed or billed is lost.
// - An approval was of what the note said then, so changing an approved
//   note sends it back for review, unless its author signs their own (as
//   on creation). Saving it unchanged leaves the approval alone.
// - Editing a returned note resubmits it: the author shouldn't have to
//   find a separate "submit" button after fixing what was asked for.
export async function editNote(db: Db, id: string, authorId: string, held: Set<Permission>, input: NoteRevise) {
  const result = await db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    // Locked, so a sign-off and an edit take turns: see approve.
    const note = await load(tx, id, { lock: true });
    if (note.authorId !== authorId) throw conflict("Only the author can edit this note");

    const contactResult = input.contactResult ?? note.contactResult;
    const serviceDate = input.serviceDate ?? note.serviceDate;
    if (serviceDate !== note.serviceDate) assertServiceDate(serviceDate);
    // The service it already names is fine even once it's retired.
    const serviceId =
      input.serviceId === undefined || input.serviceId === note.serviceId ? note.serviceId : await assertNoteService(tx, input.serviceId);
    const goalId = input.goalId === undefined ? note.goalId : await assertNoteGoal(tx, input.goalId, note.episodeId, note.goalId);
    const content = await editedContent(tx, note, input, contactResult, goalId, held);
    const work = await editedWork(tx, note, input, serviceId, contactResult);
    const contactDetails = checkedContactDetails(
      // Left out, it stays, except that a contact that turns out never to have
      // been made covered nothing.
      input.contactDetails !== undefined
        ? input.contactDetails
        : contactResult === "contacted"
          ? note.contactDetails
          : note.contactDetails && { ...note.contactDetails, activities: [], attendees: null },
      contactResult,
      content.clinicalForm,
      work.workMethod,
    );

    // Past every refusal, so what was autosaved of these changes is done
    // with, whether or not they came to anything.
    await endEditDraft(tx, id, authorId);

    const next = { contactResult, serviceDate, serviceId, goalId, contactDetails, ...work, ...content };
    // A built or clinical note's text is written from its answers or
    // sections, so those say whether it changed: the text alone can differ
    // because the template has been renamed.
    const { body: _b, ...facts } = next;
    const derived = next.templateVersionId !== null || next.clinicalForm !== null;
    const changed =
      Object.entries(facts).some(([k, v]) => !same(v, note[k as keyof typeof facts])) || (!derived && next.body !== note.body);
    // Moving it to another authorization isn't a change to what the note
    // says, so it leaves the approval alone.
    const log = async (row: NoteRow) => {
      if (note.workMinutes === null && row.workMinutes === null) return null;
      await lockClient(tx, note.participantId);
      return syncHousingLog(tx, row, authorId, { authorizationId: input.authorizationId, ask: true, serviceChanged: serviceId !== note.serviceId });
    };
    if (!changed && note.status !== "needs_revision") {
      const housing = input.authorizationId ? await log(note) : null;
      return { note, before: note, changed, billingVoided: housing?.billingVoided ?? false, housing };
    }

    const { voided } = await followNoteEdit(tx, note, { serviceDate, contactResult }, authorId);
    if (changed) await keepRevision(tx, note, authorId);
    const signsOwn = note.status === "approved" && held.has(note.clinicalReview ? "notes.approve.clinical" : "notes.approve");
    const [row] = await tx
      .update(notes)
      .set({
        ...next,
        reviewNote: null,
        ...(signsOwn
          ? { approvedById: authorId, approvedAt: new Date() }
          : { status: "pending_review", approvedById: null, approvedAt: null }),
      })
      .where(eq(notes.id, id))
      .returning();
    await writeAudit(tx, {
      actorUserId: authorId,
      action: "note.revised",
      entityType: "note",
      entityId: id,
      detail: whatChanged(note, next, derived),
    });
    const housing = await log(row!);
    return { note: row!, before: note, changed, billingVoided: voided || (housing?.billingVoided ?? false), housing };
  });
  // A returned note fixed, or an approved one changed, is newly waiting.
  // Touching up one that's still in the queue isn't news.
  if (result.before.status !== "pending_review" && result.note.status === "pending_review") {
    await notifyReviewers(db, result.note, authorId);
  }
  return { ...result.note, changed: result.changed, billingVoided: result.billingVoided, housing: result.housing };
}

type NoteRow = typeof notes.$inferSelect;

// What the note holds after the edit. On the template it's on already, a
// clinical note stays its form and a built one its version, even once the
// template is retired or has moved on. Moved to another, it is written as
// a new note from that template would be.
async function editedContent(
  tx: Db,
  note: NoteRow,
  input: NoteRevise,
  contactResult: ContactResult,
  goalId: string | null,
  held: Set<Permission>,
) {
  const sent = { body: input.body, clinical: input.clinical, answers: input.answers };
  const nothingSent = Object.values(sent).every((v) => v === undefined);
  if (input.templateId !== undefined && input.templateId !== note.templateId) {
    const template = await assertNoteTemplate(tx, input.templateId, { userId: note.authorId, held, participantId: note.participantId });
    if (template.goalRequired && !goalId) throw goalNeeded(template.name);
    return { templateId: template.id, ...(await templateContent(tx, template, sent, contactResult)) };
  }
  if (note.goalId && !goalId && note.templateId) {
    const [t] = await tx
      .select({ name: noteTemplates.name, goalRequired: noteTemplates.goalRequired })
      .from(noteTemplates)
      .where(eq(noteTemplates.id, note.templateId));
    if (t?.goalRequired) throw goalNeeded(t.name);
  }
  const { templateId, templateVersionId } = note;
  if (templateVersionId) {
    const version = await versionForNote(tx, templateVersionId);
    if (!version) throw conflict("This note's template version is missing");
    // Read again even when no answers were sent: which questions are
    // asked can depend on the outcome.
    const built = await builtNoteContent(tx, version, nothingSent ? { answers: note.templateAnswers ?? {} } : sent, contactResult);
    return { templateId, ...built, clinicalForm: null, clinicalContent: null };
  }
  const kept = note.clinicalForm ? { clinical: note.clinicalContent } : { body: note.body };
  return {
    templateId,
    ...noteContent(note.clinicalForm, { ...(nothingSent ? kept : sent), contactResult }),
    templateVersionId: null,
    templateAnswers: null,
  };
}

// How long it took and how, after the edit. A note already saying so goes on
// saying so while its service is the one it had, even if that has stopped
// counting as housing work since. One from before minutes were asked for is
// asked for them only once its outcome or service changes.
async function editedWork(tx: Db, note: NoteRow, input: NoteRevise, serviceId: string | null, contactResult: ContactResult) {
  const had = note.workMinutes !== null;
  const sameService = serviceId === note.serviceId;
  const counts = (sameService && had) || (await workLink(tx, serviceId)) !== null;
  // Nothing sent keeps what it had, where it still applies.
  const keeps = counts && contactResult !== "no_contact";
  const kept = keeps ? note.workMethod : null;
  const sent = {
    workMinutes: input.workMinutes === undefined ? (keeps ? note.workMinutes : null) : input.workMinutes,
    // What it had was how they were reached, or that they weren't there: an
    // outcome changed from one to the other says its own.
    workMethod: input.workMethod === undefined ? ((kept === "collateral") === (contactResult === "on_behalf") ? kept : null) : input.workMethod,
  };
  return noteWork(counts, contactResult, sent, had || !sameService || contactResult !== note.contactResult);
}

// As the database would hold it: sections and answers are JSON, where a
// field left undefined isn't there at all.
const same = (a: unknown, b: unknown) => isDeepStrictEqual(JSON.parse(JSON.stringify(a ?? null)), JSON.parse(JSON.stringify(b ?? null)));

async function keepRevision(tx: Db, note: NoteRow, replacedById: string) {
  await tx.insert(noteRevisions).values({
    noteId: note.id,
    contactResult: note.contactResult,
    serviceDate: note.serviceDate,
    body: note.body,
    serviceId: note.serviceId,
    goalId: note.goalId,
    templateId: note.templateId,
    clinicalForm: note.clinicalForm,
    clinicalContent: note.clinicalContent,
    templateVersionId: note.templateVersionId,
    templateAnswers: note.templateAnswers,
    workMinutes: note.workMinutes,
    workMethod: note.workMethod,
    contactDetails: note.contactDetails,
    status: note.status,
    reviewNote: note.reviewNote,
    approvedById: note.approvedById,
    approvedAt: note.approvedAt,
    replacedById,
  });
}

// For the audit log: which parts changed, and the old and new day and
// outcome. Never what the note says, before or after: no PHI in the log.
function whatChanged(
  before: NoteRow,
  after: Pick<NoteRow, "contactResult" | "serviceDate" | "serviceId" | "goalId" | "templateId" | "body" | "templateAnswers" | "clinicalContent" | "contactDetails" | "workMinutes" | "workMethod">,
  derived: boolean,
) {
  const outcome = (r: ContactResult) => ({ contacted: "reached", no_contact: "not reached", on_behalf: "on their behalf" })[r];
  const parts: string[] = [];
  if (before.serviceDate !== after.serviceDate) parts.push(`Date of service ${before.serviceDate} → ${after.serviceDate}`);
  if (before.contactResult !== after.contactResult) parts.push(`Contact ${outcome(before.contactResult)} → ${outcome(after.contactResult)}`);
  if (before.serviceId !== after.serviceId) parts.push("Service changed");
  if (before.workMinutes !== after.workMinutes) parts.push(`Minutes ${before.workMinutes ?? "none"} → ${after.workMinutes ?? "none"}`);
  if (before.workMethod !== after.workMethod) parts.push("How the work was done changed");
  if (before.goalId !== after.goalId) parts.push("Care plan goal changed");
  if (before.templateId !== after.templateId) parts.push("Template changed");
  if (!same(before.contactDetails, after.contactDetails)) parts.push("Contact details changed");
  const text = derived
    ? !same(before.templateAnswers, after.templateAnswers) || !same(before.clinicalContent, after.clinicalContent)
    : before.body !== after.body;
  if (text) parts.push("Text changed");
  if (before.status === "approved") parts.push("Was approved");
  return parts.length ? parts.join(". ") : "Resubmitted unchanged";
}

// What a note said before each change, latest first. Reading a note's
// history is reading the note, so whoever may open one may open both.
export async function listRevisions(db: Db, noteId: string) {
  const replacer = alias(users, "replacer");
  const approver = alias(users, "approver");
  return db
    .select({
      id: noteRevisions.id,
      replacedAt: noteRevisions.replacedAt,
      replacedByName: replacer.displayName,
      contactResult: noteRevisions.contactResult,
      serviceDate: noteRevisions.serviceDate,
      serviceName: serviceNameSql(sql`"note_revisions"."service_id"`),
      workMinutes: noteRevisions.workMinutes,
      workMethod: noteRevisions.workMethod,
      goalTitle: carePlanGoals.title,
      templateName: noteTemplates.name,
      body: noteRevisions.body,
      contactDetails: noteRevisions.contactDetails,
      status: noteRevisions.status,
      approvedByName: approver.displayName,
      approvedAt: noteRevisions.approvedAt,
    })
    .from(noteRevisions)
    .innerJoin(replacer, eq(replacer.id, noteRevisions.replacedById))
    .leftJoin(approver, eq(approver.id, noteRevisions.approvedById))
    .leftJoin(carePlanGoals, eq(carePlanGoals.id, noteRevisions.goalId))
    .leftJoin(noteTemplates, eq(noteTemplates.id, noteRevisions.templateId))
    .where(eq(noteRevisions.noteId, noteId))
    .orderBy(desc(noteRevisions.replacedAt));
}
