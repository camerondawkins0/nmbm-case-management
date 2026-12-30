import type { Db } from "@nmbm/db";
import { configListItems, csAuthorizations, housingServices, notes } from "@nmbm/db";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import {
  CLIENT_CONTACT_METHODS,
  coveringAuthorizations,
  CS_SERVICE_LABELS,
  unitsUsed,
  type ContactResult,
  type CsService,
  type HousingActivity,
  type ServiceContactMethod,
} from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { lockClient } from "../../lib/client-lock.js";
import { followWork } from "../billing/community-supports.js";

// Housing work written as a note (migration 0055). The administrator says
// which note services count as housing work; a note for one says how long
// it took and how it was done, and goes on the housing log under an
// approved authorization that covers its day.
//
// The note is the record and the entry follows it. A note no authorization
// covers yet waits, and "waiting" is worked out from the notes and the
// authorizations: nothing is stored that an approval would have to remember
// to clear.

type NoteRow = typeof notes.$inferSelect;
type Entry = typeof housingServices.$inferSelect;
export type WorkLink = { services: CsService[]; activity: HousingActivity };

export async function workLink(db: Db, serviceId: string | null): Promise<WorkLink | null> {
  if (!serviceId) return null;
  const [row] = await db
    .select({ services: configListItems.housingServices, activity: configListItems.housingActivity })
    .from(configListItems)
    .where(eq(configListItems.id, serviceId));
  return row?.services && row.activity ? { services: row.services, activity: row.activity } : null;
}

// Whether housing work is written as notes here: once one service the
// forms offer counts as it. Before that the housing tab's own form stands.
export async function logsAsNotes(db: Db) {
  const rows = (await db.execute(sql`
    SELECT EXISTS (
      SELECT 1 FROM config_list_items i LEFT JOIN config_list_items p ON p.id = i.parent_id
      WHERE i.housing_services IS NOT NULL AND i.retired_at IS NULL AND p.retired_at IS NULL
    ) AS yes
  `)) as unknown as { yes: boolean }[];
  return rows[0]!.yes;
}

// How long the work took and how it was done, checked against the note
// it's on. `counts`: the note's service is housing work. `required` false
// is for a note from before minutes were asked for: its author can fix a
// typo in it without having to remember how long a visit took in October.
export function noteWork(
  counts: boolean,
  contactResult: ContactResult,
  sent: { workMinutes?: number | null; workMethod?: ServiceContactMethod | null },
  required = true,
): { workMinutes: number | null; workMethod: ServiceContactMethod | null } {
  if (!counts || contactResult === "no_contact") {
    if (contactResult === "on_behalf") throw unprocessable("Only housing work can be done on their behalf. Choose a service that counts as housing work, or another outcome.");
    // Said, not dropped: the form was showing boxes this note can't keep.
    if (sent.workMinutes != null || sent.workMethod != null) {
      throw unprocessable(
        counts ? "A contact that didn't reach them has no minutes to log" : "That service doesn't count as housing work, so it takes no minutes. Reload the page and try again.",
      );
    }
    return { workMinutes: null, workMethod: null };
  }
  const onBehalf = contactResult === "on_behalf";
  if (!onBehalf && !required && sent.workMinutes == null && sent.workMethod == null) return { workMinutes: null, workMethod: null };
  if (sent.workMinutes == null) throw unprocessable("Say how many minutes the housing work took");
  if (onBehalf) {
    if (sent.workMethod && sent.workMethod !== "collateral") throw unprocessable("Work done on their behalf is without the client, not in person, by phone or by video with them");
    return { workMinutes: sent.workMinutes, workMethod: "collateral" };
  }
  if (!sent.workMethod || !(CLIENT_CONTACT_METHODS as readonly string[]).includes(sent.workMethod)) {
    throw unprocessable("Say whether you reached them in person, by phone or by video");
  }
  return { workMinutes: sent.workMinutes, workMethod: sent.workMethod };
}

async function liveEntry(t: Db, noteId: string) {
  const [row] = await t.select().from(housingServices).where(and(eq(housingServices.noteId, noteId), isNull(housingServices.voidedAt)));
  return row ?? null;
}

async function authorizationsOf(t: Db, participantId: string) {
  return t.select().from(csAuthorizations).where(eq(csAuthorizations.participantId, participantId));
}

async function voidEntry(t: Db, entry: Entry, reason: string, actorId: string) {
  // Its billing first, which refuses if the plan was sent it.
  const { billingVoided } = await followWork(t, entry.id, null, actorId);
  await t.update(housingServices).set({ voidedAt: new Date(), voidedById: actorId, voidReason: reason }).where(eq(housingServices.id, entry.id));
  await writeAudit(t, { actorUserId: actorId, action: "housing.service_voided", entityType: "participant", entityId: entry.participantId, detail: reason });
  return billingVoided;
}

export type LogResult = {
  // On the log, waiting for an authorization, or nothing to do with it.
  state: "logged" | "waiting" | null;
  authorizationNumber: string | null;
  service: CsService | null;
  overAuthorized: boolean;
  billingVoided: boolean;
};
const nothing: LogResult = { state: null, authorizationNumber: null, service: null, overAuthorized: false, billingVoided: false };

// Puts the housing log in step with a note: on it, moved, corrected, or
// off it. Called inside the transaction that changed the note, the
// authorization or the service, with the client's row held (lockClient).
//
// - `authorizationId`: the one its author chose.
// - `ask`: refuse when two cover the day, for the author to choose. Where
//   nobody is there to ask, the one that runs out first takes it.
// - `serviceChanged`: the author moved the note to another service, so what
//   the entry was logged as no longer holds.
export async function syncHousingLog(
  t: Db,
  note: NoteRow,
  actorId: string,
  opts: { authorizationId?: string | null; ask?: boolean; serviceChanged?: boolean; whyOff?: string } = {},
): Promise<LogResult> {
  const entry = await liveEntry(t, note.id);
  const { workMinutes, workMethod } = note;
  if (workMinutes === null || workMethod === null) {
    return { ...nothing, billingVoided: entry ? await voidEntry(t, entry, "Its note no longer records housing work", actorId) : false };
  }
  if (note.housingOffAt) return nothing;

  const link = await workLink(t, note.serviceId);
  const auths = await authorizationsOf(t, note.participantId);
  // What it was logged as stands while the note keeps its service, though
  // the administrator has since changed what that service counts as: a
  // setting changed today doesn't rewrite work done in the fall.
  const kept = entry && !opts.serviceChanged ? auths.find((a) => a.id === entry.authorizationId) : undefined;
  const services = [...new Set([...(link?.services ?? []), ...(kept ? [kept.service] : [])])];
  const activity = kept ? entry!.activity : link?.activity;
  if (!activity) {
    return { ...nothing, billingVoided: entry ? await voidEntry(t, entry, "Its note no longer records housing work", actorId) : false };
  }

  const covering = coveringAuthorizations(auths, { episodeId: note.episodeId, serviceDate: note.serviceDate, services });
  const chosen = opts.authorizationId ? covering.find((a) => a.id === opts.authorizationId) : undefined;
  if (opts.authorizationId && !chosen) throw unprocessable(`That authorization doesn't cover this work on ${note.serviceDate}. Choose another, or leave it out.`);
  const auth =
    chosen ??
    covering.find((a) => a.id === entry?.authorizationId) ??
    (covering.length > 1 && opts.ask ? undefined : covering[0]);
  if (!auth) {
    if (covering.length > 0) throw unprocessable("More than one authorization covers that day. Choose which one this work goes on.");
    const billingVoided = entry ? await voidEntry(t, entry, opts.whyOff ?? "No approved authorization covers its date", actorId) : false;
    return { ...nothing, state: "waiting", billingVoided };
  }

  const values = { authorizationId: auth.id, serviceDate: note.serviceDate, minutes: workMinutes, activity, contactMethod: workMethod };
  let billingVoided = false;
  if (!entry) {
    await t.insert(housingServices).values({ ...values, participantId: note.participantId, episodeId: note.episodeId, noteId: note.id, authorId: note.authorId });
    await writeAudit(t, {
      actorUserId: actorId,
      action: "housing.service_logged",
      entityType: "participant",
      entityId: note.participantId,
      detail: `${CS_SERVICE_LABELS[auth.service]}, ${workMinutes} min on ${note.serviceDate}, from a note`,
    });
  } else if ((Object.keys(values) as (keyof typeof values)[]).some((k) => values[k] !== entry[k])) {
    ({ billingVoided } = await followWork(t, entry.id, values, actorId));
    await writeAudit(t, {
      actorUserId: actorId,
      action: "housing.service_changed",
      entityType: "participant",
      entityId: note.participantId,
      detail: `Was ${entry.minutes} min on ${entry.serviceDate}, now ${workMinutes} min on ${note.serviceDate}${entry.authorizationId === auth.id ? "" : `, under ${CS_SERVICE_LABELS[auth.service]} ${auth.authorizationNumber ?? ""}`.trimEnd()}`,
    });
  }
  return {
    state: "logged",
    authorizationNumber: auth.authorizationNumber,
    service: auth.service,
    overAuthorized: await overAuthorized(t, auth),
    billingVoided,
  };
}

// Over the authorized units: still logged, because the work happened, but
// said, so somebody asks the plan for more before it's billed.
export async function overAuthorized(db: Db, auth: typeof csAuthorizations.$inferSelect) {
  if (!auth.unitType || !auth.unitsAuthorized) return false;
  const entries = await db
    .select({ serviceDate: housingServices.serviceDate, minutes: housingServices.minutes })
    .from(housingServices)
    .where(and(eq(housingServices.authorizationId, auth.id), isNull(housingServices.voidedAt)));
  return unitsUsed(auth.unitType, entries) > auth.unitsAuthorized;
}

const waitingRows = (db: Db, where: ReturnType<typeof sql>) =>
  db
    .select({ note: notes })
    .from(notes)
    .innerJoin(configListItems, eq(configListItems.id, notes.serviceId))
    .where(
      and(
        isNotNull(notes.workMinutes),
        isNull(notes.housingOffAt),
        isNotNull(configListItems.housingServices),
        sql`not exists (select 1 from "housing_services" hs where hs.note_id = "notes"."id" and hs.voided_at is null)`,
        where,
      ),
    )
    .orderBy(notes.serviceDate, notes.createdAt);

// A plan approved an authorization: the notes that were waiting for it go
// on the log, whoever wrote them and however long ago. Returns how many.
export async function logWaitingUnder(t: Db, auth: typeof csAuthorizations.$inferSelect, actorId: string) {
  let logged = 0;
  for (const { note } of await waitingRows(t, sql`"notes"."episode_id" = ${auth.episodeId}::uuid`)) {
    if ((await syncHousingLog(t, note, actorId)).state === "logged") logged++;
  }
  return logged;
}

// A service was marked as housing work, or marked differently: notes for it
// that already say how long they took may have somewhere to go. One client
// at a time, each its own transaction, so no client is held while the
// others are gone through.
export async function logWaitingFor(db: Db, serviceId: string, actorId: string) {
  const people = new Set((await waitingRows(db, sql`"notes"."service_id" = ${serviceId}::uuid`)).map((r) => r.note.participantId));
  for (const participantId of people) {
    await db.transaction(async (raw) => {
      const t = raw as unknown as Db;
      await lockClient(t, participantId);
      const rows = await waitingRows(t, sql`"notes"."service_id" = ${serviceId}::uuid and "notes"."participant_id" = ${participantId}::uuid`);
      for (const { note } of rows) await syncHousingLog(t, note, actorId);
    });
  }
}

// An authorization was ended or voided from under these entries: each goes
// to another that covers its day, or back to waiting.
export async function rehome(t: Db, entries: Entry[], actorId: string, why: string) {
  for (const e of entries) {
    const [note] = await t.select().from(notes).where(eq(notes.id, e.noteId!));
    await syncHousingLog(t, note!, actorId, { whyOff: why });
  }
}

async function lockNote(t: Db, id: string) {
  const [note] = await t.select().from(notes).where(eq(notes.id, id)).for("no key update");
  if (!note) throw notFound("Note not found");
  await lockClient(t, note.participantId);
  return note;
}

// Somebody decided this isn't housing work to report. Kept on the note with
// who and why, and it isn't put back by the next approval.
export async function takeOffLog(db: Db, noteId: string, reason: string, actorId: string) {
  return db.transaction(async (raw) => {
    const t = raw as unknown as Db;
    const note = await lockNote(t, noteId);
    if (note.workMinutes === null) throw conflict("This note isn't housing work");
    if (note.housingOffAt) throw conflict("Already taken off the housing log");
    const entry = await liveEntry(t, noteId);
    if (entry) {
      await assertUnbilled(t, entry.id);
      await voidEntry(t, entry, reason, actorId);
    }
    await t.update(notes).set({ housingOffAt: new Date(), housingOffById: actorId, housingOffReason: reason }).where(eq(notes.id, noteId));
    await writeAudit(t, { actorUserId: actorId, action: "housing.note_taken_off", entityType: "note", entityId: noteId, detail: reason });
    return { ok: true };
  });
}

export async function putBackOnLog(db: Db, noteId: string, actorId: string) {
  return db.transaction(async (raw) => {
    const t = raw as unknown as Db;
    const note = await lockNote(t, noteId);
    if (!note.housingOffAt) throw conflict("It hasn't been taken off the housing log");
    if (!(await workLink(t, note.serviceId))) throw conflict("Its service no longer counts as housing work, so there's no log to put it back on");
    const [row] = await t
      .update(notes)
      .set({ housingOffAt: null, housingOffById: null, housingOffReason: null })
      .where(eq(notes.id, noteId))
      .returning();
    await writeAudit(t, { actorUserId: actorId, action: "housing.note_put_back", entityType: "note", entityId: noteId });
    return syncHousingLog(t, row!, actorId);
  });
}

// Billed work stays as billed: the plan may have been sent it. Void the
// billing first, which says why.
export async function assertUnbilled(t: Db, housingServiceId: string) {
  const billed = (await t.execute(sql`
    SELECT count(*)::int AS n FROM cs_billing_lines WHERE housing_service_id = ${housingServiceId}::uuid AND voided_at IS NULL
  `)) as unknown as { n: number }[];
  if (billed[0]!.n > 0) throw conflict("This is billed. Void its billing first, then this");
}
