import { pgTable, uuid, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./users.js";

// Google accounts outside the Workspace domain allowed to sign in, by
// exact address. See migration 0028.
export const outsideAccounts = pgTable("outside_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  // Lower-case and trimmed (a check constraint holds it to that).
  email: text("email").notNull(),
  note: text("note").notNull(),
  createdById: uuid("created_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedById: uuid("revoked_by_id").references(() => users.id),
});
