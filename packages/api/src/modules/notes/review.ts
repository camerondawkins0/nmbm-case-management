import type { Db } from "@nmbm/db";
import { notes, participants, users } from "@nmbm/db";
import { eq, desc, and, inArray, sql } from "drizzle-orm";
import type { ContactResult, NoteRevise, Permission } from "@nmbm/shared";
import { builtNoteContent, versionForNote } from "../config/note-template-builder.js";
import { assertServiceDate, noteContent, notifyReviewers } from "./service.js";
import { assertNoteGoal } from "../care-plans/goals.js";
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
      serviceName: sql<string | null>`(select c.label from "config_list_items" c where c.id = "notes"."service_id")`,
      body: notes.body,
      clinicalForm: notes.clinicalForm,
      clinicalContent: notes.clinicalContent,
      templateVersionId: notes.templateVersionId,
      templateAnswers: notes.templateAnswers,
      contactResult: notes.contactResult,
      createdAt: notes.createdAt,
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

async function load(db: Db, id: string) {
  const [note] = await db.select().from(notes).where(eq(notes.id, id));
  if (!note) throw notFound("Note not found");
  return note;
}

export async function approve(db: Db, id: string, reviewerId: string, held: Set<Permission>) {
  const note = await load(db, id);
  assertMayReview(note, held);
  if (note.status === "approved") throw conflict("Already approved");
  // A reviewer signing off their own note defeats the point of the
  // chain — U6 describes a supervisor reviewing someone else's work.
  if (note.authorId === reviewerId) {
    throw conflict("A note can't be approved by the person who wrote it");
  }

  const [row] = await db
    .update(notes)
    .set({ status: "approved", approvedById: reviewerId, approvedAt: new Date(), reviewNote: null })
    .where(eq(notes.id, id))
    .returning();

  await writeAudit(db, {
    actorUserId: reviewerId,
    action: "note.approved",
    entityType: "note",
    entityId: id,
  });
  return row;
}

export async function returnForRevision(
  db: Db,
  id: string,
  reviewerId: string,
  reviewNote: string | undefined,
  held: Set<Permission>,
) {
  const note = await load(db, id);
  assertMayReview(note, held);
  if (note.status === "needs_revision") throw conflict("Already returned");
  if (!reviewNote) throw badRequest("Say why the note is being returned");

  const [row] = await db
    .update(notes)
    .set({ status: "needs_revision", reviewNote, approvedById: null, approvedAt: null })
    .where(eq(notes.id, id))
    .returning();

  await writeAudit(db, {
    actorUserId: reviewerId,
    action: "note.returned",
    entityType: "note",
    entityId: id,
    detail: reviewNote,
  });
  await notify(db, {
    kind: "note_returned",
    entityId: id,
    participantId: note.participantId,
    actorId: reviewerId,
    to: { userIds: [note.authorId] },
  });
  return row;
}

// Editing a returned note resubmits it — the author shouldn't have to
// find a separate "submit" button after fixing what was asked for.
export async function reviseAndResubmit(db: Db, id: string, authorId: string, input: NoteRevise) {
  const note = await load(db, id);
  if (note.authorId !== authorId) throw conflict("Only the author can revise this note");
  if (note.status === "approved") throw conflict("An approved note can't be edited");
  if (input.serviceDate) assertServiceDate(input.serviceDate);
  // Left out, the goal stays as it was.
  const goalId = input.goalId === undefined ? undefined : await assertNoteGoal(db, input.goalId, note.episodeId, note.goalId);
  // A clinical note stays the form it was written in, even once its
  // template is retired: it is revised section by section, and its text
  // written again from them.
  // A built note likewise stays on the version it was written on, with
  // its outcome, and is revised answer by answer.
  const { body, clinicalContent, templateAnswers } = note.templateVersionId
    ? await builtRevision(db, note, input)
    : { ...noteContent(note.clinicalForm, input), templateAnswers: undefined };

  const [row] = await db
    .update(notes)
    .set({
      body,
      clinicalContent,
      ...(templateAnswers !== undefined ? { templateAnswers } : {}),
      ...(input.serviceDate ? { serviceDate: input.serviceDate } : {}),
      ...(goalId !== undefined ? { goalId } : {}),
      status: "pending_review",
      reviewNote: null,
    })
    .where(eq(notes.id, id))
    .returning();

  await writeAudit(db, {
    actorUserId: authorId,
    action: "note.revised",
    entityType: "note",
    entityId: id,
    // A moved date is the one change a reader of the note can't see was
    // made, so the trail says what it was before.
    ...(input.serviceDate && input.serviceDate !== note.serviceDate
      ? { detail: `Date of service ${note.serviceDate} → ${input.serviceDate}` }
      : {}),
  });
  // Fixing a returned note puts it back in the queue. Touching up one
  // that's still in it isn't news.
  if (note.status === "needs_revision") await notifyReviewers(db, note, authorId);
  return row;
}

async function builtRevision(
  db: Db,
  note: { templateVersionId: string | null; contactResult: ContactResult },
  input: NoteRevise,
) {
  const version = await versionForNote(db, note.templateVersionId!);
  if (!version) throw conflict("This note's template version is missing");
  const built = await builtNoteContent(db, version, input, note.contactResult);
  return { body: built.body, clinicalContent: null, templateAnswers: built.templateAnswers };
}
