import { z } from "zod";
import type { Role } from "./roles.js";

// Permission codes are the unit `authorize()` checks against — never a
// role name directly, so a role's grants can change without touching
// route code. Scoped to what's actually built in this scaffold
// (participants, episodes, notes, care plans) plus admin.
export const PERMISSIONS = [
  "participants.read.own", // own caseload only (discovery U5)
  "participants.read.all",
  // R10: find and open former participants' records, for readmission.
  // NMBM: intake "can readmit, especially if a directive is given to do
  // so" — which needs sight of the closed record without sight of every
  // active caseload.
  "participants.read.closed",
  "participants.write",
  // Contact details, address, emergency contact and insurance IDs
  // change after intake; whoever works the case keeps them current.
  "participants.update",
  // U3/M4: "Supervisors can assign a client to a CHW. Clinical Director
  // can assign a mental health client to an MSW intern, APCC, or ACSW."
  "participants.assign",
  // Tag a client with the contract or funded program they're served
  // under. Its own permission rather than part of updating details: a
  // contract decides what a client counts toward, so NMBM may want it
  // with fewer people than keep a phone number current.
  "participants.tag",
  // Two details on the record that NMBM may want with fewer people than
  // see the client (Cameron, 2026-12-10): another agency's number for
  // the person, and the plan's prior authorization number. Without one,
  // that field is left out everywhere and can't be written or searched.
  "participants.external_id.view",
  "participants.prior_auth.view",
  "episodes.write",
  "notes.write",
  "notes.approve", // CHW supervisor / Program Manager (U6)
  // U6: "Clinical Director reviews notes and treatment plans for
  // APCC/ACSW interns." Routing is by permission rather than by role
  // name, so a role NMBM add for a new kind of clinician routes the
  // same way. The first marks whose notes go to clinical review; the
  // second is who reviews them.
  "notes.reviewed_clinically",
  "notes.approve.clinical",
  // Marks the holder as clinical staff: each note they write says it was
  // written by clinical staff, everyone else's by non-clinical staff.
  // Grants nothing (Cameron, 2026-12-07: anyone may use the clinical
  // forms; the note just says which kind of staff wrote it).
  "notes.clinical_staff",
  "care_plans.write",
  "care_plans.approve", // Clinical Director (U6)
  "consents.write", // record and revoke consent forms (M15/M16)
  // Upload a file to a record, or void one filed in error. Reading needs
  // only sight of the participant; every open is audited.
  "documents.write",
  "referrals.write", // refer out and record what came back (M17)
  // People referred *to* NMBM: the queue before anyone is admitted. It
  // holds names of people who aren't participants yet, so it isn't
  // open to every worker.
  "incoming_referrals.manage",
  // Give a partner agency a link that sends referrals into that queue
  // without signing in, and revoke it. Opens a door from outside, so
  // it sits with whoever looks after the system.
  "partner_links.manage",
  // A participant's complete record as one document — for their own
  // request, a court, a transfer of care. A disclosure, so it's audited
  // with a purpose and held by few.
  "records.export",
  // Build and publish NMBM's own forms — the registration form, the
  // needs assessment (M11/M13). Changes what every worker is asked to
  // collect, so it sits with the people who decide that.
  "assessments.manage",
  // Fill one in on a participant's record, with them or from paper.
  "assessments.write",
  // Build and publish the intake form: what everyone admitted is asked,
  // which IDs are collected, and the consent wording they agree to.
  // Separate from the record's forms because the consent text is a
  // legal document, which not everyone who edits a needs assessment
  // should change.
  "intake.manage",
  "programs.manage", // set up programs, cohorts and class dates (M14)
  "attendance.record", // mark a roster — the evidence a PO relies on (M14)
  // M12: "it would be nice for our QA to be able to make the calls".
  "follow_ups.record",
  // Housing Community Supports (M24). Recording housing work, recording
  // what the plan authorized, approving and paying deposits, and taking
  // the service log out for reporting are four different jobs.
  "housing.write",
  "housing.authorizations",
  "housing.deposits.approve",
  "housing.export",
  // The record's Appointments, Transportation and Financial assistance
  // tabs. Three codes rather than one: keeping a calendar, spending on
  // rides and giving out money are decisions NMBM may put with different
  // people. Reading any of them needs only sight of the client.
  "appointments.write",
  "transportation.write",
  "financial_assistance.write",
  // Interim housing: the bed board. Seeing it, placing and moving people
  // and recording their exit, writing up the reviews and the calls after
  // they leave, and setting the house up are four different jobs, as in
  // the WSL system the board came from.
  "housing.beds.view",
  "housing.beds.manage",
  "housing.beds.follow_up",
  "housing.beds.configure",
  // Reports (R7/R8/M25). Building one and seeing it on screen keeps the
  // data inside the system, where caseload scoping still applies; a
  // download leaves the building; names in it make it a disclosure;
  // sharing a saved one changes what other people's reports mean. Four
  // different decisions, so four codes.
  "reports.run",
  "reports.export",
  "reports.identified",
  "reports.share",
  // Quality assurance (contract: "quality assurance and compliance
  // monitoring"). One screen of where each case manager's clients stand
  // against NMBM's own deadlines. Read-only, and scoped like the caseload.
  "compliance.view",
  // Health plan billing (CalAIM ECM, from the WSL system). Seeing what a
  // client is enrolled under and what was billed, adding the billing
  // detail to a note, withdrawing it, enrolling a client under a plan
  // contract, raising invoices, and setting up the contracts and NMBM's
  // own billing identity are six different jobs.
  "billing.view",
  "billing.encounters.record",
  "billing.encounters.void",
  "billing.enroll",
  "billing.invoice",
  "billing.configure",
  "admin.users.manage",
  "admin.settings.manage",
  // Change which permissions each role holds. NMBM decide their own
  // grid; this is how they change it without a developer.
  "admin.roles.manage",
  "feedback.submit", // any logged-in user — NMBM has no dedicated IT staff (M31), see docs/SUPPORT.md
  "feedback.manage", // triage/status changes — restricted, see docs/SUPPORT.md
] as const;

export type Permission = (typeof PERMISSIONS)[number];

// Starting grants, seeded from the sign-off chains in discovery U3/U6.
// Not a final permission grid — confirm against docs/spec/WSL_Permission_Grid.md's
// approach (one row per capability, reviewed with the client) before launch.
// feedback.submit is granted to every role below — anyone logged in can
// report an issue or leave feedback, regardless of what else they can
// see or do. Listed explicitly per role rather than defaulted globally,
// so the grid stays the single source of truth for "who can do what."
export const DEFAULT_ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  clinical_director: [
    "records.export",
    "compliance.view",
    "incoming_referrals.manage",
    "assessments.write",
    "assessments.manage",
    "intake.manage",
    "documents.write",
    "follow_ups.record",
    "programs.manage",
    "attendance.record",
    "consents.write",
    "referrals.write",
    "appointments.write",
    "transportation.write",
    "financial_assistance.write",
    "participants.read.all",
    "participants.external_id.view",
    "participants.prior_auth.view",
    "participants.write",
    "participants.assign",
    "episodes.write",
    "notes.write",
    "notes.approve",
    "notes.approve.clinical",
    "notes.clinical_staff",
    "care_plans.write",
    "care_plans.approve",
    "participants.update",
    "participants.tag",
    "housing.write",
    "housing.authorizations",
    "housing.deposits.approve",
    "housing.export",
    "housing.beds.view",
    "housing.beds.manage",
    "housing.beds.follow_up",
    "housing.beds.configure",
    "reports.run",
    "reports.export",
    "reports.identified",
    "reports.share",
    "billing.view",
    "billing.encounters.record",
    "billing.encounters.void",
    "billing.enroll",
    "feedback.submit",
  ],
  billing_coordinator: [
    "participants.read.all",
    "participants.external_id.view",
    "participants.prior_auth.view",
    "housing.authorizations",
    "housing.deposits.approve",
    "housing.export",
    "financial_assistance.write",
    "housing.beds.view",
    "reports.run",
    "reports.export",
    "reports.identified",
    "billing.view",
    "billing.encounters.record",
    "billing.encounters.void",
    "billing.enroll",
    "billing.invoice",
    "billing.configure",
    "feedback.submit",
  ],
  intake_specialist: [
    "incoming_referrals.manage",
    "assessments.write",
    "documents.write",
    "participants.read.closed",
    "consents.write",
    "referrals.write",
    "participants.read.own",
    "participants.external_id.view",
    "participants.prior_auth.view",
    "participants.write",
    "participants.update",
    "episodes.write",
    "feedback.submit",
  ],
  health_education_prevention_specialist: [
    "attendance.record",
    "participants.read.own",
    "participants.external_id.view",
    "notes.write",
    "feedback.submit",
  ],
  community_health_worker: [
    "assessments.write",
    "documents.write",
    "attendance.record",
    "consents.write",
    "referrals.write",
    "appointments.write",
    "transportation.write",
    "financial_assistance.write",
    "participants.read.own",
    "participants.external_id.view",
    "participants.prior_auth.view",
    "participants.update",
    "participants.tag",
    "notes.write",
    "care_plans.write",
    "housing.write",
    "housing.beds.view",
    "housing.beds.manage",
    "housing.beds.follow_up",
    "billing.view",
    "billing.encounters.record",
    "feedback.submit",
  ],
  program_manager: [
    "incoming_referrals.manage",
    "assessments.manage",
    "intake.manage",
    "programs.manage",
    "attendance.record",
    "referrals.write",
    "appointments.write",
    "transportation.write",
    "financial_assistance.write",
    "participants.read.all",
    "participants.external_id.view",
    "participants.prior_auth.view",
    "participants.assign",
    "participants.tag",
    "notes.approve",
    "housing.authorizations",
    "housing.beds.view",
    "housing.beds.manage",
    "housing.beds.follow_up",
    "housing.beds.configure",
    "reports.run",
    "reports.export",
    "reports.identified",
    "reports.share",
    "compliance.view",
    "billing.view",
    "billing.enroll",
    "feedback.submit",
  ],
  apcc_acsw_intern: [
    "assessments.write",
    "attendance.record",
    "participants.read.own",
    "participants.external_id.view",
    "participants.update",
    "notes.write",
    "notes.reviewed_clinically",
    "notes.clinical_staff",
    "referrals.write",
    "appointments.write",
    "transportation.write",
    "billing.view",
    "billing.encounters.record",
    "feedback.submit",
  ],
  quality_assurance_coordinator: [
    "records.export",
    "participants.read.all",
    "participants.external_id.view",
    "follow_ups.record",
    "reports.run",
    "reports.export",
    "compliance.view",
    "feedback.submit",
  ],
  system_administrator: [
    "partner_links.manage",
    "admin.roles.manage",
    "assessments.manage",
    "intake.manage",
    "programs.manage",
    "admin.users.manage",
    "admin.settings.manage",
    "participants.read.all",
    "participants.external_id.view",
    "participants.assign",
    "housing.beds.view",
    "housing.beds.configure",
    "feedback.submit",
    "feedback.manage",
  ],
};

// What each permission lets somebody do, in the words the permissions
// screen shows. Grouped so the grid reads by area of work.
export const PERMISSION_INFO: Record<Permission, { group: string; label: string; description: string }> = {
  "participants.read.own": { group: "Clients", label: "See own caseload", description: "Open the records of clients assigned to them." },
  "participants.read.all": { group: "Clients", label: "See every client", description: "Open any active or closed record, on anyone's caseload." },
  "participants.read.closed": { group: "Clients", label: "See closed records", description: "Find and open former clients' records, to readmit them. Not active ones." },
  "participants.write": { group: "Clients", label: "Admit clients", description: "Complete intake for a new client." },
  "participants.update": { group: "Clients", label: "Update client details", description: "Change a client's phone, address, emergency contact and insurance IDs." },
  "participants.assign": { group: "Clients", label: "Assign case managers", description: "Hand a client to a different case manager, or add a secondary one." },
  "participants.tag": { group: "Clients", label: "Tag clients", description: "Add, date and remove the tags that say which contract or funded program a client is served under." },
  "participants.external_id.view": { group: "Clients", label: "See External IDs", description: "See a client's External ID, and find clients by it. Without it the field is hidden everywhere: the record, lists, search, reports and downloads." },
  "participants.prior_auth.view": { group: "Clients", label: "See prior authorization numbers", description: "See a client's prior authorization number. Without it the field is hidden everywhere: the record, reports and downloads." },
  "episodes.write": { group: "Clients", label: "Close and readmit", description: "Close an enrollment (disenroll) and readmit a former client." },
  "records.export": { group: "Clients", label: "Export whole records", description: "Export a client's complete record. Logged with a reason, as a disclosure." },
  "notes.write": { group: "Notes and care plans", label: "Write notes", description: "Record contact notes on clients they can see." },
  "notes.approve": { group: "Notes and care plans", label: "Review notes", description: "Approve other people's notes or return them for revision." },
  "notes.clinical_staff": { group: "Notes and care plans", label: "Clinical staff", description: "Notes they write are marked as written by clinical staff; everyone else's say non-clinical staff. Also opens the clinical note forms and templates, and the answers on forms marked clinical, on records they can see." },
  "notes.reviewed_clinically": { group: "Notes and care plans", label: "Notes go to clinical review", description: "Their notes are signed off by a clinical reviewer, not a CHW supervisor. For interns and associates." },
  "notes.approve.clinical": { group: "Notes and care plans", label: "Review clinical notes", description: "Approve or return notes from people whose notes go to clinical review." },
  "care_plans.write": { group: "Notes and care plans", label: "Write care plans", description: "Write and submit care plans." },
  "care_plans.approve": { group: "Notes and care plans", label: "Approve care plans", description: "Approve care plans or return them for revision." },
  "consents.write": { group: "Consents, referrals and documents", label: "Record consents", description: "Record signed consent forms and revoke them." },
  "referrals.write": { group: "Consents, referrals and documents", label: "Refer out", description: "Refer clients to partner agencies and record what happened." },
  "incoming_referrals.manage": { group: "Consents, referrals and documents", label: "Work referrals in", description: "Record people referred to NMBM and admit or close them." },
  "partner_links.manage": { group: "Consents, referrals and documents", label: "Give partners referral links", description: "Make the links partner agencies use to send referrals in without signing in, and revoke them." },
  "documents.write": { group: "Consents, referrals and documents", label: "Upload documents", description: "Upload scans to a record and void ones filed in error." },
  "assessments.write": { group: "Forms", label: "Fill in forms", description: "Fill in forms on a record and send forms to participants." },
  "assessments.manage": { group: "Forms", label: "Build forms", description: "Create, edit and publish NMBM's forms." },
  "intake.manage": { group: "Forms", label: "Build intake forms", description: "Create, edit and publish the intake form: its questions, the documents it asks for, and the consent wording clients agree to." },
  "programs.manage": { group: "Programs", label: "Set up programs", description: "Create programs and cohorts, set what completing one takes, add class dates, enroll and withdraw." },
  "attendance.record": { group: "Programs", label: "Take attendance", description: "Mark attendance for a class." },
  "follow_ups.record": { group: "Programs", label: "Make follow-up calls", description: "See the 3/5/9/12-month call queue and record calls." },
  "appointments.write": { group: "Appointments, rides and assistance", label: "Record appointments", description: "Add a client's medical, housing and other appointments, and record whether they were kept." },
  "transportation.write": { group: "Appointments, rides and assistance", label: "Record transportation", description: "Log rides for a client: shared ride or NMBM vehicle, from where to where, and what it cost." },
  "financial_assistance.write": { group: "Appointments, rides and assistance", label: "Record financial assistance", description: "Log money spent for a client: what for, how much, who was paid and how, with the receipt. It records the payment; it doesn't approve or make one." },
  "housing.write": { group: "Housing", label: "Record housing work", description: "Record housing situation, log housing services, record tenancies and request deposits." },
  "housing.authorizations": { group: "Housing", label: "Record authorizations", description: "Record Community Supports authorizations asked for, and what the plan decided." },
  "housing.deposits.approve": { group: "Housing", label: "Approve deposits", description: "Approve or decline housing deposit requests, and record them paid." },
  "housing.export": { group: "Housing", label: "Export housing services", description: "Download the housing service log, and the interim housing stays, for reporting and billing. Logged." },
  "housing.beds.view": { group: "Housing", label: "See the bed board", description: "See the interim housing bed board, stays and utilization. Residents' names only for clients they can see." },
  "housing.beds.manage": { group: "Housing", label: "Place residents", description: "Place a client in a bed, move them, change their rent, hold the bed, record their exit." },
  "housing.beds.follow_up": { group: "Housing", label: "Record stay reviews", description: "Write up a resident's 90-day and 6-month reviews, and the 30/60/90-day calls after they leave." },
  "housing.beds.configure": { group: "Housing", label: "Set up the house", description: "Add and change houses, rooms, beds and their rates, take a bed out of service, and write each month's notes." },
  "billing.view": { group: "Billing", label: "See billing", description: "See which health plan contract a client is enrolled under for ECM, and what their notes and Community Supports work billed." },
  "billing.encounters.record": { group: "Billing", label: "Add billing to notes and housing work", description: "Add the ECM billing detail to a contact note, or bill logged Community Supports housing work and paid deposits, and correct it before it's invoiced. Units are worked out, never typed." },
  "billing.encounters.void": { group: "Billing", label: "Withdraw billing", description: "Void the billing on a note or on Community Supports work, invoiced or not. Kept on the record with the reason." },
  "billing.enroll": { group: "Billing", label: "Enroll in ECM", description: "Record that a health plan authorized a client for ECM under a contract, and end it; choose the contract a Community Supports authorization is billed under." },
  "billing.invoice": { group: "Billing", label: "Raise invoices", description: "Invoice a contract's encounters for a period, download the invoice file, and record what the plan did with it. Logged." },
  "billing.configure": { group: "Billing", label: "Set up billing", description: "Keep NMBM's billing details (NPI, TIN, address), the health plan contracts and their rates (Community Supports rates by code), and staff NPIs." },
  "admin.users.manage": { group: "Administration", label: "Manage staff", description: "Give staff their roles and extra permissions, and deactivate or reactivate accounts." },
  "admin.roles.manage": { group: "Administration", label: "Change permissions", description: "Change what each role can do, on this screen." },
  "admin.settings.manage": { group: "Administration", label: "Change settings and lists", description: "Change settings such as the former case manager's access window, and the lists other pages offer: note services and templates, goal categories, client tags, referral services and partners, consent forms, and the housing placement lists and exit outcomes." },
  "reports.run": { group: "Reports", label: "Build reports", description: "Build, save and run reports over the clients they can see, on screen." },
  "reports.export": { group: "Reports", label: "Download reports", description: "Download a report as a spreadsheet. Logged." },
  "reports.identified": { group: "Reports", label: "Names in reports", description: "Include names, dates of birth, Medi-Cal CINs, external IDs, contact details and typed reasons in a report. Logged." },
  "reports.share": { group: "Reports", label: "Share reports", description: "Make a saved report available to everyone who builds reports." },
  "compliance.view": { group: "Reports", label: "See compliance", description: "See the compliance page: overdue care plans and reviews, missed contact, first outreach on health plan referrals, the report of what health plans audit, consents that have run out or are about to, notes waiting too long for review and referrals with no outcome, by case manager. Only for the clients they can see." },
  "feedback.submit": { group: "Administration", label: "Report issues", description: "Send feedback or report a problem." },
  "feedback.manage": { group: "Administration", label: "Triage feedback", description: "Work the feedback queue." },
};

// The permissions that keep the app administrable. A change that would
// leave no active person holding one of these is refused.
export const LOCKOUT_PERMISSIONS: Permission[] = ["admin.roles.manage", "admin.users.manage"];

// Permissions that add a check on somebody rather than letting them do
// anything. Not holding one yourself is no reason you can't give a role
// that has it — a staff manager who isn't an intern can still give
// somebody the intern role.
// The clinical staff mark is kept here although it now opens things
// (clinical note forms, and clinical forms' answers): the System
// Administrator who adds staff isn't clinical, and without this they
// couldn't give anybody the Clinical Director or intern role. Every
// grant is audited, and nobody can give it to themselves.
export const RESTRICTION_PERMISSIONS: Permission[] = ["notes.reviewed_clinically", "notes.clinical_staff"];

// Custom roles: a name NMBM choose for a set of the permissions above.
export const roleCreateSchema = z.object({
  label: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).nullish(),
  // Start as a copy of an existing role's permissions, or empty.
  copyFrom: z.string().min(1).max(100).nullish(),
});

export const roleUpdateSchema = z
  .object({
    label: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().max(300).nullish(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });

// Permissions that do nothing on their own, and what they need with them.
// Shown as a warning on the role, not enforced: a role is often built up
// one box at a time, and refusing the intermediate steps would make that
// impossible. The server still checks every request against what the
// role actually holds.
const SEES_CLIENTS: Permission[] = ["participants.read.own", "participants.read.all"];
export const PERMISSION_NEEDS: Partial<Record<Permission, { anyOf: Permission[]; why: string }>> = {
  "notes.write": { anyOf: SEES_CLIENTS, why: "notes are written on a client's record" },
  "care_plans.write": { anyOf: SEES_CLIENTS, why: "care plans are written on a client's record" },
  "consents.write": { anyOf: SEES_CLIENTS, why: "consents are recorded on a client's record" },
  "referrals.write": { anyOf: SEES_CLIENTS, why: "referrals are made from a client's record" },
  "documents.write": { anyOf: SEES_CLIENTS, why: "documents are uploaded to a client's record" },
  "assessments.write": { anyOf: SEES_CLIENTS, why: "forms are filled in on a client's record" },
  "episodes.write": { anyOf: [...SEES_CLIENTS, "participants.read.closed"], why: "closing and readmitting happen on a client's record" },
  "records.export": { anyOf: SEES_CLIENTS, why: "only records they can see can be exported" },
  "participants.update": { anyOf: SEES_CLIENTS, why: "details are changed on a client's record" },
  "participants.tag": { anyOf: SEES_CLIENTS, why: "tags are added on a client's record" },
  "participants.external_id.view": { anyOf: [...SEES_CLIENTS, "participants.read.closed"], why: "it's shown on a client's record" },
  "participants.prior_auth.view": { anyOf: [...SEES_CLIENTS, "participants.read.closed"], why: "it's shown on a client's record" },
  "housing.write": { anyOf: SEES_CLIENTS, why: "housing work is recorded on a client's record" },
  "housing.authorizations": { anyOf: SEES_CLIENTS, why: "authorizations are recorded on a client's record" },
  "housing.deposits.approve": { anyOf: SEES_CLIENTS, why: "only deposits on records they can see reach them" },
  "housing.export": { anyOf: SEES_CLIENTS, why: "only clients they can see are in the download" },
  "housing.beds.manage": { anyOf: ["housing.beds.view"], why: "people are placed from the bed board" },
  "housing.beds.follow_up": { anyOf: ["housing.beds.view"], why: "reviews and calls are recorded from the bed board" },
  "housing.beds.configure": { anyOf: ["housing.beds.view"], why: "the house is set up from the bed board" },
  "reports.run": { anyOf: SEES_CLIENTS, why: "a report only holds clients they can see" },
  "billing.view": { anyOf: SEES_CLIENTS, why: "billing is shown on a client's record" },
  "billing.encounters.record": { anyOf: ["billing.view"], why: "billing is added from what they can see of it" },
  "billing.encounters.void": { anyOf: ["billing.view"], why: "billing is withdrawn from what they can see of it" },
  "billing.enroll": { anyOf: ["billing.view"], why: "enrollments are made from what they can see of them" },
  "billing.invoice": { anyOf: ["participants.read.all"], why: "an invoice covers every client under the contract" },
  "reports.export": { anyOf: ["reports.run"], why: "only a report they can build can be downloaded" },
  "reports.identified": { anyOf: ["reports.run"], why: "it only decides what a report they build may show" },
  "reports.share": { anyOf: ["reports.run"], why: "only a report they can save can be shared" },
  "notes.reviewed_clinically": { anyOf: ["notes.write"], why: "it only decides who reviews the notes they write" },
  "notes.clinical_staff": { anyOf: SEES_CLIENTS, why: "it marks their notes and opens clinical forms on records they can see" },
  "participants.assign": { anyOf: ["participants.read.all"], why: "reassigning needs sight of other caseloads" },
};

export function permissionWarnings(held: Permission[]) {
  const has = new Set(held);
  return held.flatMap((p) => {
    const need = PERMISSION_NEEDS[p];
    if (!need || need.anyOf.some((n) => has.has(n))) return [];
    return [{ permission: p, needs: need.anyOf, why: need.why }];
  });
}

/* ------------------------------------------------------------------ *
 * Extra permissions for one person (Cameron, 2026-12-15): a duty their
 * role doesn't cover, without giving it to everyone in the role.
 * Grant-only — nothing here takes a permission away.
 * ------------------------------------------------------------------ */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-01-31");

export const permissionExtraCreateSchema = z.object({
  permission: z.enum(PERMISSIONS),
  // Why this person, and not their role. Required: an auditor asking who
  // could see what will also ask why, and the answer is only ever known
  // the day it's given.
  reason: z.string().trim().min(3, "Say why they need it").max(300, "Keep it under 300 characters"),
  // The last day it applies, in NMBM's day. Blank for no end date.
  expiresOn: z.preprocess((v) => (v === "" ? null : v), day.nullish()),
});
export type PermissionExtraCreate = z.infer<typeof permissionExtraCreateSchema>;

export const permissionExtraRevokeSchema = z.object({
  reason: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : v),
    z.string().trim().max(300, "Keep it under 300 characters").nullish(),
  ),
});

// What an extra does beyond letting somebody do something, said wherever
// one is given. These two label or route the notes a person writes, at
// the moment each note is saved, so a note keeps what it was saved with
// after the extra ends.
export const EXTRA_PERMISSION_EFFECTS: Partial<Record<Permission, string>> = {
  "notes.clinical_staff":
    "Notes they write while this applies are marked as written by clinical staff, exactly as if their role had it. Notes already written keep the mark they were saved with, and once it ends or is removed, their new notes say non-clinical staff again.",
  "notes.reviewed_clinically":
    "This adds a check rather than access: notes they write while it applies go to clinical review instead of their supervisor, and stay on that path after it ends.",
};

// Whether an extra counts today. Derived, never stored: the last day is
// the decision a person made, and "expired" follows from it.
export type ExtraState = "current" | "ended" | "removed";
export function extraState(row: { expiresOn: string | null; revokedAt: unknown }, today: string): ExtraState {
  if (row.revokedAt) return "removed";
  if (row.expiresOn && row.expiresOn < today) return "ended";
  return "current";
}
