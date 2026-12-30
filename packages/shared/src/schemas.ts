import { z } from "zod";
import {
  ATTENDANCE_STATUSES,
  CONSENT_TYPES,
  REFERRAL_STATUSES,
  EPISODE_CLOSURE_REASONS,
  CONTACT_RESULTS,
  CARE_PLAN_STATUSES,
  PAYERS,
  FEEDBACK_CATEGORIES,
  FEEDBACK_STATUSES,
} from "./enums.js";
import { SERVICE_CONTACT_METHODS, workMinutesSchema } from "./housing.js";
import { noteContactDetailsSchema } from "./care-record.js";
import { participantDetailsSchema } from "./participant-details.js";
import { intakeFormSubmissionSchema, intakeHandoffSchema, readmissionIntakeSchema } from "./intake-forms.js";

export const participantCreateSchema = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  dateOfBirth: z.string().date(),
  payer: z.enum(PAYERS).optional(),
  assignedWorkerId: z.string().uuid().optional(),
});
export type ParticipantCreate = z.infer<typeof participantCreateSchema>;

// Intake creates the record, opens the episode and names the worker in
// one act, because that is how it happens in the room — M3 (what a
// funder additionally requires at intake) is still unanswered, so this
// is the minimum the discovery answers already support.
export const intakeSchema = participantDetailsSchema.extend({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  dateOfBirth: z.string().date(),
  payer: z.enum(PAYERS).optional(),
  assignedWorkerId: z.string().uuid(),
  // Optional second case manager, named in the same act when it's
  // already known who will share the case.
  secondaryWorkerId: z.string().uuid().optional(),
  startDate: z.string().date(),
  // Intake refuses a second record with the same name and date of birth
  // unless the person at the desk confirms it's somebody else. A
  // returning participant should be readmitted onto their own record.
  confirmNotDuplicate: z.boolean().optional(),
  // Admitting someone who was referred in: the referral is marked
  // admitted and linked in the same transaction as the admission.
  incomingReferralId: z.string().uuid().optional(),
  // The intake form NMBM built in Settings, filled in beside the fields
  // above: its version, the answers, the files to upload and the
  // signatures. Or, instead, handed to the participant on the kiosk or a
  // link. One or the other is required whenever an intake form is in
  // use (the server checks); left out only when none is, as the tests'
  // fixtures do.
  intakeForm: intakeFormSubmissionSchema.optional(),
  intakeHandoff: intakeHandoffSchema.optional(),
});
export type Intake = z.infer<typeof intakeSchema>;

export const assignmentSchema = z.object({
  workerId: z.string().uuid(),
});
export type AssignmentChange = z.infer<typeof assignmentSchema>;

// null takes the secondary case manager off without naming another.
export const secondaryAssignmentSchema = z.object({
  workerId: z.string().uuid().nullable(),
});
export type SecondaryAssignmentChange = z.infer<typeof secondaryAssignmentSchema>;

// M6: closing an episode carries the reason, because "no_contact" is
// the one the disenrollment gate applies to.
export const episodeCloseSchema = z.object({
  closureReason: z.enum(EPISODE_CLOSURE_REASONS),
  closureNote: z.string().min(1).optional(),
});
export type EpisodeClose = z.infer<typeof episodeCloseSchema>;

export const carePlanCreateSchema = z.object({
  participantId: z.string().uuid(),
  episodeId: z.string().uuid(),
  goals: z.string().min(1),
});
export type CarePlanCreate = z.infer<typeof carePlanCreateSchema>;

export const carePlanReviewSchema = z.object({
  reviewNote: z.string().min(1).optional(),
});
export type CarePlanReview = z.infer<typeof carePlanReviewSchema>;

// Opening an episode for somebody already on file is readmission (M2,
// R10's "returning participant"). It names the worker for the same
// reason intake does: an open episode with nobody responsible is the
// state a person falls through, and closing the last episode ended the
// previous assignment.
export const episodeCreateSchema = z.object({
  participantId: z.string().uuid(),
  startDate: z.string().date(),
  assignedWorkerId: z.string().uuid(),
  // Readmitted because somebody referred them back: the referral is
  // settled in the same transaction. Done here rather than afterward,
  // because once the record is active again intake can't see it.
  incomingReferralId: z.string().uuid().optional(),
  // The new stay's intake form and who fills it in. Required whenever an
  // intake form is in use, as at admission.
  intake: readmissionIntakeSchema.optional(),
});
export type EpisodeCreate = z.infer<typeof episodeCreateSchema>;

// R10: the default list is who is active now. Closed records stay
// reachable, but only by asking for them.
export const participantListQuerySchema = z.object({
  status: z.enum(["active", "closed"]).default("active"),
});
export type ParticipantListQuery = z.infer<typeof participantListQuerySchema>;

const housingWorkFields = {
  workMinutes: workMinutesSchema.nullish(),
  workMethod: z.enum(SERVICE_CONTACT_METHODS).nullish(),
  authorizationId: z.string().uuid().nullish(),
};

// M5: basic contact info, ECM Comp Needs Assessment info, health
// insurance, care plan — free-text body plus a structured contact result
// so the no-contact counter (M6) can be derived without parsing text.
export const noteCreateSchema = z.object({
  participantId: z.string().uuid(),
  episodeId: z.string().uuid(),
  contactResult: z.enum(CONTACT_RESULTS),
  // Required for a note from a text template. A clinical note's body is
  // written by the server from its sections (renderClinicalNote), so any
  // sent is ignored.
  body: z.string().optional(),
  // The note template it's written from. Every note has one: the plain
  // note with no template was retired (Cameron, 2026-12-22), and the
  // service refuses one without, in words. A template with a clinical
  // form (SOAP, DAP, GIRP) makes this a clinical note, and `clinical` is
  // then its content, checked against that form.
  templateId: z.string().uuid().nullish(),
  clinical: z.unknown().optional(),
  // A built template's answers, by question (note-templates.ts), checked
  // against the version the template offers now.
  answers: z.unknown().optional(),
  // The day the contact happened. Left out, it's today (Pacific time).
  // Not in the future, and not before the stay began.
  serviceDate: z.string().date().optional(),
  // Which of NMBM's note services the contact was for (config lists).
  // Optional: an organization with no services listed still takes notes.
  serviceId: z.string().uuid().nullish(),
  // Which of the care plan's goals the contact was for. Never required:
  // plenty of contacts aren't about any one goal.
  goalId: z.string().uuid().nullish(),
  // The draft this was autosaved as while it was written, if it was. It
  // ends with the note, and one that already became a note is refused, so
  // a note sent twice is filed once.
  draftId: z.string().uuid().optional(),
  // The time, how it was made, what it covered and who was there
  // (care-record.ts). Never required.
  contactDetails: noteContactDetailsSchema.nullish(),
  // Housing work only (a service marked so in Settings): how long it took,
  // how it was done, and which authorization it goes on when more than one
  // covers the day.
  ...housingWorkFields,
});
export type NoteCreate = z.infer<typeof noteCreateSchema>;

// Editing a note already submitted: any part of it, whatever its review
// says (Cameron, 2026-12-22). Anything left out stays as it was.
// A clinical note is edited through its sections (`clinical`), a built
// one through its answers, a text one through its text; which one a note
// takes is its template's, so the service checks it.
export const noteReviseSchema = z.object({
  contactResult: z.enum(CONTACT_RESULTS).optional(),
  // Moving the note to another template needs that template's content
  // with it. Null is only for a note that never had one.
  templateId: z.string().uuid().nullish(),
  body: z.string().optional(),
  clinical: z.unknown().optional(),
  // A built note's answers, checked against the version it was written on.
  answers: z.unknown().optional(),
  serviceDate: z.string().date().optional(),
  // Left out, the note keeps its service or goal; null takes it off.
  serviceId: z.string().uuid().nullish(),
  goalId: z.string().uuid().nullish(),
  // Left out, the note keeps what it says; null takes it all off.
  contactDetails: noteContactDetailsSchema.nullish(),
  ...housingWorkFields,
});
export type NoteRevise = z.infer<typeof noteReviseSchema>;

export const carePlanUpdateSchema = z.object({
  status: z.enum(CARE_PLAN_STATUSES),
  goals: z.string().min(1),
});
export type CarePlanUpdate = z.infer<typeof carePlanUpdateSchema>;

export const feedbackCreateSchema = z.object({
  category: z.enum(FEEDBACK_CATEGORIES),
  subject: z.string().min(1).max(200),
  description: z.string().min(1),
});
export type FeedbackCreate = z.infer<typeof feedbackCreateSchema>;

export const feedbackStatusUpdateSchema = z.object({
  status: z.enum(FEEDBACK_STATUSES),
  resolutionNote: z.string().min(1).optional(),
});
export type FeedbackStatusUpdate = z.infer<typeof feedbackStatusUpdateSchema>;

// Lowercased, as the database keeps it: one address in two spellings
// would be sent everything twice.
export const feedbackRecipientSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter an email address").max(254),
});

// M15: recording that a form was signed. The expiry is computed from
// the episode's enrollment date rather than supplied, so it can't be
// quietly set to something convenient.
export const consentCreateSchema = z.object({
  participantId: z.string().uuid(),
  type: z.enum(CONSENT_TYPES),
  formName: z.string().min(1).max(200),
  signedDate: z.string().date(),
});
export type ConsentCreate = z.infer<typeof consentCreateSchema>;

export const consentRevokeSchema = z.object({
  reason: z.string().min(1),
});
export type ConsentRevoke = z.infer<typeof consentRevokeSchema>;

// M17. No consentId: the service picks the release that authorizes the
// disclosure, so a caller can't nominate an unrelated or expired one.
export const referralCreateSchema = z.object({
  participantId: z.string().uuid(),
  partnerName: z.string().min(1).max(200),
  serviceType: z.string().min(1).max(200),
  reason: z.string().min(1).optional(),
});
export type ReferralCreate = z.infer<typeof referralCreateSchema>;

export const referralOutcomeSchema = z.object({
  status: z.enum(REFERRAL_STATUSES),
  outcomeNote: z.string().min(1).optional(),
});
export type ReferralOutcome = z.infer<typeof referralOutcomeSchema>;

// M14: a program, and one run of it.
// What completing a program takes is NMBM's to set (M14): how many
// classes, and whether late and excused marks count toward that.
const programRules = {
  defaultRequiredSessions: z.number().int().positive().max(200).nullish(),
  lateCounts: z.boolean().optional(),
  excusedCounts: z.boolean().optional(),
};

export const programCreateSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().min(1).optional(),
  ...programRules,
});

export const programUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(2000).nullish(),
    active: z.boolean().optional(),
    ...programRules,
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });
export type ProgramUpdate = z.infer<typeof programUpdateSchema>;

export const cohortUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    startDate: z.string().date().optional(),
    endDate: z.string().date().nullish(),
    facilitatorId: z.string().uuid().nullish(),
    requiredSessions: z.number().int().positive().max(200).nullish(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });
export type CohortUpdate = z.infer<typeof cohortUpdateSchema>;
export type ProgramCreate = z.infer<typeof programCreateSchema>;

export const cohortCreateSchema = z.object({
  programId: z.string().uuid(),
  name: z.string().min(1).max(160),
  startDate: z.string().date(),
  endDate: z.string().date().optional(),
  facilitatorId: z.string().uuid().optional(),
  // How many sessions completion takes. Optional because NMBM hasn't
  // said — see docs/DISCOVERY_FOLLOWUP.md.
  requiredSessions: z.number().int().positive().optional(),
});
export type CohortCreate = z.infer<typeof cohortCreateSchema>;

// Moving a cohort on. A person decides when a class has finished or
// won't run, so the status is stored rather than derived from dates.
export const COHORT_STATUS_CHANGES: Record<string, readonly string[]> = {
  planned: ["running", "canceled"],
  running: ["completed", "canceled"],
  // Reopening covers a class closed too early. A canceled one is final:
  // run it again as a new cohort, so the two rosters stay apart.
  completed: ["running"],
  canceled: [],
};

export const rolePermissionSchema = z.object({ granted: z.boolean() });

export const cohortStatusSchema = z.object({
  status: z.enum(["running", "completed", "canceled"]),
});

export const sessionCreateSchema = z.object({
  sessionDate: z.string().date(),
  topic: z.string().min(1).max(200).optional(),
});
export type SessionCreate = z.infer<typeof sessionCreateSchema>;

export const cohortEnrollSchema = z.object({
  participantId: z.string().uuid(),
});
export type CohortEnroll = z.infer<typeof cohortEnrollSchema>;

export const cohortWithdrawSchema = z.object({
  reason: z.string().min(1),
});
export type CohortWithdraw = z.infer<typeof cohortWithdrawSchema>;

// The whole roster in one pass, which is how attendance is actually
// taken — a class of twelve shouldn't be twelve requests.
export const attendanceMarkSchema = z.object({
  marks: z
    .array(
      z.object({
        enrollmentId: z.string().uuid(),
        status: z.enum(ATTENDANCE_STATUSES),
        note: z.string().min(1).optional(),
      }),
    )
    .min(1),
});
export type AttendanceMark = z.infer<typeof attendanceMarkSchema>;
