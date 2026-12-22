import type { Db } from "@nmbm/db";
import { participants, assignments, secondaryAssignments, episodes, users } from "@nmbm/db";
import { eq, and, isNull } from "drizzle-orm";
import type { Intake } from "@nmbm/shared";
import { addDays, CARE_PLAN_COMPLETION_DAYS, PARTICIPANT_DETAIL_FIELDS } from "@nmbm/shared";
import { AppError, badRequest, conflict } from "../../plugins/errors.js";
import { possibleDuplicates } from "./repository.js";
import { CIN_IN_USE, isCinConflict } from "./service.js";
import { writeAudit } from "../../plugins/audit.js";
import { notifyAssigned } from "../../lib/notify.js";
import { markAdmitted } from "../incoming-referrals/service.js";
import { assertCaseloadWorker } from "../../lib/caseload.js";

// Intake is one act, not three screens: the record, the episode that
// starts the M9 clock, and the named worker (M4) all land together, so
// a participant can never exist in the half-state of being enrolled
// with nobody responsible for them.
//
// `during` runs inside the same transaction, after the episode exists:
// the intake form's answers, consents and files (modules/intake-forms)
// land with the admission or not at all.
export async function admitParticipant<T = undefined>(
  db: Db,
  input: Intake,
  actorId: string,
  during?: (tx: Db, admitted: { participantId: string; episodeId: string; episodeStartDate: string }) => Promise<T>,
) {
  const worker = await assertCaseloadWorker(db, input.assignedWorkerId);
  if (input.secondaryWorkerId === input.assignedWorkerId) throw badRequest(SAME_PERSON);
  const secondary = input.secondaryWorkerId ? await assertCaseloadWorker(db, input.secondaryWorkerId) : null;

  // R10's returning participant belongs on their existing record, with
  // their history, not on a second one. The refusal doesn't say whose
  // record matched: the person at the desk may not be allowed to open it,
  // and search shows them the ones they can.
  const duplicates = await possibleDuplicates(db, input.firstName, input.lastName, input.dateOfBirth);
  if (duplicates.length > 0 && !input.confirmNotDuplicate) {
    throw new AppError(
      409,
      "possible_duplicate",
      "A record with this date of birth and a matching name already exists. If this is a returning client, find them and readmit them instead. If it's a different person, confirm that and admit again.",
    );
  }

  const carePlanDue = addDays(input.startDate, CARE_PLAN_COMPLETION_DAYS);

  const details = Object.fromEntries(PARTICIPANT_DETAIL_FIELDS.map((k) => [k, input[k] ?? null]));
  try {
    return await db.transaction(async (tx) => {
      const [participant] = await tx
        .insert(participants)
        .values({
          firstName: input.firstName,
          lastName: input.lastName,
          dateOfBirth: input.dateOfBirth,
          payer: input.payer,
          ...details,
        })
        .returning();

      const [episode] = await tx
        .insert(episodes)
        .values({
          participantId: participant.id,
          startDate: input.startDate,
          carePlanDueDate: carePlanDue,
        })
        .returning();

      await tx.insert(assignments).values({
        participantId: participant.id,
        workerId: input.assignedWorkerId,
        assignedById: actorId,
      });
      if (secondary) {
        await tx.insert(secondaryAssignments).values({
          participantId: participant.id,
          workerId: secondary.id,
          assignedById: actorId,
        });
      }

      await writeAudit(tx as unknown as Db, {
        actorUserId: actorId,
        action: "participant.admitted",
        entityType: "participant",
        entityId: participant.id,
        detail:
          `episode ${episode.id} opened, assigned to ${worker.displayName}` +
          (secondary ? `, secondary case manager ${secondary.displayName}` : "") +
          (duplicates.length > 0
            ? `; admitted as a different person despite ${duplicates.length} record(s) with the same date of birth and a matching name`
            : ""),
      });
      await notifyAssigned(
        tx as unknown as Db,
        participant.id,
        [input.assignedWorkerId, ...(secondary ? [secondary.id] : [])],
        actorId,
      );

      // Admitted from a referral: the referral closes in the same act, so
      // there's never a person on the caseload whose referral still sits
      // in intake's queue as unanswered.
      if (input.incomingReferralId) {
        await markAdmitted(
          tx as unknown as Db,
          input.incomingReferralId,
          { participantId: participant.id, episodeId: episode.id },
          actorId,
        );
      }

      const extra = during
        ? await during(tx as unknown as Db, {
            participantId: participant.id,
            episodeId: episode.id,
            episodeStartDate: episode.startDate,
          })
        : undefined;

      return { participant, episode, extra };
    });
  } catch (e) {
    // Stronger than a name match, and not something confirmNotDuplicate
    // waves through: the same CIN is the same person, or a mistyped
    // number. The unique index decides.
    if (isCinConflict(e)) throw new AppError(409, "cin_in_use", CIN_IN_USE);
    throw e;
  }
}

// U9: "caseloads would be reassigned". The prior row is closed rather
// than overwritten, so who held the case in March is still answerable
// in October.
export async function reassign(db: Db, participantId: string, workerId: string, actorId: string) {
  const worker = await assertCaseloadWorker(db, workerId);

  // R10: an assignment is responsibility for an active case. Handing a
  // closed record to somebody would put it back on a caseload with no
  // episode behind it — readmission is the way back, and it opens both.
  const [openEpisode] = await db
    .select({ id: episodes.id })
    .from(episodes)
    .where(and(eq(episodes.participantId, participantId), eq(episodes.status, "open")));
  if (!openEpisode) throw conflict("This record is closed — readmit the participant to assign them");

  const [current] = await db
    .select()
    .from(assignments)
    .where(and(eq(assignments.participantId, participantId), isNull(assignments.endedAt)));

  if (current?.workerId === workerId) {
    throw conflict("Already assigned to that worker");
  }

  return db.transaction(async (tx) => {
    const now = new Date();
    if (current) {
      await tx
        .update(assignments)
        .set({ endedAt: now })
        .where(eq(assignments.id, current.id));
    }
    const [row] = await tx
      .insert(assignments)
      .values({ participantId, workerId, assignedById: actorId })
      .returning();

    // Handing the case to its secondary promotes them: one person can't
    // be both, and leaving the secondary row open would show them twice
    // and keep the case "shared" with nobody else on it.
    const promoted = await tx
      .update(secondaryAssignments)
      .set({ endedAt: now, endedById: actorId })
      .where(
        and(
          eq(secondaryAssignments.participantId, participantId),
          eq(secondaryAssignments.workerId, workerId),
          isNull(secondaryAssignments.endedAt),
        ),
      )
      .returning({ id: secondaryAssignments.id });

    await writeAudit(tx as unknown as Db, {
      actorUserId: actorId,
      action: "participant.reassigned",
      entityType: "participant",
      entityId: participantId,
      detail: `assigned to ${worker.displayName}` + (promoted.length > 0 ? ", previously the secondary case manager" : ""),
    });
    await notifyAssigned(tx as unknown as Db, participantId, [workerId], actorId);

    return row;
  });
}

const SAME_PERSON = "The secondary case manager has to be somebody other than the case manager";

// The optional second case manager. Same rules as the first — an open
// case, somebody who can work it — and the same history: the row is
// ended, never replaced, so who helped on the case stays answerable.
// null takes the secondary off without naming another.
export async function setSecondary(db: Db, participantId: string, workerId: string | null, actorId: string) {
  const worker = workerId ? await assertCaseloadWorker(db, workerId) : null;

  const [openEpisode] = await db
    .select({ id: episodes.id })
    .from(episodes)
    .where(and(eq(episodes.participantId, participantId), eq(episodes.status, "open")));
  if (!openEpisode) throw conflict("This record is closed — readmit the participant to assign them");

  const [primary] = await db
    .select({ workerId: assignments.workerId })
    .from(assignments)
    .where(and(eq(assignments.participantId, participantId), isNull(assignments.endedAt)));
  if (workerId && primary?.workerId === workerId) throw conflict(SAME_PERSON);

  const [current] = await db
    .select({ id: secondaryAssignments.id, workerId: secondaryAssignments.workerId, name: users.displayName })
    .from(secondaryAssignments)
    .innerJoin(users, eq(users.id, secondaryAssignments.workerId))
    .where(and(eq(secondaryAssignments.participantId, participantId), isNull(secondaryAssignments.endedAt)));
  if (!current && !workerId) throw conflict("There's no secondary case manager to take off");
  if (current && current.workerId === workerId) throw conflict("Already the secondary case manager");

  try {
    return await db.transaction(async (raw) => {
      const tx = raw as unknown as Db;
      if (current) {
        await tx
          .update(secondaryAssignments)
          .set({ endedAt: new Date(), endedById: actorId })
          .where(and(eq(secondaryAssignments.id, current.id), isNull(secondaryAssignments.endedAt)));
      }
      const [row] = worker
        ? await tx
            .insert(secondaryAssignments)
            .values({ participantId, workerId: worker.id, assignedById: actorId })
            .returning()
        : [null];
      await writeAudit(tx, {
        actorUserId: actorId,
        action: worker ? "participant.secondary_assigned" : "participant.secondary_removed",
        entityType: "participant",
        entityId: participantId,
        detail: worker
          ? `secondary case manager ${worker.displayName}` + (current ? `, replacing ${current.name}` : "")
          : `${current!.name} is no longer the secondary case manager`,
      });
      if (worker) await notifyAssigned(tx, participantId, [worker.id], actorId);
      return row;
    });
  } catch (e) {
    // Two people choosing at once: the one-open-row index lets one win.
    if ((e as { code?: string }).code === "23505") {
      throw conflict("Somebody else just changed the secondary case manager. Reload and try again.");
    }
    throw e;
  }
}

// Everyone active, for choosing a class facilitator: running a class
// isn't holding a caseload.
export async function listActiveStaff(db: Db) {
  return db
    .select({ id: users.id, displayName: users.displayName, email: users.email })
    .from(users)
    .where(eq(users.active, true))
    .orderBy(users.displayName);
}
