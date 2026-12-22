import type { Db } from "@nmbm/db";
import { carePlans, feedbackItems, incomingReferrals, notes, notifications, participants, users } from "@nmbm/db";
import { and, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import {
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_STATUS_LABELS,
  type NotificationFeed,
  type NotificationItem,
  type Permission,
} from "@nmbm/shared";
import { caseloadParticipantIds, resolveScope, visibleParticipantIds } from "../../lib/caseload.js";
import { getPermissions } from "../../plugins/authorize.js";
import { reviewableKinds } from "../notes/review.js";

const SHOWN = 30;
const KEPT_DAYS = 30;

async function rowsFor(db: Db, userId: string) {
  return db
    .select({
      id: notifications.id,
      kind: notifications.kind,
      entityId: notifications.entityId,
      participantId: notifications.participantId,
      createdAt: notifications.createdAt,
      readAt: notifications.readAt,
      actorName: users.displayName,
      clientFirst: participants.firstName,
      clientLast: participants.lastName,
      feedbackSubject: feedbackItems.subject,
      feedbackCategory: feedbackItems.category,
      feedbackStatus: feedbackItems.status,
      noteStatus: notes.status,
      noteClinicalReview: notes.clinicalReview,
      planStatus: carePlans.status,
      referralStatus: incomingReferrals.status,
      referralFirst: incomingReferrals.firstName,
      referralLast: incomingReferrals.lastName,
      referralSource: incomingReferrals.sourceName,
    })
    .from(notifications)
    .leftJoin(users, eq(users.id, notifications.actorId))
    .leftJoin(participants, eq(participants.id, notifications.participantId))
    // Ids are uuids, so an entity id can only match the table it's from.
    .leftJoin(feedbackItems, eq(feedbackItems.id, notifications.entityId))
    .leftJoin(notes, eq(notes.id, notifications.entityId))
    .leftJoin(carePlans, eq(carePlans.id, notifications.entityId))
    .leftJoin(incomingReferrals, eq(incomingReferrals.id, notifications.entityId))
    .where(
      and(
        eq(notifications.userId, userId),
        gte(notifications.createdAt, new Date(Date.now() - KEPT_DAYS * 86_400_000)),
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(500);
}

type Row = Awaited<ReturnType<typeof rowsFor>>[number];
type Reader = {
  held: Set<Permission>;
  sees: (participantId: string | null) => boolean;
  works: (participantId: string | null) => boolean;
};

// Worked out on every read, never stored: a note somebody else has since
// approved isn't waiting for anyone, a client since handed on isn't
// theirs to read the name of, and a permission taken away takes its
// notifications with it.
function stillStands(row: Row, reader: Reader): boolean {
  switch (row.kind) {
    case "feedback_submitted":
      return reader.held.has("feedback.manage") && (row.feedbackStatus === "open" || row.feedbackStatus === "in_review");
    case "feedback_updated":
      return row.feedbackStatus !== null && row.feedbackStatus !== "open";
    case "note_submitted":
      return (
        row.noteStatus === "pending_review" &&
        reviewableKinds(reader.held).includes(row.noteClinicalReview!) &&
        reader.sees(row.participantId)
      );
    case "note_returned":
      return row.noteStatus === "needs_revision" && reader.sees(row.participantId);
    case "care_plan_submitted":
      return row.planStatus === "pending_review" && reader.held.has("care_plans.approve") && reader.sees(row.participantId);
    case "care_plan_returned":
      return row.planStatus === "needs_revision" && reader.works(row.participantId);
    case "care_plan_approved":
      return row.planStatus === "approved" && reader.works(row.participantId);
    case "client_assigned":
      return reader.works(row.participantId);
    case "referral_received":
      return reader.held.has("incoming_referrals.manage") && row.referralStatus === "new";
  }
}

function words(row: Row): Pick<NotificationItem, "title" | "detail" | "href"> {
  const who = row.actorName ?? "Someone";
  const client = `${row.clientFirst} ${row.clientLast}`;
  switch (row.kind) {
    case "feedback_submitted":
      return {
        title: `${who} sent feedback`,
        detail: `${FEEDBACK_CATEGORY_LABELS[row.feedbackCategory!]}: ${row.feedbackSubject}`,
        href: "/admin/feedback",
      };
    case "feedback_updated":
      return {
        title: `Your report: ${FEEDBACK_STATUS_LABELS[row.feedbackStatus!].toLowerCase()}`,
        detail: row.feedbackSubject,
        href: "/feedback",
      };
    case "note_submitted":
      return { title: `${who} wrote a note for review`, detail: client, href: "/notes/review" };
    case "note_returned":
      return { title: `${who} returned your note`, detail: client, href: `/notes/${row.entityId}` };
    case "care_plan_submitted":
      return { title: `${who} submitted a care plan for review`, detail: client, href: "/care-plans/review" };
    case "care_plan_returned":
      return { title: `${who} returned a care plan`, detail: client, href: `/participants/${row.participantId}?tab=care-plan` };
    case "care_plan_approved":
      return { title: `${who} approved a care plan`, detail: client, href: `/participants/${row.participantId}?tab=care-plan` };
    case "client_assigned":
      return { title: `${who} assigned you a client`, detail: client, href: `/participants/${row.participantId}` };
    case "referral_received":
      return {
        title: `New referral from ${row.referralSource ?? "a partner"}`,
        detail: `${row.referralFirst} ${row.referralLast}`,
        href: `/referrals-in/${row.entityId}`,
      };
  }
}

export async function feed(db: Db, userId: string): Promise<NotificationFeed> {
  const rows = await rowsFor(db, userId);
  // The usual answer on a quiet day, asked for every few seconds.
  if (rows.length === 0) return { unread: 0, items: [] };

  const scope = await resolveScope(db, userId);
  const [held, visible, caseload] = await Promise.all([
    getPermissions(db, userId),
    visibleParticipantIds(db, scope),
    caseloadParticipantIds(db, userId),
  ]);
  const mine = new Set(caseload);
  const reader: Reader = {
    held,
    sees: (id) => id !== null && (visible === "all" || visible.has(id)),
    works: (id) => id !== null && mine.has(id),
  };
  const standing = rows.filter((r) => stillStands(r, reader));
  return {
    unread: standing.filter((r) => !r.readAt).length,
    items: standing.slice(0, SHOWN).map((r) => ({
      id: r.id,
      kind: r.kind,
      ...words(r),
      createdAt: r.createdAt.toISOString(),
      read: r.readAt !== null,
    })),
  };
}

// Only ever the caller's own: somebody else's id changes nothing, and
// doesn't say so.
export async function markRead(db: Db, userId: string, ids?: string[]) {
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(eq(notifications.userId, userId), isNull(notifications.readAt), ids ? inArray(notifications.id, ids) : undefined),
    );
}
