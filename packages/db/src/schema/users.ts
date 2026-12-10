import { pgTable, uuid, text, timestamp, boolean, primaryKey } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  displayName: text("display_name").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // U9: on departure, the account is deactivated (never deleted) and
  // caseload is reassigned separately — notes/history stay attributed
  // to this row.
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  // Their own National Provider Identifier, for the invoice's rendering
  // provider (migration 0037). Kept on the Billing page's Setup tab.
  npi: text("npi"),
});

export const roles = pgTable("roles", {
  id: uuid("id").primaryKey().defaultRandom(),
  // One of Role in @nmbm/shared for the nine built in; generated for a
  // role NMBM add themselves. See migration 0016.
  code: text("code").notNull().unique(),
  label: text("label").notNull(),
  builtin: boolean("builtin").notNull().default(false),
  active: boolean("active").notNull().default(true),
  description: text("description"),
  createdById: uuid("created_by_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const permissions = pgTable("permissions", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(), // matches Permission in @nmbm/shared
});

export const rolePermissions = pgTable(
  "role_permissions",
  {
    roleId: uuid("role_id").notNull().references(() => roles.id),
    permissionId: uuid("permission_id").notNull().references(() => permissions.id),
  },
  (t) => ({ pk: primaryKey({ columns: [t.roleId, t.permissionId] }) }),
);

export const userRoles = pgTable(
  "user_roles",
  {
    userId: uuid("user_id").notNull().references(() => users.id),
    roleId: uuid("role_id").notNull().references(() => roles.id),
  },
  (t) => ({ pk: primaryKey({ columns: [t.userId, t.roleId] }) }),
);

// Append-only. Nothing here is ever updated or deleted (CLAUDE.md hard rule 1).
export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  // Null for something a participant did through their own form link —
  // there's no staff member to name, and naming the one who issued the
  // link would say they did it.
  actorUserId: uuid("actor_user_id").references(() => users.id),
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: uuid("entity_id").notNull(),
  detail: text("detail"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// NMBM's own decisions about the permission grid, where they differ from
// the defaults in @nmbm/shared. See migration 0015 and seed/reference.ts.
export const rolePermissionOverrides = pgTable(
  "role_permission_overrides",
  {
    roleId: uuid("role_id").notNull().references(() => roles.id),
    permissionId: uuid("permission_id").notNull().references(() => permissions.id),
    granted: boolean("granted").notNull(),
    changedById: uuid("changed_by_id").notNull().references(() => users.id),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.roleId, t.permissionId] }) }),
);
