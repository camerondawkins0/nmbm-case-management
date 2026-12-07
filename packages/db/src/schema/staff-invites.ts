import { pgTable, uuid, text, timestamp, primaryKey } from "drizzle-orm/pg-core";
import { users, roles } from "./users.js";

// Someone added on the Staff page before their first sign-in, and the
// roles they get when it happens. See migration 0027.
export const staffInvites = pgTable("staff_invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  // Lower-case and trimmed (a check constraint holds it to that).
  email: text("email").notNull(),
  displayName: text("display_name"),
  createdById: uuid("created_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedById: uuid("updated_by_id").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  acceptedUserId: uuid("accepted_user_id").references(() => users.id),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
  withdrawnById: uuid("withdrawn_by_id").references(() => users.id),
});

export const staffInviteRoles = pgTable(
  "staff_invite_roles",
  {
    inviteId: uuid("invite_id").notNull().references(() => staffInvites.id),
    roleId: uuid("role_id").notNull().references(() => roles.id),
  },
  (t) => ({ pk: primaryKey({ columns: [t.inviteId, t.roleId] }) }),
);
