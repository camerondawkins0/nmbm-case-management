import { pgTable, uuid, text, timestamp } from "drizzle-orm/pg-core";
import type { NotificationKind } from "@nmbm/shared";
import { participants } from "./participants.js";
import { users } from "./users.js";

// Pointers, never text: the words are read from the record each time, and
// only if the person can still see it. One row per person, kind and
// thing. See migration 0048.
export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  kind: text("kind").$type<NotificationKind>().notNull(),
  entityId: uuid("entity_id").notNull(),
  participantId: uuid("participant_id").references(() => participants.id),
  actorId: uuid("actor_id").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp("read_at", { withTimezone: true }),
});
