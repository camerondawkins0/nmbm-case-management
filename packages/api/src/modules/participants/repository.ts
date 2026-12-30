import type { Db } from "@nmbm/db";
import {
  participants,
  assignments,
  secondaryAssignments,
  episodes,
  carePlans,
  carePlanGoals,
  notes,
  users,
  vNoContactCounts,
} from "@nmbm/db";
import { eq, and, or, isNull, isNotNull, inArray, desc, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { clientNumberFromSearch, type ParticipantCreate, type ParticipantDetails, type ParticipantSearch } from "@nmbm/shared";
import { serviceNameSql } from "../config/service.js";

const secondaryWorkers = alias(users, "secondary_workers");

// One row per participant with everything the caseload screen shows, so
// a list of 40 doesn't turn into 120 follow-up queries.
const listSelection = {
  id: participants.id,
  clientId: participants.clientId,
  externalId: participants.externalId,
  firstName: participants.firstName,
  lastName: participants.lastName,
  dateOfBirth: participants.dateOfBirth,
  payer: participants.payer,
  workerId: assignments.workerId,
  workerName: users.displayName,
  secondaryWorkerId: secondaryAssignments.workerId,
  secondaryWorkerName: secondaryWorkers.displayName,
  episodeId: episodes.id,
  episodeStatus: episodes.status,
  startDate: episodes.startDate,
  carePlanDueDate: episodes.carePlanDueDate,
  disenrollmentLetterSentAt: episodes.disenrollmentLetterSentAt,
  carePlanId: carePlans.id,
  carePlanStatus: carePlans.status,
  carePlanReviewDue: carePlans.nextReviewDue,
  carePlanGoals: carePlans.goals,
  carePlanReviewNote: carePlans.reviewNote,
  carePlanCoverage: carePlans.coverage,
  consecutiveNoContacts: vNoContactCounts.consecutiveNoContacts,
  // The last day anyone reached them this stay. An attempt that failed
  // isn't a contact, and an earlier stay's says nothing about this one.
  lastContactDate: sql<string | null>`(select max(n.service_date)::text from "notes" n where n.episode_id = "episodes"."id" and n.contact_result = 'contacted')`,
};

function baseListQuery(db: Db) {
  return db
    .select(listSelection)
    .from(participants)
    .leftJoin(
      assignments,
      and(eq(assignments.participantId, participants.id), isNull(assignments.endedAt)),
    )
    .leftJoin(users, eq(users.id, assignments.workerId))
    // At most one open row per client (unique index), so no duplicates.
    .leftJoin(
      secondaryAssignments,
      and(eq(secondaryAssignments.participantId, participants.id), isNull(secondaryAssignments.endedAt)),
    )
    .leftJoin(secondaryWorkers, eq(secondaryWorkers.id, secondaryAssignments.workerId))
    .leftJoin(
      episodes,
      and(eq(episodes.participantId, participants.id), eq(episodes.status, "open")),
    )
    .leftJoin(carePlans, eq(carePlans.episodeId, episodes.id))
    .leftJoin(vNoContactCounts, eq(vNoContactCounts.episodeId, episodes.id));
}

// R10: "active" is having an open episode, and it is decided here in
// the query — not by a nightly job, and not by the page hiding rows.
const isActive = isNotNull(episodes.id);

export async function listAll(db: Db) {
  return baseListQuery(db).where(isActive).orderBy(participants.lastName);
}

export async function listForParticipantIds(db: Db, ids: string[]) {
  if (ids.length === 0) return [];
  return baseListQuery(db)
    .where(and(isActive, inArray(participants.id, ids)))
    .orderBy(participants.lastName);
}

// R10's other half: the record stays retrievable, for a returning
// participant or a contractor/grantor request. Anyone with no open
// episode who has had at least one, with the most recent closure —
// that's what a person looking for them will recognize.
export async function listClosed(db: Db) {
  const latest = db
    .selectDistinctOn([episodes.participantId], {
      participantId: episodes.participantId,
      episodeId: episodes.id,
      startDate: episodes.startDate,
      endDate: episodes.endDate,
      closureReason: episodes.closureReason,
    })
    .from(episodes)
    .where(eq(episodes.status, "closed"))
    .orderBy(episodes.participantId, desc(episodes.endDate), desc(episodes.createdAt))
    .as("latest");

  // The last case manager, chosen as formerCaseload chooses them: closing
  // ended the assignment, so there is no open one to read.
  const lastWorker = db
    .selectDistinctOn([assignments.participantId], {
      participantId: assignments.participantId,
      workerId: assignments.workerId,
      workerName: users.displayName,
    })
    .from(assignments)
    .innerJoin(users, eq(users.id, assignments.workerId))
    .orderBy(assignments.participantId, desc(assignments.startedAt))
    .as("last_worker");

  return db
    .select({
      id: participants.id,
      clientId: participants.clientId,
      externalId: participants.externalId,
      firstName: participants.firstName,
      lastName: participants.lastName,
      dateOfBirth: participants.dateOfBirth,
      payer: participants.payer,
      lastEpisodeId: latest.episodeId,
      startDate: latest.startDate,
      endDate: latest.endDate,
      closureReason: latest.closureReason,
      workerId: lastWorker.workerId,
      workerName: lastWorker.workerName,
    })
    .from(participants)
    .innerJoin(latest, eq(latest.participantId, participants.id))
    .leftJoin(lastWorker, eq(lastWorker.participantId, participants.id))
    .where(
      sql`not exists (select 1 from ${episodes} e where e.participant_id = ${participants.id} and e.status = 'open')`,
    )
    .orderBy(desc(latest.endDate), participants.lastName);
}

// Every episode, newest first. A readmitted participant's record shows
// both stays rather than the second overwriting the first (M2).
export async function listEpisodes(db: Db, participantId: string) {
  return db
    .select({
      id: episodes.id,
      status: episodes.status,
      startDate: episodes.startDate,
      endDate: episodes.endDate,
      closureReason: episodes.closureReason,
      closureNote: episodes.closureNote,
      readmittedFromEpisodeId: episodes.readmittedFromEpisodeId,
    })
    .from(episodes)
    .where(eq(episodes.participantId, participantId))
    .orderBy(desc(episodes.startDate), desc(episodes.createdAt));
}

// Not scoped to active: this is the direct lookup R10 says must still
// reach a closed record. Who may make it is decided by canSeeParticipant.
export async function findById(db: Db, id: string) {
  const [row] = await baseListQuery(db).where(eq(participants.id, id));
  return row;
}

// A note as the record lists it and as its own page shows it: one shape
// for both, so the page never reads something the list doesn't.
const noteSelection = {
  id: notes.id,
  participantId: notes.participantId,
  contactResult: notes.contactResult,
  serviceDate: notes.serviceDate,
  // Named through the item, so a renamed service reads with its new
  // name; a retired one still names what it named. A subcategory reads
  // with its service in front.
  serviceId: notes.serviceId,
  serviceName: serviceNameSql(sql`"notes"."service_id"`),
  // For a subcategory, the service it's under: what the contact history's
  // filter by service takes it in with.
  serviceParentId: sql<string | null>`(select s.parent_id from "config_list_items" s where s.id = "notes"."service_id")`,
  serviceParentName: sql<string | null>`(select sp.label from "config_list_items" s join "config_list_items" sp on sp.id = s.parent_id where s.id = "notes"."service_id")`,
  // The goal it was for, by name, with its category's name: a goal on
  // an earlier stay's plan still reads on that stay's notes.
  goalId: notes.goalId,
  goalTitle: carePlanGoals.title,
  goalCategoryName: sql<string | null>`(select c.label from "config_list_items" c where c.id = "care_plan_goals"."category_id")`,
  body: notes.body,
  // A clinical note (SOAP, DAP, GIRP) is shown section by section from
  // its content; `body` is the same note as text.
  clinicalForm: notes.clinicalForm,
  clinicalContent: notes.clinicalContent,
  // A note from a built template: the version it was written on and its
  // answers, shown question by question; `body` is the same as text.
  templateVersionId: notes.templateVersionId,
  templateAnswers: notes.templateAnswers,
  // The time, how it was made, what it covered and who was there.
  contactDetails: notes.contactDetails,
  templateId: notes.templateId,
  templateName: sql<string | null>`(select t.name from "note_templates" t where t.id = "notes"."template_id")`,
  createdAt: notes.createdAt,
  clinicalReview: notes.clinicalReview,
  authorClinical: notes.authorClinical,
  authorName: users.displayName,
  authorId: notes.authorId,
  episodeId: notes.episodeId,
  status: notes.status,
  reviewNote: notes.reviewNote,
  approvedAt: notes.approvedAt,
  // Housing work (housing/work-notes.ts): what was done, and the
  // authorization it's logged under. None, with minutes, is waiting, unless
  // somebody took it off.
  workMinutes: notes.workMinutes,
  workMethod: notes.workMethod,
  housingOffReason: notes.housingOffReason,
  housingAuthorizationId: sql<string | null>`(select hs.authorization_id from "housing_services" hs where hs.note_id = "notes"."id" and hs.voided_at is null)`,
  housingAuthorizationNumber: sql<string | null>`(select ca.authorization_number from "housing_services" hs join "cs_authorizations" ca on ca.id = hs.authorization_id where hs.note_id = "notes"."id" and hs.voided_at is null)`,
  housingCounts: sql<boolean>`exists (select 1 from "config_list_items" s where s.id = "notes"."service_id" and s.housing_services is not null)`,
};

function noteQuery(db: Db) {
  return db
    .select(noteSelection)
    .from(notes)
    .innerJoin(users, eq(users.id, notes.authorId))
    .leftJoin(carePlanGoals, eq(carePlanGoals.id, notes.goalId));
}

export async function listNotes(db: Db, participantId: string) {
  return noteQuery(db)
    .where(eq(notes.participantId, participantId))
    .orderBy(desc(notes.serviceDate), desc(notes.createdAt));
}

export async function findNote(db: Db, id: string) {
  const [row] = await noteQuery(db).where(eq(notes.id, id));
  return row;
}

// Contact, address, emergency contact and insurance IDs: on the record,
// not in the caseload list, which doesn't need them.
const detailsSelection = {
  phone: participants.phone,
  email: participants.email,
  addressLine1: participants.addressLine1,
  addressLine2: participants.addressLine2,
  city: participants.city,
  state: participants.state,
  postalCode: participants.postalCode,
  mediCalCin: participants.mediCalCin,
  planMemberId: participants.planMemberId,
  externalId: participants.externalId,
  priorAuthorizationNumber: participants.priorAuthorizationNumber,
  emergencyContactName: participants.emergencyContactName,
  emergencyContactPhone: participants.emergencyContactPhone,
  emergencyContactRelationship: participants.emergencyContactRelationship,
  primaryCareName: participants.primaryCareName,
  primaryCarePhone: participants.primaryCarePhone,
  updatedAt: participants.detailsUpdatedAt,
};

export async function findDetails(db: Db, participantId: string) {
  const [row] = await db.select(detailsSelection).from(participants).where(eq(participants.id, participantId));
  return row;
}

export async function updateDetails(db: Db, participantId: string, values: Partial<ParticipantDetails>) {
  const [row] = await db
    .update(participants)
    .set({ ...values, detailsUpdatedAt: new Date() })
    .where(eq(participants.id, participantId))
    .returning(detailsSelection);
  return row;
}

export async function insert(db: Db, input: ParticipantCreate) {
  const [row] = await db
    .insert(participants)
    .values({
      firstName: input.firstName,
      lastName: input.lastName,
      dateOfBirth: input.dateOfBirth,
      payer: input.payer,
    })
    .returning();
  return row;
}

// Counts for the worker's home screen, scoped the same way the list is.
export async function countsForIds(db: Db, ids: string[] | null) {
  const scope = ids === null ? sql`true` : inArray(participants.id, ids ?? []);
  if (ids !== null && ids.length === 0) {
    return { total: 0 };
  }
  const [row] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(participants)
    .where(scope);
  return row;
}

function likePrefix(term: string) {
  return `${term.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// Readmission search (R10). Every word has to start a first or last
// name, so "ire wal" finds Irene Walsh and "walsh" finds every Walsh.
// The whole text also finds a client by their client ID however it's
// typed ("NMBM-0012", "12"), or by the start of their external ID.
// Callers filter the result by what the person searching may open —
// this returns candidates, not an answer.
export async function search(db: Db, input: ParticipantSearch, opts: { byExternalId: boolean }, limit = 25) {
  const conditions: SQL[] = [];
  if (input.dob) conditions.push(eq(participants.dateOfBirth, input.dob));
  const q = (input.q ?? "").trim();
  if (q) {
    const byName: SQL[] = q.split(/\s+/).map((word) => {
      const pattern = likePrefix(word);
      return or(
        sql`lower(${participants.firstName}) like ${pattern}`,
        sql`lower(${participants.lastName}) like ${pattern}`,
      )!;
    });
    const ways: SQL[] = [and(...byName)!];
    if (opts.byExternalId) ways.push(sql`lower(${participants.externalId}) like ${likePrefix(q)}`);
    const number = clientNumberFromSearch(q);
    if (number !== null) ways.push(eq(participants.clientNumber, number));
    conditions.push(or(...ways)!);
  }
  return findRows(db, and(...conditions)).limit(limit);
}

// The same rows by id, for the clients somebody opened last. Candidates
// too: the caller filters them exactly as it does a search.
export async function findRowsByIds(db: Db, ids: string[]) {
  return ids.length === 0 ? [] : findRows(db, inArray(participants.id, ids));
}

function findRows(db: Db, where: SQL | undefined) {
  // Outer references are qualified by hand: in a single-table query
  // Drizzle renders ${participants.id} as a bare "id", which is ambiguous
  // (or worse, silently rebinds) inside these subqueries.
  return db
    .select({
      id: participants.id,
      clientId: participants.clientId,
      externalId: participants.externalId,
      firstName: participants.firstName,
      lastName: participants.lastName,
      dateOfBirth: participants.dateOfBirth,
      active: sql<boolean>`exists (select 1 from "episodes" e where e.participant_id = "participants"."id" and e.status = 'open')`,
      lastEndDate: sql<string | null>`(select max(e.end_date)::text from "episodes" e where e.participant_id = "participants"."id" and e.status = 'closed')`,
      workerName: sql<string | null>`(select u.display_name from "assignments" a join "users" u on u.id = a.worker_id where a.participant_id = "participants"."id" and a.ended_at is null limit 1)`,
    })
    .from(participants)
    .where(where)
    .orderBy(participants.lastName, participants.firstName);
}

// The duplicate check at intake: same date of birth and the same first
// or last name. Loose on purpose — a married name or a nickname shouldn't
// be enough to slip a second record past the front desk.
export async function possibleDuplicates(db: Db, first: string, last: string, dob: string) {
  return db
    .select({ id: participants.id })
    .from(participants)
    .where(
      and(
        eq(participants.dateOfBirth, dob),
        or(
          sql`lower(${participants.firstName}) = ${first.trim().toLowerCase()}`,
          sql`lower(${participants.lastName}) = ${last.trim().toLowerCase()}`,
        ),
      ),
    );
}

