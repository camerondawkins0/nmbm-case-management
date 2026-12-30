import type { Db } from "@nmbm/db";
import { carePlans, carePlanShares, users } from "@nmbm/db";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  CARE_PLAN_RECIPIENT_LABELS,
  COVERAGE_LABELS,
  todayInOrg,
  type CarePlanCoverage,
  type CarePlanCoverageChange,
  type CarePlanShare,
  type CarePlanShareInput,
  type CoverageItem,
} from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";

// What a care plan covers and who it went to (migration 0054). Neither
// takes the Clinical Director's approval off, unlike the plan's words and
// its goals: a mark says what's in the plan already, and sharing it changes
// nothing in it. If a mark did, every plan approved before there were marks
// would have to be approved again to have them.

/** Marks each area sent, or takes its mark off; the others stay as they are. */
export async function markCoverage(db: Db, planId: string, input: CarePlanCoverageChange, actorId: string) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    // Locked, so two people marking different areas both keep theirs.
    const [plan] = await tx.select().from(carePlans).where(eq(carePlans.id, planId)).for("update");
    if (!plan) throw notFound("Care plan not found");
    const next: CarePlanCoverage = { ...plan.coverage };
    const changed: string[] = [];
    for (const [key, mark] of Object.entries(input) as [CoverageItem, CarePlanCoverage[CoverageItem] | null | undefined][]) {
      if (mark === undefined || (next[key] ?? null) === mark) continue;
      if (mark === null) delete next[key];
      else next[key] = mark;
      changed.push(COVERAGE_LABELS[key]);
    }
    if (changed.length === 0) return plan.coverage;
    await tx.update(carePlans).set({ coverage: next, updatedAt: new Date() }).where(eq(carePlans.id, planId));
    // Which areas, not what was said about them: that a client needs
    // substance use care is PHI.
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "care_plan.coverage_marked",
      entityType: "care_plan",
      entityId: planId,
      detail: `Changed: ${changed.join(", ")}`,
    });
    return next;
  });
}

export async function listShares(db: Db, planIds: string[]): Promise<(CarePlanShare & { carePlanId: string })[]> {
  if (planIds.length === 0) return [];
  return db
    .select({
      id: carePlanShares.id,
      carePlanId: carePlanShares.carePlanId,
      sharedOn: carePlanShares.sharedOn,
      recipients: carePlanShares.recipients,
      detail: carePlanShares.detail,
      recordedByName: users.displayName,
      createdAt: carePlanShares.createdAt,
      voidedAt: carePlanShares.voidedAt,
      voidReason: carePlanShares.voidReason,
    })
    .from(carePlanShares)
    .innerJoin(users, eq(users.id, carePlanShares.recordedById))
    .where(inArray(carePlanShares.carePlanId, planIds))
    .orderBy(desc(carePlanShares.sharedOn), desc(carePlanShares.createdAt));
}

export async function recordShare(db: Db, planId: string, input: CarePlanShareInput, actorId: string) {
  if (input.sharedOn > todayInOrg()) throw unprocessable("That day hasn't come yet. Record it once the plan has been shared.");
  const [row] = await db
    .insert(carePlanShares)
    .values({ carePlanId: planId, sharedOn: input.sharedOn, recipients: input.recipients, detail: input.detail ?? null, recordedById: actorId })
    .returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "care_plan.shared",
    entityType: "care_plan",
    entityId: planId,
    detail: `${input.sharedOn}, with ${input.recipients.map((r) => CARE_PLAN_RECIPIENT_LABELS[r].toLowerCase()).join(", ")}`,
  });
  return row!;
}

export async function findShare(db: Db, id: string) {
  const [row] = await db
    .select({ id: carePlanShares.id, participantId: carePlans.participantId })
    .from(carePlanShares)
    .innerJoin(carePlans, eq(carePlans.id, carePlanShares.carePlanId))
    .where(eq(carePlanShares.id, id));
  if (!row) throw notFound("Entry not found");
  return row;
}

export async function voidShare(db: Db, id: string, reason: string, actorId: string) {
  const [row] = await db
    .update(carePlanShares)
    .set({ voidedAt: new Date(), voidedById: actorId, voidReason: reason })
    .where(and(eq(carePlanShares.id, id), isNull(carePlanShares.voidedAt)))
    .returning();
  if (!row) throw conflict("That entry is already void");
  await writeAudit(db, {
    actorUserId: actorId,
    action: "care_plan.share_voided",
    entityType: "care_plan",
    entityId: row.carePlanId,
    detail: `shared ${row.sharedOn}`,
  });
  return row;
}
