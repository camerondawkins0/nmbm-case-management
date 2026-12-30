import { boolean, pgTable, uuid, text, date, timestamp } from "drizzle-orm/pg-core";
import type { PlanFeed } from "@nmbm/shared";
import { participants } from "./participants.js";
import { episodes } from "./episodes.js";
import { users } from "./users.js";
import {
  incomingReferralCloseReasonEnum,
  incomingReferralSourceEnum,
  incomingReferralStatusEnum,
  outreachMethodEnum,
  payerEnum,
  referralPriorityEnum,
} from "./enums.js";

// A link a partner agency uses to send referrals in, signed out. Only a
// hash of its secret is kept. See migration 0025.
export const partnerReferralLinks = pgTable("partner_referral_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  partnerName: text("partner_name").notNull(),
  sourceType: incomingReferralSourceEnum("source_type").notNull(),
  partnerContact: text("partner_contact"),
  tokenHash: text("token_hash").notNull().unique(),
  expiresOn: date("expires_on"),
  createdById: uuid("created_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  revokedById: uuid("revoked_by_id").references(() => users.id),
});

// People referred to NMBM. See migration 0013.
export const incomingReferrals = pgTable("incoming_referrals", {
  id: uuid("id").primaryKey().defaultRandom(),
  receivedDate: date("received_date").notNull(),
  sourceType: incomingReferralSourceEnum("source_type").notNull(),
  sourceName: text("source_name"),
  sourceContact: text("source_contact"),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  dateOfBirth: date("date_of_birth"),
  phone: text("phone"),
  payer: payerEnum("payer"),
  reason: text("reason").notNull(),
  status: incomingReferralStatusEnum("status").notNull().default("new"),
  // Null only for a referral a partner sent through their link (0025).
  recordedById: uuid("recorded_by_id").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  participantId: uuid("participant_id").references(() => participants.id),
  episodeId: uuid("episode_id").references(() => episodes.id),
  admittedById: uuid("admitted_by_id").references(() => users.id),
  admittedAt: timestamp("admitted_at", { withTimezone: true }),
  closeReason: incomingReferralCloseReasonEnum("close_reason"),
  closeNote: text("close_note"),
  closedById: uuid("closed_by_id").references(() => users.id),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  outcomeReportedById: uuid("outcome_reported_by_id").references(() => users.id),
  outcomeReportedAt: timestamp("outcome_reported_at", { withTimezone: true }),
  partnerLinkId: uuid("partner_link_id").references(() => partnerReferralLinks.id),
  addressLine1: text("address_line1"),
  addressLine2: text("address_line2"),
  city: text("city"),
  state: text("state"),
  postalCode: text("postal_code"),
  insuranceProvider: text("insurance_provider"),
  requestedNeeds: text("requested_needs").array(),
  additionalNeeds: text("additional_needs"),
  consentAttestedAt: timestamp("consent_attested_at", { withTimezone: true }),
  // First outreach (migration 0053). Null received_at: from before the time
  // was kept, so not checked. Null priority reads as routine.
  receivedAt: timestamp("received_at", { withTimezone: true }),
  priority: referralPriorityEnum("priority"),
  planReferralDate: date("plan_referral_date"),
  planAssignedDate: date("plan_assigned_date"),
  // Migration 0054.
  planFeed: text("plan_feed").$type<PlanFeed>(),
  lateReason: text("late_reason"),
  lateReasonById: uuid("late_reason_by_id").references(() => users.id),
  lateReasonAt: timestamp("late_reason_at", { withTimezone: true }),
});

// Each attempt to reach the person referred, reached or not. Voided, never
// deleted. attempted_at is when it was made; created_at, when it was typed.
export const referralOutreach = pgTable("referral_outreach", {
  id: uuid("id").primaryKey().defaultRandom(),
  referralId: uuid("referral_id").notNull().references(() => incomingReferrals.id),
  attemptedAt: timestamp("attempted_at", { withTimezone: true }).notNull(),
  method: outreachMethodEnum("method").notNull(),
  reached: boolean("reached").notNull(),
  note: text("note"),
  recordedById: uuid("recorded_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  voidedById: uuid("voided_by_id").references(() => users.id),
  voidReason: text("void_reason"),
});

export const incomingReferralNotes = pgTable("incoming_referral_notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  referralId: uuid("referral_id").notNull().references(() => incomingReferrals.id),
  body: text("body").notNull(),
  createdById: uuid("created_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
