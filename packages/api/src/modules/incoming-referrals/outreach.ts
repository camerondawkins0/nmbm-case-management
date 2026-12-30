import type { Db } from "@nmbm/db";
import { assignments, episodes, incomingReferrals, participants, referralOutreach, users } from "@nmbm/db";
import { and, asc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  addDays,
  NO_OUTCOME_OWED_REASONS,
  noteContactAt,
  orgInstant,
  orgTime,
  outreachDueAt,
  outreachState,
  todayInOrg,
  type FirstOutreachRow,
  type OutreachAnswer,
  type OutreachAttempt,
  type OutreachCompliance,
  type OutreachCreate,
  type OutreachMonth,
  type OutreachProblem,
  type ReferralTiming,
} from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";

type Referral = typeof incomingReferrals.$inferSelect;
type Timed = Pick<
  Referral,
  "id" | "sourceType" | "receivedAt" | "priority" | "status" | "closeReason" | "closedAt" | "lateReason"
>;

// The 72 hours are the health plans' rule, so only their referrals run the
// clock, and only since the time of receipt was kept (migration 0053). One
// closed as a duplicate or a mistake was never somebody to reach.
export const isTracked = (r: Pick<Referral, "sourceType" | "receivedAt" | "closeReason">) =>
  r.sourceType === "health_plan" && r.receivedAt !== null && !(r.closeReason && NO_OUTCOME_OWED_REASONS.has(r.closeReason));

const trackedOnly = and(
  eq(incomingReferrals.sourceType, "health_plan"),
  isNotNull(incomingReferrals.receivedAt),
  sql`(${incomingReferrals.closeReason} is null or ${incomingReferrals.closeReason} not in ('duplicate', 'entered_in_error'))`,
);

// The first contact note on the stay the referral became, written since it
// came in. A call to their landlord isn't one: nobody tried to reach them. Which moment it stands for is noteContactAt's to say.
const firstNotes = async (db: Db, ids: string[], reachedOnly: boolean) =>
  (await db.execute(sql`
    select r.id as "referralId", n.id as "noteId", n.service_date::text as "serviceDate", n.created_at as "writtenAt", n.contact_details->>'time' as "time", u.display_name as "authorName"
    from incoming_referrals r
    join lateral (
      select id, service_date, created_at, author_id, contact_details from notes
      where episode_id = r.episode_id
        and created_at >= r.received_at
        -- A note that gives its time can say it was before the referral.
        and (contact_details->>'time' is null
          or (service_date + (contact_details->>'time')::time) at time zone 'America/Los_Angeles' >= date_trunc('minute', r.received_at))
        and service_date >= (r.received_at at time zone 'America/Los_Angeles')::date
        ${reachedOnly ? sql`and contact_result = 'contacted'` : sql`and contact_result <> 'on_behalf'`}
      order by service_date, contact_details->>'time' nulls last, created_at
      limit 1
    ) n on true
    join users u on u.id = n.author_id
    where r.id = any(${sql`array[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]`})
  `)) as unknown as { referralId: string; noteId: string; serviceDate: string; writtenAt: string | Date; time: string | null; authorName: string }[];

/** The answer for each tracked referral given; the others aren't in the map. */
export async function answersFor(db: Db, rows: Timed[], now = new Date()): Promise<Map<string, OutreachAnswer>> {
  const tracked = rows.filter(isTracked);
  const answers = new Map<string, OutreachAnswer>();
  if (tracked.length === 0) return answers;
  const ids = tracked.map((r) => r.id);
  const [attempts, notes, reachedNotes] = await Promise.all([
    db
      .select({
        referralId: referralOutreach.referralId,
        attemptedAt: referralOutreach.attemptedAt,
        method: referralOutreach.method,
        reached: referralOutreach.reached,
        byName: users.displayName,
      })
      .from(referralOutreach)
      .innerJoin(users, eq(users.id, referralOutreach.recordedById))
      .where(and(inArray(referralOutreach.referralId, ids), isNull(referralOutreach.voidedAt)))
      .orderBy(asc(referralOutreach.attemptedAt)),
    firstNotes(db, ids, false),
    firstNotes(db, ids, true),
  ]);

  for (const r of tracked) {
    const dueAt = outreachDueAt(r.receivedAt!, r.priority);
    const own = attempts.filter((a) => a.referralId === r.id);
    const first = own[0];
    const note = notes.find((n) => n.referralId === r.id);
    const noteAt = note && noteContactAt(note.serviceDate, note.writtenAt, note.time);
    const byNote = !!noteAt && (!first || noteAt < first.attemptedAt);
    const firstAt = byNote ? noteAt : (first?.attemptedAt ?? null);
    const reachedNote = reachedNotes.find((n) => n.referralId === r.id);
    const reachedTimes = [
      own.find((a) => a.reached)?.attemptedAt,
      reachedNote && noteContactAt(reachedNote.serviceDate, reachedNote.writtenAt, reachedNote.time),
    ].filter((d): d is Date => !!d);
    answers.set(r.id, {
      state: outreachState({ dueAt, firstAt, closedAt: r.status === "closed" ? r.closedAt : null }, now),
      dueAt: dueAt.toISOString(),
      firstAt: firstAt?.toISOString() ?? null,
      firstByName: byNote ? note!.authorName : (first?.byName ?? null),
      firstMethod: byNote ? null : (first?.method ?? null),
      firstNoteId: byNote ? note!.noteId : null,
      reachedAt: reachedTimes.length > 0 ? new Date(Math.min(...reachedTimes.map(Number))).toISOString() : null,
      lateReason: r.lateReason,
    });
  }
  return answers;
}

/** Every attempt on the referrals given, voided ones included, newest first. */
export async function attemptsFor(db: Db, referralIds: string[]): Promise<Map<string, OutreachAttempt[]>> {
  const out = new Map<string, OutreachAttempt[]>();
  if (referralIds.length === 0) return out;
  const rows = await db
    .select({
      referralId: referralOutreach.referralId,
      id: referralOutreach.id,
      attemptedAt: referralOutreach.attemptedAt,
      method: referralOutreach.method,
      reached: referralOutreach.reached,
      note: referralOutreach.note,
      recordedById: referralOutreach.recordedById,
      recordedByName: users.displayName,
      createdAt: referralOutreach.createdAt,
      voidedAt: referralOutreach.voidedAt,
      voidReason: referralOutreach.voidReason,
    })
    .from(referralOutreach)
    .innerJoin(users, eq(users.id, referralOutreach.recordedById))
    .where(inArray(referralOutreach.referralId, referralIds))
    .orderBy(sql`${referralOutreach.attemptedAt} desc`);
  for (const { referralId, ...a } of rows) {
    const list = out.get(referralId) ?? [];
    list.push({
      ...a,
      attemptedAt: a.attemptedAt.toISOString(),
      createdAt: a.createdAt.toISOString(),
      voidedAt: a.voidedAt?.toISOString() ?? null,
    });
    out.set(referralId, list);
  }
  return out;
}

const toTheMinute = (d: Date) => Math.floor(d.getTime() / 60_000) * 60_000;

/**
 * Writes down an attempt to reach the person referred. The one logging it is
 * the one who made it. Allowed after the referral ended too: an attempt
 * nobody wrote down at the time still happened, and says when it was typed.
 */
export async function logAttempt(db: Db, referralId: string, input: OutreachCreate, actorId: string, now = new Date()) {
  const attemptedAt = orgInstant(input.attemptedDate, input.attemptedTime);
  if (attemptedAt > now) throw unprocessable("That time hasn't come yet. Log an attempt once it's been made.");
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    // Held while the answer is worked out, so two first attempts logged at
    // once can't both skip the question of why it was late.
    const [r] = await tx.select().from(incomingReferrals).where(eq(incomingReferrals.id, referralId)).for("update");
    if (!r) throw notFound("Referral not found");
    if (r.closeReason && NO_OUTCOME_OWED_REASONS.has(r.closeReason)) {
      throw conflict("This referral was closed as a duplicate or a mistake, so there's nobody to reach");
    }
    const from = r.receivedAt ? toTheMinute(r.receivedAt) : orgInstant(r.receivedDate, "00:00").getTime();
    if (attemptedAt.getTime() < from) throw unprocessable("That's before the referral came in. Check the date and time.");

    const answer = (await answersFor(tx, [r], now)).get(r.id);
    const isFirst = answer && (!answer.firstAt || attemptedAt < new Date(answer.firstAt));
    const late = !!isFirst && attemptedAt > new Date(answer.dueAt);
    if (late && !r.lateReason && !input.lateReason) {
      throw unprocessable("This was after the deadline for a first attempt. Say why it was late.");
    }

    const [attempt] = await tx
      .insert(referralOutreach)
      .values({ referralId, attemptedAt, method: input.method, reached: input.reached, note: input.note ?? null, recordedById: actorId })
      .returning();
    // Somebody is working on it now.
    if (r.status === "new") await tx.update(incomingReferrals).set({ status: "contacting" }).where(eq(incomingReferrals.id, r.id));
    if (late && input.lateReason) await sayWhyLate(tx, r.id, input.lateReason, actorId);
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "incoming_referral.outreach_logged",
      entityType: "incoming_referral",
      entityId: r.id,
      detail: `${input.method}, ${input.reached ? "reached" : "not reached"}, made ${input.attemptedDate} ${input.attemptedTime}`,
    });
    return attempt!;
  });
}

async function sayWhyLate(db: Db, id: string, reason: string, actorId: string) {
  await db.update(incomingReferrals).set({ lateReason: reason, lateReasonById: actorId, lateReasonAt: new Date() }).where(eq(incomingReferrals.id, id));
}

export async function findAttempt(db: Db, id: string) {
  const [row] = await db
    .select({ id: referralOutreach.id, recordedById: referralOutreach.recordedById, referralId: referralOutreach.referralId, participantId: incomingReferrals.participantId })
    .from(referralOutreach)
    .innerJoin(incomingReferrals, eq(incomingReferrals.id, referralOutreach.referralId))
    .where(eq(referralOutreach.id, id));
  if (!row) throw notFound("Attempt not found");
  return row;
}

export async function voidAttempt(db: Db, id: string, reason: string, actorId: string) {
  const [row] = await db
    .update(referralOutreach)
    .set({ voidedAt: new Date(), voidedById: actorId, voidReason: reason })
    .where(and(eq(referralOutreach.id, id), isNull(referralOutreach.voidedAt)))
    .returning();
  if (!row) throw conflict("That attempt is already void");
  await writeAudit(db, {
    actorUserId: actorId,
    action: "incoming_referral.outreach_voided",
    entityType: "incoming_referral",
    entityId: row.referralId,
    detail: `attempt ${id}`,
  });
  return row;
}

/**
 * Corrects when a referral came in, its priority and the plan's dates, and
 * records why a first attempt was late. Moving the time moves the deadline,
 * so the audit line keeps what each one was.
 */
export async function changeTiming(db: Db, id: string, input: ReferralTiming, actorId: string, now = new Date()) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const [r] = await tx.select().from(incomingReferrals).where(eq(incomingReferrals.id, id)).for("update");
    if (!r) throw notFound("Referral not found");
    const set: Partial<typeof incomingReferrals.$inferInsert> = {};
    const changed: string[] = [];

    if (input.receivedDate && input.receivedTime) {
      // The partner's own form recorded the moment it arrived.
      if (r.partnerLinkId) throw conflict("This came through a partner link, which recorded the time itself");
      if (!r.receivedAt) throw conflict("This referral is from before the time was kept, so its first outreach isn't checked");
      const receivedAt = orgInstant(input.receivedDate, input.receivedTime);
      if (receivedAt > now) throw unprocessable("A referral can't have come in later than now");
      const [earlier] = await tx
        .select({ id: referralOutreach.id })
        .from(referralOutreach)
        .where(and(eq(referralOutreach.referralId, id), isNull(referralOutreach.voidedAt), sql`${referralOutreach.attemptedAt} < ${receivedAt.toISOString()}::timestamptz`))
        .limit(1);
      if (earlier) throw unprocessable("An attempt to reach them is logged before that time. Check both.");
      changed.push(`received ${todayInOrg(r.receivedAt)} ${orgTime(r.receivedAt)} to ${input.receivedDate} ${input.receivedTime}`);
      set.receivedAt = receivedAt;
      set.receivedDate = input.receivedDate;
    }
    if (input.priority) {
      changed.push(`priority ${r.priority ?? "routine"} to ${input.priority}`);
      set.priority = input.priority;
    }
    if (input.planReferralDate !== undefined) {
      changed.push(`plan's referral date ${r.planReferralDate ?? "none"} to ${input.planReferralDate ?? "none"}`);
      set.planReferralDate = input.planReferralDate;
    }
    if (input.planAssignedDate !== undefined) {
      changed.push(`plan's assignment date ${r.planAssignedDate ?? "none"} to ${input.planAssignedDate ?? "none"}`);
      set.planAssignedDate = input.planAssignedDate;
    }
    if (input.planFeed !== undefined) {
      changed.push(`sent by the plan as ${r.planFeed ?? "not said"} to ${input.planFeed ?? "not said"}`);
      set.planFeed = input.planFeed;
    }
    const referred = set.planReferralDate !== undefined ? set.planReferralDate : r.planReferralDate;
    const assigned = set.planAssignedDate !== undefined ? set.planAssignedDate : r.planAssignedDate;
    if (referred && assigned && assigned < referred) throw unprocessable("The plan can't have assigned them before it referred them");

    if (Object.keys(set).length > 0) await tx.update(incomingReferrals).set(set).where(eq(incomingReferrals.id, id));
    if (input.lateReason) {
      const answer = (await answersFor(tx, [{ ...r, ...set } as Referral], now)).get(id);
      if (answer?.state !== "missed" && answer?.state !== "late") throw conflict("The first outreach on this referral isn't late");
      await sayWhyLate(tx, id, input.lateReason, actorId);
      // That there is a reason, not the words: they can say something about
      // the person.
      changed.push("reason for late outreach");
    }
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "incoming_referral.changed",
      entityType: "incoming_referral",
      entityId: id,
      detail: changed.join("; "),
    });
  });
}

const forAnswer = {
  id: incomingReferrals.id,
  sourceType: incomingReferrals.sourceType,
  receivedAt: incomingReferrals.receivedAt,
  priority: incomingReferrals.priority,
  status: incomingReferrals.status,
  closeReason: incomingReferrals.closeReason,
  closedAt: incomingReferrals.closedAt,
  lateReason: incomingReferrals.lateReason,
};

/** Tracked referrals behind the open stays of the clients given, with answers. */
export async function onOpenStays(db: Db, participantIds: string[], now = new Date()) {
  if (participantIds.length === 0) return [];
  const rows = await db
    .select({ ...forAnswer, participantId: incomingReferrals.participantId })
    .from(incomingReferrals)
    .innerJoin(episodes, and(eq(episodes.id, incomingReferrals.episodeId), eq(episodes.status, "open")))
    .where(and(trackedOnly, inArray(incomingReferrals.participantId, participantIds)));
  const answers = await answersFor(db, rows, now);
  return rows.map((r) => ({ referralId: r.id, participantId: r.participantId!, ...answers.get(r.id)! }));
}

/**
 * Today's card: everybody a plan referred who nobody has tried to reach yet.
 * The queue, for whoever works it, and clients already admitted, for the
 * people whose clients they are.
 */
export async function firstOutreachDue(
  db: Db,
  reader: { worksQueue: boolean; participantIds: string[] },
  now = new Date(),
): Promise<FirstOutreachRow[]> {
  const own = reader.participantIds.length > 0 ? inArray(incomingReferrals.participantId, reader.participantIds) : sql`false`;
  const queue = reader.worksQueue ? inArray(incomingReferrals.status, ["new", "contacting"]) : sql`false`;
  const rows = await db
    .select({
      ...forAnswer,
      participantId: incomingReferrals.participantId,
      firstName: incomingReferrals.firstName,
      lastName: incomingReferrals.lastName,
      sourceName: incomingReferrals.sourceName,
      workerId: assignments.workerId,
      workerName: users.displayName,
    })
    .from(incomingReferrals)
    .leftJoin(episodes, eq(episodes.id, incomingReferrals.episodeId))
    .leftJoin(assignments, and(eq(assignments.participantId, incomingReferrals.participantId), isNull(assignments.endedAt)))
    .leftJoin(users, eq(users.id, assignments.workerId))
    .where(and(trackedOnly, sql`((${queue}) or (${own} and ${episodes.status} = 'open'))`));
  const answers = await answersFor(db, rows, now);
  return rows
    .flatMap((r): FirstOutreachRow[] => {
      const a = answers.get(r.id)!;
      if (a.state !== "due" && a.state !== "missed") return [];
      return [
        {
          referralId: r.id,
          participantId: r.participantId,
          firstName: r.firstName,
          lastName: r.lastName,
          sourceName: r.sourceName,
          priority: r.priority,
          receivedAt: r.receivedAt!.toISOString(),
          dueAt: a.dueAt,
          state: a.state,
          workerId: r.workerId,
          workerName: r.workerName,
        },
      ];
    })
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
}

const MONTHS_SHOWN = 12;

/**
 * The monthly count for the compliance page, by the month each referral came
 * in, and every late or missed one behind it. `everyone` counts people who
 * aren't clients yet; without it, only the clients given.
 */
export async function compliance(
  db: Db,
  reader: { everyone: boolean; namesQueue: boolean; participantIds: string[] },
  now = new Date(),
): Promise<OutreachCompliance> {
  const thisMonth = todayInOrg(now).slice(0, 7);
  // The first of the month eleven months back.
  let first = `${thisMonth}-01`;
  for (let i = 1; i < MONTHS_SHOWN; i++) first = `${addDays(first, -1).slice(0, 7)}-01`;

  const rows = await db
    .select({
      ...forAnswer,
      participantId: incomingReferrals.participantId,
      firstName: incomingReferrals.firstName,
      lastName: incomingReferrals.lastName,
      clientId: participants.clientId,
      workerName: users.displayName,
    })
    .from(incomingReferrals)
    .leftJoin(participants, eq(participants.id, incomingReferrals.participantId))
    .leftJoin(assignments, and(eq(assignments.participantId, incomingReferrals.participantId), isNull(assignments.endedAt)))
    .leftJoin(users, eq(users.id, assignments.workerId))
    .where(
      and(
        trackedOnly,
        gte(incomingReferrals.receivedAt, orgInstant(first, "00:00")),
        reader.everyone
          ? undefined
          : reader.participantIds.length > 0
            ? inArray(incomingReferrals.participantId, reader.participantIds)
            : sql`false`,
      ),
    );
  const answers = await answersFor(db, rows, now);
  const visible = new Set(reader.participantIds);

  const months = new Map<string, OutreachMonth>();
  const problems: OutreachProblem[] = [];
  for (const r of rows) {
    const a = answers.get(r.id)!;
    const month = todayInOrg(r.receivedAt!).slice(0, 7);
    const m = months.get(month) ?? { month, referrals: 0, onTime: 0, late: 0, missed: 0, due: 0, endedFirst: 0, percentOnTime: null };
    m.referrals += 1;
    m[({ on_time: "onTime", late: "late", missed: "missed", due: "due", ended_first: "endedFirst" } as const)[a.state]] += 1;
    months.set(month, m);
    if (a.state !== "late" && a.state !== "missed") continue;
    const named = reader.namesQueue || (r.participantId !== null && (reader.everyone || visible.has(r.participantId)));
    problems.push({
      referralId: r.id,
      participantId: r.participantId,
      firstName: named ? r.firstName : null,
      lastName: named ? r.lastName : null,
      clientId: r.clientId,
      workerName: r.workerName,
      priority: r.priority,
      receivedAt: r.receivedAt!.toISOString(),
      dueAt: a.dueAt,
      state: a.state,
      firstAt: a.firstAt,
      lateReason: a.lateReason,
    });
  }
  for (const m of months.values()) {
    const answered = m.onTime + m.late + m.missed;
    // Rounded down, so 99.6% never reads as every one of them.
    m.percentOnTime = answered === 0 ? null : Math.floor((m.onTime / answered) * 100);
  }
  return {
    months: [...months.values()].sort((a, b) => b.month.localeCompare(a.month)),
    problems: problems.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)),
  };
}
