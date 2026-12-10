import type { Db } from "@nmbm/db";
import {
  configListItems,
  episodes,
  housingBedOutages,
  housingBeds,
  housingMonthNotes,
  housingRooms,
  housingSites,
  housingStayFollowUps,
  housingStayReviews,
  housingStays,
  participants,
  users,
} from "@nmbm/db";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  HOUSING_BED_TYPE_LABELS,
  daysBetween,
  followUpScheduleAfterExit,
  monthlyUtilization,
  nightsWithin,
  quarterlyUtilization,
  reviewName,
  reviewSchedule,
  todayInOrg,
  type ConfigListKey,
  type ExitOutcomeCount,
  type housingBedCreateSchema,
  type housingBedUpdateSchema,
  type housingFollowUpSchema,
  type housingMonthNoteSchema,
  type housingOutageCreateSchema,
  type housingReviewSchema,
  type housingRoomCreateSchema,
  type housingRoomUpdateSchema,
  type housingSiteSchema,
  type housingSiteUpdateSchema,
  type housingStayAdmitSchema,
  type housingStayExitSchema,
  type housingStayUpdateSchema,
} from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { toCsv } from "../../lib/csv.js";

// Interim housing: the bed board, ported from the WSL system's Dante's
// Place. What's NMBM's own: every name on the board, the placements list
// and the due lists is limited to the clients the person looking can see
// (U5) — a bed somebody else's client is in reads as taken, with nobody
// named; reviews and calls are derived from the dates rather than stored
// ahead (hard rule 9); a placement entered in error is voided, never
// deleted; and the dropdowns and exit outcomes are Settings lists.

type In<T extends z.ZodTypeAny> = z.infer<T>;
type Visible = Set<string> | "all";
const sees = (visible: Visible, participantId: string) => visible === "all" || visible.has(participantId);
const isUniqueViolation = (e: unknown) => (e as { code?: string }).code === "23505";
const voidFields = (actorId: string, reason: string) => ({ voidedAt: new Date(), voidedById: actorId, voidReason: reason });

/* ------------------------------------------------------------------ *
 * Finding things. A placement out of reach answers exactly as a missing
 * one, in the words the routes use.
 * ------------------------------------------------------------------ */

export async function findSite(db: Db, id: string) {
  const [row] = await db.select().from(housingSites).where(eq(housingSites.id, id));
  if (!row) throw notFound("House not found");
  return row;
}
export async function findRoom(db: Db, id: string) {
  const [row] = await db.select().from(housingRooms).where(eq(housingRooms.id, id));
  if (!row) throw notFound("Room not found");
  return row;
}
export async function findBed(db: Db, id: string) {
  const [row] = await db
    .select({ bed: housingBeds, room: housingRooms })
    .from(housingBeds)
    .innerJoin(housingRooms, eq(housingRooms.id, housingBeds.roomId))
    .where(eq(housingBeds.id, id));
  if (!row) throw notFound("Bed not found");
  return row;
}
export async function findStay(db: Db, id: string) {
  const [row] = await db.select().from(housingStays).where(eq(housingStays.id, id));
  if (!row) throw notFound("Placement not found");
  return row;
}
export async function findOutage(db: Db, id: string) {
  const [row] = await db.select().from(housingBedOutages).where(eq(housingBedOutages.id, id));
  if (!row) throw notFound("Outage not found");
  return row;
}
export async function findReview(db: Db, id: string) {
  const [row] = await db.select().from(housingStayReviews).where(eq(housingStayReviews.id, id));
  if (!row) throw notFound("Review not found");
  return row;
}
export async function findFollowUp(db: Db, id: string) {
  const [row] = await db.select().from(housingStayFollowUps).where(eq(housingStayFollowUps.id, id));
  if (!row) throw notFound("Follow-up not found");
  return row;
}

function notInFuture(day: string, what: string) {
  if (day > todayInOrg()) throw unprocessable(`${what} can't be in the future`);
}

// An item from one of the housing Settings lists, current. A retired one
// stays on the placements that already name it but can't be chosen anew.
async function assertListItem(db: Db, key: ConfigListKey, id: string | null | undefined, what: string, current?: string | null) {
  if (!id || id === current) return;
  const [row] = await db
    .select({ listKey: configListItems.listKey, retiredAt: configListItems.retiredAt })
    .from(configListItems)
    .where(eq(configListItems.id, id));
  if (!row || row.listKey !== key) throw unprocessable(`Choose one of the ${what}`);
  if (row.retiredAt) throw unprocessable(`That ${what.replace(/s$/, "")} has been retired. Choose a current one.`);
}
async function assertPlacementLists(
  db: Db,
  input: { agreementId?: string | null; referralSourceId?: string | null; targetPopulationId?: string | null },
  current?: { agreementId: string | null; referralSourceId: string | null; targetPopulationId: string | null },
) {
  await assertListItem(db, "housing_agreements", input.agreementId, "housing agreements", current?.agreementId);
  await assertListItem(db, "housing_referral_sources", input.referralSourceId, "housing referral sources", current?.referralSourceId);
  await assertListItem(db, "housing_target_populations", input.targetPopulationId, "housing target populations", current?.targetPopulationId);
}

/* ------------------------------------------------------------------ *
 * Two people can't sleep in one bed.
 *
 * The database refuses two open placements on a bed, but that alone
 * would let a backdated one slot into a span another already covers, and
 * backdating is the normal case. Two spans overlap when each starts
 * before the other ends, an open end running forever. The exit day isn't
 * a night, so one ending on the 9th and one starting on the 9th don't
 * overlap — the same convention the figures use.
 * ------------------------------------------------------------------ */

async function assertBedFree(db: Db, bedId: string, entryDate: string, exitDate: string | null, ignoreStayId?: string) {
  const clash = await db.execute<{ entry_date: string; exit_date: string | null }>(sql`
    select s.entry_date::text, s.exit_date::text
    from "housing_stays" s
    where s.bed_id = ${bedId}
      and s.voided_at is null
      and (${ignoreStayId ?? null}::uuid is null or s.id <> ${ignoreStayId ?? null}::uuid)
      and s.entry_date < coalesce(${exitDate}::date, 'infinity'::date)
      and coalesce(s.exit_date, 'infinity'::date) > ${entryDate}::date
    limit 1
  `);
  const row = clash[0];
  // Who is in it isn't said: they may be on somebody else's caseload.
  if (row) {
    throw conflict(`That bed is taken from ${row.entry_date}${row.exit_date ? ` to ${row.exit_date}` : " onward"}.`);
  }
}

// A bed out of service on the day somebody would move in isn't a place
// to put them.
async function assertBedInService(db: Db, bedId: string, onDay: string) {
  const [down] = await db
    .select({ id: housingBedOutages.id })
    .from(housingBedOutages)
    .where(
      and(
        eq(housingBedOutages.bedId, bedId),
        isNull(housingBedOutages.voidedAt),
        sql`${housingBedOutages.startsOn} <= ${onDay}`,
        sql`(${housingBedOutages.endsOn} is null or ${housingBedOutages.endsOn} > ${onDay})`,
      ),
    )
    .limit(1);
  if (down) throw conflict("That bed is out of service then. End the outage first, or choose another bed.");
}

/* ------------------------------------------------------------------ *
 * The house: sites, rooms, beds, outages.
 * ------------------------------------------------------------------ */

export async function listSites(db: Db) {
  return db.select().from(housingSites).orderBy(asc(housingSites.name));
}

export async function addSite(db: Db, input: In<typeof housingSiteSchema>, actorId: string) {
  try {
    const [row] = await db.insert(housingSites).values({ name: input.name, createdById: actorId }).returning();
    await writeAudit(db, { actorUserId: actorId, action: "housing.site_added", entityType: "housing_site", entityId: row.id, detail: row.name });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict(`There's already a house called "${input.name}"`);
    throw e;
  }
}

export async function updateSite(db: Db, id: string, input: In<typeof housingSiteUpdateSchema>, actorId: string) {
  const site = await findSite(db, id);
  if (input.active === false) {
    const [open] = await db.execute<{ n: number }>(sql`
      select count(*)::int as n from "housing_stays" s
      join "housing_beds" b on b.id = s.bed_id
      join "housing_rooms" r on r.id = b.room_id
      where r.site_id = ${id} and s.exit_date is null and s.voided_at is null
    `);
    if (open.n > 0) throw conflict("Somebody is living there. Move them out or elsewhere before retiring the house.");
  }
  try {
    const [row] = await db.update(housingSites).set(input).where(eq(housingSites.id, id)).returning();
    await writeAudit(db, {
      actorUserId: actorId,
      action: "housing.site_changed",
      entityType: "housing_site",
      entityId: id,
      detail: [
        input.name !== undefined && input.name !== site.name ? `renamed "${site.name}" to "${input.name}"` : null,
        input.active !== undefined && input.active !== site.active ? (input.active ? "brought back" : "retired") : null,
      ]
        .filter(Boolean)
        .join("; ") || "no change",
    });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict(`There's already a house called "${input.name}"`);
    throw e;
  }
}

export async function addRoom(db: Db, input: In<typeof housingRoomCreateSchema>, actorId: string) {
  const site = await findSite(db, input.siteId);
  if (!site.active) throw conflict("That house is retired. Bring it back before adding rooms.");
  const labels = input.bedLabels.map((l) => l.toLowerCase());
  if (new Set(labels).size !== labels.length) throw unprocessable("Two beds in a room can't share a label");
  try {
    return await db.transaction(async (raw) => {
      const tx = raw as unknown as Db;
      const [{ last }] = await tx
        .select({ last: sql<number | null>`max(${housingRooms.sortOrder})` })
        .from(housingRooms)
        .where(eq(housingRooms.siteId, site.id));
      const [room] = await tx
        .insert(housingRooms)
        .values({ siteId: site.id, name: input.name, monthlyRent: input.monthlyRent ?? null, sortOrder: (last ?? 0) + 1 })
        .returning();
      await tx.insert(housingBeds).values(input.bedLabels.map((label, i) => ({ roomId: room.id, label, bedType: input.bedType, sortOrder: i })));
      await writeAudit(tx, {
        actorUserId: actorId,
        action: "housing.room_added",
        entityType: "housing_room",
        entityId: room.id,
        detail: `${site.name}, room ${room.name}, ${HOUSING_BED_TYPE_LABELS[input.bedType].toLowerCase()} beds ${input.bedLabels.join(", ")}${room.monthlyRent ? `, ${room.monthlyRent} a month` : ""}`,
      });
      return room;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict(`${site.name} already has a room called "${input.name}"`);
    throw e;
  }
}

// Changing a room's rate changes what the next person in is offered. It
// deliberately doesn't reach anybody already living there.
export async function updateRoom(db: Db, id: string, input: In<typeof housingRoomUpdateSchema>, actorId: string) {
  const room = await findRoom(db, id);
  if (input.active === false) {
    const [open] = await db.execute<{ n: number }>(sql`
      select count(*)::int as n from "housing_stays" s join "housing_beds" b on b.id = s.bed_id
      where b.room_id = ${id} and s.exit_date is null and s.voided_at is null
    `);
    if (open.n > 0) throw conflict("Somebody is living in that room. Move them or record their exit before retiring it.");
  }
  try {
    return await db.transaction(async (raw) => {
      const tx = raw as unknown as Db;
      const { bedType, ...roomColumns } = input;
      const [row] = Object.values(roomColumns).some((v) => v !== undefined)
        ? await tx
            .update(housingRooms)
            .set({
              ...(input.name !== undefined ? { name: input.name } : {}),
              ...(input.monthlyRent !== undefined ? { monthlyRent: input.monthlyRent ?? null } : {}),
              ...(input.active !== undefined ? { active: input.active } : {}),
            })
            .where(eq(housingRooms.id, id))
            .returning()
        : [room];
      // Every bed in use, at once: the commonest case is a whole room that's
      // one kind. Retired beds keep what they were.
      let retyped: string[] = [];
      if (bedType !== undefined) {
        const beds = await tx
          .update(housingBeds)
          .set({ bedType })
          .where(and(eq(housingBeds.roomId, id), eq(housingBeds.active, true), sql`${housingBeds.bedType} <> ${bedType}`))
          .returning({ id: housingBeds.id, label: housingBeds.label });
        retyped = beds.map((b) => b.label);
        await retypeCurrentPlacements(tx, beds.map((b) => b.id), bedType);
      }
      const changes = [
        input.name !== undefined && input.name !== room.name ? `renamed "${room.name}" to "${input.name}"` : null,
        input.monthlyRent !== undefined && (input.monthlyRent ?? null) !== room.monthlyRent
          ? `rate was ${room.monthlyRent ?? "not set"}, now ${row.monthlyRent ?? "not set"}`
          : null,
        input.active !== undefined && input.active !== room.active ? (input.active ? "brought back" : "retired") : null,
        retyped.length ? `beds ${retyped.join(", ")} now ${HOUSING_BED_TYPE_LABELS[bedType!].toLowerCase()}` : null,
      ].filter(Boolean);
      await writeAudit(tx, { actorUserId: actorId, action: "housing.room_changed", entityType: "housing_room", entityId: id, detail: changes.join("; ") || "no change" });
      return row;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict(`That house already has a room called "${input.name}"`);
    throw e;
  }
}

export async function addBed(db: Db, roomId: string, input: In<typeof housingBedCreateSchema>, actorId: string) {
  const room = await findRoom(db, roomId);
  const [{ last }] = await db
    .select({ last: sql<number | null>`max(${housingBeds.sortOrder})` })
    .from(housingBeds)
    .where(eq(housingBeds.roomId, roomId));
  try {
    const [bed] = await db.insert(housingBeds).values({ roomId, label: input.label, bedType: input.bedType, sortOrder: (last ?? -1) + 1 }).returning();
    await writeAudit(db, {
      actorUserId: actorId,
      action: "housing.bed_added",
      entityType: "housing_bed",
      entityId: bed.id,
      detail: `room ${room.name}, ${HOUSING_BED_TYPE_LABELS[bed.bedType].toLowerCase()} bed ${bed.label}`,
    });
    return bed;
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict(`Room ${room.name} already has a bed "${input.label}"`);
    throw e;
  }
}

// Retiring a bed with somebody in it would drop them off the board while
// their placement carried on counting nights.
export async function updateBed(db: Db, id: string, input: In<typeof housingBedUpdateSchema>, actorId: string) {
  const { bed, room } = await findBed(db, id);
  if (input.active === false) {
    const [open] = await db
      .select({ id: housingStays.id })
      .from(housingStays)
      .where(and(eq(housingStays.bedId, id), isNull(housingStays.exitDate), isNull(housingStays.voidedAt)))
      .limit(1);
    if (open) throw conflict("Somebody is in that bed. Move them or record their exit before retiring it.");
  }
  try {
    return await db.transaction(async (raw) => {
      const tx = raw as unknown as Db;
      const [row] = await tx.update(housingBeds).set(input).where(eq(housingBeds.id, id)).returning();
      const retyped = input.bedType !== undefined && input.bedType !== bed.bedType;
      if (retyped) await retypeCurrentPlacements(tx, [id], input.bedType!);
      const changes = [
        input.label !== undefined && input.label !== bed.label ? `relabeled ${bed.label} to ${input.label}` : null,
        input.active !== undefined && input.active !== bed.active ? (input.active ? "brought back" : "retired") : null,
        retyped ? `was ${HOUSING_BED_TYPE_LABELS[bed.bedType].toLowerCase()}, now ${HOUSING_BED_TYPE_LABELS[input.bedType!].toLowerCase()}` : null,
      ].filter(Boolean);
      await writeAudit(tx, { actorUserId: actorId, action: "housing.bed_changed", entityType: "housing_bed", entityId: id, detail: `room ${room.name}: ${changes.join("; ") || "no change"}` });
      return row;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict(`Room ${room.name} already has a bed "${input.label}"`);
    throw e;
  }
}

// Whoever is in a bed now is in a bed of its new kind from now on; a stay
// that's over keeps the kind it had, so last quarter's figures don't move.
async function retypeCurrentPlacements(db: Db, bedIds: string[], bedType: (typeof housingBeds.$inferSelect)["bedType"]) {
  if (!bedIds.length) return;
  await db
    .update(housingStays)
    .set({ bedType, updatedAt: new Date() })
    .where(and(inArray(housingStays.bedId, bedIds), isNull(housingStays.exitDate), isNull(housingStays.voidedAt)));
}

export async function addOutage(db: Db, bedId: string, input: In<typeof housingOutageCreateSchema>, actorId: string) {
  const { bed, room } = await findBed(db, bedId);
  const [row] = await db
    .insert(housingBedOutages)
    .values({ bedId, startsOn: input.startsOn, endsOn: input.endsOn ?? null, reason: input.reason ?? null, recordedById: actorId })
    .returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "housing.outage_recorded",
    entityType: "housing_bed",
    entityId: bedId,
    detail: `${room.name}${bed.label} out from ${input.startsOn}${input.endsOn ? ` to ${input.endsOn}` : ""}`,
  });
  return row;
}

export async function endOutage(db: Db, id: string, endsOn: string, actorId: string) {
  const outage = await findOutage(db, id);
  if (outage.voidedAt) throw conflict("That outage was voided");
  if (endsOn < outage.startsOn) throw unprocessable("An outage can't end before it starts");
  const [row] = await db.update(housingBedOutages).set({ endsOn }).where(eq(housingBedOutages.id, id)).returning();
  await writeAudit(db, { actorUserId: actorId, action: "housing.outage_ended", entityType: "housing_bed", entityId: outage.bedId, detail: `back on ${endsOn}` });
  return row;
}

export async function voidOutage(db: Db, id: string, reason: string, actorId: string) {
  const outage = await findOutage(db, id);
  if (outage.voidedAt) throw conflict("Already voided");
  const [row] = await db.update(housingBedOutages).set(voidFields(actorId, reason)).where(eq(housingBedOutages.id, id)).returning();
  await writeAudit(db, { actorUserId: actorId, action: "housing.outage_voided", entityType: "housing_bed", entityId: outage.bedId, detail: reason });
  return row;
}

// The house as set up, retired rooms and beds included, with each bed's
// outages that haven't ended.
export async function setup(db: Db, siteId: string) {
  const site = await findSite(db, siteId);
  const rooms = await db.select().from(housingRooms).where(eq(housingRooms.siteId, siteId)).orderBy(asc(housingRooms.sortOrder), asc(housingRooms.name));
  const roomIds = rooms.map((r) => r.id);
  const beds = roomIds.length
    ? await db.select().from(housingBeds).where(inArray(housingBeds.roomId, roomIds)).orderBy(asc(housingBeds.sortOrder), asc(housingBeds.label))
    : [];
  const bedIds = beds.map((b) => b.id);
  const today = todayInOrg();
  const outages = bedIds.length
    ? await db
        .select()
        .from(housingBedOutages)
        .where(
          and(
            inArray(housingBedOutages.bedId, bedIds),
            isNull(housingBedOutages.voidedAt),
            sql`(${housingBedOutages.endsOn} is null or ${housingBedOutages.endsOn} > ${today})`,
          ),
        )
        .orderBy(asc(housingBedOutages.startsOn))
    : [];
  return {
    site,
    rooms: rooms.map((r) => ({
      ...r,
      beds: beds.filter((b) => b.roomId === r.id).map((b) => ({ ...b, outages: outages.filter((o) => o.bedId === b.id) })),
    })),
  };
}

/* ------------------------------------------------------------------ *
 * Placements.
 * ------------------------------------------------------------------ */

async function roomRateFor(db: Db, bedId: string) {
  return (await findBed(db, bedId)).room.monthlyRent;
}

export async function admit(db: Db, input: In<typeof housingStayAdmitSchema>, actorId: string) {
  const { bed, room } = await findBed(db, input.bedId);
  if (!bed.active || !room.active) throw conflict("That bed has been retired.");
  const site = await findSite(db, room.siteId);
  if (!site.active) throw conflict("That house has been retired.");
  notInFuture(input.entryDate, "The move-in date");
  // Only somebody NMBM are working with now: a former client is readmitted
  // first, so their placement sits inside a stay with NMBM.
  const [open] = await db
    .select({ id: episodes.id })
    .from(episodes)
    .where(and(eq(episodes.participantId, input.participantId), eq(episodes.status, "open")));
  if (!open) throw conflict("This client isn't enrolled now. Readmit them before placing them in a bed.");
  await assertPlacementLists(db, input);

  // Left out, the room's rate is used. An explicit null is an answer —
  // "this one pays nothing recorded" — and reading the room's rate over it
  // would replace a decision with a number nobody typed.
  const monthlyRent = input.monthlyRent !== undefined ? input.monthlyRent ?? null : room.monthlyRent;

  try {
    return await db.transaction(async (raw) => {
      const tx = raw as unknown as Db;
      // Held for the length of the check and the insert, so two people
      // placing somebody in the same bed at once can't both see it free.
      await tx.execute(sql`select id from "housing_beds" where id = ${bed.id} for update`);
      await assertBedFree(tx, bed.id, input.entryDate, null);
      await assertBedInService(tx, bed.id, input.entryDate);
      const [stay] = await tx
        .insert(housingStays)
        .values({
          bedId: bed.id,
          participantId: input.participantId,
          entryDate: input.entryDate,
          bedType: bed.bedType,
          monthlyRent,
          agreementId: input.agreementId ?? null,
          referralSourceId: input.referralSourceId ?? null,
          targetPopulationId: input.targetPopulationId ?? null,
          enrolledInEducation: input.enrolledInEducation ?? null,
          servicePlanCompleted: input.servicePlanCompleted ?? null,
          notes: input.notes ?? null,
          recordedById: actorId,
        })
        .returning();
      await writeAudit(tx, {
        actorUserId: actorId,
        action: "housing.placed",
        entityType: "participant",
        entityId: input.participantId,
        detail: `${site.name}, ${room.name}${bed.label} (${HOUSING_BED_TYPE_LABELS[bed.bedType].toLowerCase()}) from ${input.entryDate}, rent ${monthlyRent ?? "not set"}`,
      });
      return stay;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict("This client is already placed in a bed. Move them, or record their exit first.");
    throw e;
  }
}

export async function updateStay(db: Db, id: string, input: In<typeof housingStayUpdateSchema>, actorId: string) {
  const stay = await findStay(db, id);
  if (stay.voidedAt) throw conflict("That placement was voided");
  if (input.state !== undefined && stay.exitDate) throw conflict("They've left. A placement that's ended can't be held.");
  await assertPlacementLists(db, input, stay);
  if (input.entryDate !== undefined) {
    notInFuture(input.entryDate, "The move-in date");
    if (stay.exitDate && stay.exitDate < input.entryDate) throw unprocessable("A placement can't end before it begins");
    await assertBedFree(db, stay.bedId, input.entryDate, stay.exitDate, id);
  }
  const set = {
    ...(input.entryDate !== undefined ? { entryDate: input.entryDate } : {}),
    ...(input.monthlyRent !== undefined ? { monthlyRent: input.monthlyRent ?? null } : {}),
    ...(input.state !== undefined ? { state: input.state } : {}),
    ...(input.agreementId !== undefined ? { agreementId: input.agreementId ?? null } : {}),
    ...(input.referralSourceId !== undefined ? { referralSourceId: input.referralSourceId ?? null } : {}),
    ...(input.targetPopulationId !== undefined ? { targetPopulationId: input.targetPopulationId ?? null } : {}),
    ...(input.enrolledInEducation !== undefined ? { enrolledInEducation: input.enrolledInEducation ?? null } : {}),
    ...(input.servicePlanCompleted !== undefined ? { servicePlanCompleted: input.servicePlanCompleted ?? null } : {}),
    ...(input.notes !== undefined ? { notes: input.notes ?? null } : {}),
  };
  const [row] = await db
    .update(housingStays)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(housingStays.id, id))
    .returning();
  // The rent is the field most likely to be changed rather than corrected,
  // so the trail says what it was: "what were they paying before" has to be
  // answerable from the audit line alone. Field names only otherwise.
  const said = Object.keys(set).map((k) => {
    if (k === "monthlyRent") return `rent was ${stay.monthlyRent ?? "not set"}, now ${row.monthlyRent ?? "not set"}`;
    if (k === "entryDate") return `move-in was ${stay.entryDate}, now ${row.entryDate}`;
    if (k === "state") return row.state === "on_hold" ? "bed held" : "back in residence";
    return k;
  });
  await writeAudit(db, { actorUserId: actorId, action: "housing.placement_changed", entityType: "participant", entityId: stay.participantId, detail: said.join("; ") });
  return row;
}

// Recording the exit closes the placement and starts the follow-up clock.
export async function exitStay(db: Db, id: string, input: In<typeof housingStayExitSchema>, actorId: string) {
  const stay = await findStay(db, id);
  if (stay.voidedAt) throw conflict("That placement was voided");
  if (stay.exitDate) throw conflict("Their exit is already recorded.");
  if (input.exitDate < stay.entryDate) throw unprocessable("A placement can't end before it begins");
  notInFuture(input.exitDate, "The move-out date");
  const [outcome] = await db.select().from(configListItems).where(eq(configListItems.id, input.exitOutcomeId));
  if (!outcome || outcome.listKey !== "housing_exit_outcomes") throw unprocessable("Choose one of the housing exit outcomes");
  if (outcome.retiredAt) throw unprocessable(`"${outcome.label}" has been retired. Choose a current outcome.`);
  const [row] = await db
    .update(housingStays)
    .set({
      exitDate: input.exitDate,
      exitOutcomeId: outcome.id,
      state: input.terminated ? "terminated" : "active",
      vacancyReason: input.vacancyReason ?? stay.vacancyReason,
      updatedAt: new Date(),
    })
    .where(eq(housingStays.id, id))
    .returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "housing.exited",
    entityType: "participant",
    entityId: stay.participantId,
    detail: `left ${input.exitDate}: ${outcome.label}${input.terminated ? ", agreement terminated" : ""}`,
  });
  return row;
}

// Moving somebody to another bed. The placement follows them rather than
// being split in two, so the move-in date the reviews count from, and
// their nights, are unchanged. As in the WSL board, the new bed has to be
// free for the whole placement, since the placement now names it.
export async function moveStay(db: Db, id: string, bedId: string, actorId: string) {
  const stay = await findStay(db, id);
  if (stay.voidedAt) throw conflict("That placement was voided");
  if (stay.exitDate) throw conflict("They've left; there's nobody to move.");
  if (stay.bedId === bedId) return stay;
  const from = await findBed(db, stay.bedId);
  const to = await findBed(db, bedId);
  if (!to.bed.active || !to.room.active) throw conflict("That bed has been retired.");
  if (to.room.siteId !== from.room.siteId) throw unprocessable("A move is within a house. To another house, record the exit and place them there.");
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    await tx.execute(sql`select id from "housing_beds" where id = ${bedId} for update`);
    await assertBedFree(tx, bedId, stay.entryDate, null, id);
    await assertBedInService(tx, bedId, todayInOrg());
    // The stay is the new bed's kind from here: a move keeps the dates, and
    // a stay is one kind of placement.
    const [row] = await tx.update(housingStays).set({ bedId, bedType: to.bed.bedType, updatedAt: new Date() }).where(eq(housingStays.id, id)).returning();
    const kind = (b: typeof to.bed) => HOUSING_BED_TYPE_LABELS[b.bedType].toLowerCase();
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "housing.moved",
      entityType: "participant",
      entityId: stay.participantId,
      detail: `${from.room.name}${from.bed.label} to ${to.room.name}${to.bed.label}${from.bed.bedType !== to.bed.bedType ? `, ${kind(from.bed)} to ${kind(to.bed)}` : ""}`,
    });
    return row;
  });
}

// A placement entered in error. It leaves the board and every figure, and
// the row stays, saying who voided it and why.
export async function voidStay(db: Db, id: string, reason: string, actorId: string) {
  const stay = await findStay(db, id);
  if (stay.voidedAt) throw conflict("Already voided");
  const [row] = await db.update(housingStays).set(voidFields(actorId, reason)).where(eq(housingStays.id, id)).returning();
  await writeAudit(db, { actorUserId: actorId, action: "housing.placement_voided", entityType: "participant", entityId: stay.participantId, detail: reason });
  return row;
}

export async function recordReview(db: Db, stayId: string, input: In<typeof housingReviewSchema>, actorId: string) {
  const stay = await findStay(db, stayId);
  if (stay.voidedAt) throw conflict("That placement was voided");
  notInFuture(input.completedOn, "The review date");
  if (input.completedOn < stay.entryDate) throw unprocessable("A review can't be before they moved in");
  try {
    const [row] = await db
      .insert(housingStayReviews)
      .values({ stayId, dayOffset: input.dayOffset, completedOn: input.completedOn, note: input.note, recordedById: actorId })
      .returning();
    await writeAudit(db, { actorUserId: actorId, action: "housing.review_recorded", entityType: "participant", entityId: stay.participantId, detail: `${reviewName(input.dayOffset)} on ${input.completedOn}` });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict(`The ${reviewName(input.dayOffset)} is already recorded`);
    throw e;
  }
}

export async function recordFollowUp(db: Db, stayId: string, input: In<typeof housingFollowUpSchema>, actorId: string) {
  const stay = await findStay(db, stayId);
  if (stay.voidedAt) throw conflict("That placement was voided");
  if (!stay.exitDate) throw conflict("They're still living there. Follow-up calls start once they've left.");
  notInFuture(input.completedOn, "The call date");
  if (input.completedOn < stay.exitDate) throw unprocessable("A follow-up can't be before they left");
  try {
    const [row] = await db
      .insert(housingStayFollowUps)
      .values({ stayId, dayOffset: input.dayOffset, completedOn: input.completedOn, stillHoused: input.stillHoused, note: input.note ?? null, recordedById: actorId })
      .returning();
    await writeAudit(db, {
      actorUserId: actorId,
      action: "housing.follow_up_recorded",
      entityType: "participant",
      entityId: stay.participantId,
      detail: `${input.dayOffset}-day call on ${input.completedOn}: ${input.stillHoused ? "still housed" : "no longer housed"}`,
    });
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict(`The ${input.dayOffset}-day call is already recorded`);
    throw e;
  }
}

export async function voidReview(db: Db, id: string, reason: string, actorId: string) {
  const row = await findReview(db, id);
  if (row.voidedAt) throw conflict("Already voided");
  const stay = await findStay(db, row.stayId);
  const [out] = await db.update(housingStayReviews).set(voidFields(actorId, reason)).where(eq(housingStayReviews.id, id)).returning();
  await writeAudit(db, { actorUserId: actorId, action: "housing.review_voided", entityType: "participant", entityId: stay.participantId, detail: reason });
  return out;
}

export async function voidFollowUp(db: Db, id: string, reason: string, actorId: string) {
  const row = await findFollowUp(db, id);
  if (row.voidedAt) throw conflict("Already voided");
  const stay = await findStay(db, row.stayId);
  const [out] = await db.update(housingStayFollowUps).set(voidFields(actorId, reason)).where(eq(housingStayFollowUps.id, id)).returning();
  await writeAudit(db, { actorUserId: actorId, action: "housing.follow_up_voided", entityType: "participant", entityId: stay.participantId, detail: reason });
  return out;
}

export async function saveMonthNote(db: Db, input: In<typeof housingMonthNoteSchema>, actorId: string) {
  await findSite(db, input.siteId);
  const values = { narrative: input.narrative ?? null, totalBedsOverride: input.totalBedsOverride ?? null, updatedById: actorId, updatedAt: new Date() };
  const [row] = await db
    .insert(housingMonthNotes)
    .values({ siteId: input.siteId, month: input.month, ...values })
    .onConflictDoUpdate({ target: [housingMonthNotes.siteId, housingMonthNotes.month], set: values })
    .returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "housing.month_note_saved",
    entityType: "housing_site",
    entityId: input.siteId,
    detail: `${input.month.slice(0, 7)}${input.totalBedsOverride != null ? `, beds set by hand to ${input.totalBedsOverride}` : ""}`,
  });
  return row;
}

/* ------------------------------------------------------------------ *
 * Reading: the placements of a house, with what each needs.
 * ------------------------------------------------------------------ */

type StayRow = Awaited<ReturnType<typeof stayRows>>[number];

// Every live placement in a house (or for one client), with its bed, the
// client, the labels of what was chosen, and the reviews and calls made.
async function stayRows(db: Db, where: { siteId?: string; participantId?: string; stayId?: string }) {
  const listLabel = (col: string) =>
    sql<string | null>`(select c.label from "config_list_items" c where c.id = "housing_stays".${sql.raw(`"${col}"`)})`;
  const rows = await db
    .select({
      id: housingStays.id,
      bedId: housingStays.bedId,
      bedLabel: housingBeds.label,
      // What the stay was placed as; a row from the release before bed
      // types reads as its bed.
      bedType: sql<(typeof housingBeds.$inferSelect)["bedType"]>`coalesce(${housingStays.bedType}, ${housingBeds.bedType})`,
      roomId: housingRooms.id,
      roomName: housingRooms.name,
      siteId: housingRooms.siteId,
      siteName: housingSites.name,
      participantId: housingStays.participantId,
      firstName: participants.firstName,
      lastName: participants.lastName,
      entryDate: housingStays.entryDate,
      exitDate: housingStays.exitDate,
      state: housingStays.state,
      monthlyRent: housingStays.monthlyRent,
      agreementId: housingStays.agreementId,
      agreementLabel: listLabel("agreement_id"),
      referralSourceId: housingStays.referralSourceId,
      referralSourceLabel: listLabel("referral_source_id"),
      targetPopulationId: housingStays.targetPopulationId,
      targetPopulationLabel: listLabel("target_population_id"),
      enrolledInEducation: housingStays.enrolledInEducation,
      servicePlanCompleted: housingStays.servicePlanCompleted,
      exitOutcomeId: housingStays.exitOutcomeId,
      exitOutcomeLabel: listLabel("exit_outcome_id"),
      exitCounts: sql<string[] | null>`(select c.exit_counts from "config_list_items" c where c.id = "housing_stays"."exit_outcome_id")`,
      vacancyReason: housingStays.vacancyReason,
      notes: housingStays.notes,
      recordedByName: users.displayName,
    })
    .from(housingStays)
    .innerJoin(housingBeds, eq(housingBeds.id, housingStays.bedId))
    .innerJoin(housingRooms, eq(housingRooms.id, housingBeds.roomId))
    .innerJoin(housingSites, eq(housingSites.id, housingRooms.siteId))
    .innerJoin(participants, eq(participants.id, housingStays.participantId))
    .innerJoin(users, eq(users.id, housingStays.recordedById))
    .where(
      and(
        isNull(housingStays.voidedAt),
        where.siteId ? eq(housingRooms.siteId, where.siteId) : undefined,
        where.participantId ? eq(housingStays.participantId, where.participantId) : undefined,
        where.stayId ? eq(housingStays.id, where.stayId) : undefined,
      ),
    )
    .orderBy(sql`${housingStays.entryDate} desc`, sql`${housingStays.createdAt} desc`);
  const ids = rows.map((r) => r.id);
  const [reviews, followUps] = ids.length
    ? await Promise.all([
        db
          .select({ id: housingStayReviews.id, stayId: housingStayReviews.stayId, dayOffset: housingStayReviews.dayOffset, completedOn: housingStayReviews.completedOn, note: housingStayReviews.note, recordedByName: users.displayName })
          .from(housingStayReviews)
          .innerJoin(users, eq(users.id, housingStayReviews.recordedById))
          .where(and(inArray(housingStayReviews.stayId, ids), isNull(housingStayReviews.voidedAt))),
        db
          .select({ id: housingStayFollowUps.id, stayId: housingStayFollowUps.stayId, dayOffset: housingStayFollowUps.dayOffset, completedOn: housingStayFollowUps.completedOn, stillHoused: housingStayFollowUps.stillHoused, note: housingStayFollowUps.note, recordedByName: users.displayName })
          .from(housingStayFollowUps)
          .innerJoin(users, eq(users.id, housingStayFollowUps.recordedById))
          .where(and(inArray(housingStayFollowUps.stayId, ids), isNull(housingStayFollowUps.voidedAt))),
      ])
    : [[], []];
  const today = todayInOrg();
  return rows.map((r) => {
    // The schedule, from the dates; what's done, from the rows. Reviews
    // only while they're living there — a review of somebody who's left
    // isn't work anybody needs to do, and would bury the ones that matter.
    const done = reviews.filter((v) => v.stayId === r.id);
    const calls = followUps.filter((f) => f.stayId === r.id);
    return {
      ...r,
      exitCounts: (r.exitCounts ?? []) as ExitOutcomeCount[],
      nights: daysBetween(r.entryDate, r.exitDate ?? today),
      reviews: reviewSchedule(r.entryDate)
        .filter((s) => !r.exitDate || done.some((d) => d.dayOffset === s.dayOffset) || s.dueOn <= r.exitDate)
        .map((s) => {
          const record = done.find((d) => d.dayOffset === s.dayOffset) ?? null;
          return { ...s, due: !record && !r.exitDate && s.dueOn <= today, record };
        }),
      followUps: r.exitDate
        ? followUpScheduleAfterExit(r.exitDate).map((s) => {
            const record = calls.find((c) => c.dayOffset === s.dayOffset) ?? null;
            return { ...s, due: !record && s.dueOn <= today, record };
          })
        : [],
    };
  });
}

// What somebody who can't see a client is shown of their placement: that
// the bed is taken, and nothing about who.
function named(row: StayRow, visible: Visible) {
  return sees(visible, row.participantId) ? row : null;
}

// The board: every bed, taken or not — a vacant bed is what somebody
// placing a resident is looking for, so the empty ones are rows here
// rather than gaps.
export async function board(db: Db, siteId: string, visible: Visible) {
  const { site, rooms } = await setup(db, siteId);
  const today = todayInOrg();
  const stays = await stayRows(db, { siteId });
  const current = stays.filter((s) => s.entryDate <= today && (!s.exitDate || s.exitDate > today) && s.state !== "terminated");
  const beds = rooms
    .filter((r) => r.active)
    .flatMap((r) =>
      r.beds
        .filter((b) => b.active)
        .map((b) => {
          const outage = b.outages.find((o) => o.startsOn <= today) ?? null;
          const stay = current.find((s) => s.bedId === b.id) ?? null;
          const shown = stay ? named(stay, visible) : null;
          return {
            bedId: b.id,
            bedLabel: b.label,
            bedType: b.bedType,
            roomId: r.id,
            roomName: r.name,
            roomMonthlyRent: r.monthlyRent,
            offline: outage !== null,
            offlineReason: outage?.reason ?? null,
            occupancy: !stay ? ("vacant" as const) : stay.state === "on_hold" ? ("on_hold" as const) : ("occupied" as const),
            // Somebody else's client: taken, nobody named.
            hidden: stay !== null && shown === null,
            stayId: shown?.id ?? null,
            participantId: shown?.participantId ?? null,
            firstName: shown?.firstName ?? null,
            lastName: shown?.lastName ?? null,
            entryDate: shown?.entryDate ?? null,
            nights: shown?.nights ?? null,
            monthlyRent: shown?.monthlyRent ?? null,
          };
        }),
    );
  const mine = stays.filter((s) => sees(visible, s.participantId));
  const due = {
    reviews: mine.flatMap((s) =>
      s.reviews.filter((v) => v.due).map((v) => ({ stayId: s.id, participantId: s.participantId, firstName: s.firstName, lastName: s.lastName, roomName: s.roomName, bedLabel: s.bedLabel, dayOffset: v.dayOffset, dueOn: v.dueOn })),
    ),
    followUps: mine.flatMap((s) =>
      s.followUps.filter((f) => f.due).map((f) => ({ stayId: s.id, participantId: s.participantId, firstName: s.firstName, lastName: s.lastName, exitDate: s.exitDate!, dayOffset: f.dayOffset, dueOn: f.dueOn })),
    ),
  };
  due.reviews.sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  due.followUps.sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  return { site, beds, due };
}

// The placements of a house: everybody the caller can see, and a count of
// the ones they can't, so the list doesn't silently look short.
export async function placements(db: Db, siteId: string, visible: Visible) {
  await findSite(db, siteId);
  const rows = await stayRows(db, { siteId });
  const shown = rows.filter((r) => sees(visible, r.participantId));
  return { placements: shown, notShown: rows.length - shown.length };
}

export async function placement(db: Db, id: string) {
  const [row] = await stayRows(db, { stayId: id });
  if (!row) throw notFound("Placement not found");
  return row;
}

export async function placementsFor(db: Db, participantId: string) {
  return stayRows(db, { participantId });
}

// The figures, for everybody in the house: occupancy is about beds, and
// counts every resident whoever's caseload they're on. Nobody is named.
// For one kind of bed when asked: those beds as they're set now, and the
// stays placed as that kind. The month note's hand-set bed count is the
// whole house's, so it's left out of a figure for one kind.
export async function utilization(db: Db, siteId: string, bedType?: (typeof housingBeds.$inferSelect)["bedType"]) {
  const { rooms } = await setup(db, siteId);
  const beds = rooms.flatMap((r) =>
    r.beds.filter((b) => !bedType || b.bedType === bedType).map((b) => ({ id: b.id, active: b.active && r.active })),
  );
  const bedIds = beds.map((b) => b.id);
  const today = todayInOrg();
  const outages = bedIds.length
    ? await db
        .select({ bedId: housingBedOutages.bedId, startsOn: housingBedOutages.startsOn, endsOn: housingBedOutages.endsOn })
        .from(housingBedOutages)
        .where(and(inArray(housingBedOutages.bedId, bedIds), isNull(housingBedOutages.voidedAt)))
    : [];
  const stays = (await stayRows(db, { siteId })).filter((s) => !bedType || s.bedType === bedType).map((s) => ({
    entryDate: s.entryDate,
    exitDate: s.exitDate,
    enrolledInEducation: s.enrolledInEducation,
    counts: s.exitCounts,
    followUps: s.followUps.filter((f) => f.record).map((f) => ({ dayOffset: f.dayOffset, stillHoused: f.record!.stillHoused })),
  }));
  const notes = await db
    .select({ month: housingMonthNotes.month, narrative: housingMonthNotes.narrative, totalBedsOverride: housingMonthNotes.totalBedsOverride })
    .from(housingMonthNotes)
    .where(eq(housingMonthNotes.siteId, siteId));
  const monthly = monthlyUtilization({ beds, outages, stays, notes: bedType ? notes.map((n) => ({ ...n, totalBedsOverride: null })) : notes, today });
  return { monthly, quarterly: quarterlyUtilization(monthly, stays, today) };
}

const STAY_EXPORT_COLUMNS = [
  "House", "Room", "Bed", "Bed type", "Client ID", "Last name", "First name", "Date of birth", "Medi-Cal CIN", "External ID", "Moved in", "Moved out",
  "Nights in period", "Monthly rent", "Agreement", "Referral source", "Target population", "In education", "Exit outcome",
];

// The placements that overlap a period, as a spreadsheet: who, where, the
// nights inside the period, the rent and what was chosen — not the notes.
// Every cell through lib/csv.ts (hard rule 10); every download audited.
// External ID blanked, not dropped, for someone who may not see it, as
// in the housing service log.
export async function exportPlacements(
  db: Db,
  range: { siteId: string; from: string; to: string },
  visible: Visible,
  actorId: string,
  showExternalId = true,
) {
  const site = await findSite(db, range.siteId);
  const today = todayInOrg();
  const rows = (await stayRows(db, { siteId: range.siteId }))
    .filter((s) => sees(visible, s.participantId))
    .filter((s) => s.entryDate <= range.to && (s.exitDate ?? "9999-12-31") >= range.from)
    .sort((a, b) => a.entryDate.localeCompare(b.entryDate));
  const born = rows.length
    ? new Map(
        (
          await db
            .select({
              id: participants.id,
              clientId: participants.clientId,
              externalId: participants.externalId,
              dateOfBirth: participants.dateOfBirth,
              mediCalCin: participants.mediCalCin,
            })
            .from(participants)
            .where(inArray(participants.id, [...new Set(rows.map((r) => r.participantId))]))
        ).map((p) => [p.id, p]),
      )
    : new Map();
  const yesNo = (v: boolean | null) => (v === null ? "" : v ? "Yes" : "No");
  const mapped = rows.map((r) => ({
    House: r.siteName,
    Room: r.roomName,
    Bed: r.bedLabel,
    "Bed type": HOUSING_BED_TYPE_LABELS[r.bedType],
    "Client ID": born.get(r.participantId)?.clientId ?? "",
    "Last name": r.lastName,
    "First name": r.firstName,
    "Date of birth": born.get(r.participantId)?.dateOfBirth ?? "",
    "Medi-Cal CIN": born.get(r.participantId)?.mediCalCin ?? "",
    "External ID": showExternalId ? (born.get(r.participantId)?.externalId ?? "") : "",
    "Moved in": r.entryDate,
    "Moved out": r.exitDate ?? "",
    // The period's last day is a night in it, so the span runs to the day after.
    "Nights in period": nightsWithin(r.entryDate, r.exitDate, range.from, addOne(range.to), today),
    "Monthly rent": r.monthlyRent ?? "",
    Agreement: r.agreementLabel ?? "",
    "Referral source": r.referralSourceLabel ?? "",
    "Target population": r.targetPopulationLabel ?? "",
    "In education": yesNo(r.enrolledInEducation),
    "Exit outcome": r.exitOutcomeLabel ?? "",
  }));
  const csv = mapped.length > 0 ? toCsv(mapped) : STAY_EXPORT_COLUMNS.join(",");
  await writeAudit(db, {
    actorUserId: actorId,
    action: "housing.placements_exported",
    entityType: "user",
    entityId: actorId,
    detail: `${site.name}, ${range.from} to ${range.to}, ${rows.length} rows`,
  });
  return { csv, rows: rows.length };
}
const addOne = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
