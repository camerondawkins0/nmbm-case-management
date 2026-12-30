import { sql } from "drizzle-orm";
import { pgTable, uuid, text, timestamp, boolean, date, numeric, smallint } from "drizzle-orm/pg-core";
import type { EcmPopulation } from "@nmbm/shared";
import { users } from "./users.js";
import { participants } from "./participants.js";
import { notes } from "./notes.js";
import { fundingSources } from "./funding.js";
import { csAuthorizations, housingDeposits, housingServices } from "./housing.js";
import {
  ecmEventTypeEnum,
  hcpcsProgramEnum,
  ecmInvoiceStatusEnum,
  ecmModalityEnum,
  ecmOutreachOutcomeEnum,
  ecmStaffTypeEnum,
} from "./enums.js";

// Health plan billing: CalAIM Enhanced Care Management, from the WSL
// system's ecm-billing module (migration 0037, which holds the checks).
// Nothing here is deleted: enrollments end, encounters and invoices are
// voided.

// NMBM as a billing entity: the invoice's billing provider. One row,
// enforced by a unique index on (true) in the migration.
export const billingProfile = pgTable("billing_profile", {
  id: uuid("id").primaryKey().defaultRandom(),
  legalName: text("legal_name").notNull(),
  npi: text("npi").notNull(),
  tin: text("tin").notNull(),
  phone: text("phone").notNull(),
  address: text("address").notNull(),
  city: text("city").notNull(),
  state: text("state").notNull(),
  zip: text("zip").notNull(),
  updatedById: uuid("updated_by_id").notNull().references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// DHCS's code set: which HCPCS code and modifier an encounter bills as,
// by what kind it was, how it was delivered and who delivered it. Seed
// data, so a DHCS update is a data change rather than a deploy. A team
// conference has no staff type or modality (NULLS NOT DISTINCT in the
// migration keeps it to one live row).
export const ecmHcpcsCodes = pgTable("ecm_hcpcs_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  hcpcsCode: text("hcpcs_code").notNull(),
  modifier: text("modifier"),
  staffType: ecmStaffTypeEnum("staff_type"),
  modality: ecmModalityEnum("modality"),
  // ECM codes are worked out for a billed note from these three; a
  // Community Supports code has none (0038), and is never worked out.
  eventType: ecmEventTypeEnum("event_type"),
  program: hcpcsProgramEnum("program").notNull().default("ecm"),
  // DHCS's name for the service (ECM, or the Community Support).
  service: text("service").notNull(),
  // DHCS's billing unit ("Per diem", "Per 15 minutes"), where it gives one.
  unit: text("unit"),
  // What DHCS asks for beyond the code, such as billed amounts.
  billingNote: text("billing_note"),
  description: text("description").notNull(),
  dhcsGuidanceVersion: text("dhcs_guidance_version").notNull(),
  active: boolean("active").notNull().default(true),
});

// A client authorized for ECM under a contract, between two dates. Dated,
// not a flag: people are enrolled, disenrolled and enrolled again, and a
// flag can't say which was true on the day of a visit. At most one covers
// any day for a client, so which contract a visit bills is never a choice.
export const ecmEnrollments = pgTable("ecm_enrollments", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  contractId: uuid("contract_id").notNull().references(() => fundingSources.id),
  // From the state's list (migration 0054); what was typed before there
  // was one stays in the column under it.
  population: text("population").$type<EcmPopulation>(),
  populationOfFocus: text("population_of_focus"),
  // When the plan was told they enrolled, and that it ended.
  planNotifiedOn: date("plan_notified_on"),
  endNotifiedOn: date("end_notified_on"),
  enrollmentDate: date("enrollment_date").notNull(),
  disenrollmentDate: date("disenrollment_date"),
  disenrollmentReason: text("disenrollment_reason"),
  recordedById: uuid("recorded_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  disenrolledById: uuid("disenrolled_by_id").references(() => users.id),
});

export const ecmInvoices = pgTable("ecm_invoices", {
  id: uuid("id").primaryKey().defaultRandom(),
  contractId: uuid("contract_id").notNull().references(() => fundingSources.id),
  periodStart: date("period_start").notNull(),
  periodEnd: date("period_end").notNull(),
  // Ten digits, generated, per the DHCS invoice spec.
  invoiceNumber: text("invoice_number").notNull().unique(),
  invoiceDate: date("invoice_date").notNull(),
  status: ecmInvoiceStatusEnum("status").notNull().default("submitted"),
  totalAmount: numeric("total_amount", { precision: 12, scale: 2 }).notNull(),
  // ECM or Community Supports (0043): an invoice carries one program's
  // work. encounterCount counts its lines either way.
  program: hcpcsProgramEnum("program").notNull().default("ecm"),
  encounterCount: smallint("encounter_count").notNull(),
  // The file as it was sent, kept with the invoice: what the plan was
  // sent can be shown exactly, whatever has changed on the records since.
  fileCsv: text("file_csv").notNull(),
  generatedById: uuid("generated_by_id").notNull().references(() => users.id),
  generatedAt: timestamp("generated_at", { withTimezone: true }).notNull().defaultNow(),
  statusChangedById: uuid("status_changed_by_id").references(() => users.id),
  statusChangedAt: timestamp("status_changed_at", { withTimezone: true }),
});

// The billing detail of one contact note. Its day, client and rendering
// staff member are the note's, read through it; whether a contract covers
// it is worked out from the enrollments each time.
export const ecmEncounters = pgTable("ecm_encounters", {
  id: uuid("id").primaryKey().defaultRandom(),
  // One live encounter per note (a partial unique index in the
  // migration); a voided one can be followed by its correction.
  noteId: uuid("note_id").notNull().references(() => notes.id),
  // The note's, copied so a client's encounters are one index away; the
  // migration's trigger refuses a row whose note is somebody else's.
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  eventType: ecmEventTypeEnum("event_type").notNull(),
  modality: ecmModalityEnum("modality").notNull(),
  // For outreach, whether it reached them: the note's contact result,
  // copied when saved.
  outreachOutcome: ecmOutreachOutcomeEnum("outreach_outcome"),
  // Worked out when saved, from the note's staff type and the fields
  // above; kept, so a later DHCS update doesn't rewrite a past claim.
  hcpcsCodeId: uuid("hcpcs_code_id").notNull().references(() => ecmHcpcsCodes.id),
  placeOfService: text("place_of_service").notNull(),
  homelessnessIndicator: boolean("homelessness_indicator").notNull().default(false),
  unitCount: numeric("unit_count", { precision: 8, scale: 2 }).notNull(),
  unitCost: numeric("unit_cost", { precision: 12, scale: 2 }).notNull(),
  chargeAmount: numeric("charge_amount", { precision: 12, scale: 2 }).notNull(),
  // ICD-10, up to ten, in order, per DHCS, SDOH Z-codes included. An array
  // on the row rather than rows of their own, so correcting them before
  // the invoice changes a value instead of deleting rows (hard rule 1).
  diagnosisCodes: text("diagnosis_codes").array().notNull().default(sql`'{}'::text[]`),
  invoiceId: uuid("invoice_id").references(() => ecmInvoices.id),
  recordedById: uuid("recorded_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedById: uuid("updated_by_id").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  voidedById: uuid("voided_by_id").references(() => users.id),
  voidReason: text("void_reason"),
});

// A contract's rate for one Community Supports code (0043). A new rate
// retires the old: at most one live per contract and code.
export const csRates = pgTable("cs_rates", {
  id: uuid("id").primaryKey().defaultRandom(),
  contractId: uuid("contract_id").notNull().references(() => fundingSources.id),
  hcpcsCodeId: uuid("hcpcs_code_id").notNull().references(() => ecmHcpcsCodes.id),
  rate: numeric("rate", { precision: 12, scale: 2 }).notNull(),
  createdById: uuid("created_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
  retiredById: uuid("retired_by_id").references(() => users.id),
});

// The billing of one piece of Community Supports work (0043): a logged
// housing service or a paid deposit, exactly one. Its day, client and
// rendering staff member are the work's, read through it; the contract
// it bills under is its authorization's, read at invoice time. The
// migration's triggers hold it to its work's client and authorization.
export const csBillingLines = pgTable("cs_billing_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  authorizationId: uuid("authorization_id").notNull().references(() => csAuthorizations.id),
  housingServiceId: uuid("housing_service_id").references(() => housingServices.id),
  depositId: uuid("deposit_id").references(() => housingDeposits.id),
  hcpcsCodeId: uuid("hcpcs_code_id").notNull().references(() => ecmHcpcsCodes.id),
  placeOfService: text("place_of_service").notNull(),
  homelessnessIndicator: boolean("homelessness_indicator").notNull().default(false),
  // Worked out on the server from the work and the code's unit, never
  // typed: what's billed is what was logged.
  unitCount: numeric("unit_count", { precision: 8, scale: 2 }).notNull(),
  unitCost: numeric("unit_cost", { precision: 12, scale: 2 }).notNull(),
  chargeAmount: numeric("charge_amount", { precision: 12, scale: 2 }).notNull(),
  diagnosisCodes: text("diagnosis_codes").array().notNull().default(sql`'{}'::text[]`),
  invoiceId: uuid("invoice_id").references(() => ecmInvoices.id),
  recordedById: uuid("recorded_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedById: uuid("updated_by_id").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  voidedById: uuid("voided_by_id").references(() => users.id),
  voidReason: text("void_reason"),
});
