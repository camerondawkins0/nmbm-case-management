import type { Db } from "@nmbm/db";
import {
  assessmentForms,
  assessmentFormVersions,
  assessmentQuestions,
  assessments,
  assignments,
  documents,
  secondaryAssignments,
  carePlans,
  cohortEnrollments,
  cohortSessions,
  followUpCalls,
  participants,
  sessionAttendance,
  users,
} from "@nmbm/db";
import { alias } from "drizzle-orm/pg-core";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import {
  answerText,
  formSections,
  isAnswered,
  isQuestionItem,
  PARTICIPANT_DETAIL_FIELDS,
  PARTICIPANT_DETAIL_LABELS,
  withoutFields,
  type RestrictedDetailField,
  visibleQuestionIds,
  type RecordExportPurpose,
} from "@nmbm/shared";
import { notFound } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import * as participantRepo from "../participants/repository.js";
import * as consentService from "../consents/service.js";
import * as referralService from "../referrals/service.js";
import * as incomingReferralService from "../incoming-referrals/service.js";
import * as housingService from "../housing/service.js";
import * as assistanceService from "../client-assistance/service.js";
import * as programService from "../programs/service.js";
import * as documentService from "../documents/service.js";
import * as goalService from "../care-plans/goals.js";
import * as coverageService from "../care-plans/coverage.js";
import * as supportPeople from "../participants/support-people.js";
import * as tagService from "../client-tags/service.js";

const approver = alias(users, "approver");

async function assessmentsWithAnswers(db: Db, participantId: string, clinical: boolean) {
  const rows = await db
    .select({
      id: assessments.id,
      versionId: assessments.versionId,
      formName: assessmentForms.name,
      clinical: assessmentForms.clinical,
      versionNumber: assessmentFormVersions.versionNumber,
      mode: assessments.mode,
      status: assessments.status,
      answers: assessments.answers,
      startedAt: assessments.startedAt,
      completedAt: assessments.completedAt,
      voidReason: assessments.voidReason,
    })
    .from(assessments)
    .innerJoin(assessmentFormVersions, eq(assessmentFormVersions.id, assessments.versionId))
    .innerJoin(assessmentForms, eq(assessmentForms.id, assessmentFormVersions.formId))
    .where(eq(assessments.participantId, participantId))
    .orderBy(desc(assessments.startedAt));
  if (rows.length === 0) return [];

  const questions = await db
    .select()
    .from(assessmentQuestions)
    .where(inArray(assessmentQuestions.versionId, [...new Set(rows.map((r) => r.versionId))]))
    .orderBy(asc(assessmentQuestions.sortOrder));

  const files = await db
    .select({ assessmentId: documents.assessmentId, itemId: documents.assessmentItemId, name: documents.originalFilename })
    .from(documents)
    .where(and(inArray(documents.assessmentId, rows.map((r) => r.id)), eq(documents.status, "uploaded")))
    .orderBy(asc(documents.uploadedAt));

  // Each answer next to the question as it was worded on the version it
  // was given against, as words rather than stored option values — a
  // reader outside NMBM has no way to decode "o_3f2a".
  return rows.map(({ answers, versionId, ...a }) => {
    // A clinical form exported by someone who isn't clinical staff: that
    // it was done, and when, as on the record, and nothing written on it.
    if (a.clinical && !clinical) return { ...a, voidReason: null, restricted: true, answers: [] };
    const own = questions.filter((q) => q.versionId === versionId);
    const visible = visibleQuestionIds(own, answers);
    // What was given for one item: the answer in words, or the names of
    // the files (which are under the record's documents). Null for a
    // question left blank, a heading and information.
    const given = (q: (typeof own)[number]) => {
      if (q.kind === "document") {
        const names = files.filter((f) => f.assessmentId === a.id && f.itemId === q.stableId).map((f) => f.name);
        return names.length > 0 ? names.join("\n") : null;
      }
      return isQuestionItem(q) && isAnswered(answers[q.stableId]) ? answerText(q, answers[q.stableId]) : null;
    };
    return {
      ...a,
      answers: formSections(own.filter((q) => visible.has(q.stableId))).flatMap((group) =>
        group.items.flatMap((q) => {
          const answer = given(q);
          return answer === null ? [] : [{ section: group.heading, question: q.prompt, answer }];
        }),
      ),
      restricted: false,
    };
  });
}

// Everything held about one participant, as one document. What's here
// is what's on their record; what isn't is said in `omitted`, so whoever
// receives it isn't left to guess.
export async function buildExport(
  db: Db,
  participantId: string,
  purpose: { purpose: RecordExportPurpose; note?: string | null },
  actorId: string,
  hidden: RestrictedDetailField[] = [],
  clinical = false,
) {
  const [person] = await db.select().from(participants).where(eq(participants.id, participantId));
  if (!person) throw notFound("Participant not found");
  const [actor] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, actorId));

  const [
    episodes,
    notes,
    consents,
    referralsOut,
    referralsIn,
    enrollments,
    assessmentRows,
    files,
  ] = await Promise.all([
    participantRepo.listEpisodes(db, participantId),
    participantRepo.listNotes(db, participantId),
    consentService.listForParticipant(db, participantId),
    referralService.listForParticipant(db, participantId),
    incomingReferralService.listForParticipant(db, participantId),
    programService.listEnrollmentsForParticipant(db, participantId),
    assessmentsWithAnswers(db, participantId, clinical),
    documentService.listForParticipant(db, participantId, { clinical }),
  ]);

  const caseManagers = await db
    .select({ name: users.displayName, startedAt: assignments.startedAt, endedAt: assignments.endedAt })
    .from(assignments)
    .innerJoin(users, eq(users.id, assignments.workerId))
    .where(eq(assignments.participantId, participantId))
    .orderBy(asc(assignments.startedAt));

  const secondaryCaseManagers = await db
    .select({
      name: users.displayName,
      startedAt: secondaryAssignments.startedAt,
      endedAt: secondaryAssignments.endedAt,
    })
    .from(secondaryAssignments)
    .innerJoin(users, eq(users.id, secondaryAssignments.workerId))
    .where(eq(secondaryAssignments.participantId, participantId))
    .orderBy(asc(secondaryAssignments.startedAt));

  const carePlanRows = await db
    .select({
      id: carePlans.id,
      episodeId: carePlans.episodeId,
      status: carePlans.status,
      goals: carePlans.goals,
      createdAt: carePlans.createdAt,
      approvedAt: carePlans.approvedAt,
      approvedByName: approver.displayName,
      firstApprovedAt: carePlans.firstApprovedAt,
      coverage: carePlans.coverage,
    })
    .from(carePlans)
    .leftJoin(approver, eq(approver.id, carePlans.approvedById))
    .where(eq(carePlans.participantId, participantId))
    .orderBy(asc(carePlans.createdAt));
  // Each plan's goals, voided ones included and marked, as on the record.
  const planGoals = await Promise.all(carePlanRows.map((p) => goalService.listForPlan(db, p.id)));
  const planShares = await coverageService.listShares(db, carePlanRows.map((p) => p.id));
  const support = (await supportPeople.listFor(db, [participantId])).get(participantId);

  const attendance = enrollments.length
    ? await db
        .select({
          enrollmentId: sessionAttendance.enrollmentId,
          date: cohortSessions.sessionDate,
          topic: cohortSessions.topic,
          status: sessionAttendance.status,
        })
        .from(sessionAttendance)
        .innerJoin(cohortSessions, eq(cohortSessions.id, sessionAttendance.sessionId))
        .innerJoin(cohortEnrollments, eq(cohortEnrollments.id, sessionAttendance.enrollmentId))
        .where(eq(cohortEnrollments.participantId, participantId))
        .orderBy(asc(cohortSessions.sessionDate))
    : [];

  const calls = await db
    .select({
      milestoneMonths: followUpCalls.milestoneMonths,
      outcome: followUpCalls.outcome,
      note: followUpCalls.note,
      servicesFeedback: followUpCalls.servicesFeedback,
      calledAt: followUpCalls.calledAt,
      calledByName: users.displayName,
    })
    .from(followUpCalls)
    .innerJoin(users, eq(users.id, followUpCalls.calledById))
    .where(eq(followUpCalls.participantId, participantId))
    .orderBy(asc(followUpCalls.calledAt));

  // The contracts and programs the client is or was tagged with.
  const tags = (await tagService.listForParticipant(db, participantId)).map((t) => ({
    label: t.label,
    startsOn: t.startsOn,
    endsOn: t.endsOn,
    state: t.state,
  }));

  const generatedAt = new Date();
  // Written before anything is returned: an export that left the
  // building without a trail is the thing this is here to prevent.
  await writeAudit(db, {
    actorUserId: actorId,
    action: "record.exported",
    entityType: "participant",
    entityId: participantId,
    detail: purpose.note ? `${purpose.purpose}: ${purpose.note}` : purpose.purpose,
  });

  return {
    generatedAt,
    generatedByName: actor?.name ?? null,
    purpose: purpose.purpose,
    purposeNote: purpose.note ?? null,
    participant: {
      id: person.id,
      clientId: person.clientId,
      firstName: person.firstName,
      lastName: person.lastName,
      dateOfBirth: person.dateOfBirth,
      payer: person.payer,
      recordCreatedAt: person.createdAt,
      // What the exporter can't see isn't exported by them either.
      details: withoutFields(
        Object.fromEntries(PARTICIPANT_DETAIL_FIELDS.map((k) => [k, person[k]])) as Record<
          (typeof PARTICIPANT_DETAIL_FIELDS)[number],
          string | null
        >,
        hidden,
      ),
    },
    episodes,
    caseManagers,
    secondaryCaseManagers,
    tags,
    supportPeople: support ?? { people: [], noneRecordedAt: null },
    referralsIn,
    notes: notes.map(({ authorId: _a, ...n }) => n),
    carePlans: carePlanRows.map((p, i) => ({ ...p, goalList: planGoals[i], shares: planShares.filter((x) => x.carePlanId === p.id) })),
    consents,
    referralsOut,
    programs: enrollments.map(({ enrollmentId, ...e }) => ({
      ...e,
      attendance: attendance.filter((x) => x.enrollmentId === enrollmentId).map(({ enrollmentId: _e, ...x }) => x),
    })),
    assessments: assessmentRows,
    followUpCalls: calls,
    // Housing Community Supports, including voided rows: the export is
    // everything held, and a void says when and why.
    housing: await housingService.housingFor(db, participantId),
    appointments: await assistanceService.appointmentsFor(db, participantId),
    transportation: await assistanceService.ridesFor(db, participantId),
    financialAssistance: await assistanceService.assistanceFor(db, participantId),
    documents: files.map(({ id: _id, ...d }) => d),
    omitted: [
      "The files of uploaded documents. They are listed here; each is opened from the record, and every opening is logged.",
      "The audit log of who viewed or changed the record.",
      ...hidden.map((k) => `${PARTICIPANT_DETAIL_LABELS[k]}, which the person who exported this may not see.`),
      ...(assessmentRows.some((a) => a.restricted)
        ? ["The answers on clinical forms, which only clinical staff may see. Each one is listed, with when it was done."]
        : []),
      ...(files.some((d) => d.restricted)
        ? ["The names of files uploaded on clinical forms, which only clinical staff may see."]
        : []),
    ],
  };
}
