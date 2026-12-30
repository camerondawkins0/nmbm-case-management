import { z } from "zod";
import type { Payer } from "./enums.js";
import { PAYERS } from "./enums.js";

/* ------------------------------------------------------------------ *
 * The compliance report: every active client checked against the 37
 * things the health plans audit an ECM provider on, read off the record.
 *
 * Cameron, 2026-12-30: "it doesn't need to be a questionnaire ... it
 * checks those questions against the fields and contents of a client."
 * So a result is never entered and never stored. It's worked out each
 * time (modules/compliance/checks.ts), and each gap says where on the
 * record to close it.
 *
 * The plans' audit tool is marked confidential. The numbers are its own,
 * so the two can be laid side by side; the words here are NMBM's.
 * ------------------------------------------------------------------ */

export const REPORT_AREAS = [
  "outreach",
  "justice",
  "assessment",
  "coordination",
  "promotion",
  "transitions",
  "family",
  "community",
] as const;
export type ReportArea = (typeof REPORT_AREAS)[number];
export const REPORT_AREA_LABELS: Record<ReportArea, string> = {
  outreach: "Outreach and communication",
  justice: "Justice Involved outreach",
  assessment: "Assessment and care plan",
  coordination: "Care coordination",
  promotion: "Health promotion",
  transitions: "Transitional care",
  family: "Member and family support",
  community: "Community referrals",
};

/** Where on the client's record a gap is closed: its tab. */
export type ReportFix = "overview" | "care-plan" | "forms" | "referrals" | "case";

export type ReportQuestion = {
  no: number;
  area: ReportArea;
  label: string;
  /** What the record has to hold, in a sentence. */
  meets: string;
  /** Whether part of it earns one point of the two. */
  partial?: true;
  fix: ReportFix;
  /** Hospital stays and releases aren't on the record yet. */
  notChecked?: true;
};

export const REPORT_QUESTIONS: readonly ReportQuestion[] = [
  { no: 1, area: "outreach", label: "Referral date and time", meets: "The referral has the date and time it came in.", fix: "referrals" },
  { no: 2, area: "outreach", label: "Population of focus", meets: "One is chosen on the ECM enrollment.", fix: "case" },
  { no: 3, area: "outreach", label: "Assigned by the plan in 5 business days", meets: "The plan's referral and assignment dates are 5 business days apart or less.", fix: "referrals" },
  { no: 4, area: "outreach", label: "Enrolled and plan told in 3 months", meets: "The client enrolled, and the plan was told, within 3 months of the referral.", fix: "case" },
  { no: 5, area: "outreach", label: "Enough outreach, more than one way", meets: "Until the client was reached: 2 attempts every 30 days, or every 7 days for a daily referral, by more than one method.", partial: true, fix: "referrals" },
  { no: 6, area: "outreach", label: "Case manager assigned", meets: "The client has a case manager.", fix: "case" },
  { no: 7, area: "justice", label: "Case conference before release", meets: "A conference or handoff before release.", fix: "overview", notChecked: true },
  { no: 8, area: "justice", label: "Behavioral health handoff", meets: "Transition meetings, with transportation arranged.", partial: true, fix: "overview", notChecked: true },
  { no: 9, area: "justice", label: "Re-entry plan received", meets: "The re-entry plan within 1 business day of release.", fix: "overview", notChecked: true },
  { no: 10, area: "justice", label: "Met right after release", meets: "An in-person contact within 2 days of release.", fix: "overview", notChecked: true },
  { no: 11, area: "justice", label: "Second contact after release", meets: "Another contact within a week of release.", fix: "overview", notChecked: true },
  { no: 12, area: "assessment", label: "Assessment in 60 days", meets: "The ECM assessment completed within 60 days of enrollment.", fix: "forms" },
  { no: 13, area: "assessment", label: "Preventive care screening in 30 days", meets: "The screening form completed within 30 days of enrollment.", fix: "forms" },
  { no: 14, area: "assessment", label: "Care plan in 60 days", meets: "A care plan first approved within 60 days of enrollment.", fix: "care-plan" },
  { no: 15, area: "assessment", label: "Care plan shared", meets: "A date it was shared with the health plan, the primary care provider or the care team.", fix: "care-plan" },
  { no: 16, area: "assessment", label: "Long-term services questions", meets: "The state's questions answered, and a referral out if the care plan covers long-term services.", partial: true, fix: "forms" },
  { no: 17, area: "assessment", label: "Physical, mental and oral health", meets: "Each marked on the care plan as covered or not needed.", fix: "care-plan" },
  { no: 18, area: "assessment", label: "Substance use, long-term and palliative care", meets: "Each marked on the care plan as covered or not needed.", fix: "care-plan" },
  { no: 19, area: "assessment", label: "Social supports, social needs, conferences", meets: "Each marked on the care plan as covered or not needed.", fix: "care-plan" },
  { no: 20, area: "assessment", label: "Outcomes on referrals out", meets: "An outcome on every referral out older than 14 days.", fix: "referrals" },
  { no: 21, area: "assessment", label: "Contacts linked to goals", meets: "Every contact in the last 90 days, since the plan had goals, names a care plan goal.", fix: "overview" },
  { no: 22, area: "assessment", label: "Other programs asked about", meets: "The question about other programs answered, and the date the plan was told of any ECM enrollment that ended.", partial: true, fix: "forms" },
  { no: 23, area: "assessment", label: "Reassessment and clinical sign-off", meets: "The assessment repeated when due, and the care plan approved.", partial: true, fix: "forms" },
  { no: 24, area: "coordination", label: "Case conference on record", meets: "A case conference note that lists who attended.", fix: "overview" },
  { no: 25, area: "coordination", label: "Contact with primary care", meets: "A primary care provider, and a case conference or provider contact in the last 90 days.", partial: true, fix: "overview" },
  { no: 26, area: "coordination", label: "Practical support", meets: "Medication review, scheduling, transportation, accompaniment and other barriers each given, offered or marked not needed.", partial: true, fix: "care-plan" },
  { no: 27, area: "coordination", label: "Progress on goals", meets: "A care plan goal closed with its outcome, or a contact note linked to an open one.", fix: "care-plan" },
  { no: 28, area: "promotion", label: "Successes and support networks", meets: "Those questions answered on a form.", fix: "forms" },
  { no: 29, area: "promotion", label: "Health education and coaching", meets: "A coaching note with its time and method.", fix: "overview" },
  { no: 30, area: "transitions", label: "Told of hospital stays", meets: "Told of an admission or discharge within 24 hours.", fix: "overview", notChecked: true },
  { no: 31, area: "transitions", label: "Follow-up after discharge", meets: "Outreach and a primary care visit within 7 days of discharge.", fix: "overview", notChecked: true },
  { no: 32, area: "transitions", label: "Discharge planning", meets: "A completed discharge checklist.", fix: "overview", notChecked: true },
  { no: 33, area: "transitions", label: "Care plan after discharge", meets: "The care plan updated, or marked as needing no change.", fix: "care-plan", notChecked: true },
  { no: 34, area: "family", label: "Support people and releases", meets: "A support person with a current release, or none marked.", fix: "case" },
  { no: 35, area: "family", label: "Strengths and needs", meets: "The questions about the client's and family's strengths and needs answered on a form.", fix: "forms" },
  { no: 36, area: "community", label: "Referred to services", meets: "At least one referral out.", fix: "referrals" },
  { no: 37, area: "community", label: "Services received", meets: "Every accepted referral older than 14 days marked completed or otherwise ended.", fix: "referrals" },
];
export const reportQuestion = (no: number) => REPORT_QUESTIONS.find((q) => q.no === no)!;

export const CHECK_RESULTS = ["met", "partly", "not_met", "na", "not_checked"] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];
export const CHECK_RESULT_LABELS: Record<CheckResult, string> = {
  met: "Met",
  partly: "Partly met",
  not_met: "Not met",
  na: "N/A",
  not_checked: "Not checked yet",
};
export const isGap = (r: CheckResult) => r === "partly" || r === "not_met";

/**
 * `why` is what's missing on a gap, and the reason for N/A. `fix` is where to
 * close it when that isn't the question's usual tab: half of a question can
 * be on a form and the other half on the care plan.
 */
export type ReportCheck = { result: CheckResult; why: string | null; fix?: ReportFix };

// --- What NMBM's own forms answer -------------------------------------------

export const REPORT_TOPICS = [
  "ecm_assessment",
  "preventive_screening",
  "long_term_services",
  "long_term_referral",
  "other_programs",
  "successes",
  "strengths",
] as const;
export type ReportTopic = (typeof REPORT_TOPICS)[number];
export const REPORT_TOPIC_INFO: Record<
  ReportTopic,
  { label: string; picks: "form" | "question" | "service"; description: string; questions: number[] }
> = {
  ecm_assessment: {
    label: "ECM assessment",
    picks: "form",
    description: "The form that counts as the comprehensive assessment. With more than one, any of them counts.",
    questions: [12, 23],
  },
  preventive_screening: {
    label: "Preventive care screening",
    picks: "form",
    description: "The form that asks about preventive care. It can be the same form as the assessment.",
    questions: [13],
  },
  long_term_services: {
    label: "Long-term services questions",
    picks: "question",
    description: "The state's questions about long-term services and supports.",
    questions: [16],
  },
  long_term_referral: {
    label: "Long-term services referrals",
    picks: "service",
    description: "The referral services that count as a long-term services referral, for clients whose care plan covers it.",
    questions: [16],
  },
  other_programs: {
    label: "Other programs",
    picks: "question",
    description: "Where a client is asked if they get care management from another program.",
    questions: [22],
  },
  successes: {
    label: "Successes and support networks",
    picks: "question",
    description: "The questions about what's going well with their health and who supports them.",
    questions: [28],
  },
  strengths: {
    label: "Strengths and needs",
    picks: "question",
    description: "The questions about the strengths and needs of the client and their family.",
    questions: [35],
  },
};

// One of NMBM's forms (or an intake form), one question on one, or one
// referral service. Which it has to be is the topic's.
export const reportSourceSchema = z
  .object({
    formId: z.string().uuid().nullish(),
    intakeFormId: z.string().uuid().nullish(),
    questionId: z.string().uuid().nullish(),
    serviceId: z.string().uuid().nullish(),
  })
  .strict();
export type ReportSource = z.infer<typeof reportSourceSchema>;
export const reportSourcesSchema = z.object({ sources: z.array(reportSourceSchema).max(100) });

export type ReportSetup = {
  sources: Record<ReportTopic, ReportSource[]>;
  forms: { id: string; kind: "form" | "intake"; name: string; questions: { id: string; prompt: string; section: string | null }[] }[];
  services: { id: string; label: string }[];
};

// --- The report --------------------------------------------------------------

export type ReportClient = {
  participantId: string;
  clientId: string;
  firstName: string;
  lastName: string;
  workerId: string | null;
  workerName: string | null;
  payer: Payer | null;
  tags: { id: string; label: string }[];
  inEcm: boolean;
  /** By question number; every question is there. */
  checks: Record<number, ReportCheck>;
};
export type ComplianceReport = {
  asOf: string;
  /** Topics nobody has said which form answers, so their questions aren't checked. */
  notSetUp: ReportTopic[];
  clients: ReportClient[];
};

export const complianceFilterSchema = z.object({
  worker: z.union([z.string().uuid(), z.literal("unassigned")]).optional(),
  payer: z.enum(PAYERS).optional(),
  tag: z.string().uuid().optional(),
  ecm: z.literal("only").optional(),
});
export type ComplianceFilter = z.infer<typeof complianceFilterSchema>;

export function filterReport(clients: ReportClient[], f: ComplianceFilter): ReportClient[] {
  return clients.filter(
    (c) =>
      (!f.worker || (c.workerId ?? "unassigned") === f.worker) &&
      (!f.payer || c.payer === f.payer) &&
      (!f.tag || c.tags.some((t) => t.id === f.tag)) &&
      (!f.ecm || c.inEcm),
  );
}

export type ReportTally = Record<CheckResult, number> & { percent: number | null };

/**
 * How a set of checks comes out: 2 points for met, 1 for partly met, 0 for
 * not met, over the most there could have been. What didn't apply or isn't
 * checked is left out of both. Null with nothing to score.
 */
export function tally(checks: ReportCheck[]): ReportTally {
  const t: ReportTally = { met: 0, partly: 0, not_met: 0, na: 0, not_checked: 0, percent: null };
  for (const c of checks) t[c.result] += 1;
  const scored = t.met + t.partly + t.not_met;
  // Rounded down, so one gap in five hundred never reads as none.
  if (scored > 0) t.percent = Math.floor(((t.met * 2 + t.partly) / (scored * 2)) * 100);
  return t;
}

export const tallyQuestion = (clients: ReportClient[], no: number) => tally(clients.map((c) => c.checks[no]!));
export const tallyArea = (clients: ReportClient[], area: ReportArea) =>
  tally(REPORT_QUESTIONS.filter((q) => q.area === area).flatMap((q) => clients.map((c) => c.checks[q.no]!)));

/** The questions of an area with at least one gap among these clients, worst first. */
export function gapsInArea(clients: ReportClient[], area: ReportArea) {
  return REPORT_QUESTIONS.filter((q) => q.area === area)
    .map((question) => ({ question, tally: tallyQuestion(clients, question.no) }))
    .filter((q) => q.tally.partly + q.tally.not_met > 0)
    .sort((a, b) => a.tally.percent! - b.tally.percent! || a.question.no - b.question.no);
}
