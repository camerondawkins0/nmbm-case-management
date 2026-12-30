import type { Db } from "@nmbm/db";
import {
  appointments,
  assessmentFormVersions,
  assessmentQuestions,
  assessments,
  carePlanGoals,
  carePlans,
  configListItems,
  ecmEnrollments,
  incomingReferrals,
  intakeFormVersions,
  intakeItems,
  intakes,
  notes,
  participants,
  referralOutreach,
  referrals,
  rides,
} from "@nmbm/db";
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  ageOn,
  CHECK_RESULT_LABELS,
  filterReport,
  isAnswered,
  REPORT_AREA_LABELS,
  REPORT_QUESTIONS,
  REPORT_TOPICS,
  tallyQuestion,
  todayInOrg,
  visibleIntakeItems,
  visibleQuestionIds,
  type Answers,
  type ComplianceFilter,
  type ComplianceReport,
  type IntakeItem,
  type ReportClient,
  type ReportTopic,
} from "@nmbm/shared";
import type { CallerScope } from "../../lib/caseload.js";
import { toCsv } from "../../lib/csv.js";
import { getSetting } from "../../lib/settings.js";
import { writeAudit } from "../../plugins/audit.js";
import * as participantService from "../participants/service.js";
import * as supportPeople from "../participants/support-people.js";
import { listShares } from "../care-plans/coverage.js";
import { checkClient, dayOf, type AnswerState, type ClientFacts } from "./checks.js";
import { liveSources } from "./setup.js";

type Client = Awaited<ReturnType<typeof participantService.listVisibleParticipants>>[number];
const QUESTION_TOPICS = ["long_term_services", "other_programs", "successes", "strengths"] as const;

const byKey = <T>(rows: T[], key: (row: T) => string | null) => {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    if (k === null) continue;
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
};

/**
 * Reads everything the checks need for the clients given, in one pass over
 * each table rather than one per client: the whole caseload is on the page.
 */
async function factsFor(db: Db, clients: Client[], today: string) {
  const ids = clients.map((c) => c.id);
  // Active clients only, so there is always an open stay.
  const episodeIds = clients.map((c) => c.episodeId!);
  const planIds = clients.map((c) => c.carePlanId).filter((id): id is string => !!id);
  const sources = await liveSources(db);
  const of = (topic: ReportTopic) => sources.filter((s) => s.topic === topic);

  const [enrollments, referralsIn, noteRows, plans, goals, shares, out, done, intakeRows, booked, driven, care, support, services] =
    await Promise.all([
      db.select().from(ecmEnrollments).where(inArray(ecmEnrollments.participantId, ids)),
      db.select().from(incomingReferrals).where(inArray(incomingReferrals.episodeId, episodeIds)).orderBy(asc(incomingReferrals.receivedDate), asc(incomingReferrals.createdAt)),
      // Not the text: nothing here reads what a note says.
      db
        .select({
          episodeId: notes.episodeId,
          serviceDate: notes.serviceDate,
          contactResult: notes.contactResult,
          goalId: notes.goalId,
          contactDetails: notes.contactDetails,
          workMethod: notes.workMethod,
          clinicalForm: notes.clinicalForm,
        })
        .from(notes)
        // A note is a contact or a try at one. Work on the client's behalf
        // (on_behalf) is neither.
        .where(and(inArray(notes.episodeId, episodeIds), inArray(notes.contactResult, ["contacted", "no_contact"]))),
      planIds.length ? db.select().from(carePlans).where(inArray(carePlans.id, planIds)) : [],
      planIds.length ? db.select().from(carePlanGoals).where(and(inArray(carePlanGoals.carePlanId, planIds), isNull(carePlanGoals.voidedAt))) : [],
      listShares(db, planIds),
      db.select().from(referrals).where(inArray(referrals.episodeId, episodeIds)),
      db
        .select({
          episodeId: assessments.episodeId,
          versionId: assessments.versionId,
          formId: assessmentFormVersions.formId,
          answers: assessments.answers,
          completedAt: assessments.completedAt,
        })
        .from(assessments)
        .innerJoin(assessmentFormVersions, eq(assessmentFormVersions.id, assessments.versionId))
        .where(and(inArray(assessments.episodeId, episodeIds), eq(assessments.status, "completed"), isNotNull(assessments.completedAt))),
      db
        .select({
          episodeId: intakes.episodeId,
          versionId: intakes.versionId,
          formId: intakeFormVersions.formId,
          answers: intakes.answers,
        })
        .from(intakes)
        .innerJoin(intakeFormVersions, eq(intakeFormVersions.id, intakes.versionId))
        .where(and(inArray(intakes.episodeId, episodeIds), isNotNull(intakes.completedAt))),
      db.selectDistinct({ episodeId: appointments.episodeId }).from(appointments).where(and(inArray(appointments.episodeId, episodeIds), isNull(appointments.voidedAt))),
      db.selectDistinct({ episodeId: rides.episodeId }).from(rides).where(and(inArray(rides.episodeId, episodeIds), isNull(rides.voidedAt))),
      db.select({ id: participants.id, name: participants.primaryCareName }).from(participants).where(inArray(participants.id, ids)),
      supportPeople.listFor(db, ids),
      db.select({ id: configListItems.id, label: configListItems.label }).from(configListItems).where(eq(configListItems.listKey, "referral_services")),
    ]);

  const attempts = referralsIn.length
    ? await db
        .select()
        .from(referralOutreach)
        .where(and(inArray(referralOutreach.referralId, referralsIn.map((r) => r.id)), isNull(referralOutreach.voidedAt)))
    : [];

  // The questions on each version somebody filled in, for the forms a topic
  // reads. Whether one was asked depends on the rest of its form.
  const asked = QUESTION_TOPICS.flatMap(of);
  const formIds = new Set(asked.map((s) => s.formId).filter(Boolean));
  const intakeFormIds = new Set(asked.map((s) => s.intakeFormId).filter(Boolean));
  const versions = [...new Set(done.filter((a) => formIds.has(a.formId)).map((a) => a.versionId))];
  const intakeVersions = [...new Set(intakeRows.filter((a) => intakeFormIds.has(a.formId)).map((a) => a.versionId))];
  const [questions, items] = await Promise.all([
    versions.length ? db.select().from(assessmentQuestions).where(inArray(assessmentQuestions.versionId, versions)) : [],
    intakeVersions.length ? db.select().from(intakeItems).where(inArray(intakeItems.versionId, intakeVersions)) : [],
  ]);
  const questionsOf = byKey(questions, (q) => q.versionId);
  const itemsOf = byKey(items.map((i) => ({ ...i, showIf: i.showIf as IntakeItem["showIf"] })), (i) => i.versionId);

  const longTerm = new Set(of("long_term_referral").map((s) => services.find((x) => x.id === s.serviceId)?.label));
  const assessmentForms = new Set(of("ecm_assessment").map((s) => s.formId));
  const screeningForms = new Set(of("preventive_screening").map((s) => s.formId));

  const enrollmentsOf = byKey(enrollments, (e) => e.participantId);
  const referralsInOf = byKey(referralsIn, (r) => r.episodeId);
  const attemptsOf = byKey(attempts, (a) => a.referralId);
  const notesOf = byKey(noteRows, (n) => n.episodeId);
  const goalsOf = byKey(goals, (g) => g.carePlanId);
  const sharesOf = byKey(shares.filter((s) => !s.voidedAt), (s) => s.carePlanId);
  const outOf = byKey(out, (r) => r.episodeId);
  const doneOf = byKey(done, (a) => a.episodeId);
  const intakesOf = byKey(intakeRows, (a) => a.episodeId);
  const withAppointment = new Set(booked.map((r) => r.episodeId));
  const withRide = new Set(driven.map((r) => r.episodeId));
  const primaryCare = new Set(care.filter((c) => c.name).map((c) => c.id));

  /**
   * A topic's questions on one filled-in form: every one that was asked
   * answered, some of them, or none. One hidden by the form's own rules
   * wasn't asked, so it isn't missing. Null when that version asks none.
   */
  function stateOn(onForm: Set<string>, exists: string[], visible: Set<string>, answers: Answers): AnswerState | null {
    const linked = exists.filter((id) => onForm.has(id));
    if (linked.length === 0) return null;
    const shown = linked.filter((id) => visible.has(id));
    const given = shown.filter((id) => isAnswered(answers[id])).length;
    return given === shown.length ? "answered" : given > 0 ? "some" : "none";
  }

  function answerState(client: Client, topic: ReportTopic): AnswerState {
    const states: AnswerState[] = [];
    const picked = byKey(of(topic), (s) => s.formId ?? s.intakeFormId);
    for (const a of doneOf.get(client.episodeId!) ?? []) {
      const chosen = picked.get(a.formId);
      const own = questionsOf.get(a.versionId);
      if (!chosen || !own) continue;
      const state = stateOn(new Set(chosen.map((s) => s.questionId!)), own.map((q) => q.stableId), visibleQuestionIds(own, a.answers), a.answers);
      if (state) states.push(state);
    }
    for (const a of intakesOf.get(client.episodeId!) ?? []) {
      const chosen = picked.get(a.formId);
      const own = itemsOf.get(a.versionId);
      if (!chosen || !own) continue;
      // The admission fields a rule can follow, as they were filled in.
      const visible = visibleIntakeItems(own, a.answers, { payer: client.payer, age: ageOn(client.dateOfBirth, client.startDate!) });
      const state = stateOn(new Set(chosen.map((s) => s.questionId!)), own.map((i) => i.stableId), visible, a.answers);
      if (state) states.push(state);
    }
    // The best of them: asked again on another form counts.
    return states.includes("answered") ? "answered" : states.includes("some") ? "some" : "none";
  }

  const facts = (c: Client): ClientFacts => {
    const episodeId = c.episodeId!;
    const own = (enrollmentsOf.get(c.id) ?? []).filter((e) => !e.disenrollmentDate || e.disenrollmentDate >= c.startDate!);
    const current = own.find((e) => e.enrollmentDate <= today && (!e.disenrollmentDate || e.disenrollmentDate >= today)) ?? null;
    const referral = referralsInOf.get(episodeId)?.at(-1) ?? null;
    const plan = plans.find((p) => p.id === c.carePlanId) ?? null;
    // An approval given by the release before the first one was kept.
    const approvedAt = plan && (plan.firstApprovedAt ?? plan.approvedAt);
    const filled = doneOf.get(episodeId) ?? [];
    const people = support.get(c.id);
    return {
      workerId: c.workerId,
      stayStart: c.startDate!,
      enrollment: current && {
        population: current.population ?? current.populationOfFocus,
        enrollmentDate: current.enrollmentDate,
        planNotifiedOn: current.planNotifiedOn,
      },
      ended: own.filter((e) => e !== current && e.disenrollmentDate && e.disenrollmentDate < today).map((e) => ({ endNotifiedOn: e.endNotifiedOn })),
      referral: referral && {
        fromPlan: referral.sourceType === "health_plan",
        receivedDate: referral.receivedDate,
        hasTime: referral.receivedAt !== null,
        planReferralDate: referral.planReferralDate,
        planAssignedDate: referral.planAssignedDate,
        planFeed: referral.planFeed,
      },
      attempts: (referral ? (attemptsOf.get(referral.id) ?? []) : []).map((a) => ({ day: dayOf(a.attemptedAt), method: a.method, reached: a.reached })),
      notes: (notesOf.get(episodeId) ?? []).map((n) => ({
        serviceDate: n.serviceDate,
        reached: n.contactResult === "contacted",
        goalId: n.goalId,
        details: n.contactDetails,
        // Housing work says how in its own box, not the contact's.
        method: n.workMethod && n.workMethod !== "collateral" ? n.workMethod : (n.contactDetails?.method ?? null),
        hasSessionTime: n.clinicalForm !== null,
      })),
      plan: plan && {
        firstApprovedOn: approvedAt ? dayOf(approvedAt) : null,
        coverage: plan.coverage,
        shares: sharesOf.get(plan.id) ?? [],
        goals: (goalsOf.get(plan.id) ?? []).map((g) => ({ id: g.id, createdOn: dayOf(g.createdAt), closed: g.outcome !== null })),
      },
      referralsOut: (outOf.get(episodeId) ?? []).map((r) => ({ status: r.status, day: dayOf(r.referredAt), longTerm: longTerm.has(r.serviceType) })),
      assessments: filled.filter((a) => assessmentForms.has(a.formId)).map((a) => dayOf(a.completedAt!)),
      screenings: filled.filter((a) => screeningForms.has(a.formId)).map((a) => dayOf(a.completedAt!)),
      answers: Object.fromEntries(QUESTION_TOPICS.map((t) => [t, answerState(c, t)])) as ClientFacts["answers"],
      hasAppointment: withAppointment.has(episodeId),
      hasRide: withRide.has(episodeId),
      primaryCare: primaryCare.has(c.id),
      support: { people: people?.people ?? [], none: !!people?.noneRecordedAt },
    };
  };
  return { facts, setUp: new Set(sources.map((s) => s.topic)) };
}

// Without a service chosen, a plan that covers long-term services only
// comes out partly met. The rest can't be checked at all.
const NEEDED = REPORT_TOPICS.filter((t) => t !== "long_term_referral");

async function build(db: Db, clients: Client[], today: string): Promise<ComplianceReport> {
  const [{ facts, setUp }, reassessmentDays] = await Promise.all([
    factsFor(db, clients, today),
    getSetting(db, "ecm_reassessment_days"),
  ]);
  return {
    asOf: today,
    notSetUp: NEEDED.filter((t) => !setUp.has(t)),
    clients: clients.map((c): ReportClient => {
      const own = facts(c);
      return {
        participantId: c.id,
        clientId: c.clientId,
        firstName: c.firstName,
        lastName: c.lastName,
        workerId: c.workerId,
        workerName: c.workerName,
        payer: c.payer,
        tags: c.tags.map((t) => ({ id: t.id, label: t.label })),
        inEcm: own.enrollment !== null,
        checks: checkClient(own, { today, reassessmentDays, setUp }),
      };
    }),
  };
}

/** Every active client the caller can see. */
export async function report(db: Db, caller: CallerScope, today = todayInOrg()): Promise<ComplianceReport> {
  return build(db, await participantService.listVisibleParticipants(db, caller), today);
}

/** One client, or null for one whose case is closed. The caller has been checked. */
export async function reportFor(db: Db, caller: CallerScope, participantId: string, today = todayInOrg()): Promise<ComplianceReport | null> {
  const clients = await participantService.activeByIds(db, caller, [participantId]);
  return clients.length === 0 ? null : build(db, clients, today);
}

// The audit's own shape: a row for each question in its order, the totals,
// then a column for each client. By client ID and never by name, so the
// file can go to a plan or sit in a shared folder without saying who.
export async function reportCsv(db: Db, caller: CallerScope, filter: ComplianceFilter, actorId: string) {
  const { asOf, clients: all } = await report(db, caller);
  const clients = filterReport(all, filter).sort((a, b) => a.clientId.localeCompare(b.clientId, "en", { numeric: true }));
  const rows = REPORT_QUESTIONS.map((q) => {
    const t = tallyQuestion(clients, q.no);
    return {
      "No.": q.no,
      Area: REPORT_AREA_LABELS[q.area],
      Question: q.label,
      "Counts as met when": q.meets,
      Met: t.met,
      "Partly met": t.partly,
      "Not met": t.not_met,
      "N/A": t.na,
      "Not checked yet": t.not_checked,
      "Score (percent)": t.percent ?? "",
      ...Object.fromEntries(clients.map((c) => [c.clientId, CHECK_RESULT_LABELS[c.checks[q.no]!.result]])),
    };
  });
  await writeAudit(db, {
    actorUserId: actorId,
    action: "compliance.report_exported",
    entityType: "user",
    entityId: actorId,
    detail: `${clients.length} clients, as of ${asOf}`,
  });
  return { csv: toCsv(rows), asOf };
}
