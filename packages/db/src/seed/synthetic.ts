import { and, eq } from "drizzle-orm";
import { createDb } from "../client.js";
import {
  users,
  roles,
  userRoles,
  participants,
  assignments,
  secondaryAssignments,
  participantTags,
  episodes,
  notes,
  carePlans,
  carePlanGoals,
  consents,
  referrals,
  programs,
  programCohorts,
  cohortSessions,
  cohortEnrollments,
  sessionAttendance,
  followUpCalls,
  assessmentForms,
  assessmentFormVersions,
  assessmentQuestions,
  incomingReferrals,
  partnerReferralLinks,
  incomingReferralNotes,
  csAuthorizations,
  housingStatuses,
  housingServices,
  tenancies,
  housingDeposits,
  configListItems,
  noteTemplates,
  housingSites,
  housingRooms,
  housingBeds,
  housingBedOutages,
  housingStays,
  housingStayFollowUps,
} from "../schema/index.js";
import type {
  Payer,
  Role,
  ContactResult,
  CarePlanStatus,
  EpisodeClosureReason,
  FollowUpMonths,
  FollowUpOutcome,
  GoalOutcome,
} from "@nmbm/shared";
import { addDays, CARE_PLAN_REVIEW_INTERVAL_DAYS, CONSENT_VALID_DAYS, todayInOrg } from "@nmbm/shared";
import crypto, { randomUUID } from "node:crypto";

// Invented staff and participants for local development and demos. No
// real person appears here — every name, email and note is made up, and
// the domain is example.org so nothing can accidentally reach a real
// inbox.
//
// The data is shaped on purpose: each participant below demonstrates one
// of the rules NMBM described (M6's no-contact ladder, M9's two care
// plan clocks, U6's sign-off chain), so the screens show the rules
// working rather than an empty table.

const STAFF: { email: string; name: string; role: Role }[] = [
  { email: "r.alvarez@nmbm.example.org", name: "Renee Alvarez", role: "clinical_director" },
  { email: "m.bell@nmbm.example.org", name: "Marcus Bell", role: "program_manager" },
  { email: "t.green@nmbm.example.org", name: "Tasha Green", role: "community_health_worker" },
  { email: "l.ortega@nmbm.example.org", name: "Luis Ortega", role: "community_health_worker" },
  { email: "p.nair@nmbm.example.org", name: "Priya Nair", role: "intake_specialist" },
  { email: "d.fowler@nmbm.example.org", name: "Denise Fowler", role: "quality_assurance_coordinator" },
  { email: "admin@nmbm.example.org", name: "Sam Okafor", role: "system_administrator" },
  // Writes clinical notes, which go to the Clinical Director (U6).
  { email: "j.reyes@nmbm.example.org", name: "Jordan Reyes", role: "apcc_acsw_intern" },
  // Approves and pays housing deposits.
  { email: "b.ward@nmbm.example.org", name: "Bea Ward", role: "billing_coordinator" },
];

function daysAgo(n: number) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d;
}

// The Long Beach day an instant fell on, so the demo's "today" is NMBM's
// today: seeded after 4pm Pacific, the UTC day put enrollments and consents
// a day in the future.
function isoDate(d: Date) {
  return todayInOrg(d);
}

type Fixture = {
  first: string;
  last: string;
  dob: string;
  payer: Payer;
  worker: string;
  enrolledDaysAgo: number;
  // Trailing contact attempts, oldest first. The view counts the run of
  // no_contact entries since the last successful contact.
  contacts: ContactResult[];
  carePlan?: { status: CarePlanStatus; reviewDueDaysAgo: number; goals: string };
  // Goals under the plan: a category from the demo's list, a target some
  // days off (negative is past), an outcome if it's closed, and which of
  // the contacts above (by position) were for it.
  goalList?: { category: string; title: string; detail?: string; targetInDays?: number; outcome?: GoalOutcome; notes?: number[] }[];
  // M15/M16: "release" is what authorizes a referral. "expired" puts
  // one on file that no longer does, so the gate has something real to
  // refuse.
  release?: "valid" | "expired" | "none";
  referral?: { partner: string; service: string; outcome: boolean; daysAgo: number };
  // R10: a past participant. The episode is closed and the assignment
  // ended, so they appear under "Closed" and on nobody's caseload.
  closed?: { reason: EpisodeClosureReason; daysAgo: number };
  // M12: QA calls already made after the closure.
  followUps?: { months: FollowUpMonths; outcome: FollowUpOutcome; daysAgo: number; note?: string; feedback?: string }[];
  demonstrates: string;
};

const FIXTURES: Fixture[] = [
  {
    first: "Andre",
    last: "Willis",
    dob: "1984-03-12",
    payer: "medi_cal",
    worker: "t.green@nmbm.example.org",
    enrolledDaysAgo: 60,
    contacts: ["contacted", "no_contact", "contacted"],
    carePlan: {
      status: "approved",
      reviewDueDaysAgo: -3,
      goals: "Andre is staying in a shelter and wants his own place. Diabetes is managed but check-ins lapse when housing is unsettled.",
    },
    goalList: [
      { category: "Housing", title: "Move into permanent housing", detail: "Application with the Housing Collaborative; deposit through Community Supports.", targetInDays: 45, notes: [2] },
      { category: "Physical health", title: "Diabetes check-in every two weeks", targetInDays: -5, notes: [0] },
      { category: "Benefits and income", title: "CalFresh enrollment", outcome: "met" },
    ],
    release: "valid",
    referral: { partner: "Long Beach Housing Collaborative", service: "Housing navigation", outcome: true, daysAgo: 30 },
    demonstrates: "healthy case — plan approved, review not yet due",
  },
  {
    first: "Brenda",
    last: "Cole",
    dob: "1991-11-02",
    payer: "molina",
    worker: "t.green@nmbm.example.org",
    enrolledDaysAgo: 45,
    contacts: ["contacted", "no_contact", "no_contact", "no_contact"],
    carePlan: { status: "approved", reviewDueDaysAgo: 2, goals: "Re-establish contact; confirm asthma medication refill." },
    goalList: [{ category: "Physical health", title: "Asthma medication refilled on time", notes: [0] }],
    demonstrates: "M6 warning threshold + Molina letter required",
  },
  {
    first: "Curtis",
    last: "Ray",
    dob: "1978-07-25",
    payer: "kaiser",
    worker: "t.green@nmbm.example.org",
    enrolledDaysAgo: 80,
    contacts: ["contacted", "no_contact", "no_contact", "no_contact", "no_contact", "no_contact"],
    carePlan: { status: "approved", reviewDueDaysAgo: 21, goals: "Transportation to dialysis appointments." },
    goalList: [{ category: "Transportation", title: "Rides arranged for every dialysis appointment", targetInDays: 10 }],
    release: "expired",
    demonstrates: "M6 disenrollment threshold reached; M15 expired release blocks a new referral",
  },
  {
    first: "Dana",
    last: "Simmons",
    dob: "1996-01-19",
    payer: "medi_cal",
    worker: "t.green@nmbm.example.org",
    enrolledDaysAgo: 25,
    contacts: ["contacted"],
    release: "none",
    demonstrates: "M9 30-day countdown; M15 no release on file at all",
  },
  {
    first: "Evelyn",
    last: "Tran",
    dob: "1959-09-08",
    payer: "medicare",
    worker: "t.green@nmbm.example.org",
    enrolledDaysAgo: 41,
    contacts: ["contacted", "contacted"],
    demonstrates: "M9 30-day care plan deadline missed",
  },
  {
    first: "Frank",
    last: "Mosley",
    dob: "1988-05-30",
    payer: "molina",
    worker: "t.green@nmbm.example.org",
    enrolledDaysAgo: 20,
    contacts: ["contacted"],
    carePlan: { status: "pending_review", reviewDueDaysAgo: -10, goals: "Food assistance enrollment; follow up on blood pressure readings." },
    goalList: [
      { category: "Food", title: "Enrolled with the Wilmington Food Bank" },
      { category: "Physical health", title: "Blood pressure readings shared at each visit" },
    ],
    release: "valid",
    referral: { partner: "Wilmington Food Bank", service: "Food assistance", outcome: false, daysAgo: 21 },
    demonstrates: "U6 sign-off chain; M17 referral with no outcome after 21 days",
  },
  {
    first: "Gloria",
    last: "Reyes",
    dob: "1972-12-14",
    payer: "blue_shield",
    worker: "l.ortega@nmbm.example.org",
    enrolledDaysAgo: 33,
    contacts: ["contacted", "no_contact"],
    carePlan: { status: "needs_revision", reviewDueDaysAgo: -6, goals: "Goals need measurable targets before approval." },
    demonstrates: "U6 returned for revision",
  },
  {
    first: "Hector",
    last: "Diaz",
    dob: "1965-02-21",
    payer: "la_health_net",
    worker: "l.ortega@nmbm.example.org",
    enrolledDaysAgo: 12,
    contacts: ["contacted"],
    carePlan: { status: "draft", reviewDueDaysAgo: -14, goals: "Initial goals drafted after intake visit." },
    demonstrates: "another worker's caseload — should be invisible to Tasha",
  },
  {
    first: "Irene",
    last: "Walsh",
    dob: "1981-04-03",
    payer: "medi_cal",
    worker: "t.green@nmbm.example.org",
    enrolledDaysAgo: 110,
    contacts: ["contacted", "no_contact", "no_contact", "no_contact", "no_contact", "no_contact"],
    closed: { reason: "no_contact", daysAgo: 70 },
    demonstrates:
      "R10 — disenrolled for no contact: off Tasha's caseload, retrievable under Closed, and readmission starts a fresh M6 run; M12 3-month call coming up",
  },
  {
    first: "Jamal",
    last: "Price",
    dob: "1990-06-17",
    payer: "medi_cal",
    worker: "l.ortega@nmbm.example.org",
    enrolledDaysAgo: 220,
    contacts: ["contacted", "contacted"],
    closed: { reason: "completed", daysAgo: 115 },
    followUps: [{ months: 3, outcome: "no_answer", daysAgo: 20, note: "Rang twice, voicemail full." }],
    demonstrates: "M12 3-month call overdue, one unanswered attempt on record",
  },
  {
    first: "Karen",
    last: "Liu",
    dob: "1975-10-29",
    payer: "kaiser",
    worker: "t.green@nmbm.example.org",
    enrolledDaysAgo: 260,
    contacts: ["contacted", "contacted", "contacted"],
    closed: { reason: "completed", daysAgo: 150 },
    followUps: [
      {
        months: 3,
        outcome: "reached_doing_well",
        daysAgo: 58,
        note: "Working part time, housing stable.",
        feedback: "Said the transportation help made the difference.",
      },
    ],
    demonstrates: "M12 3-month call done; 5-month call due now",
  },
  {
    first: "Luz",
    last: "Moreno",
    dob: "1986-02-08",
    payer: "molina",
    worker: "l.ortega@nmbm.example.org",
    enrolledDaysAgo: 190,
    contacts: ["contacted", "contacted"],
    closed: { reason: "participant_declined", daysAgo: 100 },
    followUps: [
      {
        months: 3,
        outcome: "reached_wants_services",
        daysAgo: 5,
        note: "Lost her job last month; asked to be re-enrolled for food and rent help.",
      },
    ],
    demonstrates: "M12 call leading to re-enrollment — waiting on intake",
  },
];

const NOTE_BODIES: Record<Exclude<ContactResult, "on_behalf">, string[]> = {
  contacted: [
    "Home visit completed. Reviewed medication list and confirmed next clinic appointment.",
    "Spoke by phone. Client reports transportation is the main barrier this month.",
    "Met at the office. Updated contact details and went over care plan goals.",
  ],
  no_contact: [
    "Called twice, no answer. Left a voicemail with the office number.",
    "Knocked at the listed address, no response. Left a card.",
    "Text message sent, no reply after 48 hours.",
  ],
};

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const db = createDb(url);

  const existing = await db.select().from(participants);
  if (existing.length > 0) {
    console.log(`Skipped: ${existing.length} participant(s) already present. Use a fresh database.`);
    process.exit(0);
  }

  const roleRows = await db.select().from(roles);
  if (roleRows.length === 0) {
    throw new Error("No roles found — run seed:reference first");
  }
  const roleId = new Map(roleRows.map((r) => [r.code, r.id]));

  const staffByEmail = new Map<string, string>();
  for (const person of STAFF) {
    const [row] = await db
      .insert(users)
      .values({ email: person.email, displayName: person.name })
      .returning();
    await db.insert(userRoles).values({ userId: row.id, roleId: roleId.get(person.role)! });
    staffByEmail.set(person.email, row.id);
  }

  const supervisorId = staffByEmail.get("m.bell@nmbm.example.org")!;
  const clinicalDirectorId = staffByEmail.get("r.alvarez@nmbm.example.org")!;
  const adminId = staffByEmail.get("admin@nmbm.example.org")!;

  // Lists an administrator would set up (Settings), so the demo's forms
  // offer them. Production starts empty: the forms take typed text until
  // NMBM fill these in.
  const listed = async (listKey: string, items: (string | [string, "general_services" | "release_of_information" | "photo_media"])[]) => {
    const rows = await db
      .insert(configListItems)
      .values(
        items.map((it, i) => ({
          listKey,
          label: Array.isArray(it) ? it[0] : it,
          consentType: Array.isArray(it) ? it[1] : null,
          sortOrder: i + 1,
          createdById: adminId,
        })),
      )
      .returning();
    return new Map(rows.map((r) => [r.label, r.id]));
  };
  const noteServices = await listed("note_services", [
    "Care coordination",
    "Health education",
    "Benefits enrollment",
    "Transportation",
    "Housing navigation",
    "Behavioral health check-in",
  ]);
  const goalCategories = await listed("care_plan_goal_categories", [
    "Housing",
    "Physical health",
    "Behavioral health",
    "Benefits and income",
    "Food",
    "Transportation",
    "Employment and education",
  ]);
  // What clients are served under: invented contract names.
  const clientTags = await listed("client_tags", ["Enhanced Care Management", "Probation contract", "County housing grant"]);
  await listed("referral_services", ["Housing navigation", "Food assistance", "Behavioral health", "Primary care", "Legal aid", "Employment"]);
  await listed("partner_referral_needs", [
    "Housing navigation",
    "Food assistance",
    "Benefits enrollment (Medi-Cal, CalFresh)",
    "Behavioral health",
    "Primary care",
    "Transportation",
    "Employment",
  ]);
  await listed("referral_partners", ["Long Beach Housing Collaborative", "Wilmington Food Bank", "The Children's Clinic", "Legal Aid Foundation of Los Angeles"]);
  await listed("consent_forms", [
    ["Authorization to release information", "release_of_information"],
    ["Consent to services", "general_services"],
    ["Photo and media release", "photo_media"],
  ]);
  await db.insert(noteTemplates).values([
    {
      name: "Home visit",
      body: "Visited at home.\nDiscussed: \nClient's goals this week: \nNext step: ",
      serviceId: noteServices.get("Care coordination")!,
      contactResult: "contacted" as const,
      sortOrder: 1,
      createdById: adminId,
    },
    {
      name: "Phone check-in",
      body: "Called and spoke with the client.\nHow they are doing: \nNext step: ",
      serviceId: null,
      contactResult: "contacted" as const,
      sortOrder: 2,
      createdById: adminId,
    },
    {
      name: "Missed contact",
      body: "Tried to reach the client by: \nLeft a message: yes / no\nNext attempt: ",
      serviceId: null,
      contactResult: "no_contact" as const,
      sortOrder: 3,
      createdById: adminId,
    },
    // The clinical forms, offered as NMBM would offer them from Settings.
    ...(["soap", "dap", "girp"] as const).map((form, i) => ({
      name: `${form.toUpperCase()} note`,
      body: "",
      form,
      serviceId: null,
      contactResult: null,
      sortOrder: 4 + i,
      createdById: adminId,
    })),
  ]);
  // Spread across the demo's notes, so the record and review show them.
  const serviceCycle = [...noteServices.values()];

  for (const [i, fixture] of FIXTURES.entries()) {
    const workerId = staffByEmail.get(fixture.worker)!;

    const [participant] = await db
      .insert(participants)
      .values({
        firstName: fixture.first,
        lastName: fixture.last,
        dateOfBirth: fixture.dob,
        payer: fixture.payer,
        // Invented: 555-01xx numbers are reserved for fiction, and the
        // CINs start 9000 so none is a real person's.
        phone: `562555${String(100 + i).padStart(4, "0")}`,
        addressLine1: `${120 + i * 14} Example Ave`,
        city: "Long Beach",
        state: "CA",
        postalCode: "90802",
        mediCalCin: fixture.payer === "medi_cal" ? `9000${String(1000 + i).padStart(4, "0")}A` : null,
        emergencyContactName: i % 3 === 0 ? null : `Contact ${fixture.last}`,
        emergencyContactPhone: i % 3 === 0 ? null : `562555${String(150 + i).padStart(4, "0")}`,
        emergencyContactRelationship: i % 3 === 0 ? null : "Family",
      })
      .returning();

    const closedAt = fixture.closed ? daysAgo(fixture.closed.daysAgo) : null;

    await db.insert(assignments).values({
      participantId: participant.id,
      workerId,
      assignedById: supervisorId,
      startedAt: daysAgo(fixture.enrolledDaysAgo),
      endedAt: closedAt,
    });

    // A few open cases shared with a second worker, so the record, the
    // list's "Secondary" mark and the report column have something to show.
    const otherWorkers = [...new Set(FIXTURES.map((f) => f.worker))].filter((w) => w !== fixture.worker);
    if (!closedAt && i % 4 === 1 && otherWorkers.length > 0) {
      await db.insert(secondaryAssignments).values({
        participantId: participant.id,
        workerId: staffByEmail.get(otherWorkers[i % otherWorkers.length])!,
        assignedById: supervisorId,
        startedAt: daysAgo(fixture.enrolledDaysAgo),
      });
    }

    // Client tags for the list's chips and filter: most under ECM from
    // enrollment, a few on a probation contract with a term, one county
    // grant that has already ended (on the record, not on the list).
    const tag = (label: string, startsOn: string | null, endsOn: string | null) =>
      db.insert(participantTags).values({ participantId: participant.id, tagId: clientTags.get(label)!, startsOn, endsOn, addedById: supervisorId });
    if (i % 3 !== 2) await tag("Enhanced Care Management", isoDate(daysAgo(fixture.enrolledDaysAgo)), null);
    if (i % 4 === 0) await tag("Probation contract", isoDate(daysAgo(fixture.enrolledDaysAgo)), isoDate(daysAgo(-180)));
    if (i === 1) await tag("County housing grant", isoDate(daysAgo(200)), isoDate(daysAgo(30)));

    const startDate = daysAgo(fixture.enrolledDaysAgo);

    const [episode] = await db
      .insert(episodes)
      .values({
        participantId: participant.id,
        startDate: isoDate(startDate),
        carePlanDueDate: addDays(isoDate(startDate), 30),
        createdAt: startDate,
        ...(fixture.closed && closedAt
          ? { status: "closed" as const, endDate: isoDate(closedAt), closureReason: fixture.closed.reason }
          : {}),
      })
      .returning();

    // Spread the attempts across the episode, oldest first, so the run
    // of trailing no-contacts lands in the order the view counts.
    const noteIds: string[] = [];
    for (const [index, result] of fixture.contacts.entries()) {
      const when = daysAgo(Math.max(fixture.enrolledDaysAgo - index * 3, 0));
      const bodies = NOTE_BODIES[result as Exclude<ContactResult, "on_behalf">];
      const supervisorApproved = result === "contacted" && index === 0;
      const [note] = await db.insert(notes).values({
        participantId: participant.id,
        episodeId: episode.id,
        authorId: workerId,
        contactResult: result,
        body: bodies[index % bodies.length],
        serviceId: serviceCycle[(i + index) % serviceCycle.length],
        // Written up the day it happened.
        serviceDate: todayInOrg(when),
        createdAt: when,
        approvedById: supervisorApproved ? supervisorId : null,
        approvedAt: supervisorApproved ? when : null,
      }).returning();
      noteIds.push(note.id);
    }

    for (const call of fixture.followUps ?? []) {
      await db.insert(followUpCalls).values({
        participantId: participant.id,
        episodeId: episode.id,
        milestoneMonths: call.months,
        outcome: call.outcome,
        note: call.note ?? null,
        servicesFeedback: call.feedback ?? null,
        calledById: staffByEmail.get("d.fowler@nmbm.example.org")!,
        calledAt: daysAgo(call.daysAgo),
      });
    }

    if (fixture.release && fixture.release !== "none") {
      const signed = daysAgo(fixture.enrolledDaysAgo - 1);
      // M16 anchors expiry to enrollment. The "expired" fixture is
      // backdated so its window has already closed.
      const anchor =
        fixture.release === "expired" ? daysAgo(CONSENT_VALID_DAYS + 40) : startDate;

      const [consent] = await db
        .insert(consents)
        .values({
          participantId: participant.id,
          episodeId: episode.id,
          type: "release_of_information",
          formName: "Authorization to release information",
          signedDate: isoDate(signed),
          expiresDate: addDays(isoDate(anchor), CONSENT_VALID_DAYS),
          recordedById: workerId,
        })
        .returning();

      if (fixture.referral) {
        const referredAt = daysAgo(fixture.referral.daysAgo);
        await db.insert(referrals).values({
          participantId: participant.id,
          episodeId: episode.id,
          partnerName: fixture.referral.partner,
          serviceType: fixture.referral.service,
          reason: "Requested at the last home visit.",
          consentId: consent.id,
          referredById: workerId,
          referredAt,
          status: fixture.referral.outcome ? "completed" : "sent",
          outcomeNote: fixture.referral.outcome
            ? "Partner confirmed the client was enrolled and attended intake."
            : null,
          outcomeRecordedById: fixture.referral.outcome ? supervisorId : null,
          outcomeRecordedAt: fixture.referral.outcome ? daysAgo(fixture.referral.daysAgo - 10) : null,
        });
      }
    }

    if (fixture.carePlan) {
      const [plan] = await db.insert(carePlans).values({
        participantId: participant.id,
        episodeId: episode.id,
        status: fixture.carePlan.status,
        goals: fixture.carePlan.goals,
        nextReviewDue: addDays(todayInOrg(), -fixture.carePlan.reviewDueDaysAgo),
        reviewNote:
          fixture.carePlan.status === "needs_revision"
            ? "Goals need measurable targets and a review date before I can approve."
            : null,
        approvedById: fixture.carePlan.status === "approved" ? clinicalDirectorId : null,
        approvedAt: fixture.carePlan.status === "approved" ? daysAgo(fixture.enrolledDaysAgo - 10) : null,
      }).returning();
      for (const g of fixture.goalList ?? []) {
        const [goal] = await db
          .insert(carePlanGoals)
          .values({
            carePlanId: plan.id,
            categoryId: goalCategories.get(g.category)!,
            title: g.title,
            detail: g.detail ?? null,
            targetDate: g.targetInDays === undefined ? null : addDays(todayInOrg(), g.targetInDays),
            createdById: workerId,
            createdAt: daysAgo(fixture.enrolledDaysAgo - 8),
            ...(g.outcome ? { outcome: g.outcome, closedOn: isoDate(daysAgo(5)), closedById: workerId } : {}),
          })
          .returning();
        for (const n of g.notes ?? []) await db.update(notes).set({ goalId: goal.id }).where(eq(notes.id, noteIds[n]));
      }
    }
  }

  // M14: Anger Management is the program NMBM said is running now.
  // Domestic Violence is seeded as planned-but-not-started, because
  // it's waiting on LA County approval.
  const [angerManagement] = await db
    .insert(programs)
    .values({
      name: "Anger Management",
      description: "Weekly group. Attendance is evidence for probation officers and the courts.",
      // A placeholder: NMBM set the real number on the Programs page.
      defaultRequiredSessions: 12,
    })
    .returning();
  const [domesticViolence] = await db
    .insert(programs)
    .values({
      name: "Domestic Violence",
      description: "Not yet running — awaiting LA County approval (discovery R5).",
    })
    .returning();

  const facilitatorId = staffByEmail.get("r.alvarez@nmbm.example.org")!;
  const [cohort] = await db
    .insert(programCohorts)
    .values({
      programId: angerManagement.id,
      name: "Anger Management — Fall 2026",
      startDate: isoDate(daysAgo(42)),
      facilitatorId,
      // A real number here would come from NMBM; 12 is a placeholder so
      // the progress display has something to count against.
      requiredSessions: 12,
      status: "running",
    })
    .returning();

  await db.insert(programCohorts).values({
    programId: domesticViolence.id,
    name: "Domestic Violence — pending approval",
    startDate: isoDate(daysAgo(-30)),
    status: "planned",
  });

  // Six weekly classes so far.
  const sessionRows = [];
  for (let week = 6; week >= 1; week -= 1) {
    const [row] = await db
      .insert(cohortSessions)
      .values({
        cohortId: cohort.id,
        sessionDate: isoDate(daysAgo(week * 7)),
        topic: [
          "Ground rules and triggers",
          "Recognizing escalation",
          "Time-outs and self-talk",
          "Communication under stress",
          "Repair after conflict",
          "Relapse planning",
        ][6 - week],
      })
      .returning();
    sessionRows.push(row);
  }

  // Three of the caseload attend the group, with deliberately different
  // records: near-perfect, patchy, and one who withdrew.
  const attendees: { last: string; pattern: ("present" | "late" | "excused" | "absent")[] }[] = [
    { last: "Willis", pattern: ["present", "present", "present", "late", "present", "present"] },
    { last: "Mosley", pattern: ["present", "absent", "present", "excused", "absent", "present"] },
    { last: "Reyes", pattern: ["present", "present", "absent", "absent", "absent", "absent"] },
  ];

  for (const attendee of attendees) {
    const [person] = await db
      .select()
      .from(participants)
      .where(eq(participants.lastName, attendee.last));
    if (!person) continue;

    const [enrollment] = await db
      .insert(cohortEnrollments)
      .values({
        cohortId: cohort.id,
        participantId: person.id,
        status: attendee.last === "Reyes" ? "withdrawn" : "enrolled",
        withdrawnAt: attendee.last === "Reyes" ? daysAgo(9) : null,
        withdrawnReason:
          attendee.last === "Reyes" ? "Stopped attending after the third week." : null,
      })
      .returning();

    for (const [index, status] of attendee.pattern.entries()) {
      await db.insert(sessionAttendance).values({
        sessionId: sessionRows[index].id,
        enrollmentId: enrollment.id,
        status,
        recordedById: facilitatorId,
        recordedAt: daysAgo((6 - index) * 7),
      });
    }
  }

  // An example form, so the Forms page and the record's assessment
  // section have something in them. Invented — NMBM's real registration
  // form and needs assessment haven't been shared — and only in this
  // demo seed, so nothing made up reaches a real deployment.
  const ids = { housed: randomUUID(), staying: randomUUID(), needs: randomUUID(), food: randomUUID() };
  const [form] = await db
    .insert(assessmentForms)
    .values({
      name: "Example needs assessment",
      description: "Invented for demos. Replace with NMBM's own form.",
      createdById: clinicalDirectorId,
    })
    .returning();
  const [formVersion] = await db
    .insert(assessmentFormVersions)
    .values({
      formId: form.id,
      versionNumber: 1,
      status: "published",
      createdById: clinicalDirectorId,
      publishedById: clinicalDirectorId,
      publishedAt: new Date(),
    })
    .returning();
  await db.insert(assessmentQuestions).values([
    {
      versionId: formVersion.id,
      stableId: ids.housed,
      sortOrder: 0,
      type: "yes_no",
      section: "Housing",
      prompt: "Do you have a stable place to live?",
      required: true,
    },
    {
      versionId: formVersion.id,
      stableId: ids.staying,
      sortOrder: 1,
      type: "short_text",
      section: "Housing",
      prompt: "Where are you staying right now?",
      required: true,
      showIf: { mode: "all", conditions: [{ questionId: ids.housed, op: "eq", value: "no" }] },
    },
    {
      versionId: formVersion.id,
      stableId: ids.needs,
      sortOrder: 2,
      type: "multi_choice",
      section: "Needs",
      prompt: "Which of these would help right now?",
      options: [
        { value: "food", label: "Food" },
        { value: "transport", label: "Transport" },
        { value: "benefits", label: "Help with benefits" },
        { value: "counseling", label: "Counseling" },
      ],
    },
    {
      versionId: formVersion.id,
      stableId: ids.food,
      sortOrder: 3,
      type: "long_text",
      section: "Needs",
      prompt: "Tell us about food at home this month.",
      showIf: { mode: "all", conditions: [{ questionId: ids.needs, op: "eq", value: "food" }] },
    },
  ]);

  // Referrals in: one just arrived, one being chased, one turned down
  // whose referrer still needs telling. Invented, like everything here.
  const intakeId = staffByEmail.get("p.nair@nmbm.example.org")!;
  await db.insert(incomingReferrals).values([
    {
      receivedDate: isoDate(daysAgo(1)),
      sourceType: "hospital",
      sourceName: "Harbor General discharge planning",
      sourceContact: "Discharge desk, ext. 4410",
      firstName: "Rosa",
      lastName: "Delgado",
      dateOfBirth: "1979-02-14",
      payer: "medi_cal",
      reason: "Discharged after a fall; lives alone, needs help with appointments and food.",
      recordedById: intakeId,
    },
    {
      receivedDate: isoDate(daysAgo(5)),
      sourceType: "health_plan",
      sourceName: "Molina care coordination",
      sourceContact: "care.coord@molina.example.org",
      firstName: "Andre",
      lastName: "Whitaker",
      payer: "molina",
      reason: "Missed three primary care visits; plan asks for community health worker support.",
      status: "contacting",
      recordedById: intakeId,
    },
    {
      receivedDate: isoDate(daysAgo(12)),
      sourceType: "court_probation",
      sourceName: "County probation, Dept. 7",
      firstName: "Kevin",
      lastName: "Moss",
      reason: "Court-ordered anger management.",
      status: "closed",
      closeReason: "declined",
      closeNote: "Chose a program closer to home.",
      closedById: intakeId,
      closedAt: daysAgo(2),
      recordedById: intakeId,
    },
  ]);
  // A partner link, and one referral that came in through it. The link's
  // secret is random and printed at the end, never a fixed demo value:
  // a well-known token on a staging server would be a way in for anyone.
  const partnerToken = crypto.randomBytes(32).toString("base64url");
  const [partnerLink] = await db
    .insert(partnerReferralLinks)
    .values({
      partnerName: "Example Community Clinic",
      sourceType: "clinic",
      partnerContact: "Front desk, (562) 555-0142",
      tokenHash: crypto.createHash("sha256").update(partnerToken).digest("hex"),
      createdById: adminId,
    })
    .returning();
  await db.insert(incomingReferrals).values({
    receivedDate: isoDate(daysAgo(0)),
    sourceType: "clinic",
    sourceName: "Example Community Clinic",
    sourceContact: "Jo Park, jo.park@clinic.example.org",
    firstName: "Lena",
    lastName: "Ortiz",
    dateOfBirth: "1991-08-03",
    phone: "5625550177",
    addressLine1: "200 Example Ave",
    addressLine2: "Apt 4",
    city: "Long Beach",
    state: "CA",
    postalCode: "90813",
    insuranceProvider: "Example Health Plan",
    requestedNeeds: ["Housing navigation", "Food assistance"],
    additionalNeeds: "Behind on rent after losing hours at work.",
    reason: "Housing navigation, Food assistance. Behind on rent after losing hours at work.",
    consentAttestedAt: daysAgo(0),
    recordedById: null,
    partnerLinkId: partnerLink.id,
  });
  const [chased] = await db.select().from(incomingReferrals).where(eq(incomingReferrals.lastName, "Whitaker"));
  await db.insert(incomingReferralNotes).values([
    { referralId: chased.id, body: "Called, no answer. Left a voicemail.", createdById: intakeId, createdAt: daysAgo(4) },
    { referralId: chased.id, body: "Called again; number rings out.", createdById: intakeId, createdAt: daysAgo(2) },
  ]);

  // Housing Community Supports (M24): Andre is being helped to find a
  // place, Dana has moved in with deposit help, Brenda's navigation
  // authorization is about to run out.
  const tasha = staffByEmail.get("t.green@nmbm.example.org")!;
  const billingId = staffByEmail.get("b.ward@nmbm.example.org")!;
  async function openStay(first: string) {
    const [row] = await db
      .select({ participantId: participants.id, episodeId: episodes.id })
      .from(participants)
      .innerJoin(episodes, and(eq(episodes.participantId, participants.id), eq(episodes.status, "open")))
      .where(eq(participants.firstName, first));
    return row;
  }
  const andre = await openStay("Andre");
  const dana = await openStay("Dana");
  const brenda = await openStay("Brenda");
  if (andre && dana && brenda) {
    const auth = async (who: { participantId: string; episodeId: string }, service: "housing_transition_navigation" | "housing_deposits" | "housing_tenancy_sustaining", startAgo: number, endIn: number, extra = {}) => {
      const [row] = await db
        .insert(csAuthorizations)
        .values({
          ...who,
          service,
          status: "approved",
          plan: "kaiser",
          authorizationNumber: `ILS-${Math.floor(100000 + Math.random() * 899999)}`,
          requestedDate: isoDate(daysAgo(startAgo + 7)),
          decisionDate: isoDate(daysAgo(startAgo)),
          startDate: isoDate(daysAgo(startAgo)),
          endDate: isoDate(daysAgo(-endIn)),
          recordedById: clinicalDirectorId,
          decidedById: clinicalDirectorId,
          ...extra,
        })
        .returning();
      return row;
    };
    const andreNav = await auth(andre, "housing_transition_navigation", 40, 140, { unitType: "fifteen_minutes", unitsAuthorized: 96 });
    await db.insert(housingStatuses).values([
      { participantId: andre.participantId, situation: "unsheltered", effectiveDate: isoDate(daysAgo(60)), recordedById: tasha },
      { participantId: andre.participantId, situation: "emergency_shelter", effectiveDate: isoDate(daysAgo(25)), note: "Bed at the Multi-Service Center", recordedById: tasha },
    ]);
    await db.insert(housingServices).values(
      [
        [30, 60, "housing_assessment", "in_person", "Housing assessment completed; wants a studio near the bus line."],
        [21, 45, "document_gathering", "in_person", "Ordered birth certificate; ID appointment booked."],
        [12, 90, "housing_search", "in_person", "Viewed three units on 4th St; applied for one."],
        [5, 30, "landlord_engagement", "phone", "Followed up with the 4th St property manager."],
      ].map(([ago, minutes, activity, contactMethod, note]) => ({
        participantId: andre.participantId,
        episodeId: andre.episodeId,
        authorizationId: andreNav.id,
        serviceDate: isoDate(daysAgo(ago as number)),
        minutes: minutes as number,
        activity: activity as "housing_search",
        contactMethod: contactMethod as "in_person",
        note: note as string,
        authorId: tasha,
      })),
    );
    await db.insert(csAuthorizations).values({
      ...andre,
      service: "housing_deposits",
      plan: "kaiser",
      requestedDate: isoDate(daysAgo(3)),
      recordedById: clinicalDirectorId,
    });

    const danaDeposits = await auth(dana, "housing_deposits", 50, 120, { amountAuthorized: "2500.00" });
    await auth(dana, "housing_tenancy_sustaining", 20, 160, { unitType: "hour", unitsAuthorized: 40 });
    await db.insert(housingStatuses).values({ participantId: dana.participantId, situation: "transitional_housing", effectiveDate: isoDate(daysAgo(70)), recordedById: tasha });
    await db.insert(tenancies).values({
      participantId: dana.participantId,
      moveInDate: isoDate(daysAgo(18)),
      addressLine1: "250 Example Ave",
      addressLine2: "Apt 3",
      city: "Long Beach",
      state: "CA",
      postalCode: "90813",
      landlordName: "Harbor View Apartments",
      subsidy: "housing_choice_voucher",
      monthlyRent: "1725.00",
      tenantPortion: "517.50",
      leaseStart: isoDate(daysAgo(18)),
      leaseEnd: isoDate(daysAgo(-347)),
      recordedById: tasha,
    });
    await db.insert(housingStatuses).values({ participantId: dana.participantId, situation: "permanent_subsidized", effectiveDate: isoDate(daysAgo(18)), note: "Moved in to 250 Example Ave", recordedById: tasha });
    await db.insert(housingDeposits).values([
      {
        participantId: dana.participantId,
        authorizationId: danaDeposits.id,
        purpose: "security_deposit",
        payee: "Harbor View Apartments",
        amount: "1725.00",
        status: "paid",
        requestedById: tasha,
        requestedAt: daysAgo(25),
        decidedById: billingId,
        decidedAt: daysAgo(24),
        paidDate: isoDate(daysAgo(22)),
        paymentReference: "CHK-10422",
        paidRecordedById: billingId,
      },
      {
        participantId: dana.participantId,
        authorizationId: danaDeposits.id,
        purpose: "furnishings_household_goods",
        payee: "Long Beach Furniture Bank",
        amount: "320.00",
        status: "requested",
        requestedById: tasha,
        requestedAt: daysAgo(1),
      },
    ]);

    await auth(brenda, "housing_tenancy_sustaining", 170, 10, { unitType: "visit", unitsAuthorized: 12 });
    await db.insert(housingStatuses).values({ participantId: brenda.participantId, situation: "permanent_rental", effectiveDate: isoDate(daysAgo(400)), recordedById: tasha });
  }

  // Interim housing (the bed board): one house, half full. Curtis is in
  // Room 1 with his 90-day review coming up, Frank is on hold, Hector is
  // Luis's client so Tasha sees his bed as taken but not by whom, Evelyn
  // left for her family a month ago and her 30-day call is due, and Jamal
  // stayed last spring and has had all three calls. Bed 3A is out for a
  // new mattress.
  const housingLists = async (listKey: string, items: string[]) =>
    new Map(
      (
        await db
          .insert(configListItems)
          .values(items.map((label, i) => ({ listKey, label, sortOrder: i + 1, createdById: adminId })))
          .returning()
      ).map((r) => [r.label, r.id]),
    );
  const agreements = await housingLists("housing_agreements", ["Temporary", "Interim", "Emergency"]);
  const sources = await housingLists("housing_referral_sources", ["NMBM program", "External referral"]);
  const populations = await housingLists("housing_target_populations", ["Reentry", "Transition-age youth"]);
  const outcomes = new Map(
    (
      await db
        .insert(configListItems)
        .values(
          (
            [
              ["Permanent housing", ["positive_housing"]],
              ["Employment", ["employment"]],
              ["Family reunification", ["positive_housing", "family_reunification"]],
              ["Shelter", []],
              ["Hospital", ["institution"]],
              ["Jail", ["institution"]],
              ["Other", []],
            ] as const
          ).map(([label, counts], i) => ({
            listKey: "housing_exit_outcomes",
            label,
            exitCounts: [...counts] as string[],
            sortOrder: i + 1,
            createdById: adminId,
          })),
        )
        .returning()
    ).map((r) => [r.label, r.id]),
  );
  const [house] = await db.insert(housingSites).values({ name: "Example House", createdById: adminId }).returning();
  // Room 1 is transitional, room 2 interim, and room 3's one bed is kept
  // for emergencies, so the type filter has something to show.
  const bedIds = new Map<string, string>();
  const bedTypes = new Map<string, "emergency" | "transitional" | "interim">();
  for (const [index, [room, rent, labels, bedType]] of ([
    ["1", "650.00", ["A", "B"], "transitional"],
    ["2", "550.00", ["A", "B", "C"], "interim"],
    ["3", "800.00", ["A"], "emergency"],
  ] as const).entries()) {
    const [roomRow] = await db.insert(housingRooms).values({ siteId: house.id, name: room, monthlyRent: rent, sortOrder: index + 1 }).returning();
    for (const [i, label] of labels.entries()) {
      const [bed] = await db.insert(housingBeds).values({ roomId: roomRow.id, label, bedType, sortOrder: i + 1 }).returning();
      bedIds.set(`${room}${label}`, bed.id);
      bedTypes.set(`${room}${label}`, bedType);
    }
  }
  await db.insert(housingBedOutages).values({
    bedId: bedIds.get("3A")!,
    startsOn: isoDate(daysAgo(6)),
    reason: "Mattress replacement",
    recordedById: adminId,
  });
  const personId = async (first: string) =>
    (await db.select({ id: participants.id }).from(participants).where(eq(participants.firstName, first)))[0]?.id;
  const placed = async (
    first: string,
    bed: string,
    entryAgo: number,
    rest: Partial<typeof housingStays.$inferInsert> & { exitAgo?: number } = {},
  ) => {
    const participantId = await personId(first);
    if (!participantId) return null;
    const { exitAgo, ...columns } = rest;
    const [row] = await db
      .insert(housingStays)
      .values({
        bedId: bedIds.get(bed)!,
        bedType: bedTypes.get(bed)!,
        participantId,
        entryDate: isoDate(daysAgo(entryAgo)),
        exitDate: exitAgo === undefined ? null : isoDate(daysAgo(exitAgo)),
        monthlyRent: bed.startsWith("1") ? "650.00" : bed.startsWith("2") ? "550.00" : "800.00",
        agreementId: agreements.get("Interim")!,
        referralSourceId: sources.get("NMBM program")!,
        recordedById: tasha,
        ...columns,
      })
      .returning();
    return row;
  };
  await placed("Curtis", "1A", 79, { targetPopulationId: populations.get("Reentry")!, enrolledInEducation: false, servicePlanCompleted: true });
  await placed("Frank", "2A", 17, {
    state: "on_hold",
    monthlyRent: "400.00",
    agreementId: agreements.get("Emergency")!,
    notes: "In hospital for a few days; holding the bed.",
  });
  await placed("Hector", "2B", 10, { referralSourceId: sources.get("External referral")!, recordedById: staffByEmail.get("l.ortega@nmbm.example.org")! });
  await placed("Evelyn", "1B", 38, {
    exitAgo: 33,
    exitOutcomeId: outcomes.get("Family reunification")!,
    agreementId: agreements.get("Temporary")!,
    targetPopulationId: populations.get("Transition-age youth")!,
  });
  const jamal = await placed("Jamal", "2C", 210, {
    exitAgo: 120,
    exitOutcomeId: outcomes.get("Permanent housing")!,
    servicePlanCompleted: true,
    recordedById: staffByEmail.get("l.ortega@nmbm.example.org")!,
  });
  if (jamal) {
    await db.insert(housingStayFollowUps).values(
      ([[30, true, "In his own place, working days."], [60, true, null], [90, true, "Still housed; no help needed."]] as const).map(
        ([dayOffset, stillHoused, note]) => ({
          stayId: jamal.id,
          dayOffset,
          completedOn: isoDate(daysAgo(120 - dayOffset)),
          stillHoused,
          note,
          recordedById: staffByEmail.get("l.ortega@nmbm.example.org")!,
        }),
      ),
    );
  }

  console.log(
    `Synthetic data seeded: ${STAFF.length} staff, ${FIXTURES.length} participants.\n` +
      `Dev login: /auth/dev-login?email=t.green@nmbm.example.org (CHW) or r.alvarez@nmbm.example.org (Clinical Director)\n` +
      `Partner referral form (Example Community Clinic): /refer/${partnerToken}`,
  );
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
