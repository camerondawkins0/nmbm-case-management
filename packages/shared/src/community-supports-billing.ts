import { z } from "zod";
import type { CsService } from "./housing.js";

// Community Supports billing (Cameron, 2026-12-15). NMBM record housing
// Community Supports authorizations, the work done under them and the
// deposits paid (housing.ts). This bills that work to the contract its
// authorization is under, on the same invoices as ECM, in DHCS's invoice
// layout. Built for the three housing services NMBM are authorized for;
// the other Community Supports wait until NMBM say they're contracted
// for them (docs/DISCOVERY_FOLLOWUP.md).
//
// What the server decides rather than accepts:
// - which codes fit: the DHCS rows for the authorization's service;
// - the units: from the minutes logged and the code's billing unit;
// - a deposit's charge: the amount paid.
// What's derived rather than stored (CLAUDE.md rule 9): a line's day,
// client and rendering staff member are its work's, and the contract it
// bills under is its authorization's.

// DHCS's name for each housing service, as the code table has it (0038).
// Housing outreach (T1016) is left out on purpose: DHCS bill it only
// before services start, and work here is logged under an authorization
// that has already started.
export const CS_SERVICE_DHCS_NAMES: Record<CsService, string> = {
  housing_transition_navigation: "Housing Transition Navigation Services",
  housing_deposits: "Housing Deposits",
  housing_tenancy_sustaining: "Housing Tenancy and Sustaining Services",
};

// How many units a piece of logged work bills as, under a code's DHCS
// unit. Null when it can't be billed under that unit at all.
//
// Fifteen-minute units follow the 8-minute rule: a unit for each full 15
// minutes, and one more for a remainder of 8 minutes or more. Under 8
// minutes bills nothing. Rounding every visit up (as an authorization's
// units-used count does, to be safe about running out) would bill time
// that wasn't spent.
export function csUnitsFor(unit: string | null, minutes: number): string | null {
  switch (unit) {
    case "Per 15 minutes": {
      const units = Math.floor((minutes + 7) / 15);
      return units > 0 ? String(units) : null;
    }
    case "Per diem":
    case "Per month":
    case "Per service":
      return "1";
    default:
      return null;
  }
}

// Units a code bills once in, over a period: a second line for the same
// client, code and day (or month) would bill the period twice.
export function csPeriodOf(unit: string | null, day: string): string | null {
  if (unit === "Per diem") return day;
  if (unit === "Per month") return day.slice(0, 7);
  return null;
}

export const CS_LINE_STATES = ["voided", "invoiced", "no_contract", "awaiting_note", "ready"] as const;
export type CsLineState = (typeof CS_LINE_STATES)[number];
export const CS_LINE_STATE_LABELS: Record<CsLineState, string> = {
  voided: "Voided",
  invoiced: "Invoiced",
  no_contract: "No contract on the authorization",
  awaiting_note: "Waiting for note approval",
  ready: "Ready to invoice",
};

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const money = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, "An amount in dollars, like 450 or 450.50");
const diagnosisCodes = z
  .array(z.string().trim().toUpperCase().regex(/^[A-Z][0-9][0-9A-Z](\.?[0-9A-Z]{1,4})?$/, "An ICD-10 code, like Z59.01"))
  .max(10, "Up to ten diagnosis codes")
  .refine((codes) => new Set(codes).size === codes.length, "Each diagnosis code once");
const placeOfService = z.string().trim().regex(/^\d{2}$/, "A place of service is two digits, like 11 or 12");

// Billing a logged housing service. The units aren't here: they're the
// minutes logged, under the chosen code's unit.
export const csServiceBillingSchema = z.object({
  hcpcsCodeId: z.string().uuid(),
  placeOfService,
  // Left out, it's the contract's rate for the code.
  unitCost: z.preprocess(blankToNull, money.nullish()),
  homelessnessIndicator: z.boolean().default(false),
  diagnosisCodes: diagnosisCodes.default([]),
});
export type CsServiceBillingInput = z.infer<typeof csServiceBillingSchema>;

// Billing a paid deposit: one code (H0044 U2), one unit, the amount paid.
export const csDepositBillingSchema = z.object({
  placeOfService,
  homelessnessIndicator: z.boolean().default(false),
  diagnosisCodes: diagnosisCodes.default([]),
});
export type CsDepositBillingInput = z.infer<typeof csDepositBillingSchema>;

export const csBillingLineUpdateSchema = z
  .object({
    hcpcsCodeId: z.string().uuid().optional(),
    placeOfService: placeOfService.optional(),
    unitCost: money.optional(),
    homelessnessIndicator: z.boolean().optional(),
    diagnosisCodes: diagnosisCodes.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });
export type CsBillingLineUpdate = z.infer<typeof csBillingLineUpdateSchema>;

// Which contract an authorization's work is billed under. Null takes it
// off any.
export const csAuthorizationContractSchema = z.object({
  contractId: z.string().uuid().nullable(),
});

export const csRateSchema = z.object({
  contractId: z.string().uuid(),
  hcpcsCodeId: z.string().uuid(),
  rate: money,
});
