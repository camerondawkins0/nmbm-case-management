import { sql, type SQL } from "drizzle-orm";
import type { Db } from "@nmbm/db";
import {
  APPOINTMENT_KIND_LABELS,
  APPOINTMENT_OUTCOME_LABELS,
  FINANCIAL_ASSISTANCE_KIND_LABELS,
  PAYMENT_METHOD_LABELS,
  RIDE_KIND_LABELS,
  RIDE_OUTCOME_LABELS,
  CLIENT_TAG_STATE_LABELS,
  CLINICAL_NOTE_FORMS,
  CLINICAL_NOTE_FORM_DEFS,
  ASSESSMENT_MODES,
  ASSESSMENT_STATUSES,
  ATTENDANCE_STATUSES,
  CARE_PLAN_STATUSES,
  COHORT_ENROLLMENT_STATUSES,
  COHORT_STATUSES,
  CONSENT_TYPE_LABELS,
  CONTACT_RESULTS,
  CS_AUTHORIZATION_STATUSES,
  CS_SERVICE_LABELS,
  CS_UNIT_LABELS,
  DEPOSIT_PURPOSE_LABELS,
  DEPOSIT_STATUSES,
  EPISODE_CLOSURE_REASONS,
  EXIT_OUTCOME_COUNTS,
  EXIT_OUTCOME_COUNT_LABELS,
  FOLLOW_UP_OUTCOME_LABELS,
  HOUSED_SITUATIONS,
  HOUSING_FOLLOW_UP_OFFSETS,
  HOUSING_REVIEW_OFFSETS,
  HOUSING_STAY_STATES,
  HOUSING_BED_TYPE_LABELS,
  HOUSING_ACTIVITY_LABELS,
  HOUSING_SITUATION_LABELS,
  INCOMING_REFERRAL_CLOSE_REASONS,
  INCOMING_REFERRAL_SOURCES,
  INCOMING_REFERRAL_STATUSES,
  NOTE_STATUSES,
  PAYER_LABELS,
  REFERRAL_PRIORITY_LABELS,
  REFERRAL_STATUSES,
  REPORT_OPS_FOR_TYPE,
  SERVICE_CONTACT_METHOD_LABELS,
  SUBSIDY_LABELS,
  todayInOrg,
  type Permission,
  type ReportColumnInfo,
  type ReportColumnType,
  type ReportRequest,
  type ReportResult,
  type ReportSubjectInfo,
  GOAL_OUTCOME_LABELS,
  ECM_EVENT_TYPE_LABELS,
  ECM_MODALITY_LABELS,
  ECM_STAFF_TYPE_LABELS,
  ECM_INVOICE_STATUS_LABELS,
  ENCOUNTER_STATE_LABELS,
} from "@nmbm/shared";
import { badRequest, forbidden } from "../plugins/errors.js";

// The report builder's catalog: what can be reported on, and how each
// column is worked out. A report picks from here and nowhere else — no
// table or column name ever comes from the request, only keys looked up
// in this file — so the SQL below is the whole of what a report can
// reach.
//
// Three rules shape every subject:
//
// - Rows are limited to the clients the person running the report can
//   see (U5), in the query, through `p.id`. A community health worker's
//   report is a report on their own caseload.
// - Anything that names somebody — name, date of birth, CIN, contact
//   details, an authorization number, or text somebody typed — is
//   `identified`. It's refused unless the request asks for names and
//   the person holds reports.identified, including as a filter: "last
//   name contains Smi" on a report without names would still say who.
// - Derived, not stored, wherever the app derives it (CLAUDE.md rule 9):
//   consent status from its dates, a stay's open days from today, the
//   current housing situation as the latest one recorded. A report
//   that read a stored status would disagree with the screen.
//
// Voided records are left out: voiding is how a mistake is corrected
// here, and a voided service or deposit didn't happen.

type Column = {
  label: string;
  // A SQL expression over the subject's FROM clause. `:today` is
  // replaced with Long Beach's date (see TODAY below).
  sql: string;
  type: ReportColumnType;
  identified?: boolean;
  // A column only some people may see at all (External ID, the prior
  // authorization number): left out of the catalog for anyone else, and
  // refused, as a column, a filter or a count, if a saved report asks.
  requires?: Permission;
  // For choice columns: the labels the expression can produce, so the
  // page can offer them in a filter.
  options?: string[];
};

type Subject = {
  label: string;
  group: string;
  description: string;
  from: string;
  // Always applied: the rows this subject never includes.
  where?: string;
  // The column the From/To range applies to, and what to call it.
  date?: { sql: string; label: string };
  // False only for incoming referrals, which are people who aren't
  // clients yet: reached through their own permission instead.
  scopedToClients: boolean;
  requires?: Permission[];
  columns: Record<string, Column>;
  defaultColumns: string[];
};

// A CASE over an enum, so the report says "Unable to contact" rather
// than "no_contact", in the CSV as on screen. Filters compare against
// the same expression, so a filter is written in the words the person
// sees.
function labelled(expr: string, labels: Record<string, string>): Pick<Column, "sql" | "options" | "type"> {
  const whens = Object.entries(labels)
    .map(([value, label]) => `WHEN '${value}' THEN '${label.replace(/'/g, "''")}'`)
    .join(" ");
  return { sql: `(CASE ${expr}::text ${whens} END)`, type: "choice", options: Object.values(labels) };
}

// "pending_review" → "Pending review", for the enums with no label map
// of their own yet.
function sentenceCase(values: readonly string[], overrides: Record<string, string> = {}) {
  return Object.fromEntries(
    values.map((v) => [v, overrides[v] ?? v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, " ")]),
  );
}

// An appointment or ride as the record shows it: what was said about it,
// or, with nothing said, whether its day is still to come.
function arrangement(day: string, outcome: string, labels: Record<string, string>): Pick<Column, "sql" | "options" | "type"> {
  const said = labelled(outcome, labels);
  return {
    sql: `(CASE WHEN ${outcome} IS NOT NULL THEN ${said.sql} WHEN ${day} >= :today THEN 'Coming up' ELSE 'Not recorded' END)`,
    type: "choice",
    options: ["Coming up", ...said.options!, "Not recorded"],
  };
}

const yes = (expr: string): Column["sql"] => `(${expr})`;
const localDate = (expr: string) => `((${expr}) AT TIME ZONE 'America/Los_Angeles')::date`;
const localTime = (expr: string) => `((${expr}) AT TIME ZONE 'America/Los_Angeles')`;
const FIRST_ATTEMPT = "(SELECT min(ro.attempted_at) FROM referral_outreach ro WHERE ro.referral_id = ir.id AND ro.voided_at IS NULL)";
const staffName = (idExpr: string) => `(SELECT u.display_name FROM users u WHERE u.id = ${idExpr})`;

// About the client, on every subject that's about a client. The client
// ID (NMBM-0001) tells rows apart without naming anyone and means
// nothing outside NMBM, so like the older reference — the first eight
// characters of the record's random id, kept for saved reports that use
// it — it needs no permission to see names. The external ID is another
// agency's number for the person, which does lead back to them outside
// this system, so it's identifying.
const CLIENT: Record<string, Column> = {
  client_id: { label: "Client ID", sql: "p.client_id", type: "text" },
  client_ref: { label: "Client reference", sql: "upper(left(p.id::text, 8))", type: "text" },
  age: { label: "Age", sql: "date_part('year', age(:today, p.date_of_birth))::int", type: "number" },
  payer: { label: "Health plan", ...labelled("p.payer", PAYER_LABELS) },
  city: { label: "City", sql: "p.city", type: "text" },
  case_manager: {
    label: "Assigned to",
    sql: `(SELECT u.display_name FROM assignments a JOIN users u ON u.id = a.worker_id
           WHERE a.participant_id = p.id AND a.ended_at IS NULL ORDER BY a.started_at DESC LIMIT 1)`,
    type: "text",
  },
  secondary_case_manager: {
    label: "Secondary case manager",
    sql: `(SELECT u.display_name FROM secondary_assignments s JOIN users u ON u.id = s.worker_id
           WHERE s.participant_id = p.id AND s.ended_at IS NULL)`,
    type: "text",
  },
  // The contracts and funded programs the client is under today, current
  // worked out from the tag's days as the record does. Text, so "Tags now
  // contains CalAIM" filters any client subject by contract.
  tags: {
    label: "Tags now",
    sql: `(SELECT string_agg(DISTINCT c.label, ', ' ORDER BY c.label) FROM participant_tags t JOIN config_list_items c ON c.id = t.tag_id
           WHERE t.participant_id = p.id AND t.removed_at IS NULL
             AND (t.starts_on IS NULL OR t.starts_on <= :today) AND (t.ends_on IS NULL OR t.ends_on >= :today))`,
    type: "text",
  },
  first_name: { label: "First name", sql: "p.first_name", type: "text", identified: true },
  last_name: { label: "Last name", sql: "p.last_name", type: "text", identified: true },
  date_of_birth: { label: "Date of birth", sql: "p.date_of_birth", type: "date", identified: true },
  medi_cal_cin: { label: "Medi-Cal CIN", sql: "p.medi_cal_cin", type: "text", identified: true },
  plan_member_id: { label: "Plan member ID", sql: "p.plan_member_id", type: "text", identified: true },
  external_id: {
    label: "External ID",
    sql: "p.external_id",
    type: "text",
    identified: true,
    requires: "participants.external_id.view",
  },
  prior_authorization_number: {
    label: "Prior authorization number",
    sql: "p.prior_authorization_number",
    type: "text",
    identified: true,
    requires: "participants.prior_auth.view",
  },
  phone: { label: "Phone", sql: "p.phone", type: "text", identified: true },
  email: { label: "Email", sql: "p.email", type: "text", identified: true },
  address: {
    label: "Address",
    sql: "concat_ws(', ', p.address_line1, p.address_line2, p.city, p.state)",
    type: "text",
    identified: true,
  },
  postal_code: { label: "ZIP code", sql: "p.postal_code", type: "text", identified: true },
};

const CLOSURE_LABELS = sentenceCase(EPISODE_CLOSURE_REASONS, {
  completed: "Completed services",
  no_contact: "Unable to contact",
  participant_declined: "Declined services",
  moved: "Moved out of area",
});

const SUBJECTS: Record<string, Subject> = {
  clients: {
    label: "Clients",
    group: "Clients",
    description: "One row per client: who they are, whose caseload, and where their stay stands.",
    from: "participants p",
    date: { sql: localDate("p.created_at"), label: "Added" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      status: {
        label: "Status",
        sql: `(CASE WHEN EXISTS (SELECT 1 FROM episodes e WHERE e.participant_id = p.id AND e.status = 'open') THEN 'Active'
                    WHEN EXISTS (SELECT 1 FROM episodes e WHERE e.participant_id = p.id) THEN 'Closed'
                    ELSE 'Never admitted' END)`,
        type: "choice",
        options: ["Active", "Closed", "Never admitted"],
      },
      admitted_on: {
        label: "Latest admission",
        sql: "(SELECT max(e.start_date) FROM episodes e WHERE e.participant_id = p.id)",
        type: "date",
      },
      stays: { label: "Stays", sql: "(SELECT count(*)::int FROM episodes e WHERE e.participant_id = p.id)", type: "number" },
      housing_situation: {
        label: "Housing situation now",
        ...labelled(
          `(SELECT hs.situation FROM housing_statuses hs WHERE hs.participant_id = p.id AND hs.voided_at IS NULL
            ORDER BY hs.effective_date DESC, hs.created_at DESC LIMIT 1)`,
          HOUSING_SITUATION_LABELS,
        ),
      },
      added_on: { label: "Added", sql: localDate("p.created_at"), type: "date" },
    },
    defaultColumns: ["client_id", "status", "case_manager", "payer", "admitted_on"],
  },

  stays: {
    label: "Stays (enrollments)",
    group: "Clients",
    description: "One row per admission: when it started, when and why it ended, and how long it ran.",
    from: "episodes e JOIN participants p ON p.id = e.participant_id",
    date: { sql: "e.start_date", label: "Admitted" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      status: { label: "Stay status", ...labelled("e.status", { open: "Open", closed: "Closed" }) },
      start_date: { label: "Admitted", sql: "e.start_date", type: "date" },
      end_date: { label: "Closed", sql: "e.end_date", type: "date" },
      days: { label: "Days enrolled", sql: "(COALESCE(e.end_date, :today) - e.start_date)", type: "number" },
      closure_reason: { label: "Closure reason", ...labelled("e.closure_reason", CLOSURE_LABELS) },
      readmission: { label: "Readmission", sql: yes("e.readmitted_from_episode_id IS NOT NULL"), type: "boolean" },
      care_plan_due: { label: "Care plan due", sql: "e.care_plan_due_date", type: "date" },
      letter_sent: { label: "Disenrollment letter sent", sql: yes("e.disenrollment_letter_sent_at IS NOT NULL"), type: "boolean" },
    },
    defaultColumns: ["client_id", "status", "start_date", "end_date", "days", "closure_reason"],
  },

  contacts: {
    label: "Contacts (notes)",
    group: "Case work",
    description: "One row per note: the date, whether contact was made, the service and its subcategory, and its review. Never the note's text.",
    from: `notes n JOIN participants p ON p.id = n.participant_id
           LEFT JOIN config_list_items svc ON svc.id = n.service_id
           LEFT JOIN config_list_items svc_parent ON svc_parent.id = svc.parent_id
           LEFT JOIN care_plan_goals g ON g.id = n.goal_id`,
    date: { sql: "n.service_date", label: "Date of service" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      service_date: { label: "Date of service", sql: "n.service_date", type: "date" },
      contact_result: {
        label: "Contact",
        ...labelled("n.contact_result", sentenceCase(CONTACT_RESULTS, { contacted: "Contact made", no_contact: "No contact", on_behalf: "On their behalf" })),
      },
      // A note names the subcategory when it has one: the service is then
      // the one it's under, so counting by service takes in all of them.
      // No subcategory reads as blank, which is every note from before a
      // service was broken down.
      service: { label: "Service", sql: "COALESCE(svc_parent.label, svc.label)", type: "text" },
      service_subcategory: { label: "Service subcategory", sql: "(CASE WHEN svc.parent_id IS NOT NULL THEN svc.label END)", type: "text" },
      // Which clinical form, if any (SOAP, DAP, GIRP); the template's name
      // otherwise says what kind of note it was started as.
      note_form: {
        label: "Clinical form",
        ...labelled("n.clinical_form", Object.fromEntries(CLINICAL_NOTE_FORMS.map((f) => [f, CLINICAL_NOTE_FORM_DEFS[f].label]))),
      },
      template: { label: "Template", sql: "(SELECT t.name FROM note_templates t WHERE t.id = n.template_id)", type: "text" },
      goal_category: { label: "Goal category", sql: "(SELECT c.label FROM config_list_items c WHERE c.id = g.category_id)", type: "text" },
      // Typed by a worker, about the client.
      goal: { label: "Goal", sql: "g.title", type: "text", identified: true },
      review_status: {
        label: "Review",
        ...labelled("n.status", sentenceCase(NOTE_STATUSES, { pending_review: "Awaiting review", needs_revision: "Returned" })),
      },
      clinical_review: { label: "Clinical review", sql: "n.clinical_review", type: "boolean" },
      // Null on notes from before this was recorded: blank, not either.
      author_staff: { label: "Clinical or non-clinical staff", ...labelled("n.author_clinical", { true: "Clinical staff", false: "Non-clinical staff" }) },
      author: { label: "Written by", sql: staffName("n.author_id"), type: "text" },
      approved_by: { label: "Approved by", sql: staffName("n.approved_by_id"), type: "text" },
      approved_on: { label: "Approved", sql: localDate("n.approved_at"), type: "date" },
    },
    defaultColumns: ["service_date", "client_id", "contact_result", "service", "service_subcategory", "author", "review_status"],
  },

  care_plans: {
    label: "Care plans",
    group: "Case work",
    description: "One row per care plan: where it is in review, and when it's next due.",
    from: "care_plans cp JOIN participants p ON p.id = cp.participant_id",
    date: { sql: localDate("cp.created_at"), label: "Started" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      status: { label: "Status", ...labelled("cp.status", sentenceCase(CARE_PLAN_STATUSES, { pending_review: "Awaiting review", needs_revision: "Returned" })) },
      started_on: { label: "Started", sql: localDate("cp.created_at"), type: "date" },
      approved_on: { label: "Approved", sql: localDate("cp.approved_at"), type: "date" },
      approved_by: { label: "Approved by", sql: staffName("cp.approved_by_id"), type: "text" },
      next_review_due: { label: "Next review due", sql: "cp.next_review_due", type: "date" },
      // The plan's own text: the overall picture of what the client needs.
      goals: { label: "Overall plan", sql: "cp.goals", type: "text", identified: true },
      open_goals: {
        label: "Open goals",
        sql: "(SELECT count(*)::int FROM care_plan_goals g WHERE g.care_plan_id = cp.id AND g.voided_at IS NULL AND g.outcome IS NULL)",
        type: "number",
      },
    },
    defaultColumns: ["client_id", "status", "started_on", "approved_on", "next_review_due"],
  },

  care_plan_goals: {
    label: "Care plan goals",
    group: "Case work",
    description: "One row per goal on a care plan: its category, whether it's still open or how it ended, and how many notes were for it.",
    from: `care_plan_goals g JOIN care_plans cp ON cp.id = g.care_plan_id
           JOIN participants p ON p.id = cp.participant_id
           LEFT JOIN config_list_items cat ON cat.id = g.category_id`,
    where: "g.voided_at IS NULL",
    date: { sql: localDate("g.created_at"), label: "Added" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      category: { label: "Category", sql: "cat.label", type: "text" },
      // Typed by a worker, about the client.
      title: { label: "Goal", sql: "g.title", type: "text", identified: true },
      status: {
        label: "Status",
        ...labelled("COALESCE(g.outcome::text, 'open')", { open: "Open", ...GOAL_OUTCOME_LABELS }),
      },
      added_on: { label: "Added", sql: localDate("g.created_at"), type: "date" },
      target_date: { label: "Target date", sql: "g.target_date", type: "date" },
      // Derived from today, like the screen: never a stored flag.
      past_target: { label: "Past target date", sql: yes("g.outcome IS NULL AND g.target_date < :today"), type: "boolean" },
      closed_on: { label: "Closed", sql: "g.closed_on", type: "date" },
      notes: { label: "Notes for it", sql: "(SELECT count(*)::int FROM notes n WHERE n.goal_id = g.id)", type: "number" },
      added_by: { label: "Added by", sql: staffName("g.created_by_id"), type: "text" },
    },
    defaultColumns: ["client_id", "category", "status", "added_on", "target_date", "notes"],
  },

  client_tags: {
    label: "Client tags",
    group: "Clients",
    description:
      "One row per tag on a client: which contract or funded program, from when to when, and whether it's current. Removed tags are left out.",
    from: `participant_tags t JOIN participants p ON p.id = t.participant_id
           JOIN config_list_items tag ON tag.id = t.tag_id`,
    where: "t.removed_at IS NULL",
    // A tag with no start date started when it was put on the record.
    date: { sql: `COALESCE(t.starts_on, ${localDate("t.added_at")})`, label: "Started" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      tag: { label: "Tag", sql: "tag.label", type: "text" },
      starts_on: { label: "Starts", sql: "t.starts_on", type: "date" },
      ends_on: { label: "Ends", sql: "t.ends_on", type: "date" },
      // Derived from today, like the record: never a stored flag.
      state: {
        label: "Tag status",
        sql: `(CASE WHEN t.starts_on > :today THEN 'Upcoming' WHEN t.ends_on < :today THEN 'Ended' ELSE 'Current' END)`,
        type: "choice",
        options: Object.values(CLIENT_TAG_STATE_LABELS),
      },
      client_status: {
        label: "Client status",
        sql: `(CASE WHEN EXISTS (SELECT 1 FROM episodes e WHERE e.participant_id = p.id AND e.status = 'open') THEN 'Active'
                    WHEN EXISTS (SELECT 1 FROM episodes e WHERE e.participant_id = p.id) THEN 'Closed'
                    ELSE 'Never admitted' END)`,
        type: "choice",
        options: ["Active", "Closed", "Never admitted"],
      },
      added_on: { label: "Tagged on", sql: localDate("t.added_at"), type: "date" },
      added_by: { label: "Tagged by", sql: staffName("t.added_by_id"), type: "text" },
    },
    defaultColumns: ["client_id", "tag", "state", "starts_on", "ends_on", "client_status"],
  },

  referrals_out: {
    label: "Referrals made",
    group: "Case work",
    description: "One row per referral to a partner agency, and what came of it.",
    from: "referrals r JOIN participants p ON p.id = r.participant_id",
    date: { sql: localDate("r.referred_at"), label: "Referred" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      referred_on: { label: "Referred", sql: localDate("r.referred_at"), type: "date" },
      partner: { label: "Partner agency", sql: "r.partner_name", type: "text" },
      service_type: { label: "Service", sql: "r.service_type", type: "text" },
      status: { label: "Outcome", ...labelled("r.status", sentenceCase(REFERRAL_STATUSES, { no_response: "No response" })) },
      outcome_on: { label: "Outcome recorded", sql: localDate("r.outcome_recorded_at"), type: "date" },
      days_to_outcome: {
        label: "Days to outcome",
        sql: `(${localDate("r.outcome_recorded_at")} - ${localDate("r.referred_at")})`,
        type: "number",
      },
      referred_by: { label: "Referred by", sql: staffName("r.referred_by_id"), type: "text" },
      reason: { label: "Reason", sql: "r.reason", type: "text", identified: true },
    },
    defaultColumns: ["referred_on", "client_id", "partner", "service_type", "status"],
  },

  consents: {
    label: "Consents",
    group: "Case work",
    description: "One row per consent form: when it was signed, and whether it's in force today.",
    from: "consents c JOIN participants p ON p.id = c.participant_id",
    date: { sql: "c.signed_date", label: "Signed" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      type: { label: "Kind", ...labelled("c.type", CONSENT_TYPE_LABELS) },
      form: { label: "Form", sql: "c.form_name", type: "text" },
      signed: { label: "Signed", sql: "c.signed_date", type: "date" },
      expires: { label: "Expires", sql: "c.expires_date", type: "date" },
      // As consents/service.ts effectiveStatus: never the stored status.
      status: {
        label: "Status today",
        sql: "(CASE WHEN c.revoked_at IS NOT NULL THEN 'Revoked' WHEN c.expires_date < :today THEN 'Expired' ELSE 'Active' END)",
        type: "choice",
        options: ["Active", "Expired", "Revoked"],
      },
      revoked_on: { label: "Revoked", sql: localDate("c.revoked_at"), type: "date" },
    },
    defaultColumns: ["client_id", "type", "form", "signed", "expires", "status"],
  },

  follow_ups: {
    label: "Follow-up calls",
    group: "Case work",
    description: "One row per follow-up call after a stay closed.",
    from: "follow_up_calls f JOIN participants p ON p.id = f.participant_id",
    date: { sql: localDate("f.called_at"), label: "Called" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      milestone: { label: "Months after closing", sql: "f.milestone_months", type: "number" },
      outcome: { label: "Outcome", ...labelled("f.outcome", FOLLOW_UP_OUTCOME_LABELS) },
      called_on: { label: "Called", sql: localDate("f.called_at"), type: "date" },
      called_by: { label: "Called by", sql: staffName("f.called_by_id"), type: "text" },
      services_feedback: { label: "What they said about services", sql: "f.services_feedback", type: "text", identified: true },
    },
    defaultColumns: ["called_on", "client_id", "milestone", "outcome", "called_by"],
  },

  assessments: {
    label: "Forms and assessments",
    group: "Case work",
    description: "One row per form filled in on a record. Which form, how, and whether it's finished — not the answers.",
    from: `assessments asm JOIN participants p ON p.id = asm.participant_id
           JOIN assessment_form_versions fv ON fv.id = asm.version_id
           JOIN assessment_forms fm ON fm.id = fv.form_id`,
    where: "asm.status <> 'voided'",
    date: { sql: localDate("asm.started_at"), label: "Started" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      form: { label: "Form", sql: "fm.name", type: "text" },
      mode: {
        label: "Filled in",
        ...labelled("asm.mode", { with_staff: "With staff", from_paper: "From a paper copy", self: "By the client" } satisfies Record<(typeof ASSESSMENT_MODES)[number], string>),
      },
      status: { label: "Status", ...labelled("asm.status", sentenceCase(ASSESSMENT_STATUSES.filter((s) => s !== "voided"))) },
      started_on: { label: "Started", sql: localDate("asm.started_at"), type: "date" },
      completed_on: { label: "Completed", sql: localDate("asm.completed_at"), type: "date" },
      started_by: { label: "Started by", sql: staffName("asm.started_by_id"), type: "text" },
    },
    defaultColumns: ["started_on", "client_id", "form", "status", "completed_on"],
  },

  enrollments: {
    label: "Program enrollments",
    group: "Programs",
    description: "One row per person per class: where they stand, and their attendance so far.",
    from: `cohort_enrollments ce JOIN participants p ON p.id = ce.participant_id
           JOIN program_cohorts co ON co.id = ce.cohort_id
           JOIN programs pg ON pg.id = co.program_id`,
    date: { sql: localDate("ce.enrolled_at"), label: "Enrolled" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      program: { label: "Program", sql: "pg.name", type: "text" },
      cohort: { label: "Class", sql: "co.name", type: "text" },
      cohort_status: { label: "Class status", ...labelled("co.status", sentenceCase(COHORT_STATUSES)) },
      status: { label: "Enrollment", ...labelled("ce.status", sentenceCase(COHORT_ENROLLMENT_STATUSES)) },
      enrolled_on: { label: "Enrolled", sql: localDate("ce.enrolled_at"), type: "date" },
      withdrawn_on: { label: "Withdrew", sql: localDate("ce.withdrawn_at"), type: "date" },
      ...Object.fromEntries(
        ATTENDANCE_STATUSES.map((s) => [
          `sessions_${s}`,
          {
            label: `Sessions ${s}`,
            sql: `(SELECT count(*)::int FROM session_attendance sa WHERE sa.enrollment_id = ce.id AND sa.status = '${s}')`,
            type: "number" as const,
          },
        ]),
      ),
      sessions_held: {
        label: "Class dates so far",
        sql: "(SELECT count(*)::int FROM cohort_sessions cs WHERE cs.cohort_id = co.id AND cs.session_date <= :today)",
        type: "number",
      },
    },
    defaultColumns: ["client_id", "program", "cohort", "status", "sessions_present", "sessions_held"],
  },

  attendance: {
    label: "Class attendance",
    group: "Programs",
    description: "One row per person per class date: the register as marked.",
    from: `session_attendance sa JOIN cohort_sessions cs ON cs.id = sa.session_id
           JOIN cohort_enrollments ce ON ce.id = sa.enrollment_id
           JOIN participants p ON p.id = ce.participant_id
           JOIN program_cohorts co ON co.id = cs.cohort_id
           JOIN programs pg ON pg.id = co.program_id`,
    date: { sql: "cs.session_date", label: "Class date" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      program: { label: "Program", sql: "pg.name", type: "text" },
      cohort: { label: "Class", sql: "co.name", type: "text" },
      session_date: { label: "Class date", sql: "cs.session_date", type: "date" },
      topic: { label: "Topic", sql: "cs.topic", type: "text" },
      status: { label: "Attendance", ...labelled("sa.status", sentenceCase(ATTENDANCE_STATUSES)) },
      recorded_by: { label: "Marked by", sql: staffName("sa.recorded_by_id"), type: "text" },
    },
    defaultColumns: ["session_date", "program", "cohort", "client_id", "status"],
  },

  incoming_referrals: {
    label: "Referrals received",
    group: "Intake",
    description: "One row per person referred to NMBM, whether or not they were admitted.",
    from: "incoming_referrals ir",
    date: { sql: "ir.received_date", label: "Received" },
    scopedToClients: false,
    requires: ["incoming_referrals.manage"],
    columns: {
      received: { label: "Received", sql: "ir.received_date", type: "date" },
      source_type: {
        label: "Referred by (kind)",
        ...labelled("ir.source_type", sentenceCase(INCOMING_REFERRAL_SOURCES, { court_probation: "Court or probation", community_org: "Community organization", self: "Self-referral" })),
      },
      source_name: { label: "Referred by", sql: "ir.source_name", type: "text" },
      received_time: { label: "Time received", sql: `to_char(${localTime("ir.received_at")}, 'HH24:MI')`, type: "text" },
      priority: { label: "Priority", ...labelled("ir.priority", REFERRAL_PRIORITY_LABELS) },
      plan_referral_date: { label: "Plan's referral date", sql: "ir.plan_referral_date", type: "date" },
      plan_assigned_date: { label: "Plan's assignment date", sql: "ir.plan_assigned_date", type: "date" },
      // What was logged on the referral. Whether that was in time is on the
      // compliance page, which also counts contact notes.
      first_attempt: { label: "First outreach attempt", sql: `to_char(${localTime(FIRST_ATTEMPT)}, 'YYYY-MM-DD HH24:MI')`, type: "text" },
      hours_to_attempt: { label: "Hours to first attempt", sql: `floor(extract(epoch from (${FIRST_ATTEMPT} - ir.received_at)) / 3600)::int`, type: "number" },
      attempts: { label: "Outreach attempts", sql: "(SELECT count(*)::int FROM referral_outreach ro WHERE ro.referral_id = ir.id AND ro.voided_at IS NULL)", type: "number" },
      late_reason: { label: "Why outreach was late", sql: "ir.late_reason", type: "text", identified: true },
      via_partner_link: { label: "Sent through a partner link", sql: yes("ir.partner_link_id IS NOT NULL"), type: "boolean" },
      payer: { label: "Health plan", ...labelled("ir.payer", PAYER_LABELS) },
      insurance_provider: { label: "Other health plan named", sql: "ir.insurance_provider", type: "text" },
      // Ticked from a Settings list, so never free text about the person.
      requested_needs: { label: "Needs ticked by the partner", sql: "array_to_string(ir.requested_needs, ', ')", type: "text" },
      status: { label: "Status", ...labelled("ir.status", sentenceCase(INCOMING_REFERRAL_STATUSES)) },
      close_reason: {
        label: "Closed because",
        ...labelled("ir.close_reason", sentenceCase(INCOMING_REFERRAL_CLOSE_REASONS, { unable_to_reach: "Couldn't reach them" })),
      },
      admitted: { label: "Admitted", sql: yes("ir.participant_id IS NOT NULL"), type: "boolean" },
      days_to_admission: {
        label: "Days to admission",
        sql: `(${localDate("ir.admitted_at")} - ir.received_date)`,
        type: "number",
      },
      outcome_reported: { label: "Outcome reported to referrer", sql: yes("ir.outcome_reported_at IS NOT NULL"), type: "boolean" },
      first_name: { label: "First name", sql: "ir.first_name", type: "text", identified: true },
      last_name: { label: "Last name", sql: "ir.last_name", type: "text", identified: true },
      date_of_birth: { label: "Date of birth", sql: "ir.date_of_birth", type: "date", identified: true },
      phone: { label: "Phone", sql: "ir.phone", type: "text", identified: true },
      city: { label: "City", sql: "ir.city", type: "text", identified: true },
      postal_code: { label: "ZIP code", sql: "ir.postal_code", type: "text", identified: true },
      reason: { label: "Reason for referral", sql: "ir.reason", type: "text", identified: true },
    },
    defaultColumns: ["received", "source_type", "source_name", "status", "admitted"],
  },

  housing_authorizations: {
    label: "Housing authorizations",
    group: "Housing",
    description: "One row per Community Supports authorization: what the plan approved, and for how long.",
    from: "cs_authorizations ca JOIN participants p ON p.id = ca.participant_id",
    where: "ca.voided_at IS NULL",
    date: { sql: "ca.requested_date", label: "Requested" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      service: { label: "Service", ...labelled("ca.service", CS_SERVICE_LABELS) },
      status: { label: "Decision", ...labelled("ca.status", sentenceCase(CS_AUTHORIZATION_STATUSES, { requested: "Awaiting decision" })) },
      plan: { label: "Authorizing plan", ...labelled("ca.plan", PAYER_LABELS) },
      requested: { label: "Requested", sql: "ca.requested_date", type: "date" },
      decided: { label: "Decided", sql: "ca.decision_date", type: "date" },
      start_date: { label: "Covers from", sql: "ca.start_date", type: "date" },
      end_date: { label: "Covers to", sql: "ca.end_date", type: "date" },
      ended_early: { label: "Ended early", sql: "ca.ended_date", type: "date" },
      unit_type: { label: "Units of", ...labelled("ca.unit_type", CS_UNIT_LABELS) },
      units_authorized: { label: "Units authorized", sql: "ca.units_authorized", type: "number" },
      minutes_logged: {
        label: "Minutes logged",
        sql: "(SELECT COALESCE(sum(hsv.minutes), 0)::int FROM housing_services hsv WHERE hsv.authorization_id = ca.id AND hsv.voided_at IS NULL)",
        type: "number",
      },
      amount_authorized: { label: "Amount authorized", sql: "ca.amount_authorized", type: "number" },
      authorization_number: { label: "Authorization number", sql: "ca.authorization_number", type: "text", identified: true },
    },
    defaultColumns: ["client_id", "service", "status", "plan", "start_date", "end_date", "units_authorized"],
  },

  // Health plan billing (CalAIM ECM). Each encounter's day, staff member
  // and state are its note's and its enrollments', worked out as the
  // record works them out. Voided billing is left out like every voided
  // record.
  ecm_encounters: {
    label: "ECM billing",
    group: "Billing",
    description: "One row per note billed to a health plan for ECM: the code, units and charge, and whether it's been invoiced.",
    from: `ecm_encounters x JOIN participants p ON p.id = x.participant_id
           JOIN notes n ON n.id = x.note_id
           JOIN ecm_hcpcs_codes hc ON hc.id = x.hcpcs_code_id
           LEFT JOIN ecm_invoices inv ON inv.id = x.invoice_id
           LEFT JOIN LATERAL (
             SELECT f.name, f.payer FROM ecm_enrollments en JOIN funding_sources f ON f.id = en.contract_id
             WHERE en.participant_id = x.participant_id AND en.enrollment_date <= n.service_date
               AND (en.disenrollment_date IS NULL OR en.disenrollment_date >= n.service_date)
             LIMIT 1
           ) cov ON true`,
    where: "x.voided_at IS NULL",
    date: { sql: "n.service_date", label: "Date of service" },
    scopedToClients: true,
    requires: ["billing.view"],
    columns: {
      ...CLIENT,
      service_date: { label: "Date of service", sql: "n.service_date", type: "date" },
      contract: { label: "Contract", sql: "cov.name", type: "text" },
      health_plan: { label: "Contract's health plan", ...labelled("cov.payer", PAYER_LABELS) },
      event_type: { label: "Kind", ...labelled("x.event_type", ECM_EVENT_TYPE_LABELS) },
      modality: { label: "Delivered", ...labelled("x.modality", ECM_MODALITY_LABELS) },
      staff_type: {
        label: "Staff type",
        ...labelled("(CASE WHEN n.author_clinical THEN 'clinical' ELSE 'non_clinical' END)", ECM_STAFF_TYPE_LABELS),
      },
      procedure_code: { label: "Procedure code", sql: "hc.hcpcs_code", type: "text" },
      modifier: { label: "Modifier", sql: "hc.modifier", type: "text" },
      units: { label: "Units", sql: "x.unit_count", type: "number" },
      unit_cost: { label: "Unit cost", sql: "x.unit_cost", type: "number" },
      charge: { label: "Charge", sql: "x.charge_amount", type: "number" },
      place_of_service: { label: "Place of service", sql: "x.place_of_service", type: "text" },
      homeless: { label: "Homeless", sql: yes("x.homelessness_indicator"), type: "boolean" },
      state: {
        label: "State",
        ...labelled(
          `(CASE WHEN x.invoice_id IS NOT NULL THEN 'invoiced' WHEN cov.name IS NULL THEN 'not_covered'
                 WHEN n.status <> 'approved' THEN 'awaiting_note_approval' ELSE 'ready' END)`,
          ENCOUNTER_STATE_LABELS,
        ),
      },
      invoice_number: { label: "Invoice number", sql: "inv.invoice_number", type: "text" },
      invoice_status: { label: "Invoice status", ...labelled("inv.status", ECM_INVOICE_STATUS_LABELS) },
      staff: { label: "Staff", sql: staffName("n.author_id"), type: "text" },
      diagnosis_codes: { label: "Diagnosis codes", sql: "array_to_string(x.diagnosis_codes, '; ')", type: "text", identified: true },
    },
    defaultColumns: ["service_date", "client_id", "contract", "procedure_code", "modifier", "units", "charge", "state"],
  },

  ecm_enrollments: {
    label: "ECM enrollments",
    group: "Billing",
    description: "One row per client enrollment in ECM under a health plan contract, with its dates.",
    from: `ecm_enrollments en JOIN participants p ON p.id = en.participant_id
           JOIN funding_sources f ON f.id = en.contract_id`,
    date: { sql: "en.enrollment_date", label: "Enrolled" },
    scopedToClients: true,
    requires: ["billing.view"],
    columns: {
      ...CLIENT,
      contract: { label: "Contract", sql: "f.name", type: "text" },
      health_plan: { label: "Contract's health plan", ...labelled("f.payer", PAYER_LABELS) },
      population_of_focus: { label: "Population of focus", sql: "en.population_of_focus", type: "text" },
      enrolled: { label: "Enrolled", sql: "en.enrollment_date", type: "date" },
      disenrolled: { label: "Disenrolled", sql: "en.disenrollment_date", type: "date" },
      current: {
        label: "Current",
        sql: yes("en.enrollment_date <= :today AND (en.disenrollment_date IS NULL OR en.disenrollment_date >= :today)"),
        type: "boolean",
      },
      disenrollment_reason: { label: "Why it ended", sql: "en.disenrollment_reason", type: "text", identified: true },
    },
    defaultColumns: ["client_id", "contract", "enrolled", "disenrolled", "current"],
  },

  housing_services: {
    label: "Housing services",
    group: "Housing",
    description: "One row per piece of housing work logged: date, activity, minutes and who did it. Never the note.",
    from: `housing_services hsv JOIN participants p ON p.id = hsv.participant_id
           JOIN cs_authorizations ca ON ca.id = hsv.authorization_id`,
    where: "hsv.voided_at IS NULL",
    date: { sql: "hsv.service_date", label: "Date of service" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      service_date: { label: "Date of service", sql: "hsv.service_date", type: "date" },
      service: { label: "Service", ...labelled("ca.service", CS_SERVICE_LABELS) },
      plan: { label: "Authorizing plan", ...labelled("ca.plan", PAYER_LABELS) },
      activity: { label: "Activity", ...labelled("hsv.activity", HOUSING_ACTIVITY_LABELS) },
      contact_method: { label: "Contact method", ...labelled("hsv.contact_method", SERVICE_CONTACT_METHOD_LABELS) },
      minutes: { label: "Minutes", sql: "hsv.minutes", type: "number" },
      staff: { label: "Staff", sql: staffName("hsv.author_id"), type: "text" },
      authorization_number: { label: "Authorization number", sql: "ca.authorization_number", type: "text", identified: true },
    },
    defaultColumns: ["service_date", "client_id", "service", "activity", "minutes", "staff"],
  },

  tenancies: {
    label: "Move-ins (tenancies)",
    group: "Housing",
    description: "One row per home a client moved into: when, the subsidy and rent, and whether they're still there.",
    from: "tenancies t JOIN participants p ON p.id = t.participant_id",
    where: "t.voided_at IS NULL",
    date: { sql: "t.move_in_date", label: "Moved in" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      move_in: { label: "Moved in", sql: "t.move_in_date", type: "date" },
      move_out: { label: "Moved out", sql: "t.move_out_date", type: "date" },
      still_housed: { label: "Still there", sql: yes("t.move_out_date IS NULL"), type: "boolean" },
      days_housed: { label: "Days housed", sql: "(COALESCE(t.move_out_date, :today) - t.move_in_date)", type: "number" },
      subsidy: { label: "Subsidy", ...labelled("t.subsidy", SUBSIDY_LABELS) },
      monthly_rent: { label: "Monthly rent", sql: "t.monthly_rent", type: "number" },
      tenant_portion: { label: "Tenant portion", sql: "t.tenant_portion", type: "number" },
      housing_city: { label: "City", sql: "t.city", type: "text" },
      lease_end: { label: "Lease ends", sql: "t.lease_end", type: "date" },
      move_out_reason: { label: "Why they moved out", sql: "t.move_out_reason", type: "text", identified: true },
      housing_address: {
        label: "Address",
        sql: "concat_ws(', ', t.address_line1, t.address_line2, t.city, t.state, t.postal_code)",
        type: "text",
        identified: true,
      },
      landlord: { label: "Landlord", sql: "t.landlord_name", type: "text", identified: true },
    },
    defaultColumns: ["client_id", "move_in", "move_out", "days_housed", "subsidy", "monthly_rent"],
  },

  housing_deposits: {
    label: "Housing deposits",
    group: "Housing",
    description: "One row per deposit or move-in cost requested: amount, decision and payment.",
    from: "housing_deposits hd JOIN participants p ON p.id = hd.participant_id",
    where: "hd.voided_at IS NULL",
    date: { sql: localDate("hd.requested_at"), label: "Requested" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      purpose: { label: "For", ...labelled("hd.purpose", DEPOSIT_PURPOSE_LABELS) },
      amount: { label: "Amount", sql: "hd.amount", type: "number" },
      status: { label: "Status", ...labelled("hd.status", sentenceCase(DEPOSIT_STATUSES)) },
      requested_on: { label: "Requested", sql: localDate("hd.requested_at"), type: "date" },
      requested_by: { label: "Requested by", sql: staffName("hd.requested_by_id"), type: "text" },
      decided_on: { label: "Decided", sql: localDate("hd.decided_at"), type: "date" },
      decided_by: { label: "Decided by", sql: staffName("hd.decided_by_id"), type: "text" },
      paid_on: { label: "Paid", sql: "hd.paid_date", type: "date" },
      payee: { label: "Paid to", sql: "hd.payee", type: "text", identified: true },
      payment_reference: { label: "Check or payment number", sql: "hd.payment_reference", type: "text", identified: true },
    },
    defaultColumns: ["client_id", "purpose", "amount", "status", "requested_on", "paid_on"],
  },

  housing_situations: {
    label: "Housing situations",
    group: "Housing",
    description: "One row per housing situation recorded, so a period's changes can be counted. Current is the latest one recorded.",
    from: "housing_statuses hs JOIN participants p ON p.id = hs.participant_id",
    where: "hs.voided_at IS NULL",
    date: { sql: "hs.effective_date", label: "From" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      situation: { label: "Situation", ...labelled("hs.situation", HOUSING_SITUATION_LABELS) },
      effective: { label: "From", sql: "hs.effective_date", type: "date" },
      housed: {
        label: "Housed",
        sql: `(hs.situation::text IN (${HOUSED_SITUATIONS.map((s) => `'${s}'`).join(", ")}))`,
        type: "boolean",
      },
      // Derived the way the record shows it: the latest one recorded
      // that hasn't been voided.
      current: {
        label: "Current",
        sql: `(hs.id = (SELECT h2.id FROM housing_statuses h2 WHERE h2.participant_id = hs.participant_id AND h2.voided_at IS NULL
                ORDER BY h2.effective_date DESC, h2.created_at DESC LIMIT 1))`,
        type: "boolean",
      },
      recorded_by: { label: "Recorded by", sql: staffName("hs.recorded_by_id"), type: "text" },
    },
    defaultColumns: ["client_id", "situation", "effective", "housed", "current"],
  },

  // The interim housing bed board (migration 0022): who was in which bed,
  // for how long, and how they left. Behind housing.beds.view, like the
  // board itself. Nights are counted the board's way (nightsWithin in
  // @nmbm/shared): the day they moved in is a night, the day they left
  // isn't, and a stay still running counts to today.
  bed_stays: {
    label: "Interim housing stays",
    group: "Housing",
    description: "One row per stay in a bed: house, room, nights, and how the stay ended. Exit outcomes count as NMBM set them up in Settings.",
    from: `housing_stays hst JOIN participants p ON p.id = hst.participant_id
           JOIN housing_beds hb ON hb.id = hst.bed_id
           JOIN housing_rooms hr ON hr.id = hb.room_id
           JOIN housing_sites site ON site.id = hr.site_id
           LEFT JOIN config_list_items agr ON agr.id = hst.agreement_id
           LEFT JOIN config_list_items rsrc ON rsrc.id = hst.referral_source_id
           LEFT JOIN config_list_items pop ON pop.id = hst.target_population_id
           LEFT JOIN config_list_items xo ON xo.id = hst.exit_outcome_id`,
    where: "hst.voided_at IS NULL",
    date: { sql: "hst.entry_date", label: "Moved in" },
    scopedToClients: true,
    requires: ["housing.beds.view"],
    columns: {
      ...CLIENT,
      house: { label: "House", sql: "site.name", type: "text" },
      room: { label: "Room", sql: "hr.name", type: "text" },
      bed: { label: "Bed", sql: "hb.label", type: "text" },
      // As placed: a bed reclassified later doesn't change a finished stay.
      bed_type: { label: "Bed type", ...labelled("COALESCE(hst.bed_type, hb.bed_type)", HOUSING_BED_TYPE_LABELS) },
      state: { label: "State", ...labelled("hst.state", sentenceCase(HOUSING_STAY_STATES, { on_hold: "On hold" })) },
      entry_date: { label: "Moved in", sql: "hst.entry_date", type: "date" },
      exit_date: { label: "Left", sql: "hst.exit_date", type: "date" },
      nights: { label: "Nights", sql: "(COALESCE(hst.exit_date, :today) - hst.entry_date)", type: "number" },
      // As the board decides it: in the bed today, and not terminated.
      in_bed_now: {
        label: "In the bed today",
        sql: yes("hst.entry_date <= :today AND (hst.exit_date IS NULL OR hst.exit_date > :today) AND hst.state <> 'terminated'"),
        type: "boolean",
      },
      monthly_rent: { label: "Monthly rent", sql: "hst.monthly_rent", type: "number" },
      agreement: { label: "Agreement", sql: "agr.label", type: "text" },
      referral_source: { label: "Referred by", sql: "rsrc.label", type: "text" },
      target_population: { label: "Target population", sql: "pop.label", type: "text" },
      exit_outcome: { label: "Exit outcome", sql: "xo.label", type: "text" },
      // From the outcome's flags, never its name: renaming an outcome
      // mustn't change what it counts as.
      ...Object.fromEntries(
        EXIT_OUTCOME_COUNTS.map((flag) => [
          `exit_${flag}`,
          {
            label: `Exit: ${EXIT_OUTCOME_COUNT_LABELS[flag].toLowerCase()}`,
            sql: `(hst.exit_outcome_id IS NOT NULL AND '${flag}' = ANY(COALESCE(xo.exit_counts, '{}')))`,
            type: "boolean" as const,
          },
        ]),
      ),
      // Null stays blank: nobody asking isn't "no".
      enrolled_in_education: { label: "Enrolled in education", sql: "hst.enrolled_in_education", type: "boolean" },
      service_plan_completed: { label: "Service plan completed", sql: "hst.service_plan_completed", type: "boolean" },
      reviews_done: {
        label: "Reviews done",
        sql: "(SELECT count(*)::int FROM housing_stay_reviews r WHERE r.stay_id = hst.id AND r.voided_at IS NULL)",
        type: "number",
      },
      vacancy_reason: { label: "Why the bed came free", sql: "hst.vacancy_reason", type: "text", identified: true },
      notes: { label: "Notes", sql: "hst.notes", type: "text", identified: true },
    },
    defaultColumns: ["client_id", "house", "bed", "bed_type", "entry_date", "exit_date", "nights", "exit_outcome"],
  },

  // Reviews as they fall due, done or not. The schedule is derived from
  // the entry date (HOUSING_REVIEW_OFFSETS); only a review somebody did is
  // a row, so "overdue" is a due date passed with no row.
  bed_reviews: {
    label: "Interim housing reviews",
    group: "Housing",
    description: "One row per 90-day and 6-month review of a stay, whether it's been done, is overdue or is still to come.",
    from: `housing_stays hst JOIN participants p ON p.id = hst.participant_id
           JOIN housing_beds hb ON hb.id = hst.bed_id
           JOIN housing_rooms hr ON hr.id = hb.room_id
           JOIN housing_sites site ON site.id = hr.site_id
           CROSS JOIN (VALUES ${HOUSING_REVIEW_OFFSETS.map((o) => `(${o})`).join(", ")}) AS sched(day_offset)
           LEFT JOIN housing_stay_reviews rv ON rv.stay_id = hst.id AND rv.day_offset = sched.day_offset AND rv.voided_at IS NULL`,
    where: "hst.voided_at IS NULL",
    date: { sql: "(hst.entry_date + sched.day_offset)", label: "Due" },
    scopedToClients: true,
    requires: ["housing.beds.view"],
    columns: {
      ...CLIENT,
      house: { label: "House", sql: "site.name", type: "text" },
      bed: { label: "Bed", sql: "hb.label", type: "text" },
      review: {
        label: "Review",
        sql: "(CASE sched.day_offset WHEN 180 THEN '6-month review' ELSE sched.day_offset || '-day review' END)",
        type: "choice",
        options: HOUSING_REVIEW_OFFSETS.map((o) => (o === 180 ? "6-month review" : `${o}-day review`)),
      },
      due_on: { label: "Due", sql: "(hst.entry_date + sched.day_offset)", type: "date" },
      done_on: { label: "Done", sql: "rv.completed_on", type: "date" },
      status: {
        label: "Status",
        sql: `(CASE WHEN rv.id IS NOT NULL THEN 'Done'
                    WHEN hst.exit_date IS NOT NULL AND hst.exit_date <= hst.entry_date + sched.day_offset THEN 'Left before due'
                    WHEN hst.entry_date + sched.day_offset < :today THEN 'Overdue'
                    ELSE 'Upcoming' END)`,
        type: "choice",
        options: ["Done", "Overdue", "Upcoming", "Left before due"],
      },
      done_by: { label: "Done by", sql: staffName("rv.recorded_by_id"), type: "text" },
    },
    defaultColumns: ["client_id", "house", "review", "due_on", "status", "done_on"],
  },

  // The 30/60/90-day calls after somebody leaves, derived from the exit
  // date the same way. still_housed is blank until the call is made: an
  // unmade call is not a "no".
  bed_follow_ups: {
    label: "Interim housing follow-up calls",
    group: "Housing",
    description: "One row per 30, 60 and 90-day call after somebody left a bed: made or not, and whether they were still housed.",
    from: `housing_stays hst JOIN participants p ON p.id = hst.participant_id
           JOIN housing_beds hb ON hb.id = hst.bed_id
           JOIN housing_rooms hr ON hr.id = hb.room_id
           JOIN housing_sites site ON site.id = hr.site_id
           LEFT JOIN config_list_items xo ON xo.id = hst.exit_outcome_id
           CROSS JOIN (VALUES ${HOUSING_FOLLOW_UP_OFFSETS.map((o) => `(${o})`).join(", ")}) AS sched(day_offset)
           LEFT JOIN housing_stay_follow_ups fu ON fu.stay_id = hst.id AND fu.day_offset = sched.day_offset AND fu.voided_at IS NULL`,
    where: "hst.voided_at IS NULL AND hst.exit_date IS NOT NULL",
    date: { sql: "(hst.exit_date + sched.day_offset)", label: "Due" },
    scopedToClients: true,
    requires: ["housing.beds.view"],
    columns: {
      ...CLIENT,
      house: { label: "House", sql: "site.name", type: "text" },
      left_on: { label: "Left", sql: "hst.exit_date", type: "date" },
      exit_outcome: { label: "Exit outcome", sql: "xo.label", type: "text" },
      call: { label: "Call", sql: "(sched.day_offset || '-day call')", type: "choice", options: HOUSING_FOLLOW_UP_OFFSETS.map((o) => `${o}-day call`) },
      due_on: { label: "Due", sql: "(hst.exit_date + sched.day_offset)", type: "date" },
      made_on: { label: "Made", sql: "fu.completed_on", type: "date" },
      status: {
        label: "Status",
        sql: "(CASE WHEN fu.id IS NOT NULL THEN 'Made' WHEN hst.exit_date + sched.day_offset < :today THEN 'Overdue' ELSE 'Upcoming' END)",
        type: "choice",
        options: ["Made", "Overdue", "Upcoming"],
      },
      still_housed: { label: "Still housed", sql: "fu.still_housed", type: "boolean" },
      made_by: { label: "Made by", sql: staffName("fu.recorded_by_id"), type: "text" },
      call_note: { label: "Call note", sql: "fu.note", type: "text", identified: true },
    },
    defaultColumns: ["client_id", "left_on", "call", "due_on", "status", "still_housed"],
  },

  appointments: {
    label: "Appointments",
    group: "Appointments, rides and assistance",
    description: "One row per appointment: the kind, the day, and whether it was kept.",
    from: "appointments ap JOIN participants p ON p.id = ap.participant_id",
    where: "ap.voided_at IS NULL",
    date: { sql: "ap.appointment_date", label: "Date" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      date: { label: "Date", sql: "ap.appointment_date", type: "date" },
      kind: { label: "Type", ...labelled("ap.kind", APPOINTMENT_KIND_LABELS) },
      state: { label: "Outcome", ...arrangement("ap.appointment_date", "ap.outcome", APPOINTMENT_OUTCOME_LABELS) },
      recorded_by: { label: "Recorded by", sql: staffName("ap.recorded_by_id"), type: "text" },
      // Which clinic somebody attends says something about them.
      with_whom: { label: "Who with", sql: "ap.with_whom", type: "text", identified: true },
    },
    defaultColumns: ["date", "client_id", "kind", "state", "recorded_by"],
  },

  rides: {
    label: "Transportation",
    group: "Appointments, rides and assistance",
    description: "One row per ride: how, the day, what it cost, and whether it happened.",
    from: "rides r JOIN participants p ON p.id = r.participant_id LEFT JOIN appointments ap ON ap.id = r.appointment_id AND ap.voided_at IS NULL",
    where: "r.voided_at IS NULL",
    date: { sql: "r.ride_date", label: "Date" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      date: { label: "Date", sql: "r.ride_date", type: "date" },
      kind: { label: "Type", ...labelled("r.kind", RIDE_KIND_LABELS) },
      state: { label: "Outcome", ...arrangement("r.ride_date", "r.outcome", RIDE_OUTCOME_LABELS) },
      round_trip: { label: "Round trip", sql: "r.round_trip", type: "boolean" },
      price: { label: "Price", sql: "r.price", type: "number" },
      appointment: { label: "For appointment", ...labelled("ap.kind", APPOINTMENT_KIND_LABELS) },
      recorded_by: { label: "Recorded by", sql: staffName("r.recorded_by_id"), type: "text" },
      from_address: { label: "Starting address", sql: "r.from_address", type: "text", identified: true },
      to_address: { label: "Destination", sql: "r.to_address", type: "text", identified: true },
      driver: { label: "Driver or confirmation", sql: "r.driver_or_confirmation", type: "text", identified: true },
    },
    defaultColumns: ["date", "client_id", "kind", "price", "state", "recorded_by"],
  },

  financial_assistance: {
    label: "Financial assistance",
    group: "Appointments, rides and assistance",
    description: "One row per payment made for a client: what for, how much, how, and from which funding. Community Supports deposits are under Housing deposits.",
    from: "financial_assistance fa JOIN participants p ON p.id = fa.participant_id",
    where: "fa.voided_at IS NULL",
    date: { sql: "fa.given_date", label: "Given" },
    scopedToClients: true,
    columns: {
      ...CLIENT,
      date: { label: "Given", sql: "fa.given_date", type: "date" },
      kind: { label: "For", ...labelled("fa.kind", FINANCIAL_ASSISTANCE_KIND_LABELS) },
      amount: { label: "Amount", sql: "fa.amount", type: "number" },
      method: { label: "How it was paid", ...labelled("fa.method", PAYMENT_METHOD_LABELS) },
      funding_source: { label: "Funding source", sql: "fa.funding_source", type: "text" },
      has_receipt: {
        label: "Receipt on file",
        sql: "EXISTS (SELECT 1 FROM documents d WHERE d.id = fa.document_id AND d.status = 'uploaded')",
        type: "boolean",
      },
      recorded_by: { label: "Recorded by", sql: staffName("fa.recorded_by_id"), type: "text" },
      paid_to: { label: "Paid to", sql: "fa.paid_to", type: "text", identified: true },
      reference: { label: "Check or receipt number", sql: "fa.reference", type: "text", identified: true },
    },
    defaultColumns: ["date", "client_id", "kind", "amount", "method", "funding_source"],
  },
};

// Long Beach's date, from the server's clock in JS (todayInOrg) rather
// than Postgres's now(), so a held clock in a test holds it here too.
// Always a YYYY-MM-DD the code made, so safe to write into the SQL.
function withToday(expr: string, today: string) {
  return expr.replace(/:today\b/g, `'${today}'::date`);
}

export function subjectsFor(held: Set<Permission>): ReportSubjectInfo[] {
  return Object.entries(SUBJECTS)
    .filter(([, s]) => !s.requires || s.requires.some((p) => held.has(p)))
    .map(([key, s]) => ({
      key,
      label: s.label,
      description: s.description,
      group: s.group,
      dateLabel: s.date?.label ?? null,
      defaultColumns: s.defaultColumns,
      columns: Object.entries(s.columns)
        .filter(([, c]) => !c.requires || held.has(c.requires))
        .map(
          ([ck, c]): ReportColumnInfo => ({
            key: ck,
            label: c.label,
            type: c.type,
            identified: c.identified ?? false,
            ...(c.options ? { options: c.options } : {}),
          }),
        ),
    }));
}

export function identifiedColumnsIn(request: ReportRequest): string[] {
  const subject = SUBJECTS[request.subject];
  if (!subject) return [];
  const used = new Set([...request.columns, ...request.groupBy, ...request.filters.map((f) => f.column)]);
  return [...used].filter((k) => subject.columns[k]?.identified);
}

const CAST: Record<ReportColumnType, string> = {
  text: "text",
  choice: "text",
  date: "date",
  number: "numeric",
  boolean: "boolean",
};

function checkValue(type: ReportColumnType, label: string, value: string | undefined): string {
  if (value === undefined || value.trim() === "") throw badRequest(`Give a value to filter ${label} by`);
  const v = value.trim();
  if (type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw badRequest(`${label} needs a date like 2026-01-31`);
  if (type === "number" && !/^-?\d+(\.\d+)?$/.test(v)) throw badRequest(`${label} needs a number`);
  if (type === "boolean" && v !== "true" && v !== "false") throw badRequest(`${label} is yes or no`);
  return v;
}

// Who the report may include: "all", or the ids from
// visibleParticipantIds. The same three rules as the caseload screen.
export type Visible = Set<string> | "all";

export function buildReport(
  request: ReportRequest,
  opts: { held: Set<Permission>; visible: Visible; limit: number; today?: string },
): { query: SQL; columns: ReportResult["columns"] } {
  const subject = SUBJECTS[request.subject];
  if (!subject) throw badRequest("There's no report subject by that name");
  if (subject.requires && !subject.requires.some((p) => opts.held.has(p))) {
    throw forbidden(`Reporting on ${subject.label.toLowerCase()} needs its own permission`);
  }
  const today = opts.today ?? todayInOrg();
  const expr = (c: Column) => withToday(c.sql, today);

  const column = (key: string) => {
    const c = subject.columns[key];
    if (!c) throw badRequest(`${subject.label} has no column "${key}"`);
    if (c.requires && !opts.held.has(c.requires)) {
      throw forbidden(`${c.label} needs its own permission to see`);
    }
    if (c.identified && !request.identified) {
      throw badRequest(`${c.label} identifies the client. Turn on names in this report to use it.`);
    }
    return c;
  };
  if (request.identified && !opts.held.has("reports.identified")) {
    throw forbidden("Including names in a report needs the Names in reports permission");
  }

  const where: SQL[] = [];
  if (subject.where) where.push(sql.raw(subject.where));
  if (subject.scopedToClients && opts.visible !== "all") {
    // An empty caseload is an empty report, not every client.
    where.push(sql`p.id = ANY(${`{${[...opts.visible].join(",")}}`}::uuid[])`);
  }
  if (request.from || request.to) {
    if (!subject.date) throw badRequest(`${subject.label} has no date to limit by`);
    const d = sql.raw(withToday(subject.date.sql, today));
    if (request.from) where.push(sql`${d} >= ${request.from}::date`);
    if (request.to) where.push(sql`${d} <= ${request.to}::date`);
  }
  for (const f of request.filters) {
    const c = column(f.column);
    if (!REPORT_OPS_FOR_TYPE[c.type].includes(f.op)) throw badRequest(`${c.label} can't be filtered that way`);
    const e = sql.raw(expr(c));
    if (f.op === "empty") {
      where.push(sql`${e} IS NULL`);
      continue;
    }
    if (f.op === "not_empty") {
      where.push(sql`${e} IS NOT NULL`);
      continue;
    }
    const v = checkValue(c.type, c.label, f.value);
    const cast = sql.raw(CAST[c.type]);
    if (f.op === "contains") {
      // The person's text is a value, never a pattern: % and _ in it
      // match themselves.
      where.push(sql`${e} ILIKE ${`%${v.replace(/[\\%_]/g, "\\$&")}%`}`);
    } else if (f.op === "ne") {
      // "Is not Molina" includes the people with no plan recorded, which
      // is what someone reading the report would expect.
      where.push(sql`${e} IS DISTINCT FROM ${v}::${cast}`);
    } else {
      const op = sql.raw({ eq: "=", gte: ">=", lte: "<=" }[f.op]);
      // Text compares regardless of case, so "molina" finds Molina.
      where.push(
        c.type === "text" || c.type === "choice" ? sql`lower(${e}) ${op} lower(${v})` : sql`${e} ${op} ${v}::${cast}`,
      );
    }
  }

  // Output columns are aliased c0, c1… so nothing from the request is
  // ever an identifier in the SQL; the keys are mapped back afterwards.
  const out = (c: Column, alias: string) =>
    sql.raw(c.type === "date" ? `to_char(${expr(c)}, 'YYYY-MM-DD') AS ${alias}` : `${expr(c)} AS ${alias}`);

  let select: SQL;
  let tail: SQL;
  let columns: ReportResult["columns"];
  if (request.groupBy.length > 0) {
    const groups = request.groupBy.map(column);
    const counts: SQL[] = [sql.raw("count(*)::int AS n_rows")];
    columns = request.groupBy.map((k, i) => ({ key: k, label: groups[i]!.label, type: groups[i]!.type }));
    columns.push({ key: "count", label: "Count", type: "number" });
    // The figure a funder means by "how many people": rows counted once
    // per client, however many contacts or services each had.
    if (subject.scopedToClients) {
      counts.push(sql.raw("count(DISTINCT p.id)::int AS n_clients"));
      columns.push({ key: "clients", label: "Clients", type: "number" });
    }
    select = sql.join([...groups.map((c, i) => out(c, `c${i}`)), ...counts], sql`, `);
    const positions = groups.map((_, i) => String(i + 1)).join(", ");
    tail = sql.raw(` GROUP BY ${positions} ORDER BY ${positions}`);
  } else {
    const cols = request.columns.map(column);
    columns = request.columns.map((k, i) => ({ key: k, label: cols[i]!.label, type: cols[i]!.type }));
    select = sql.join(cols.map((c, i) => out(c, `c${i}`)), sql`, `);
    const order = subject.date ? `${withToday(subject.date.sql, today)} DESC NULLS LAST, ` : "";
    // A stable order, so the same report run twice lists the same rows in
    // the same place.
    const tiebreak = subject.scopedToClients ? "p.id" : "1";
    tail = sql.raw(` ORDER BY ${order}${tiebreak}`);
  }

  const query = sql.join(
    [
      sql`SELECT `,
      select,
      sql.raw(` FROM ${subject.from}`),
      where.length ? sql` WHERE ${sql.join(where, sql` AND `)}` : sql``,
      tail,
      // One more than the limit, to know whether there were more.
      sql` LIMIT ${opts.limit + 1}`,
    ],
    sql``,
  );
  return { query, columns };
}

export async function runReport(
  db: Db,
  request: ReportRequest,
  opts: { held: Set<Permission>; visible: Visible; limit: number },
): Promise<ReportResult> {
  const { query, columns } = buildReport(request, opts);
  // Read-only: whatever the catalog grows into, a report can't write.
  const raw = (await db.transaction((tx) => tx.execute(query), { accessMode: "read only" })) as unknown as Record<
    string,
    unknown
  >[];
  const truncated = raw.length > opts.limit;
  const grouped = request.groupBy.length > 0;
  const rows = raw.slice(0, opts.limit).map((r) => {
    const row: Record<string, string | number | boolean | null> = {};
    columns.forEach((c, i) => {
      const source = grouped && c.key === "count" ? "n_rows" : grouped && c.key === "clients" ? "n_clients" : `c${i}`;
      const v = r[source];
      row[c.key] = v === undefined || v === null ? null : (v as string | number | boolean);
    });
    return row;
  });
  return { columns, rows, truncated, limit: opts.limit };
}
