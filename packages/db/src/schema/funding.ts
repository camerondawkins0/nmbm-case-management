import { pgTable, uuid, text, timestamp, integer, boolean, numeric } from "drizzle-orm/pg-core";
import { participants } from "./participants.js";
import { episodes } from "./episodes.js";
import { users } from "./users.js";
import { payerEnum } from "./enums.js";

// M20/M21: NMBM currently has one operational grant (CITED) and no
// spending restrictions yet ("we have no grants to answer to right
// now"). Scaffolded so `services` has somewhere to point once more
// grants exist, per M8 ("most services should be attached to the
// grant or contract").
//
// Since migration 0037 a row here is a health plan contract NMBM bill
// ECM under (the Billing page's Setup tab). `payer` is the members'
// health plan; `invoicePayerName`/`invoicePayerId` are who the invoice
// is addressed to — the plan, or an intermediary such as FCHN billing
// for it (M22: FCHN is a channel, not a payer, and Molina may not follow
// it). Two columns rather than a channel table: that's what the DHCS
// invoice asks for, and nothing more is known until M23.
export const fundingSources = pgTable("funding_sources", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  payer: payerEnum("payer"),
  invoicePayerName: text("invoice_payer_name"),
  invoicePayerId: text("invoice_payer_id"),
  // Offered when an encounter is recorded; left out, the cost is typed.
  unitRate: numeric("unit_rate", { precision: 12, scale: 2 }),
  // Retired, never deleted: it stays on the enrollments and invoices
  // made under it.
  active: boolean("active").notNull().default(true),
  createdById: uuid("created_by_id").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

// M7: category, date, how long it took, which grant pays for it.
// Billing (M22/M23) is explicitly not built beyond this — see
// docs/ARCHITECTURE.md, "explicitly not started". No eligibility check,
// no code lookup, no batch export here yet.
export const services = pgTable("services", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  episodeId: uuid("episode_id").notNull().references(() => episodes.id),
  fundingSourceId: uuid("funding_source_id").references(() => fundingSources.id),
  category: text("category").notNull(),
  serviceDate: timestamp("service_date", { withTimezone: true }).notNull(),
  durationMinutes: integer("duration_minutes"),
  recordedById: uuid("recorded_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
