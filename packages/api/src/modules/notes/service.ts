import type { Db } from "@nmbm/db";
import { ZodError } from "zod";
import {
  contactDetailsProblems,
  normalContactDetails,
  parseClinicalContent,
  renderClinicalNote,
  todayInOrg,
  type ClinicalNoteContent,
  type ClinicalNoteForm,
  type ContactResult,
  type NoteContactDetails,
  type NoteContactDetailsInput,
  type NoteCreate,
  type Permission,
  type ServiceContactMethod,
} from "@nmbm/shared";
import { noContactState } from "../../lib/rules.js";
import * as repository from "./repository.js";
import { conflict, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { notify } from "../../lib/notify.js";
import { assertNoteService, assertNoteTemplate } from "../config/service.js";
import { builtNoteContent } from "../config/note-template-builder.js";
import { assertNoteGoal } from "../care-plans/goals.js";
import { claimForNote, endWithNote } from "./drafts.js";
import { lockClient } from "../../lib/client-lock.js";
import { noteWork, syncHousingLog, workLink } from "../housing/work-notes.js";

// A contact can be written up any time after the day it happened, but it
// can't have happened tomorrow. Earlier than the stay is allowed: NMBM
// went live with clients already part way through their work, admitted
// on the day they were entered, and the contacts before that are still
// theirs to record (Cameron, 2026-12-09: "reject forward dating only").
// M6 orders the run by this date, so a pre-stay note only sorts first.
export function assertServiceDate(serviceDate: string) {
  if (serviceDate > todayInOrg()) throw unprocessable("The date of service can't be in the future");
}

// What a note says, from what was sent: a text note's text, or a clinical
// note's sections checked against its form and written out as its text.
// One or the other — sections sent for a text note would be dropped
// without a word, and so would text sent for a clinical one.
export function noteContent(
  form: ClinicalNoteForm | null,
  sent: { body?: string; clinical?: unknown; answers?: unknown; contactResult?: string },
): { body: string; clinicalForm: ClinicalNoteForm | null; clinicalContent: ClinicalNoteContent | null } {
  if (sent.answers !== undefined) throw unprocessable("Only a built template takes answers");
  if (!form) {
    if (sent.clinical !== undefined) throw unprocessable("Only a clinical form takes sections");
    if (!sent.body?.trim()) throw unprocessable("Write what happened");
    return { body: sent.body, clinicalForm: null, clinicalContent: null };
  }
  if (sent.contactResult && sent.contactResult !== "contacted") {
    throw unprocessable("A clinical note records a session that happened. Log a missed contact with another template.");
  }
  if (sent.clinical === undefined) throw unprocessable("Fill in the note's sections");
  let content: ClinicalNoteContent;
  try {
    content = parseClinicalContent(form, sent.clinical);
  } catch (e) {
    // Said in words, all at once, so the clinician fixes everything in
    // one pass rather than one refusal at a time.
    if (e instanceof ZodError) throw unprocessable([...new Set(e.issues.map((i) => i.message))].join(". "));
    throw e;
  }
  return { body: renderClinicalNote(form, content), clinicalForm: form, clinicalContent: content };
}

// The contact itself (care-record.ts): what was ticked has to come with what
// it needs, so a case conference on the record always says who was at it.
export function checkedContactDetails(
  sent: NoteContactDetailsInput | null | undefined,
  contactResult: ContactResult,
  clinicalForm: ClinicalNoteForm | null,
  workMethod: ServiceContactMethod | null,
): NoteContactDetails | null {
  // Housing work with the client already says how (work_method), so the
  // method isn't kept twice, where the two could disagree.
  const hasMethod = contactResult === "contacted" && workMethod !== null;
  const details = normalContactDetails(sent && hasMethod ? { ...sent, method: null } : sent);
  if (!details) return null;
  const problems = contactDetailsProblems(details, { reached: contactResult === "contacted", hasSessionTime: clinicalForm !== null, hasMethod });
  if (problems.length > 0) throw unprocessable(problems.join(". "));
  return details;
}

export const goalNeeded = (templateName: string) =>
  unprocessable(`A note from "${templateName}" names the care plan goal it was for. Choose one.`);

// What a note written from a template holds: a built template's answers, a
// clinical form's sections, or text.
export async function templateContent(
  db: Db,
  template: Awaited<ReturnType<typeof assertNoteTemplate>>,
  sent: { body?: string; clinical?: unknown; answers?: unknown },
  contactResult: ContactResult,
) {
  return template.version
    ? { ...(await builtNoteContent(db, template.version, sent, contactResult)), clinicalForm: null, clinicalContent: null }
    : { ...noteContent(template.form, { ...sent, contactResult }), templateVersionId: null, templateAnswers: null };
}

// A note waiting for sign-off, to whoever signs off its chain (U6).
export async function notifyReviewers(
  db: Db,
  note: { id: string; participantId: string; clinicalReview: boolean },
  authorId: string,
) {
  await notify(db, {
    kind: "note_submitted",
    entityId: note.id,
    participantId: note.participantId,
    actorId: authorId,
    to: { holding: [note.clinicalReview ? "notes.approve.clinical" : "notes.approve"] },
  });
}

// M6: logging an attempt is what advances the ladder, so the response
// tells the worker where they now stand rather than making them go
// looking. The prompt is a consequence of the note, not a separate
// screen they have to remember to check.
export async function recordNote(
  db: Db,
  input: NoteCreate,
  authorId: string,
  held: Set<Permission>,
) {
  // Which chain the note joins (U6), fixed now so later changes to the
  // author's roles don't move it between queues.
  const clinicalReview = held.has("notes.reviewed_clinically");
  // Who wrote it, clinical staff or not: fixed now for the same reason.
  const authorClinical = held.has("notes.clinical_staff");
  // Somebody who could sign this kind of note off has nobody above them
  // in its chain, so queueing their own would just park it forever.
  const selfApproved = held.has(clinicalReview ? "notes.approve.clinical" : "notes.approve");
  // The M6 run is counted per episode, so a note filed against a closed
  // episode — or somebody else's — would silently fall out of the count
  // the disenrollment gate relies on. Only the open one takes notes.
  const episode = await repository.openEpisodeFor(db, input.participantId);
  if (!episode) throw conflict("This participant has no open episode — readmit them first");
  if (episode.id !== input.episodeId) throw conflict("Notes can only be added to the open episode");

  const serviceDate = input.serviceDate ?? todayInOrg();
  assertServiceDate(serviceDate);

  const serviceId = await assertNoteService(db, input.serviceId);
  const goalId = await assertNoteGoal(db, input.goalId, episode.id);
  // Every note is written from a template the administrator offers, to
  // this author, on this record. The plain note with none was retired
  // (Cameron, 2026-12-22), here as well as on the form.
  const template = await assertNoteTemplate(db, input.templateId, { userId: authorId, held, participantId: input.participantId });
  if (template.goalRequired && !goalId) throw goalNeeded(template.name);
  const content = await templateContent(db, template, input, input.contactResult);
  const work = noteWork((await workLink(db, serviceId)) !== null, input.contactResult, input);
  const contactDetails = checkedContactDetails(input.contactDetails, input.contactResult, content.clinicalForm, work.workMethod);

  const { note, housing } = await db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    // Before the note is written: an authorization approved at the same
    // moment either sees this note waiting, or is seen by it.
    if (work.workMinutes) await lockClient(tx, input.participantId);
    // With the note, in one transaction: a draft left open beside its own
    // note would be offered to be finished, and filed, a second time.
    const draftId = input.draftId ? await claimForNote(tx, input.draftId, authorId, input.participantId) : null;
    const row = await repository.insert(
      tx,
      { ...input, ...content, ...work, contactDetails, templateId: template.id, serviceDate, serviceId, goalId },
      authorId,
      { clinicalReview, selfApproved, authorClinical },
    );
    if (draftId) await endWithNote(tx, draftId, row!.id);

    // The note carries the day the contact happened, which the author
    // chooses and may put weeks back; this entry's own time is when it was
    // actually entered, which nobody chooses. Dates only: no PHI in the log.
    await writeAudit(tx, {
      actorUserId: authorId,
      action: "note.created",
      entityType: "note",
      entityId: row!.id,
      detail: `Date of service ${serviceDate}`,
    });
    return { note: row!, housing: await syncHousingLog(tx, row!, authorId, { authorizationId: input.authorizationId, ask: true }) };
  });
  if (!selfApproved) await notifyReviewers(db, note, authorId);

  const [count, payer] = await Promise.all([
    repository.consecutiveNoContacts(db, episode.id),
    repository.participantPayer(db, input.participantId),
  ]);

  const state = noContactState({
    episodeId: episode.id,
    payer,
    consecutiveNoContacts: count,
    carePlanId: null,
    carePlanStatus: null,
    carePlanDueDate: null,
    carePlanReviewDue: null,
    disenrollmentLetterSentAt: episode.disenrollmentLetterSentAt,
  });

  return { note, noContact: state, housing };
}
