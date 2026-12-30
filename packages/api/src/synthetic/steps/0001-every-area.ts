import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@nmbm/db";
import {
  assessmentForms,
  assessmentFormVersions,
  assessmentKioskSessions,
  assessmentQuestions,
  assessments,
  assignments,
  carePlanGoals,
  carePlans,
  cohortEnrollments,
  cohortSessions,
  configListItems,
  ecmEncounters,
  ecmEnrollments,
  ecmInvoices,
  episodes,
  feedbackItems,
  followUpCalls,
  housingBeds,
  housingMonthNotes,
  housingRooms,
  housingSites,
  housingStatuses,
  housingStayFollowUps,
  housingStayReviews,
  housingStays,
  incomingReferralNotes,
  incomingReferrals,
  intakeFormVersions,
  intakeForms,
  intakes,
  noteTemplates,
  notes,
  participantTags,
  participants,
  partnerReferralLinks,
  programCohorts,
  roles,
  secondaryAssignments,
  sessionAttendance,
  staffInviteRoles,
  staffInvites,
  userRoles,
  users,
} from "@nmbm/db";
import {
  addDays,
  billingContractSchema,
  billingProfileSchema,
  ecmEncounterSchema,
  ecmEnrollmentSchema,
  intakeFormSubmissionSchema,
  renderClinicalNote,
  reportRequestSchema,
  todayInOrg,
  type ClinicalNoteContent,
  type ClinicalNoteForm,
  type ContactResult,
  type EpisodeClosureReason,
  type HousingSituation,
  type Payer,
  type Permission,
  type Role,
} from "@nmbm/shared";
import { getPermissions } from "../../plugins/authorize.js";
import * as billing from "../../modules/billing/service.js";
import * as intakeService from "../../modules/intake-forms/service.js";
import * as assessmentService from "../../modules/assessments/service.js";
import * as kiosk from "../../modules/assessments/kiosk.js";
import * as links from "../../modules/assessments/links.js";
import * as reports from "../../modules/reports/service.js";
import { at, dayAgo, fillAssessment, fillIntake, rng } from "../helpers.js";

// Everything built since the demo seed was written, and a fuller
// caseload to show it on: 24 more clients through intake, notes (plain,
// SOAP/DAP/GIRP, entered late), care plans, ECM enrollment, billing and
// invoices, assessments on the kiosk and with staff, housing, program
// attendance, referrals in, staff invites, saved reports and support
// tickets.
//
// Where a page's own service can do the writing it does: the intake
// form, intakes, assessments, kiosk codes and links, billing and saved
// reports go through the code the pages call, so they come out the way
// real ones would. Timestamps are then moved back to when it "happened";
// the audit trail keeps today, which is when it really was written.

const DOMAIN = "nmbm.example.org";
const email = (local: string) => `${local}@${DOMAIN}`;

// The demo seed's staff, as it has them now. Staging was seeded by an
// older version of the seed, so anyone it didn't have yet is added here
// rather than assumed.
const SEED_STAFF: { email: string; name: string; role: Role; npi?: string }[] = [
  { email: email("r.alvarez"), name: "Renee Alvarez", role: "clinical_director" },
  { email: email("m.bell"), name: "Marcus Bell", role: "program_manager" },
  { email: email("t.green"), name: "Tasha Green", role: "community_health_worker" },
  { email: email("l.ortega"), name: "Luis Ortega", role: "community_health_worker" },
  { email: email("p.nair"), name: "Priya Nair", role: "intake_specialist" },
  { email: email("d.fowler"), name: "Denise Fowler", role: "quality_assurance_coordinator" },
  { email: email("j.reyes"), name: "Jordan Reyes", role: "apcc_acsw_intern" },
  { email: email("b.ward"), name: "Bea Ward", role: "billing_coordinator" },
];

// The Settings lists the step's records point at, with the demo seed's
// entries. Same reason: a list added to the seed after staging was
// seeded is empty there, and some of these are required (a SOAP note
// needs its template, a finished bed stay its exit outcome).
const LISTS: Record<string, (string | [string, string[]])[]> = {
  note_services: ["Care coordination", "Health education", "Benefits enrollment", "Transportation", "Housing navigation", "Behavioral health check-in"],
  care_plan_goal_categories: ["Housing", "Physical health", "Behavioral health", "Benefits and income", "Food", "Transportation", "Employment and education"],
  client_tags: ["Enhanced Care Management", "Probation contract", "County housing grant"],
  housing_agreements: ["Temporary", "Interim", "Emergency"],
  housing_referral_sources: ["NMBM program", "External referral"],
  housing_target_populations: ["Reentry", "Transition-age youth"],
  housing_exit_outcomes: [["Permanent housing", ["positive_housing"]], ["Shelter", []]],
};

// NPIs starting 9 can't be real: NPPES issues them starting 1 or 2.
const NEW_STAFF: { email: string; name: string; role: Role; npi?: string }[] = [
  { email: email("k.osei"), name: "Kofi Osei", role: "community_health_worker", npi: "9000000104" },
  { email: email("m.tanaka"), name: "Mei Tanaka", role: "health_education_prevention_specialist" },
];
const NPIS: Record<string, string> = {
  [email("r.alvarez")]: "9000000101",
  [email("j.reyes")]: "9000000102",
  [email("t.green")]: "9000000103",
  [email("l.ortega")]: "9000000105",
};

type Client = {
  first: string;
  last: string;
  dob: string;
  payer: Payer;
  worker: string;
  admittedAgo: number;
  situation: HousingSituation;
  closed?: { reason: EpisodeClosureReason; ago: number };
  externalId?: string;
  priorAuth?: string;
  tags: string[];
  // Not finished at admission: handed to them on the kiosk or a link.
  handOff?: "kiosk" | "link";
};

// Invented people. Phone numbers are in 555-01xx, reserved for fiction;
// CINs start 9000, which Medi-Cal doesn't issue.
const CLIENTS: Client[] = [
  { first: "Marisol", last: "Vega", dob: "1988-04-19", payer: "molina", worker: "k.osei", admittedAgo: 140, situation: "emergency_shelter", externalId: "LBDHHS-20417", priorAuth: "MOL-PA-883104", tags: ["Enhanced Care Management"] },
  { first: "Terrence", last: "Hall", dob: "1972-09-02", payer: "la_health_net", worker: "t.green", admittedAgo: 118, situation: "unsheltered", priorAuth: "HN-77120-A", tags: ["Enhanced Care Management"] },
  { first: "Grace", last: "Nakamura", dob: "1995-01-27", payer: "medi_cal", worker: "l.ortega", admittedAgo: 96, situation: "temporarily_with_others", externalId: "LBDHHS-20533", tags: ["County housing grant"] },
  { first: "Omar", last: "Haddad", dob: "1983-12-11", payer: "molina", worker: "j.reyes", admittedAgo: 90, situation: "transitional_housing", priorAuth: "MOL-PA-883377", tags: ["Enhanced Care Management"] },
  { first: "Shanice", last: "Brooks", dob: "2001-06-30", payer: "la_health_net", worker: "k.osei", admittedAgo: 84, situation: "emergency_shelter", externalId: "PROB-7731", tags: ["Enhanced Care Management", "Probation contract"] },
  { first: "Victor", last: "Salas", dob: "1969-03-08", payer: "medicare", worker: "t.green", admittedAgo: 77, situation: "permanent_rental", tags: [] },
  { first: "Ayesha", last: "Karim", dob: "1990-10-14", payer: "molina", worker: "l.ortega", admittedAgo: 70, situation: "unsheltered", priorAuth: "MOL-PA-884010", tags: ["Enhanced Care Management"] },
  { first: "Ricky", last: "Dunn", dob: "1998-02-21", payer: "self_pay", worker: "k.osei", admittedAgo: 66, situation: "institution", externalId: "PROB-7802", tags: ["Probation contract"] },
  { first: "Lourdes", last: "Pineda", dob: "1979-07-07", payer: "la_health_net", worker: "j.reyes", admittedAgo: 61, situation: "temporarily_with_others", priorAuth: "HN-77388-B", tags: ["Enhanced Care Management"] },
  { first: "Darnell", last: "Price", dob: "1986-11-25", payer: "kaiser", worker: "t.green", admittedAgo: 55, situation: "transitional_housing", tags: [] },
  { first: "Hye-jin", last: "Seo", dob: "1993-05-03", payer: "molina", worker: "l.ortega", admittedAgo: 49, situation: "emergency_shelter", priorAuth: "MOL-PA-884415", tags: ["Enhanced Care Management"] },
  { first: "Tomas", last: "Ibarra", dob: "1975-08-16", payer: "medi_cal", worker: "k.osei", admittedAgo: 44, situation: "unsheltered", tags: ["County housing grant"] },
  { first: "Nadia", last: "Rahman", dob: "2006-12-02", payer: "medi_cal", worker: "t.green", admittedAgo: 38, situation: "temporarily_with_others", externalId: "DCFS-55120", tags: [] },
  { first: "Ellis", last: "Grant", dob: "1981-01-09", payer: "la_health_net", worker: "j.reyes", admittedAgo: 33, situation: "emergency_shelter", priorAuth: "HN-77502-A", tags: ["Enhanced Care Management"] },
  { first: "Paulette", last: "Simmons", dob: "1964-04-28", payer: "medicare", worker: "l.ortega", admittedAgo: 28, situation: "permanent_subsidized", tags: [] },
  { first: "Jun", last: "Castillo", dob: "1997-09-19", payer: "molina", worker: "k.osei", admittedAgo: 21, situation: "unsheltered", priorAuth: "MOL-PA-885020", tags: ["Enhanced Care Management"] },
  { first: "Reggie", last: "Thornton", dob: "1989-06-12", payer: "blue_shield", worker: "t.green", admittedAgo: 15, situation: "temporarily_with_others", tags: ["Probation contract"] },
  { first: "Inez", last: "Morales", dob: "1984-02-05", payer: "la_health_net", worker: "l.ortega", admittedAgo: 9, situation: "emergency_shelter", tags: ["Enhanced Care Management"] },
  { first: "Caleb", last: "Ward", dob: "2000-10-30", payer: "medi_cal", worker: "k.osei", admittedAgo: 4, situation: "unsheltered", tags: [], handOff: "kiosk" },
  { first: "Yolanda", last: "Fisher", dob: "1977-03-22", payer: "molina", worker: "t.green", admittedAgo: 2, situation: "emergency_shelter", tags: ["Enhanced Care Management"], handOff: "link" },
  // Past clients: closed stays, for the Closed list, outcomes and reports.
  { first: "Benjamin", last: "Okoro", dob: "1980-05-17", payer: "molina", worker: "t.green", admittedAgo: 230, situation: "permanent_rental", closed: { reason: "completed", ago: 60 }, priorAuth: "MOL-PA-879001", tags: ["Enhanced Care Management"] },
  { first: "Sofia", last: "Lindqvist", dob: "1992-08-08", payer: "medi_cal", worker: "l.ortega", admittedAgo: 200, situation: "unsheltered", closed: { reason: "no_contact", ago: 45 }, tags: [] },
  { first: "Wendell", last: "Cruz", dob: "1966-11-03", payer: "la_health_net", worker: "k.osei", admittedAgo: 180, situation: "transitional_housing", closed: { reason: "moved", ago: 30 }, priorAuth: "HN-76004-C", tags: ["Enhanced Care Management"] },
  { first: "Priscilla", last: "Ng", dob: "1999-04-11", payer: "self_pay", worker: "t.green", admittedAgo: 160, situation: "emergency_shelter", closed: { reason: "participant_declined", ago: 100 }, tags: ["Probation contract"] },
];

const ECM_PAYERS: Payer[] = ["molina", "la_health_net"];

const PLAIN: Record<Exclude<ContactResult, "on_behalf">, string[]> = {
  contacted: [
    "Met at the shelter. Went over this week's appointments and the bus route to the clinic.",
    "Phone check-in. Picked up the CalFresh card; asked for help with the recertification form.",
    "Home visit. Reviewed medications with the pill organizer; two refills due next week.",
    "Went with the client to the DMV for an ID. Appointment rebooked for the 14th.",
    "Called the landlord together about the deposit; landlord will hold the unit until Friday.",
    "Drove the client to the dental appointment. Follow-up booked in three weeks.",
    "Talked through the housing application. Missing proof of income; client will bring pay stubs.",
    "Check-in by text, then a call. Client is doing well; still working mornings.",
  ],
  no_contact: [
    "Called twice, no answer. Left a voicemail with the office number.",
    "Went by the shelter; client had left for the day. Left a note with staff.",
    "Texted, no reply after 48 hours.",
  ],
};

const GOALS: { category: string; title: string; detail?: string }[] = [
  { category: "Housing", title: "Move into permanent housing", detail: "Housing Collaborative application; deposit through Community Supports." },
  { category: "Physical health", title: "Primary care visit every month" },
  { category: "Benefits and income", title: "CalFresh enrollment" },
  { category: "Behavioral health", title: "Weekly counseling sessions" },
  { category: "Transportation", title: "Reduced-fare TAP card" },
  { category: "Employment and education", title: "Finish the job readiness course" },
  { category: "Food", title: "Food bank pickup every two weeks" },
];

function clinicalContent(form: ClinicalNoteForm, r: ReturnType<typeof rng>): ClinicalNoteContent {
  const start = r.pick(["09:00", "10:30", "13:00", "15:30"]);
  const [h, m] = start.split(":").map(Number);
  const end = `${String(h! + 1).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  const sections: Record<ClinicalNoteForm, Record<string, string>> = {
    soap: {
      subjective: "Client says sleep is better since moving out of the car. Still worried about money for the deposit.",
      objective: "On time, appropriately dressed, good eye contact. Affect brighter than last session.",
      assessment: "Anxiety symptoms easing with stable shelter. Housing stress remains the main trigger.",
      plan: "Continue weekly sessions. Practice the breathing exercise before calls with the landlord.",
    },
    dap: {
      data: "Client reported two arguments with a roommate this week and walked away both times.",
      assessment: "Using the time-out skill from last session. Insight improving.",
      plan: "Role-play a calm conversation about shared chores next session.",
    },
    girp: {
      goal: "Reduce panic episodes from daily to twice a week.",
      intervention: "Reviewed the panic log; taught grounding with five senses.",
      response: "Client engaged and practiced it twice in session.",
      plan: "Keep the log; review frequency next week.",
    },
  };
  return {
    sessionType: "individual",
    startTime: start,
    endTime: end,
    diagnosis: r.pick(["F41.1 Generalized anxiety disorder", "F43.10 Post-traumatic stress disorder", "F32.1 Major depressive disorder, moderate"]),
    dangerTo: ["none"],
    progress: r.pick(["improvement", "no_change", "improvement"]),
    response: ["engaged", "cooperative"],
    mentalStatus: { appearance: ["appropriate"], mood: [r.pick(["anxious", "euthymic", "stable"])], speech: ["normal"], judgment: ["intact"], insight: ["fair"] },
    sections: sections[form],
  };
}

export async function run(db: Db): Promise<string> {
  const r = rng(20261210);
  const counts: Record<string, number> = {};
  const bump = (key: string, n = 1) => (counts[key] = (counts[key] ?? 0) + n);

  /* ---- who's here ----------------------------------------------------- */

  const roleRows = await db.select().from(roles);
  const roleId = new Map(roleRows.map((x) => [x.code, x.id]));
  const staffRows = await db.select().from(users);
  const staffId = new Map(staffRows.map((u) => [u.email, u.id]));
  for (const s of [...SEED_STAFF, ...NEW_STAFF]) {
    if (staffId.has(s.email)) continue;
    const [row] = await db.insert(users).values({ email: s.email, displayName: s.name, npi: s.npi ?? null, createdAt: at(150) }).returning();
    await db.insert(userRoles).values({ userId: row!.id, roleId: roleId.get(s.role)! });
    staffId.set(s.email, row!.id);
    bump("staff");
  }
  for (const [address, npi] of Object.entries(NPIS)) {
    await db.update(users).set({ npi }).where(and(eq(users.email, address), isNull(users.npi)));
  }
  const id = (local: string) => {
    const found = staffId.get(email(local));
    if (!found) throw new Error(`${email(local)} is missing`);
    return found;
  };
  const admin = id("admin");
  const supervisor = id("m.bell");
  const clinicalDirector = id("r.alvarez");
  const intakeWorker = id("p.nair");
  const billingCoordinator = id("b.ward");

  const held = new Map<string, Set<Permission>>();
  const permsOf = async (userId: string) => {
    if (!held.has(userId)) held.set(userId, await getPermissions(db, userId));
    return held.get(userId)!;
  };

  // Current entries by label, adding any of the demo's that aren't there
  // at the end of the list. A retired one stays retired: it's left out
  // of the records rather than brought back behind somebody's choice.
  const listItems = async (listKey: string) => {
    const rows = await db.select().from(configListItems).where(eq(configListItems.listKey, listKey));
    const byLabel = new Map(rows.map((x) => [x.label.toLowerCase(), x]));
    let order = Math.max(0, ...rows.map((x) => x.sortOrder));
    for (const entry of LISTS[listKey] ?? []) {
      const [label, exitCounts] = Array.isArray(entry) ? entry : [entry, null];
      if (byLabel.has(label.toLowerCase())) continue;
      const [row] = await db
        .insert(configListItems)
        .values({ listKey, label, exitCounts, sortOrder: ++order, createdById: admin })
        .returning();
      rows.push(row!);
      bump("list entries");
    }
    return new Map(rows.filter((x) => !x.retiredAt).map((x) => [x.label, x.id]));
  };
  const services = [...(await listItems("note_services")).values()];
  const goalCategories = await listItems("care_plan_goal_categories");
  const clientTags = await listItems("client_tags");
  // A clinical note is written from its form's template (the database
  // checks it), so the three are added where Settings doesn't offer them.
  const templates = new Map(
    (await db.select().from(noteTemplates)).filter((t) => t.form && !t.retiredAt).map((t) => [t.form as ClinicalNoteForm, t.id]),
  );
  for (const [i, form] of (["soap", "dap", "girp"] as const).entries()) {
    if (templates.has(form)) continue;
    const [row] = await db
      .insert(noteTemplates)
      .values({ name: `${form.toUpperCase()} note`, body: "", form, sortOrder: 100 + i, createdById: admin })
      .returning();
    templates.set(form, row!.id);
    bump("note templates");
  }

  /* ---- staff invites ---------------------------------------------------- */

  const invite = async (address: string, name: string, roleCodes: Role[], extra: Partial<typeof staffInvites.$inferInsert> = {}) => {
    const [row] = await db
      .insert(staffInvites)
      .values({ email: address, displayName: name, createdById: admin, createdAt: at(r.int(3, 20)), ...extra })
      .returning();
    await db.insert(staffInviteRoles).values(roleCodes.map((code) => ({ inviteId: row!.id, roleId: roleId.get(code)! })));
    bump("invites");
  };
  await invite(email("d.huang"), "Dana Huang", ["community_health_worker"]);
  await invite(email("s.patel"), "Sunil Patel", ["billing_coordinator", "quality_assurance_coordinator"]);
  await invite(email("k.osei"), "Kofi Osei", ["community_health_worker"], {
    createdAt: at(152),
    acceptedAt: at(150),
    acceptedUserId: id("k.osei"),
  });
  await invite(email("r.chen"), "Rory Chen", ["apcc_acsw_intern"], { withdrawnAt: at(6), withdrawnById: admin });

  /* ---- billing setup ---------------------------------------------------- */

  await billing.saveProfile(
    db,
    billingProfileSchema.parse({
      legalName: "Next Move Best Move (demo)",
      npi: "9000000100",
      tin: "99-0000001",
      phone: "(562) 555-0100",
      address: "100 Example Ave",
      city: "Long Beach",
      state: "CA",
      zip: "90802",
    }),
    billingCoordinator,
  );
  const molina = await billing.addContract(
    db,
    billingContractSchema.parse({ name: "Molina ECM (demo)", payer: "molina", invoicePayerName: "Molina Healthcare of California", invoicePayerId: "MOLCA", unitRate: "250.00" }),
    billingCoordinator,
  );
  const healthNet = await billing.addContract(
    db,
    billingContractSchema.parse({ name: "Health Net ECM (demo)", payer: "la_health_net", invoicePayerName: "Example Billing Intermediary", invoicePayerId: "EXBI01", unitRate: "275.00" }),
    billingCoordinator,
  );
  const contractFor = (payer: Payer) => (payer === "molina" ? molina : healthNet);
  bump("contracts", 2);

  /* ---- an intake form ------------------------------------------------- */

  // The demo's own form, not whatever is default on staging: somebody's
  // form there may ask for a file the demo can't attach. It becomes the
  // default only where there's none.
  const created = await intakeService.createForm(
    db,
    { name: "Standard intake (demo)", description: "The builder's example, published for demos. Consent wording is placeholder text.", fromExample: true },
    admin,
  );
  await intakeService.publish(db, created.draftVersionId, admin);
  const [existingDefault] = await db.select().from(intakeForms).where(and(eq(intakeForms.isDefault, true), eq(intakeForms.active, true)));
  if (!existingDefault) await intakeService.makeDefault(db, created.id, admin);
  const defaultForm = created;
  bump("intake form");
  const [intakeVersion] = await db
    .select()
    .from(intakeFormVersions)
    .where(and(eq(intakeFormVersions.formId, defaultForm.id), eq(intakeFormVersions.status, "published")))
    .orderBy(desc(intakeFormVersions.versionNumber))
    .limit(1);
  const intakeItems = (await intakeService.getVersion(db, intakeVersion!.id)).items;

  /* ---- the assessment form the demo seed made -------------------------- */

  const [needsForm] = await db.select().from(assessmentForms).where(eq(assessmentForms.name, "Example needs assessment"));
  const needsQuestions = needsForm
    ? await db
        .select()
        .from(assessmentQuestions)
        .innerJoin(assessmentFormVersions, eq(assessmentFormVersions.id, assessmentQuestions.versionId))
        .where(and(eq(assessmentFormVersions.formId, needsForm.id), eq(assessmentFormVersions.status, "published")))
        .orderBy(desc(assessmentFormVersions.versionNumber))
    : [];
  // A form edited on staging has several published versions; answers go
  // against the newest, which is the one an assessment starts on.
  const newestVersion = needsQuestions[0]?.assessment_form_versions.id;

  /* ---- the clients ----------------------------------------------------- */

  type Made = { client: Client; participantId: string; episodeId: string; workerId: string; admitted: string; noteIds: { id: string; serviceDate: string; approved: boolean; result: ContactResult }[] };
  const made: Made[] = [];

  for (const [i, c] of CLIENTS.entries()) {
    const workerId = id(c.worker);
    const admitted = dayAgo(c.admittedAgo);
    const ecm = ECM_PAYERS.includes(c.payer);
    const [p] = await db
      .insert(participants)
      .values({
        firstName: c.first,
        lastName: c.last,
        dateOfBirth: c.dob,
        payer: c.payer,
        phone: `562555${String(200 + i).padStart(4, "0")}`,
        email: i % 3 === 0 ? `${c.first.toLowerCase().replace(/[^a-z]/g, "")}.${c.last.toLowerCase()}@mail.example.org` : null,
        addressLine1: c.situation === "unsheltered" ? null : `${300 + i * 12} Example Ave`,
        addressLine2: i % 4 === 1 ? `Apt ${i + 1}` : null,
        city: "Long Beach",
        state: "CA",
        postalCode: r.pick(["90802", "90804", "90805", "90813"]),
        mediCalCin: c.payer === "self_pay" || c.payer === "medicare" ? null : `9000${String(2000 + i).padStart(4, "0")}B`,
        planMemberId: ecm || c.payer === "kaiser" || c.payer === "blue_shield" ? `M${String(700000 + i * 37)}` : null,
        externalId: c.externalId ?? null,
        priorAuthorizationNumber: c.priorAuth ?? null,
        emergencyContactName: i % 3 === 2 ? null : `Contact ${c.last}`,
        emergencyContactPhone: i % 3 === 2 ? null : `562555${String(250 + i).padStart(4, "0")}`,
        emergencyContactRelationship: i % 3 === 2 ? null : r.pick(["Sister", "Mother", "Friend", "Partner"]),
        createdAt: at(c.admittedAgo + 1),
      })
      .returning();
    const participantId = p!.id;
    bump("clients");

    const closedAt = c.closed ? at(c.closed.ago) : null;
    await db.insert(assignments).values({ participantId, workerId, assignedById: supervisor, startedAt: at(c.admittedAgo), endedAt: closedAt });
    // The intern's clients have a CHW too, as NMBM pair them.
    if (!c.closed && (c.worker === "j.reyes" || i % 5 === 2)) {
      const other = c.worker === "j.reyes" ? id("t.green") : id("j.reyes");
      await db.insert(secondaryAssignments).values({ participantId, workerId: other, assignedById: supervisor, startedAt: at(c.admittedAgo) });
    }
    for (const label of c.tags) {
      const tagId = clientTags.get(label);
      if (!tagId) continue;
      const ends = label === "Probation contract" ? addDays(admitted, 365) : label === "County housing grant" ? addDays(admitted, 180) : null;
      await db.insert(participantTags).values({ participantId, tagId, startsOn: admitted, endsOn: ends, addedById: supervisor, addedAt: at(c.admittedAgo) });
    }

    const [episode] = await db
      .insert(episodes)
      .values({
        participantId,
        startDate: admitted,
        carePlanDueDate: addDays(admitted, 30),
        createdAt: at(c.admittedAgo),
        ...(c.closed
          ? { status: "closed" as const, endDate: dayAgo(c.closed.ago), closureReason: c.closed.reason, closureNote: c.closed.reason === "moved" ? "Moved to Riverside to live with family." : null }
          : {}),
      })
      .returning();
    const episodeId = episode!.id;

    await db.insert(housingStatuses).values({ participantId, situation: c.situation, effectiveDate: admitted, recordedById: workerId, createdAt: at(c.admittedAgo) });

    // Intake: filled in at the desk, or handed to the participant.
    const target = { participantId, episodeId, episodeStartDate: admitted };
    const age = Math.floor((Date.parse(admitted) - Date.parse(c.dob)) / (365.25 * 86_400_000));
    if (c.handOff) {
      const intake = await intakeService.open(db, defaultForm.id, "self", target, intakeWorker);
      await db.update(intakes).set({ recordedAt: at(c.admittedAgo, 11) }).where(eq(intakes.id, intake.id));
      if (c.handOff === "kiosk") await kiosk.issueForIntake(db, intake.id, participantId, intakeWorker);
      else await links.issueForIntake(db, intake.id, participantId, intakeWorker);
      bump(`intakes handed off (${c.handOff})`);
    } else {
      const filled = fillIntake(intakeItems, { payer: c.payer, age }, c, r);
      const prepared = await intakeService.prepare(
        db,
        intakeFormSubmissionSchema.parse({ versionId: intakeVersion!.id, ...filled }),
        { payer: c.payer, age },
      );
      const { intakeId } = await intakeService.record(db, prepared, target, intakeWorker);
      await db.update(intakes).set({ recordedAt: at(c.admittedAgo, 11), completedAt: at(c.admittedAgo, 11) }).where(eq(intakes.id, intakeId));
      bump("intakes");
    }

    // Notes across the stay: mostly reached, some missed, a few written
    // up days late (entered after the date of service), the newest still
    // waiting for review and one sent back.
    const lastDay = c.closed ? c.closed.ago + 1 : 0;
    const span = c.admittedAgo - lastDay;
    const howMany = Math.max(1, Math.min(9, Math.round(span / 12)));
    const noteIds: Made["noteIds"] = [];
    const author = await permsOf(workerId);
    for (let k = 0; k < howMany; k++) {
      const ago = c.admittedAgo - Math.round(((k + 1) * span) / (howMany + 1));
      const result: ContactResult = k > 0 && r.chance(0.22) ? "no_contact" : "contacted";
      const late = r.chance(0.2) ? Math.min(r.int(2, 9), ago) : 0;
      const clinicalForm: ClinicalNoteForm | null =
        result === "contacted" && c.worker === "j.reyes" && k % 2 === 0 ? (["soap", "dap", "girp"] as const)[k % 3]! : null;
      const content = clinicalForm ? clinicalContent(clinicalForm, r) : null;
      const clinicalReview = author.has("notes.reviewed_clinically");
      const reviewer = clinicalReview ? clinicalDirector : supervisor;
      const status = ago <= 6 ? "pending_review" : i === 7 && k === howMany - 1 ? "needs_revision" : "approved";
      const writtenAt = at(ago - late, 16);
      const [note] = await db
        .insert(notes)
        .values({
          participantId,
          episodeId,
          authorId: workerId,
          contactResult: result,
          serviceDate: dayAgo(ago),
          body: content ? renderClinicalNote(clinicalForm!, content) : r.pick(PLAIN[result as Exclude<ContactResult, "on_behalf">]),
          serviceId: content ? null : r.pick(services),
          templateId: clinicalForm ? (templates.get(clinicalForm) ?? null) : null,
          clinicalForm,
          clinicalContent: content,
          clinicalReview,
          authorClinical: author.has("notes.clinical_staff"),
          status,
          reviewNote: status === "needs_revision" ? "Say what the next step is and when." : null,
          approvedById: status === "approved" ? reviewer : null,
          approvedAt: status === "approved" ? at(Math.max(ago - late - 1, 0), 17) : null,
          createdAt: writtenAt,
        })
        .returning();
      noteIds.push({ id: note!.id, serviceDate: dayAgo(ago), approved: status === "approved", result });
      bump(clinicalForm ? `${clinicalForm.toUpperCase()} notes` : "notes");
      if (late > 0) bump("notes entered late");
    }
    // The Clinical Director's own session note on some open cases: a
    // clinical note that needs no one else's sign-off.
    if (!c.closed && i % 4 === 0 && c.admittedAgo > 10) {
      const ago = Math.round(c.admittedAgo / 2);
      const content = clinicalContent("soap", r);
      const director = await permsOf(clinicalDirector);
      const [note] = await db
        .insert(notes)
        .values({
          participantId,
          episodeId,
          authorId: clinicalDirector,
          contactResult: "contacted",
          serviceDate: dayAgo(ago),
          body: renderClinicalNote("soap", content),
          templateId: templates.get("soap") ?? null,
          clinicalForm: "soap",
          clinicalContent: content,
          clinicalReview: director.has("notes.reviewed_clinically"),
          authorClinical: director.has("notes.clinical_staff"),
          status: "approved",
          approvedById: clinicalDirector,
          approvedAt: at(ago, 17),
          createdAt: at(ago, 16),
        })
        .returning();
      noteIds.push({ id: note!.id, serviceDate: dayAgo(ago), approved: true, result: "contacted" });
      bump("SOAP notes");
    }

    // A care plan once the stay is a couple of weeks old.
    if (c.admittedAgo >= 14) {
      const status = c.closed ? "closed" : c.admittedAgo < 25 ? "pending_review" : i === 9 ? "needs_revision" : "approved";
      const [plan] = await db
        .insert(carePlans)
        .values({
          participantId,
          episodeId,
          status,
          goals: `${c.first} wants stable housing and help keeping up with appointments.`,
          nextReviewDue: addDays(todayInOrg(), r.int(-5, 60)),
          reviewNote: status === "needs_revision" ? "Add a target date to each goal." : null,
          approvedById: status === "approved" || status === "closed" ? clinicalDirector : null,
          approvedAt: status === "approved" || status === "closed" ? at(c.admittedAgo - 12) : null,
          createdAt: at(c.admittedAgo - 10),
        })
        .returning();
      const picked = [...GOALS].sort(() => r.next() - 0.5).slice(0, r.int(2, 4));
      for (const [g, goal] of picked.entries()) {
        const closedOutcome = c.closed ? r.pick(["met", "partly_met", "not_met"] as const) : g === 0 && c.admittedAgo > 90 ? "met" : null;
        const [row] = await db
          .insert(carePlanGoals)
          .values({
            carePlanId: plan!.id,
            categoryId: goalCategories.get(goal.category) ?? null,
            title: goal.title,
            detail: goal.detail ?? null,
            targetDate: addDays(admitted, r.int(45, 150)),
            createdById: workerId,
            createdAt: at(c.admittedAgo - 10),
            ...(closedOutcome ? { outcome: closedOutcome, closedOn: c.closed ? dayAgo(c.closed.ago) : dayAgo(7), closedById: workerId } : {}),
          })
          .returning();
        const linked = noteIds.find((n, k) => n.result === "contacted" && k % picked.length === g);
        if (linked) await db.update(notes).set({ goalId: row!.id }).where(eq(notes.id, linked.id));
        bump("goals");
      }
    }

    made.push({ client: c, participantId, episodeId, workerId, admitted, noteIds });
  }

  /* ---- ECM: enrollment and billing on each note ------------------------- */

  let lastEncounter: string | null = null;
  for (const m of made) {
    if (!ECM_PAYERS.includes(m.client.payer)) continue;
    const contract = contractFor(m.client.payer);
    const enrollment = await billing.enroll(
      db,
      m.participantId,
      ecmEnrollmentSchema.parse({ contractId: contract.id, populationOfFocus: m.client.situation === "unsheltered" ? "Experiencing homelessness" : "High utilizers", enrollmentDate: m.admitted }),
      billingCoordinator,
    );
    await db.update(ecmEnrollments).set({ createdAt: at(m.client.admittedAgo - 1) }).where(eq(ecmEnrollments.id, enrollment.id));
    bump("ECM enrollments");
    if (m.client.closed) {
      await billing.disenroll(db, enrollment.id, { disenrollmentDate: dayAgo(m.client.closed.ago), disenrollmentReason: "Stay closed" }, billingCoordinator);
    }
    // Handed-off intakes are a day or two old: nothing to bill yet.
    for (const n of m.noteIds) {
      const telehealth = r.chance(0.3);
      const encounter = await billing.recordEncounter(
        db,
        n.id,
        ecmEncounterSchema.parse({
          eventType: n.result === "contacted" ? "core_service" : "outreach",
          modality: n.result === "no_contact" || telehealth ? "telehealth" : "in_person",
          placeOfService: n.result === "no_contact" || telehealth ? "10" : r.pick(["12", "99", "11"]),
          homelessnessIndicator: m.client.situation === "unsheltered" || m.client.situation === "emergency_shelter",
          unitCount: r.chance(0.2) ? "2" : "1",
          diagnosisCodes: m.client.situation === "unsheltered" ? ["Z59.02"] : ["Z59.819"],
        }),
        m.workerId,
      );
      await db.update(ecmEncounters).set({ createdAt: at(Math.max(0, (Date.parse(todayInOrg()) - Date.parse(n.serviceDate)) / 86_400_000 - 1), 17) }).where(eq(ecmEncounters.id, encounter!.id));
      bump("ECM encounters");
      lastEncounter = encounter!.id;
    }
  }
  // One billed by mistake and voided, so the record shows a void.
  if (lastEncounter) {
    await billing.voidEncounter(db, lastEncounter, "Billed twice; the visit was already on the earlier note.", billingCoordinator);
    bump("ECM encounters voided");
  }

  // Invoices for the last two whole months: the older one paid, the
  // newer one still with the plan. This month's billing stays ready to
  // invoice, so the Billing page has something to do.
  const today = todayInOrg();
  const monthStart = (back: number) => {
    const d = new Date(`${today.slice(0, 7)}-01T12:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - back);
    return d.toISOString().slice(0, 10);
  };
  for (const contract of [molina, healthNet]) {
    for (const back of [2, 1]) {
      const periodStart = monthStart(back);
      const periodEnd = addDays(monthStart(back - 1), -1);
      const preview = await billing.previewInvoice(db, { program: "ecm", contractId: contract.id, periodStart, periodEnd });
      if (preview.encounterCount === 0) continue;
      const invoiceDate = addDays(periodEnd, 5) < today ? addDays(periodEnd, 5) : today;
      const invoice = await billing.generateInvoice(db, { program: "ecm", contractId: contract.id, periodStart, periodEnd, invoiceDate }, billingCoordinator);
      if (back === 2) await billing.setInvoiceStatus(db, invoice.id, "paid", billingCoordinator);
      const daysBack = (Date.parse(today) - Date.parse(invoiceDate)) / 86_400_000;
      await db
        .update(ecmInvoices)
        .set({ generatedAt: at(daysBack, 15), ...(back === 2 ? { statusChangedAt: at(Math.max(daysBack - 21, 1), 11) } : {}) })
        .where(eq(ecmInvoices.id, invoice.id));
      bump("invoices");
    }
  }

  /* ---- assessments: with staff, and on the kiosk ------------------------- */

  if (needsForm?.active && needsQuestions.length > 0) {
    const questions = needsQuestions.filter((q) => q.assessment_form_versions.id === newestVersion).map((q) => q.assessment_questions);
    const open = made.filter((m) => !m.client.closed && !m.client.handOff);
    for (const [k, m] of open.entries()) {
      if (k % 2 === 1) continue;
      const answers = fillAssessment(questions, m.client, r);
      const daysBack = Math.max(1, m.client.admittedAgo - 3);
      if (k % 6 === 4) {
        // Filled in by the participant on the tablet in the lobby.
        const issued = await kiosk.startOnKiosk(db, m.participantId, needsForm.id, m.workerId);
        if (!("assessmentId" in issued)) throw new Error("A kiosk assessment came back without its assessment");
        await assessmentService.saveAnswers(db, issued.assessmentId, answers, null);
        await assessmentService.complete(db, issued.assessmentId, null);
        await db
          .update(assessmentKioskSessions)
          .set({ startedAt: at(daysBack, 10), submittedAt: at(daysBack, 11), codeExpiresAt: at(daysBack, 10), createdAt: at(daysBack, 10) })
          .where(eq(assessmentKioskSessions.assessmentId, issued.assessmentId));
        await db.update(assessments).set({ startedAt: at(daysBack, 10), updatedAt: at(daysBack, 11), completedAt: at(daysBack, 11) }).where(eq(assessments.id, issued.assessmentId));
        bump("assessments on the kiosk");
      } else {
        const row = await assessmentService.start(db, m.participantId, { formId: needsForm.id, mode: k % 4 === 2 ? "from_paper" : "with_staff" }, m.workerId);
        await assessmentService.saveAnswers(db, row.id, answers, m.workerId);
        await assessmentService.complete(db, row.id, m.workerId);
        await db.update(assessments).set({ startedAt: at(daysBack, 14), updatedAt: at(daysBack, 15), completedAt: at(daysBack, 15) }).where(eq(assessments.id, row.id));
        bump("assessments with staff");
      }
    }
  }

  /* ---- housing: a second house, placements, reviews, the month's notes --- */

  const housingList = async (key: string) => listItems(key);
  const agreements = await housingList("housing_agreements");
  const sources = await housingList("housing_referral_sources");
  const populations = await housingList("housing_target_populations");
  const outcomes = await housingList("housing_exit_outcomes");
  // Active house names are unique; a second run of the demo elsewhere
  // shouldn't trip on one somebody made by hand.
  const taken = await db.select().from(housingSites).where(and(sql`lower(${housingSites.name}) = 'example commons'`, eq(housingSites.active, true)));
  const [commons] = await db
    .insert(housingSites)
    .values({ name: taken.length ? "Example Commons (demo)" : "Example Commons", createdById: admin, createdAt: at(260) })
    .returning();
  const commonsBeds: string[] = [];
  for (const [index, [room, rent]] of ([["A", "600.00"], ["B", "600.00"], ["C", "725.00"]] as const).entries()) {
    const [roomRow] = await db.insert(housingRooms).values({ siteId: commons!.id, name: room, monthlyRent: rent, sortOrder: index + 1 }).returning();
    for (const [b, label] of ["1", "2"].entries()) {
      const [bed] = await db.insert(housingBeds).values({ roomId: roomRow!.id, label, bedType: room === "C" ? "transitional" : "interim", sortOrder: b + 1 }).returning();
      commonsBeds.push(bed!.id);
    }
  }
  const bedTypeOf = (b: number) => (b >= 4 ? "transitional" : "interim") as "transitional" | "interim";
  const rentOf = (b: number) => (b >= 4 ? "725.00" : "600.00");
  const place = async (first: string, bed: number, entryAgo: number, rest: Partial<typeof housingStays.$inferInsert> & { exitAgo?: number } = {}) => {
    const m = made.find((x) => x.client.first === first);
    if (!m) return null;
    const { exitAgo, ...columns } = rest;
    const [row] = await db
      .insert(housingStays)
      .values({
        bedId: commonsBeds[bed]!,
        bedType: bedTypeOf(bed),
        participantId: m.participantId,
        entryDate: dayAgo(entryAgo),
        exitDate: exitAgo === undefined ? null : dayAgo(exitAgo),
        monthlyRent: rentOf(bed),
        agreementId: agreements.get("Interim") ?? null,
        referralSourceId: sources.get("NMBM program") ?? null,
        recordedById: m.workerId,
        createdAt: at(entryAgo),
        ...columns,
      })
      .returning();
    bump("bed placements");
    return { stay: row!, m };
  };
  const marisol = await place("Marisol", 0, 135, { targetPopulationId: populations.get("Reentry") ?? null, servicePlanCompleted: true });
  await place("Omar", 4, 88, { agreementId: agreements.get("Temporary") ?? null, enrolledInEducation: true });
  await place("Shanice", 1, 80, { targetPopulationId: populations.get("Transition-age youth") ?? null });
  await place("Hye-jin", 2, 40, { state: "on_hold", notes: "Visiting family in Fresno for a week; holding the bed." });
  const benjamin = await place("Benjamin", 5, 220, {
    exitAgo: 62,
    exitOutcomeId: outcomes.get("Permanent housing") ?? null,
    servicePlanCompleted: true,
    vacancyReason: null,
  });
  await place("Priscilla", 3, 155, { exitAgo: 101, exitOutcomeId: outcomes.get("Shelter") ?? null });
  // The 90-day and 6-month reviews that have come due, and the
  // follow-up calls after a move-out.
  if (marisol) {
    await db.insert(housingStayReviews).values({
      stayId: marisol.stay.id,
      dayOffset: 90,
      completedOn: dayAgo(135 - 92),
      note: "Saving toward a deposit; on the waitlist at two buildings. Staying on track.",
      recordedById: marisol.m.workerId,
    });
    bump("housing reviews");
  }
  if (benjamin) {
    await db.insert(housingStayReviews).values([
      { stayId: benjamin.stay.id, dayOffset: 90, completedOn: dayAgo(220 - 91), note: "Working part time; applied for a voucher.", recordedById: benjamin.m.workerId },
      { stayId: benjamin.stay.id, dayOffset: 180, completedOn: dayAgo(220 - 181), note: "Voucher approved. Looking at units near work.", recordedById: benjamin.m.workerId },
    ]);
    await db.insert(housingStayFollowUps).values({ stayId: benjamin.stay.id, dayOffset: 30, completedOn: dayAgo(62 - 31), stillHoused: true, note: "Settled in; furniture from the donation center.", recordedById: benjamin.m.workerId });
    bump("housing reviews", 2);
    bump("housing follow-ups");
  }
  const sites = await db.select().from(housingSites);
  for (const site of sites) {
    for (const back of [2, 1]) {
      await db.insert(housingMonthNotes).values({
        siteId: site.id,
        month: monthStart(back),
        narrative: back === 2 ? "Full most of the month; one bed out for repairs." : "Two move-ins, one move-out to permanent housing.",
        updatedById: supervisor,
        updatedAt: at(back * 30 - 25),
      }).onConflictDoNothing();
      bump("housing month notes");
    }
  }

  /* ---- program attendance ---------------------------------------------- */

  const [cohort] = await db.select().from(programCohorts).limit(1);
  if (cohort) {
    const sessionRows = await db.select().from(cohortSessions).where(eq(cohortSessions.cohortId, cohort.id));
    for (const first of ["Ricky", "Shanice", "Reggie"]) {
      const m = made.find((x) => x.client.first === first);
      if (!m) continue;
      const [enrollment] = await db
        .insert(cohortEnrollments)
        .values({ cohortId: cohort.id, participantId: m.participantId, enrolledAt: at(40), createdAt: at(40) })
        .returning();
      const past = sessionRows.filter((s) => s.sessionDate <= today);
      if (past.length > 0) {
        await db.insert(sessionAttendance).values(
          past.map((s) => ({
            sessionId: s.id,
            enrollmentId: enrollment!.id,
            status: r.pick(["present", "present", "present", "late", "absent", "excused"] as const),
            recordedById: cohort.facilitatorId ?? supervisor,
          })),
        );
      }
      bump("program enrollments");
    }
  }

  /* ---- referrals in ------------------------------------------------------ */

  const [partnerLink] = await db.select().from(partnerReferralLinks).where(isNull(partnerReferralLinks.revokedAt)).limit(1);
  const nadia = made.find((m) => m.client.first === "Nadia")!;
  await db.insert(incomingReferrals).values([
    {
      receivedDate: dayAgo(40),
      sourceType: "community_org",
      sourceName: "Example Youth Center",
      sourceContact: "Case desk, (562) 555-0161",
      firstName: "Nadia",
      lastName: "Rahman",
      dateOfBirth: nadia.client.dob,
      payer: "medi_cal",
      reason: "Aged out of foster care; staying with a friend and needs help with housing and benefits.",
      status: "admitted",
      participantId: nadia.participantId,
      episodeId: nadia.episodeId,
      admittedById: intakeWorker,
      admittedAt: at(38),
      recordedById: intakeWorker,
      createdAt: at(40),
    },
    {
      receivedDate: dayAgo(3),
      sourceType: "health_plan",
      sourceName: "Health Net care management",
      sourceContact: "ecm.referrals@healthnet.example.org",
      firstName: "Lorenzo",
      lastName: "Batista",
      dateOfBirth: "1970-01-31",
      payer: "la_health_net",
      reason: "Three ER visits this quarter; plan has authorized ECM.",
      status: "contacting",
      recordedById: intakeWorker,
      createdAt: at(3),
    },
    {
      receivedDate: dayAgo(20),
      sourceType: "hospital",
      sourceName: "Harbor General discharge planning",
      firstName: "Martha",
      lastName: "Quinn",
      reason: "Discharged to a shelter bed; needs a primary care follow-up.",
      status: "closed",
      closeReason: "unable_to_reach",
      closeNote: "Three calls and a shelter visit over two weeks.",
      closedById: intakeWorker,
      closedAt: at(5),
      recordedById: intakeWorker,
      createdAt: at(20),
    },
    ...(partnerLink
      ? [
          {
            receivedDate: dayAgo(1),
            sourceType: partnerLink.sourceType,
            sourceName: partnerLink.partnerName,
            sourceContact: "Front desk, (562) 555-0142",
            firstName: "Deshawn",
            lastName: "Ellis",
            dateOfBirth: "1994-07-12",
            phone: "5625550188",
            city: "Long Beach",
            state: "CA",
            postalCode: "90805",
            insuranceProvider: "Example Health Plan",
            requestedNeeds: ["Primary care", "Transportation"],
            additionalNeeds: "No car; misses appointments across town.",
            reason: "Primary care, Transportation. No car; misses appointments across town.",
            consentAttestedAt: at(1),
            recordedById: null,
            partnerLinkId: partnerLink.id,
            createdAt: at(1),
          },
        ]
      : []),
  ]);
  bump("referrals in", partnerLink ? 4 : 3);
  const [batista] = await db.select().from(incomingReferrals).where(eq(incomingReferrals.lastName, "Batista"));
  await db.insert(incomingReferralNotes).values({ referralId: batista!.id, body: "Left a voicemail at the number the plan gave.", createdById: intakeWorker, createdAt: at(2) });

  /* ---- a follow-up call after a stay ended -------------------------------- */

  // Three months after she declined services: due, tried, no answer.
  const priscilla = made.find((m) => m.client.first === "Priscilla");
  if (priscilla) {
    await db.insert(followUpCalls).values({
      participantId: priscilla.participantId,
      episodeId: priscilla.episodeId,
      milestoneMonths: 3,
      outcome: "no_answer",
      note: "Rang out; no voicemail set up.",
      calledById: id("d.fowler"),
      calledAt: at(8),
    });
    bump("follow-up calls");
  }

  /* ---- saved reports ------------------------------------------------------ */

  // Owned by people who can run reports: the administrator role can't
  // in NMBM's starting grid.
  const directorHeld = await permsOf(clinicalDirector);
  const supervisorHeld = await permsOf(supervisor);
  const visible = "all" as const;
  const saved: [string, string, unknown, string, Set<Permission>, boolean][] = [
    ["Caseload by case manager", "Open clients per worker, for Monday's huddle.", { subject: "clients", groupBy: ["case_manager", "status"] }, supervisor, supervisorHeld, true],
    ["ECM billing this month", "Every billed note this month and whether it's on an invoice yet.", { subject: "ecm_encounters", columns: ["service_date", "client_id", "contract", "procedure_code", "modifier", "units", "charge", "state"], from: monthStart(0), to: today }, clinicalDirector, directorHeld, true],
    ["Notes awaiting review", "Notes nobody has signed off yet.", { subject: "contacts", columns: ["service_date", "client_id", "author", "review_status"], filters: [{ column: "review_status", op: "ne", value: "Approved" }] }, supervisor, supervisorHeld, false],
    ["Clients by contract", "Who's under each contract or funded program today.", { subject: "client_tags", columns: ["client_id", "tag", "state", "starts_on", "ends_on"] }, clinicalDirector, directorHeld, true],
  ];
  for (const [name, description, definition, owner, ownerHeld, shared] of saved) {
    const parsed = reportRequestSchema.safeParse(definition);
    if (!parsed.success) throw new Error(`Saved report "${name}": ${parsed.error.issues.map((x) => x.message).join("; ")}`);
    await reports.createSaved(db, { name, description, definition: parsed.data, shared: shared && ownerHeld.has("reports.share") }, { id: owner, held: ownerHeld, visible });
    bump("saved reports");
  }

  /* ---- support tickets ---------------------------------------------------- */

  await db.insert(feedbackItems).values([
    { submittedById: id("t.green"), category: "bug", subject: "Date picker jumps a month on my phone", description: "On the new note page, tapping the date sometimes opens next month instead of this one.", status: "open", createdAt: at(2) },
    { submittedById: id("l.ortega"), category: "feature_request", subject: "Print a client's care plan", description: "Clients ask for a copy of their goals to keep. A print button on the care plan would help.", status: "in_review", createdAt: at(9) },
    { submittedById: id("p.nair"), category: "question", subject: "Where do partner referrals land?", description: "A clinic said they sent one through the link. Where do I find it?", status: "resolved", resolutionNote: "Referrals in, under New. Showed Priya the filter.", resolvedById: admin, resolvedAt: at(12), createdAt: at(13) },
    { submittedById: id("b.ward"), category: "other", subject: "Invoice numbers", description: "Can the first invoice number start where our old system left off?", status: "open", createdAt: at(1) },
  ]);
  bump("support tickets", 4);

  // A quick check of the whole caseload before committing: one open
  // stay each, and every new client with an intake or one under way.
  const open = (await db.execute(sql`
    SELECT count(*)::int AS n FROM episodes e
    WHERE e.participant_id IN ${made.length ? sql`(${sql.join(made.map((m) => sql`${m.participantId}::uuid`), sql`, `)})` : sql`(NULL)`}
      AND NOT EXISTS (SELECT 1 FROM intakes i WHERE i.episode_id = e.id)
  `)) as unknown as { n: number }[];
  if (open[0]!.n > 0) throw new Error(`${open[0]!.n} new stay(s) have no intake`);

  return Object.entries(counts)
    .map(([k, n]) => `${n} ${k}`)
    .join(", ");
}
