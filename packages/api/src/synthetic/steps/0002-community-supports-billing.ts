import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@nmbm/db";
import { csAuthorizations, ecmHcpcsCodes, housingDeposits, housingServices, users } from "@nmbm/db";
import { addDays, todayInOrg, type CsService } from "@nmbm/shared";
import * as billing from "../../modules/billing/service.js";
import * as cs from "../../modules/billing/community-supports.js";
import { findProfile } from "../../modules/billing/repository.js";

// Community Supports billing (migration 0043) on the demo data: a Kaiser
// ILS contract with a rate for each housing code, every approved
// housing authorization put under it, the logged work and paid deposits
// billed, and an invoice for everything before this month, so staging
// shows billed, invoiced and ready-to-invoice work side by side.

const DOMAIN = "nmbm.example.org";

// What the demo contract pays. Invented; NMBM's real rates are theirs to
// enter.
const RATES: [code: string, modifier: string, rate: string][] = [
  ["T2040", "U6", "21.15"],
  ["T2041", "U6", "21.15"],
  ["T2050", "U6", "95.00"],
  ["T2051", "U6", "95.00"],
  ["H0043", "U6", "110.00"],
  ["H2016", "U6", "110.00"],
];

// The code each service's work is billed under here.
const BILLED_AS: Record<Exclude<CsService, "housing_deposits">, [string, string]> = {
  housing_tenancy_sustaining: ["T2040", "U6"],
  housing_transition_navigation: ["H2016", "U6"],
};

export async function run(db: Db): Promise<string> {
  const [coordinator] = await db.select({ id: users.id }).from(users).where(eq(users.email, `b.ward@${DOMAIN}`));
  if (!coordinator) throw new Error(`b.ward@${DOMAIN} is missing`);
  const actor = coordinator.id;
  const counts: Record<string, number> = {};
  const bump = (key: string, n = 1) => (counts[key] = (counts[key] ?? 0) + n);

  const contract = await billing.addContract(
    db,
    { name: "Kaiser ILS Community Supports", payer: "kaiser", invoicePayerName: "Kaiser Permanente ILS", invoicePayerId: "KPILS", unitRate: null },
    actor,
  );
  bump("contracts");

  const codes = await db.select().from(ecmHcpcsCodes).where(and(eq(ecmHcpcsCodes.program, "community_supports"), eq(ecmHcpcsCodes.active, true)));
  const codeId = (hcpcs: string, modifier: string) => codes.find((c) => c.hcpcsCode === hcpcs && c.modifier === modifier)?.id;
  for (const [hcpcs, modifier, rate] of RATES) {
    const id = codeId(hcpcs, modifier);
    if (!id) continue;
    await cs.setRate(db, { contractId: contract.id, hcpcsCodeId: id, rate }, actor);
    bump("rates");
  }

  const auths = await db
    .select()
    .from(csAuthorizations)
    .where(and(eq(csAuthorizations.status, "approved"), isNull(csAuthorizations.voidedAt)));
  for (const a of auths) {
    await cs.setAuthorizationContract(db, a.id, contract.id, actor);
    bump("authorizations under the contract");
  }

  const services = await db
    .select({ id: housingServices.id, authorizationId: housingServices.authorizationId })
    .from(housingServices)
    .where(isNull(housingServices.voidedAt));
  for (const s of services) {
    const auth = auths.find((a) => a.id === s.authorizationId);
    if (!auth || auth.service === "housing_deposits") continue;
    const [hcpcs, modifier] = BILLED_AS[auth.service];
    const id = codeId(hcpcs, modifier);
    if (!id) continue;
    await cs.recordLine(
      db,
      { kind: "service", id: s.id },
      { hcpcsCodeId: id, placeOfService: "12", homelessnessIndicator: false, diagnosisCodes: ["Z59.811"], unitCost: null },
      actor,
    );
    bump("housing services billed");
  }

  const deposits = await db
    .select({ id: housingDeposits.id })
    .from(housingDeposits)
    .where(and(eq(housingDeposits.status, "paid"), isNull(housingDeposits.voidedAt)));
  for (const d of deposits) {
    await cs.recordLine(db, { kind: "deposit", id: d.id }, { placeOfService: "12", homelessnessIndicator: true, diagnosisCodes: ["Z59.01"] }, actor);
    bump("deposits billed");
  }

  // Everything before this month on one invoice; this month's stays
  // ready, so both show.
  const firstOfMonth = `${todayInOrg().slice(0, 8)}01`;
  const period = { program: "community_supports" as const, contractId: contract.id, periodStart: addDays(firstOfMonth, -365), periodEnd: addDays(firstOfMonth, -1) };
  const preview = await billing.previewInvoice(db, period);
  if (preview.encounterCount > 0 && (await findProfile(db))) {
    await billing.generateInvoice(db, { ...period, invoiceDate: todayInOrg() }, actor);
    bump("Community Supports invoices");
  }

  return Object.entries(counts)
    .map(([k, n]) => `${n} ${k}`)
    .join(", ");
}
