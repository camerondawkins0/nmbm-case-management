import { randomUUID } from "node:crypto";
import { and, asc, eq, gte, inArray, isNull, like, sql } from "drizzle-orm";
import type { Db } from "@nmbm/db";
import {
  assessmentForms,
  assessmentFormVersions,
  assessmentQuestions,
  assessments,
  assignments,
  carePlans,
  carePlanShares,
  complianceSources,
  configListItems,
  ecmEnrollments,
  episodes,
  incomingReferrals,
  notes,
  participants,
  referralOutreach,
  supportPeople,
  users,
} from "@nmbm/db";
import {
  addDays,
  CONTACT_ACTIVITIES,
  COVERAGE_ITEMS,
  ECM_POPULATIONS,
  orgInstant,
  todayInOrg,
  type Answers,
  type CarePlanCoverage,
  type NoteContactDetails,
  type ReportTopic,
} from "@nmbm/shared";
import { at, dayAgo, rng } from "../helpers.js";

// The compliance report (migration 0054): a form that answers its topics,
// and the marks, dates and names it looks for on most demo clients and not
// on others, so every area has something met and something missing.

const DOMAIN = "nmbm.example.org";
const yesNo = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
];
const QUESTIONS: { prompt: string; type: "yes_no" | "long_text"; topic: ReportTopic | null; answers: string[] }[] = [
  { prompt: "Do you need help every day with things like bathing, dressing or meals?", type: "yes_no", topic: "long_term_services", answers: ["yes", "no", "no"] },
  { prompt: "Has anyone talked with you about in-home support?", type: "yes_no", topic: "long_term_services", answers: ["yes", "no"] },
  { prompt: "Does another program help you manage your care?", type: "yes_no", topic: "other_programs", answers: ["no", "no", "yes"] },
  { prompt: "What is going well with your health, and who supports you?", type: "long_text", topic: "successes", answers: ["Walking every morning. Sister calls on Sundays.", "Made two appointments in a row."] },
  { prompt: "What are your and your family's strengths and needs?", type: "long_text", topic: "strengths", answers: ["Close to a cousin nearby. Needs a ride to appointments.", "Good with paperwork. Needs steady housing first."] },
];

export async function run(db: Db): Promise<string> {
  const r = rng(54);
  const clients = await db
    .select({ participantId: participants.id, firstName: participants.firstName, lastName: participants.lastName, payer: participants.payer, episodeId: episodes.id, startDate: episodes.startDate, workerId: assignments.workerId })
    .from(participants)
    .innerJoin(episodes, and(eq(episodes.participantId, participants.id), eq(episodes.status, "open")))
    .innerJoin(assignments, and(eq(assignments.participantId, participants.id), isNull(assignments.endedAt)))
    .innerJoin(users, and(eq(users.id, assignments.workerId), like(users.email, `%@${DOMAIN}`)))
    .orderBy(asc(participants.clientNumber));
  if (clients.length === 0) return "no demo clients with a case manager";
  const author = clients[0]!.workerId;

  const [form] = await db
    .insert(assessmentForms)
    .values({ name: "Example ECM assessment", description: "Invented, to show how the compliance report reads a form.", createdById: author, createdAt: at(170) })
    .returning();
  const [version] = await db
    .insert(assessmentFormVersions)
    .values({ formId: form!.id, versionNumber: 1, status: "published", createdById: author, createdAt: at(170), publishedById: author, publishedAt: at(170) })
    .returning();
  const questions = QUESTIONS.map((q) => ({ ...q, stableId: randomUUID() }));
  await db.insert(assessmentQuestions).values(
    questions.map((q, i) => ({ versionId: version!.id, stableId: q.stableId, sortOrder: i + 1, type: q.type, prompt: q.prompt, options: q.type === "yes_no" ? yesNo : [] })),
  );
  // Whoever set a database up by hand first keeps their choices.
  const [already] = await db.select({ id: complianceSources.id }).from(complianceSources).limit(1);
  if (!already) {
    const [service] = await db
      .select({ id: configListItems.id })
      .from(configListItems)
      .where(and(eq(configListItems.listKey, "referral_services"), isNull(configListItems.retiredAt)))
      .orderBy(asc(configListItems.sortOrder))
      .limit(1);
    await db.insert(complianceSources).values([
      { topic: "ecm_assessment" as const, formId: form!.id, addedById: author },
      { topic: "preventive_screening" as const, formId: form!.id, addedById: author },
      ...questions.map((q) => ({ topic: q.topic!, formId: form!.id, questionId: q.stableId, addedById: author })),
      ...(service ? [{ topic: "long_term_referral" as const, serviceId: service.id, addedById: author }] : []),
    ]);
  }

  const enrollments = await db.select().from(ecmEnrollments).where(inArray(ecmEnrollments.participantId, clients.map((c) => c.participantId)));
  const referred = new Set((await db.select({ episodeId: incomingReferrals.episodeId }).from(incomingReferrals)).map((x) => x.episodeId));
  let assessed = 0;
  let marked = 0;
  for (const c of clients) {
    const own = enrollments.filter((e) => e.participantId === c.participantId);
    const enrollment = own.find((e) => !e.disenrollmentDate);
    for (const e of own) {
      const told = addDays(e.enrollmentDate, r.int(1, 20));
      await db
        .update(ecmEnrollments)
        .set({
          population: r.chance(0.8) ? r.pick(ECM_POPULATIONS) : null,
          planNotifiedOn: told <= todayInOrg() && r.chance(0.75) ? told : null,
        })
        .where(eq(ecmEnrollments.id, e.id));
    }

    // The plan's referral behind the stay, for the ones who have none yet.
    if (enrollment && !referred.has(c.episodeId) && r.chance(0.7)) {
      const receivedOn = addDays(enrollment.enrollmentDate, -r.int(5, 40));
      const receivedAt = orgInstant(receivedOn, "10:20");
      const [row] = await db
        .insert(incomingReferrals)
        .values({
          receivedDate: receivedOn,
          receivedAt,
          priority: "routine",
          planReferralDate: addDays(receivedOn, -r.int(4, 12)),
          planAssignedDate: addDays(receivedOn, -1),
          planFeed: r.pick(["daily", "monthly", "monthly"] as const),
          sourceType: "health_plan",
          sourceName: "Health plan care management",
          payer: c.payer,
          firstName: c.firstName,
          lastName: c.lastName,
          reason: "Authorized for Enhanced Care Management.",
          status: "admitted",
          recordedById: c.workerId,
          createdAt: receivedAt,
          participantId: c.participantId,
          episodeId: c.episodeId,
          admittedById: c.workerId,
          admittedAt: new Date(`${enrollment.enrollmentDate}T19:00:00Z`),
        })
        .returning({ id: incomingReferrals.id });
      for (const [after, method, got] of [[22, "phone", false], [r.pick([46, 60, 90]), r.pick(["phone", "in_person", "text"] as const), true]] as const) {
        const attemptedAt = new Date(receivedAt.getTime() + after * 3_600_000);
        await db.insert(referralOutreach).values({ referralId: row!.id, attemptedAt, method, reached: got, recordedById: c.workerId, createdAt: attemptedAt });
      }
    }

    // Done in time by most, late by some, and not yet by the rest.
    const start = enrollment?.enrollmentDate ?? c.startDate;
    const done = addDays(start, r.pick([5, 12, 20, 25, 45, 70]));
    if (done <= dayAgo(1) && r.chance(0.75)) {
      const answers: Answers = Object.fromEntries(questions.filter(() => r.chance(0.85)).map((q) => [q.stableId, r.pick(q.answers)]));
      const when = new Date(`${done}T20:00:00Z`);
      await db.insert(assessments).values({
        participantId: c.participantId,
        episodeId: c.episodeId,
        versionId: version!.id,
        mode: "with_staff",
        status: "completed",
        answers,
        startedById: c.workerId,
        startedAt: when,
        updatedAt: when,
        completedById: c.workerId,
        completedAt: when,
      });
      assessed += 1;
    }

    const [plan] = await db.select().from(carePlans).where(eq(carePlans.episodeId, c.episodeId)).limit(1);
    if (plan && r.chance(0.85)) {
      const coverage: CarePlanCoverage = {};
      for (const k of COVERAGE_ITEMS) if (r.chance(0.88)) coverage[k] = r.chance(0.65) ? "yes" : "not_needed";
      await db.update(carePlans).set({ coverage }).where(eq(carePlans.id, plan.id));
      marked += 1;
      const sharedOn = addDays(todayInOrg(plan.createdAt), 3);
      if (sharedOn <= todayInOrg() && r.chance(0.7)) {
        await db.insert(carePlanShares).values({
          carePlanId: plan.id,
          sharedOn,
          recipients: r.pick([["health_plan"], ["health_plan", "primary_care"], ["care_team"], ["client_family"]] as const).slice() as ("health_plan" | "primary_care" | "care_team" | "client_family")[],
          recordedById: c.workerId,
        });
      }
    }

    const recent = await db
      .select({ id: notes.id, contactResult: notes.contactResult, clinicalForm: notes.clinicalForm })
      .from(notes)
      .where(and(eq(notes.episodeId, c.episodeId), gte(notes.serviceDate, dayAgo(120))))
      .orderBy(asc(notes.serviceDate), asc(notes.id));
    // Not every case manager has written coaching down yet.
    const coached = r.chance(0.6);
    for (const n of recent) {
      if (r.chance(0.25)) continue;
      const activities = n.contactResult === "contacted" ? CONTACT_ACTIVITIES.filter((a) => r.chance(0.3) && (coached || a !== "health_coaching")) : [];
      const details: NoteContactDetails = {
        time: n.clinicalForm ? null : r.pick(["09:30", "11:00", "14:15", "16:40"]),
        method: r.pick(["phone", "in_person", "in_person", "text"] as const),
        activities,
        attendees: activities.includes("case_conference") ? "Dr. Lee, primary care; the plan's care manager; the client" : null,
      };
      await db.update(notes).set({ contactDetails: details }).where(eq(notes.id, n.id));
    }

    if (r.chance(0.7)) {
      await db
        .update(participants)
        .set({ primaryCareName: r.pick(["Harbor Community Clinic", "Dr. Amara Lee", "Eastside Family Health"]), primaryCarePhone: `56255501${r.int(10, 99)}` })
        .where(eq(participants.id, c.participantId));
    }
    if (r.chance(0.35)) {
      await db.insert(supportPeople).values({ participantId: c.participantId, name: r.pick(["Rosa Delgado", "Marcus Bell", "June Whitaker"]), relationship: r.pick(["sister", "friend", "aunt"]), recordedById: c.workerId });
    } else if (r.chance(0.6)) {
      await db.update(participants).set({ noSupportPeopleAt: at(10), noSupportPeopleById: c.workerId }).where(eq(participants.id, c.participantId));
    }
  }
  // Read by the day a plan was first approved, which a plan approved by the
  // demo before 0054 has only as its approval.
  await db.execute(sql`update care_plans set first_approved_at = approved_at, first_approved_by_id = approved_by_id where first_approved_at is null and approved_at is not null`);
  return `${assessed} ECM assessments, ${marked} care plans marked, ${clients.length} clients`;
}
