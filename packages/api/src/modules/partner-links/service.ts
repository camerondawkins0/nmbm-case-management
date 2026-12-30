import crypto from "node:crypto";
import type { Db } from "@nmbm/db";
import { configListItems, incomingReferrals, partnerReferralLinks, users } from "@nmbm/db";
import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import {
  formatPhone,
  todayInOrg,
  type IncomingReferralSource,
  type PartnerLinkCreate,
  type PartnerReferralSubmit,
} from "@nmbm/shared";
import { AppError, badRequest, conflict, notFound } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { notify } from "../../lib/notify.js";
import { getSetting } from "../../lib/settings.js";

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");

export type PartnerLinkState = "live" | "expired" | "revoked";

// Derived, never stored: an expiry date passing changes nothing in the
// row, so a stored "expired" would need something to keep it honest.
function stateOf(link: { revokedAt: Date | null; expiresOn: string | null }, today = todayInOrg()): PartnerLinkState {
  if (link.revokedAt) return "revoked";
  if (link.expiresOn && link.expiresOn < today) return "expired";
  return "live";
}

/* ------------------------------------------------------------------ *
 * The administrator's side.
 * ------------------------------------------------------------------ */

const createdBy = users;

export async function list(db: Db) {
  const rows = await db
    .select({
      id: partnerReferralLinks.id,
      partnerName: partnerReferralLinks.partnerName,
      sourceType: partnerReferralLinks.sourceType,
      partnerContact: partnerReferralLinks.partnerContact,
      expiresOn: partnerReferralLinks.expiresOn,
      createdAt: partnerReferralLinks.createdAt,
      createdByName: createdBy.displayName,
      revokedAt: partnerReferralLinks.revokedAt,
      // How much use it gets, worked out from the referrals themselves.
      referralCount: sql<number>`(select count(*)::int from ${incomingReferrals} ir where ir.partner_link_id = "partner_referral_links"."id")`,
      lastReferralAt: sql<string | null>`(select max(ir.created_at) from ${incomingReferrals} ir where ir.partner_link_id = "partner_referral_links"."id")`,
    })
    .from(partnerReferralLinks)
    .innerJoin(createdBy, eq(createdBy.id, partnerReferralLinks.createdById))
    .orderBy(desc(partnerReferralLinks.createdAt));
  const today = todayInOrg();
  return rows.map((r) => ({ ...r, state: stateOf(r, today) }));
}

async function find(db: Db, id: string) {
  const [row] = await db.select().from(partnerReferralLinks).where(eq(partnerReferralLinks.id, id));
  if (!row) throw notFound("Partner link not found");
  return row;
}

// The link's secret exists in plain form only in this response. The
// administrator copies it to the partner; the database keeps a hash, so
// it can't be read back out later — a lost link means a new one.
async function issue(
  db: Db,
  input: Omit<PartnerLinkCreate, "sourceType"> & { sourceType: IncomingReferralSource },
  actorId: string,
) {
  if (input.expiresOn && input.expiresOn < todayInOrg()) {
    throw badRequest("The last day it works can't be in the past");
  }
  const token = crypto.randomBytes(32).toString("base64url");
  const [row] = await db
    .insert(partnerReferralLinks)
    .values({
      partnerName: input.partnerName,
      sourceType: input.sourceType,
      partnerContact: input.partnerContact ?? null,
      expiresOn: input.expiresOn ?? null,
      tokenHash: sha256(token),
      createdById: actorId,
    })
    .returning();
  const { tokenHash: _hash, ...link } = row;
  return { link: { ...link, state: stateOf(link) }, token };
}

export async function create(db: Db, input: PartnerLinkCreate, actorId: string) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const issued = await issue(tx, input, actorId);
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "partner_link.created",
      entityType: "partner_link",
      entityId: issued.link.id,
      detail: input.expiresOn ? `${input.partnerName}, until ${input.expiresOn}` : input.partnerName,
    });
    return issued;
  });
}

async function revokeIn(db: Db, id: string, actorId: string) {
  const [row] = await db
    .update(partnerReferralLinks)
    .set({ revokedAt: new Date(), revokedById: actorId })
    .where(and(eq(partnerReferralLinks.id, id), isNull(partnerReferralLinks.revokedAt)))
    .returning();
  if (!row) {
    await find(db, id);
    throw conflict("This link has already been revoked");
  }
  return row;
}

export async function revoke(db: Db, id: string, actorId: string) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const row = await revokeIn(tx, id, actorId);
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "partner_link.revoked",
      entityType: "partner_link",
      entityId: id,
      detail: row.partnerName,
    });
    return { revoked: true };
  });
}

// A partner lost the link, or it went somewhere it shouldn't: the old
// one stops working and a new one, for the same partner, starts in the
// same act. An expiry already past isn't carried over.
export async function replace(db: Db, id: string, actorId: string) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const old = await revokeIn(tx, id, actorId);
    const keepExpiry = old.expiresOn && old.expiresOn >= todayInOrg() ? old.expiresOn : null;
    const issued = await issue(
      tx,
      {
        partnerName: old.partnerName,
        sourceType: old.sourceType,
        partnerContact: old.partnerContact,
        expiresOn: keepExpiry,
      },
      actorId,
    );
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "partner_link.replaced",
      entityType: "partner_link",
      entityId: issued.link.id,
      detail: `${old.partnerName}, replacing ${id}`,
    });
    return issued;
  });
}

/* ------------------------------------------------------------------ *
 * The partner's side. Nothing here knows who is asking beyond the link,
 * and nothing returns anything about anybody: not the referral just
 * sent, not earlier ones, not whether a person is known to NMBM.
 * ------------------------------------------------------------------ */

// Everything a partner is told when a link doesn't work. Which of
// revoked, expired or never-existed it was is for NMBM to see on the
// Partner links page, not for whoever holds the link.
const GONE = "This referral link isn't working. Please contact NMBM for a new one.";
const gone = () => new AppError(404, "link_gone", GONE);

async function usableLink(db: Db, token: string, lock = false) {
  const query = db.select().from(partnerReferralLinks).where(eq(partnerReferralLinks.tokenHash, sha256(token)));
  // Locking the link's row makes concurrent submissions through the same
  // link take turns, so a burst can't each count the same total and all
  // slip under the hourly cap.
  const [link] = lock ? await query.for("update") : await query;
  if (!link || stateOf(link) !== "live") throw gone();
  return link;
}

// The needs a partner can tick: the Settings list's active items, in the
// administrator's order. Nothing about any person.
async function needOptions(db: Db) {
  return db
    .select({ id: configListItems.id, label: configListItems.label, description: configListItems.description })
    .from(configListItems)
    .where(and(eq(configListItems.listKey, "partner_referral_needs"), isNull(configListItems.retiredAt)))
    .orderBy(asc(configListItems.sortOrder), asc(configListItems.createdAt));
}

export async function partnerView(db: Db, token: string) {
  const link = await usableLink(db, token);
  return { partnerName: link.partnerName, needs: await needOptions(db) };
}

// A ticked need that isn't on the list, or was retired while the form
// was open. Named as a field, like any other refusal from the form.
export class NeedsRefused extends AppError {
  constructor() {
    super(400, "bad_request", "Some of the form needs another look.");
  }
}

export class HourlyLimitReached extends AppError {
  constructor() {
    super(
      429,
      "too_many",
      "This link has taken as many referrals as it can for now. Please try again in an hour, or call NMBM.",
    );
  }
}

// A short reference the partner can quote on the phone. It's the start
// of the referral's id, which says nothing about the person.
export const referenceOf = (id: string) => id.replace(/-/g, "").slice(0, 8).toUpperCase();

export async function submit(db: Db, token: string, input: PartnerReferralSubmit) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const link = await usableLink(tx, token, true);

    const limit = await getSetting(tx, "partner_referral_hourly_limit");
    const [recent] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(incomingReferrals)
      .where(
        and(
          eq(incomingReferrals.partnerLinkId, link.id),
          gt(incomingReferrals.createdAt, sql`now() - interval '1 hour'`),
        ),
      );
    if (recent.n >= limit) throw new HourlyLimitReached();

    // What was ticked, checked against the list now, and kept as it read.
    const options = await needOptions(tx);
    const wanted = new Set(input.needIds);
    const chosen = options.filter((o) => wanted.has(o.id));
    if (chosen.length !== wanted.size) throw new NeedsRefused();
    const requestedNeeds = chosen.map((o) => o.label);

    // One line, as intake types a referrer's contact by hand:
    // "Dana Lee (Discharge planner), (562) 555-0199, dana@example.org".
    const who = input.referrerName && input.referrerPosition
      ? `${input.referrerName} (${input.referrerPosition})`
      : (input.referrerName ?? input.referrerPosition);
    const referrer = [who, input.referrerPhone && formatPhone(input.referrerPhone), input.referrerEmail]
      .filter(Boolean)
      .join(", ");
    const [row] = await tx
      .insert(incomingReferrals)
      .values({
        receivedDate: todayInOrg(),
        receivedAt: new Date(),
        sourceType: link.sourceType,
        sourceName: link.partnerName,
        // Whoever filled it in, if they said; otherwise the partner's
        // contact on the link — somebody to tell what happened.
        sourceContact: referrer || link.partnerContact,
        firstName: input.firstName,
        lastName: input.lastName,
        dateOfBirth: input.dateOfBirth,
        phone: input.phone ?? null,
        addressLine1: input.addressLine1 ?? null,
        addressLine2: input.addressLine2 ?? null,
        city: input.city ?? null,
        state: input.state ?? null,
        postalCode: input.postalCode ?? null,
        payer: input.insurancePlan ?? null,
        insuranceProvider: input.insurancePlan ? null : (input.insuranceOther ?? null),
        requestedNeeds,
        additionalNeeds: input.additionalNeeds ?? null,
        // The queue and the reports read reason; it says the same thing
        // in one line.
        reason: [requestedNeeds.join(", "), input.additionalNeeds].filter(Boolean).join(". "),
        consentAttestedAt: new Date(),
        recordedById: null,
        partnerLinkId: link.id,
      })
      .returning({ id: incomingReferrals.id });

    // Nobody signed in did this, so there is no actor to name. The
    // detail names the link, never the person.
    await writeAudit(tx, {
      actorUserId: null,
      action: "incoming_referral.received_from_partner",
      entityType: "incoming_referral",
      entityId: row.id,
      detail: `partner link ${link.id}`,
    });
    await notify(tx, {
      kind: "referral_received",
      entityId: row.id,
      actorId: null,
      to: { holding: ["incoming_referrals.manage"] },
    });
    return { received: true, reference: referenceOf(row.id) };
  });
}

// What a filled-in honeypot gets: the same answer as a real referral, so
// whatever filled it in learns nothing, and nothing is stored.
export function decoyReceipt() {
  return { received: true, reference: crypto.randomBytes(4).toString("hex").toUpperCase() };
}

