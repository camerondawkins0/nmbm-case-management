import { z } from "zod";

// What the bell can say (migration 0048 checks the same list). Each is
// something a person has to act on, or is waiting to hear; an approved
// note is neither, so it isn't here.
export const NOTIFICATION_KINDS = [
  "feedback_submitted",
  "feedback_updated",
  "note_submitted",
  "note_returned",
  "care_plan_submitted",
  "care_plan_returned",
  "care_plan_approved",
  "client_assigned",
  "referral_received",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

// How often an open, visible page asks for news.
export const NOTIFICATION_POLL_SECONDS = 15;

export type NotificationItem = {
  id: string;
  kind: NotificationKind;
  title: string;
  // Who or what it's about: a client's name, a report's subject.
  detail: string | null;
  href: string;
  createdAt: string;
  read: boolean;
};
export type NotificationFeed = { unread: number; items: NotificationItem[] };

// The ones named, or every one of the caller's when none are.
export const notificationsReadSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(200).optional(),
});
