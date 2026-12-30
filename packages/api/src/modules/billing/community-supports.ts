import type { Db } from "@nmbm/db";
import { csAuthorizations, csBillingLines, csRates, ecmHcpcsCodes, fundingSources, housingServices } from "@nmbm/db";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import {
  chargeFor,
  csPeriodOf,
  csUnitsFor,
  CS_SERVICE_DHCS_NAMES,
  CS_SERVICE_LABELS,
  type CsBillingLineUpdate,
  type CsDepositBillingInput,
  type CsLineState,
  type CsService,
  type CsServiceBillingInput,
} from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { lockClient } from "../../lib/client-lock.js";

// Community Supports billing (Cameron, 2026-12-15): the housing work
// logged under an authorization, and the deposits paid under one, billed
// to the contract the authorization is under. Lines go on the same
// invoices as ECM encounters (service.ts), one program an invoice.
//
// What the server decides rather than accepts: which codes fit (the DHCS
// rows for the authorization's service), how many units (the minutes
// logged, under the code's unit), and a deposit's charge (what was paid).
// What it reads rather than stores: a line's day, client and rendering
// staff member (its work's), and its contract (its authorization's).

const tx = (raw: unknown) => raw as Db;

// --- Reading ---------------------------------------------------------------

// A line as the record and the housing section show it, with its state
// worked out here. An invoiced line names the invoice's contract, which
// is what it was billed under whatever its authorization says now.
const LINE_SELECT = sql`
  SELECT l.id, l.participant_id AS "participantId", l.authorization_id AS "authorizationId",
         l.housing_service_id AS "housingServiceId", l.deposit_id AS "depositId",
         to_char(coalesce(s.service_date, d.paid_date), 'YYYY-MM-DD') AS "serviceDate",
         a.service AS "csService", a.authorization_number AS "authorizationNumber",
         (SELECT u.display_name FROM users u WHERE u.id = coalesce(s.author_id, d.requested_by_id)) AS "renderedByName",
         s.minutes, s.note_id AS "noteId",
         c.id AS "hcpcsCodeId", c.hcpcs_code AS "hcpcsCode", c.modifier, c.description AS "codeDescription",
         c.service AS "codeService", c.unit AS "codeUnit",
         l.place_of_service AS "placeOfService", l.homelessness_indicator AS "homelessnessIndicator",
         l.unit_count::text AS "unitCount", l.unit_cost::text AS "unitCost", l.charge_amount::text AS "chargeAmount",
         l.diagnosis_codes AS "diagnosisCodes",
         l.invoice_id AS "invoiceId", i.invoice_number AS "invoiceNumber", i.status AS "invoiceStatus",
         coalesce(fi.name, f.name) AS "contractName",
         l.created_at AS "createdAt",
         (SELECT u.display_name FROM users u WHERE u.id = l.recorded_by_id) AS "recordedByName",
         l.voided_at AS "voidedAt", l.void_reason AS "voidReason",
         CASE
           WHEN l.voided_at IS NOT NULL THEN 'voided'
           WHEN l.invoice_id IS NOT NULL THEN 'invoiced'
           WHEN a.contract_id IS NULL THEN 'no_contract'
           WHEN n.id IS NOT NULL AND n.status <> 'approved' THEN 'awaiting_note'
           ELSE 'ready'
         END AS state
  FROM cs_billing_lines l
  JOIN cs_authorizations a ON a.id = l.authorization_id
  JOIN ecm_hcpcs_codes c ON c.id = l.hcpcs_code_id
  LEFT JOIN housing_services s ON s.id = l.housing_service_id
  LEFT JOIN notes n ON n.id = s.note_id
  LEFT JOIN housing_deposits d ON d.id = l.deposit_id
  LEFT JOIN funding_sources f ON f.id = a.contract_id
  LEFT JOIN ecm_invoices i ON i.id = l.invoice_id
  LEFT JOIN funding_sources fi ON fi.id = i.contract_id
`;

export type CsLineRow = {
  id: string;
  participantId: string;
  authorizationId: string;
  housingServiceId: string | null;
  depositId: string | null;
  serviceDate: string;
  csService: CsService;
  authorizationNumber: string | null;
  renderedByName: string | null;
  minutes: number | null;
  // The contact note the work is, if it was written as one.
  noteId: string | null;
  hcpcsCodeId: string;
  hcpcsCode: string;
  modifier: string | null;
  codeDescription: string;
  codeService: string;
  codeUnit: string | null;
  placeOfService: string;
  homelessnessIndicator: boolean;
  unitCount: string;
  unitCost: string;
  chargeAmount: string;
  diagnosisCodes: string[];
  invoiceId: string | null;
  invoiceNumber: string | null;
  invoiceStatus: string | null;
  contractName: string | null;
  createdAt: string;
  recordedByName: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  state: CsLineState;
};

export async function listLines(db: Db, participantId: string) {
  const rows = await db.execute(sql`${LINE_SELECT}
    WHERE l.participant_id = ${participantId}::uuid
    ORDER BY coalesce(s.service_date, d.paid_date) DESC, l.created_at DESC`);
  return rows as unknown as CsLineRow[];
}

export async function findLine(db: Db, id: string) {
  const rows = await db.execute(sql`${LINE_SELECT} WHERE l.id = ${id}::uuid`);
  return (rows as unknown as CsLineRow[])[0] ?? null;
}

async function linesFor(db: Db, source: Source) {
  const rows = await db.execute(sql`${LINE_SELECT}
    WHERE ${source.kind === "service" ? sql`l.housing_service_id` : sql`l.deposit_id`} = ${source.id}::uuid
    ORDER BY l.created_at DESC`);
  return rows as unknown as CsLineRow[];
}

// The DHCS codes for a housing service, live ones only.
export async function codesForService(db: Db, service: CsService) {
  return db
    .select({
      id: ecmHcpcsCodes.id,
      hcpcsCode: ecmHcpcsCodes.hcpcsCode,
      modifier: ecmHcpcsCodes.modifier,
      description: ecmHcpcsCodes.description,
      service: ecmHcpcsCodes.service,
      unit: ecmHcpcsCodes.unit,
      billingNote: ecmHcpcsCodes.billingNote,
    })
    .from(ecmHcpcsCodes)
    .where(
      and(
        eq(ecmHcpcsCodes.active, true),
        eq(ecmHcpcsCodes.program, "community_supports"),
        eq(ecmHcpcsCodes.service, CS_SERVICE_DHCS_NAMES[service]),
      ),
    )
    .orderBy(asc(ecmHcpcsCodes.hcpcsCode), asc(ecmHcpcsCodes.modifier));
}

async function liveRate(db: Db, contractId: string | null, codeId: string) {
  if (!contractId) return null;
  const [row] = await db
    .select({ rate: csRates.rate })
    .from(csRates)
    .where(and(eq(csRates.contractId, contractId), eq(csRates.hcpcsCodeId, codeId), isNull(csRates.retiredAt)));
  return row?.rate ?? null;
}

export async function listRates(db: Db) {
  const rows = await db.execute(sql`
    SELECT r.id, r.contract_id AS "contractId", f.name AS "contractName",
           r.hcpcs_code_id AS "hcpcsCodeId", c.hcpcs_code AS "hcpcsCode", c.modifier, c.service, c.description, c.unit,
           r.rate::text AS rate, r.created_at AS "createdAt",
           (SELECT u.display_name FROM users u WHERE u.id = r.created_by_id) AS "createdByName"
    FROM cs_rates r JOIN funding_sources f ON f.id = r.contract_id JOIN ecm_hcpcs_codes c ON c.id = r.hcpcs_code_id
    WHERE r.retired_at IS NULL
    ORDER BY f.name, c.service, c.hcpcs_code, c.modifier
  `);
  return rows as unknown as Record<string, unknown>[];
}

// Whether they were without a home on a day, from the housing situation
// recorded as of then: offered as the homelessness indicator's starting
// answer. Only a suggestion; the person billing decides.
async function homelessOn(db: Db, participantId: string, day: string) {
  const rows = (await db.execute(sql`
    SELECT situation FROM housing_statuses
    WHERE participant_id = ${participantId}::uuid AND voided_at IS NULL AND effective_date <= ${day}::date
    ORDER BY effective_date DESC, created_at DESC LIMIT 1
  `)) as unknown as { situation: string }[];
  return rows[0] ? ["unsheltered", "emergency_shelter"].includes(rows[0].situation) : false;
}

// --- The work being billed --------------------------------------------------

type Source = { kind: "service"; id: string } | { kind: "deposit"; id: string };

// The work, its authorization, and the day it bills on: a service's date,
// or the day a deposit was paid.
async function workOf(db: Db, source: Source) {
  const rows = (await db.execute(
    source.kind === "service"
      ? sql`SELECT s.id, s.participant_id AS "participantId", s.authorization_id AS "authorizationId",
                   s.note_id AS "noteId", to_char(s.service_date, 'YYYY-MM-DD') AS day, s.minutes, NULL::text AS amount,
                   NULL::text AS status, s.voided_at AS "voidedAt"
            FROM housing_services s WHERE s.id = ${source.id}::uuid`
      : sql`SELECT d.id, d.participant_id AS "participantId", d.authorization_id AS "authorizationId",
                   NULL::uuid AS "noteId", to_char(d.paid_date, 'YYYY-MM-DD') AS day, NULL::int AS minutes, d.amount::text AS amount,
                   d.status::text AS status, d.voided_at AS "voidedAt"
            FROM housing_deposits d WHERE d.id = ${source.id}::uuid`,
  )) as unknown as {
    id: string;
    participantId: string;
    authorizationId: string;
    noteId: string | null;
    day: string | null;
    minutes: number | null;
    amount: string | null;
    status: string | null;
    voidedAt: string | null;
  }[];
  const work = rows[0];
  if (!work) throw notFound(source.kind === "service" ? "Housing service not found" : "Deposit not found");
  const [auth] = await db.select().from(csAuthorizations).where(eq(csAuthorizations.id, work.authorizationId));
  return { work, auth: auth! };
}

// Where a piece of work stands for the billing form: what it would bill
// as, and what's already billed.
export async function billingFor(db: Db, source: Source) {
  const { work, auth } = await workOf(db, source);
  const codes = await codesForService(db, auth.service);
  const contract = auth.contractId
    ? ((await db.select({ name: fundingSources.name }).from(fundingSources).where(eq(fundingSources.id, auth.contractId)))[0] ?? null)
    : null;
  const offered = await Promise.all(
    codes.map(async (c) => ({
      ...c,
      // What this work bills as under each code, so the form shows it
      // before saving; the server works it out again on save.
      unitCount: source.kind === "deposit" ? "1" : csUnitsFor(c.unit, work.minutes ?? 0),
      rate: source.kind === "deposit" ? work.amount : await liveRate(db, auth.contractId, c.id),
    })),
  );
  return {
    kind: source.kind,
    serviceDate: work.day,
    minutes: work.minutes,
    amount: work.amount,
    csService: auth.service,
    authorizationNumber: auth.authorizationNumber,
    contractId: auth.contractId,
    contractName: contract?.name ?? null,
    codes: offered,
    homelessSuggested: work.day ? await homelessOn(db, work.participantId, work.day) : false,
    lines: await linesFor(db, source),
  };
}

// A per-diem code bills once a day, and a per-month code once a month,
// whichever piece of work it's on.
async function assertPeriodFree(t: Db, participantId: string, code: PeriodCode, day: string, exceptLineId: string | null) {
  if (!(await periodTaken(t, participantId, code, day, exceptLineId))) return;
  const name = `${code.hcpcsCode}${code.modifier ? ` ${code.modifier}` : ""}`;
  throw conflict(
    code.unit === "Per month"
      ? `${name} is billed by the month, and ${csPeriodOf(code.unit, day)} is already billed for them under it.`
      : `${name} is billed by the day, and ${day} is already billed for them under it.`,
  );
}

type PeriodCode = { id: string; hcpcsCode: string; modifier: string | null; unit: string | null };

async function periodTaken(
  t: Db,
  participantId: string,
  code: PeriodCode,
  day: string,
  exceptLineId: string | null,
): Promise<boolean> {
  const period = csPeriodOf(code.unit, day);
  if (!period) return false;
  const monthly = code.unit === "Per month";
  const rows = (await t.execute(sql`
    SELECT count(*)::int AS n FROM cs_billing_lines l
    LEFT JOIN housing_services s ON s.id = l.housing_service_id
    LEFT JOIN housing_deposits d ON d.id = l.deposit_id
    WHERE l.participant_id = ${participantId}::uuid AND l.hcpcs_code_id = ${code.id}::uuid AND l.voided_at IS NULL
      AND ${monthly ? sql`to_char(coalesce(s.service_date, d.paid_date), 'YYYY-MM')` : sql`to_char(coalesce(s.service_date, d.paid_date), 'YYYY-MM-DD')`} = ${period}
      ${exceptLineId ? sql`AND l.id <> ${exceptLineId}::uuid` : sql``}
  `)) as unknown as { n: number }[];
  return rows[0]!.n > 0;
}

// The checks every line passes, new or corrected.
async function priced(
  db: Db,
  source: Source,
  hcpcsCodeId: string | null,
  unitCost: string | null | undefined,
) {
  const { work, auth } = await workOf(db, source);
  if (work.voidedAt) throw conflict("That was voided, so it can't be billed");
  if (auth.voidedAt || auth.status !== "approved") throw unprocessable("Only work under an approved authorization can be billed");
  if (source.kind === "deposit" && work.status !== "paid") {
    throw unprocessable("A deposit is billed once it's paid: the plan is invoiced for money that went out.");
  }
  const codes = await codesForService(db, auth.service);
  const code = source.kind === "deposit" ? codes[0] : codes.find((c) => c.id === hcpcsCodeId);
  if (!code) {
    throw unprocessable(
      source.kind === "deposit"
        ? "DHCS has no live code for Housing Deposits."
        : `Choose one of DHCS's codes for ${CS_SERVICE_LABELS[auth.service]}.`,
    );
  }
  const unitCount = source.kind === "deposit" ? "1" : csUnitsFor(code.unit, work.minutes ?? 0);
  if (!unitCount) {
    throw unprocessable(
      code.unit === "Per 15 minutes"
        ? `${work.minutes} minutes is under the 8 minutes a 15-minute unit needs, so it can't be billed under ${code.hcpcsCode}.`
        : `${code.hcpcsCode} isn't billed in a unit this work can be counted in.`,
    );
  }
  const cost = source.kind === "deposit" ? work.amount! : (unitCost ?? (await liveRate(db, auth.contractId, code.id)));
  if (!cost) throw unprocessable(`There's no rate for ${code.hcpcsCode} on this contract, so give the cost of a unit.`);
  return { work, auth, code, unitCount, unitCost: cost, chargeAmount: chargeFor(unitCount, cost) };
}

// One contact is paid for once: a note billed to the plan as ECM isn't
// billed again as Community Supports, nor the other way (service.ts).
async function assertNotEcm(t: Db, noteId: string) {
  const rows = (await t.execute(sql`
    SELECT count(*)::int AS n FROM ecm_encounters WHERE note_id = ${noteId}::uuid AND voided_at IS NULL
  `)) as unknown as { n: number }[];
  if (rows[0]!.n > 0) throw conflict("This note is already billed as ECM, and one contact is billed once. Void that billing first.");
}

export async function recordLine(
  db: Db,
  source: Source,
  input: CsServiceBillingInput | CsDepositBillingInput,
  actorId: string,
) {
  if (input.diagnosisCodes.length === 0) {
    throw unprocessable("Give at least one diagnosis code: DHCS's invoice requires one.");
  }
  return db.transaction(async (raw) => {
    const t = tx(raw);
    // The client first, then the work: a note being edited, or an
    // authorization being ended, changes what there is to bill.
    await lockClient(t, (await workOf(t, source)).work.participantId);
    const { work, auth, code, unitCount, unitCost, chargeAmount } = await priced(
      t,
      source,
      "hcpcsCodeId" in input ? input.hcpcsCodeId : null,
      "unitCost" in input ? input.unitCost : null,
    );
    if (work.noteId) await assertNotEcm(t, work.noteId);
    await assertPeriodFree(t, work.participantId, code, work.day!, null);
    let row;
    try {
      [row] = await t
        .insert(csBillingLines)
        .values({
          participantId: work.participantId,
          authorizationId: auth.id,
          housingServiceId: source.kind === "service" ? source.id : null,
          depositId: source.kind === "deposit" ? source.id : null,
          hcpcsCodeId: code.id,
          placeOfService: input.placeOfService,
          homelessnessIndicator: input.homelessnessIndicator,
          unitCount,
          unitCost,
          chargeAmount,
          diagnosisCodes: input.diagnosisCodes,
          recordedById: actorId,
        })
        .returning({ id: csBillingLines.id });
    } catch (e) {
      const name = (e as { constraint_name?: string }).constraint_name;
      if (name === "cs_billing_lines_one_per_service" || name === "cs_billing_lines_one_per_deposit") {
        throw conflict("This is already billed. Correct that, or void it first.");
      }
      throw e;
    }
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.cs_line_recorded",
      entityType: "participant",
      entityId: work.participantId,
      detail: `${CS_SERVICE_LABELS[auth.service]} on ${work.day}: ${code.hcpcsCode}${code.modifier ? ` ${code.modifier}` : ""}, ${unitCount} × ${unitCost} = ${chargeAmount}`,
    });
    return findLine(t, row!.id);
  });
}

// Corrected before it's invoiced. Once the plan has been sent it, a void
// they can see beats an edit they can't.
export async function updateLine(db: Db, id: string, input: CsBillingLineUpdate, actorId: string) {
  const existing = await findLine(db, id);
  if (!existing) throw notFound("Billing not found");
  if (existing.voidedAt) throw conflict("Voided billing can't be changed");
  if (existing.invoiceId) throw conflict("This is on an invoice. Void it rather than change what the plan was sent.");
  if (input.diagnosisCodes && input.diagnosisCodes.length === 0) {
    throw unprocessable("Give at least one diagnosis code: DHCS's invoice requires one.");
  }
  const source: Source = existing.housingServiceId
    ? { kind: "service", id: existing.housingServiceId }
    : { kind: "deposit", id: existing.depositId! };
  if (source.kind === "deposit" && input.unitCost !== undefined) {
    throw unprocessable("A deposit bills the amount paid, so its cost isn't changed here.");
  }
  const codeChanged = input.hcpcsCodeId !== undefined && input.hcpcsCodeId !== existing.hcpcsCodeId;
  // A new code takes its own rate unless a cost is given; the same code
  // keeps the cost already on the line.
  return db.transaction(async (raw) => {
    const t = tx(raw);
    await lockClient(t, existing.participantId);
    const { work, code, unitCount, unitCost, chargeAmount } = await priced(
      t,
      source,
      input.hcpcsCodeId ?? existing.hcpcsCodeId,
      input.unitCost ?? (codeChanged ? null : existing.unitCost),
    );
    await assertPeriodFree(t, work.participantId, code, work.day!, id);
    const [row] = await t
      .update(csBillingLines)
      .set({
        hcpcsCodeId: code.id,
        unitCount,
        unitCost,
        chargeAmount,
        ...(input.placeOfService !== undefined ? { placeOfService: input.placeOfService } : {}),
        ...(input.homelessnessIndicator !== undefined ? { homelessnessIndicator: input.homelessnessIndicator } : {}),
        ...(input.diagnosisCodes !== undefined ? { diagnosisCodes: input.diagnosisCodes } : {}),
        updatedById: actorId,
        updatedAt: new Date(),
      })
      .where(and(eq(csBillingLines.id, id), isNull(csBillingLines.invoiceId), isNull(csBillingLines.voidedAt)))
      .returning({ id: csBillingLines.id });
    if (!row) throw conflict("This was invoiced or voided while you were editing it.");
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.cs_line_corrected",
      entityType: "participant",
      entityId: work.participantId,
      detail: `Was ${existing.hcpcsCode}${existing.modifier ? ` ${existing.modifier}` : ""} ${existing.chargeAmount}, now ${code.hcpcsCode}${code.modifier ? ` ${code.modifier}` : ""} ${chargeAmount}`,
    });
    return findLine(t, id);
  });
}

// Withdrawn, never deleted: it drops out of future invoices and stays on
// the record, and the work it billed can be billed again.
export async function voidLine(db: Db, id: string, reason: string, actorId: string) {
  const existing = await findLine(db, id);
  if (!existing) throw notFound("Billing not found");
  return db.transaction(async (raw) => {
    const t = tx(raw);
    const [row] = await t
      .update(csBillingLines)
      .set({ voidedAt: new Date(), voidedById: actorId, voidReason: reason })
      .where(and(eq(csBillingLines.id, id), isNull(csBillingLines.voidedAt)))
      .returning({ id: csBillingLines.id });
    if (!row) throw conflict("This billing has already been voided");
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.cs_line_voided",
      entityType: "participant",
      entityId: existing.participantId,
      detail: `${existing.hcpcsCode} on ${existing.serviceDate}. ${existing.invoiceNumber ? `On invoice ${existing.invoiceNumber}. ` : ""}${reason}`,
    });
    return findLine(t, id);
  });
}

// Housing work written as a note follows the note (housing/work-notes.ts):
// `next` is what the entry says now, or null when it's coming off the log.
// This changes the entry and keeps its billing true to it, inside the
// caller's transaction with the client's row held.
//
// - On an invoice, nothing the plan was told can change: the billing is
//   voided first, by somebody who may.
// - Not invoiced, it's counted again under the same code at the same cost a
//   unit. If that no longer works (another service's code, too few minutes,
//   the day already billed), it is voided, saying why: left alone it would go
//   out with units nobody worked.
//
// Returns whether it voided the billing, for the author to be told.
export async function followWork(
  t: Db,
  serviceId: string,
  next: Pick<typeof housingServices.$inferInsert, "authorizationId" | "serviceDate" | "minutes" | "activity" | "contactMethod"> | null,
  actorId: string,
): Promise<{ billingVoided: boolean }> {
  const change = async () => {
    if (next) await t.update(housingServices).set(next).where(eq(housingServices.id, serviceId));
  };
  const line = (await linesFor(t, { kind: "service", id: serviceId })).find((l) => !l.voidedAt);
  if (!line) {
    await change();
    return { billingVoided: false };
  }
  const told = !next || next.authorizationId !== line.authorizationId || next.serviceDate !== line.serviceDate || next.minutes !== line.minutes;
  if (told && line.invoiceId) {
    throw conflict(
      `This housing work is billed on invoice ${line.invoiceNumber}, with its date, minutes and authorization. Ask for that billing to be voided before changing them. The rest of the note can be changed.`,
    );
  }
  if (!told) {
    await change();
    return { billingVoided: false };
  }
  if (!next) {
    await voidLine(t, line.id, "The note was changed, so this is no longer housing work on the log", actorId);
    return { billingVoided: true };
  }
  await change();
  const [auth] = await t.select().from(csAuthorizations).where(eq(csAuthorizations.id, next.authorizationId));
  const code = (await codesForService(t, auth!.service)).find((c) => c.id === line.hcpcsCodeId);
  const unitCount = code ? csUnitsFor(code.unit, next.minutes) : null;
  if (!code || !unitCount || (await periodTaken(t, line.participantId, code, next.serviceDate, line.id))) {
    await voidLine(t, line.id, "The note was changed, and the work no longer bills under this code", actorId);
    return { billingVoided: true };
  }
  const chargeAmount = chargeFor(unitCount, line.unitCost);
  await t
    .update(csBillingLines)
    .set({ authorizationId: auth!.id, unitCount, chargeAmount, updatedById: actorId, updatedAt: new Date() })
    .where(eq(csBillingLines.id, line.id));
  if (chargeAmount !== line.chargeAmount) {
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.cs_line_corrected",
      entityType: "participant",
      entityId: line.participantId,
      detail: `Its note changed. Was ${line.hcpcsCode} ${line.chargeAmount}, now ${chargeAmount}`,
    });
  }
  return { billingVoided: false };
}

// --- Which contract an authorization bills under ---------------------------

// Lines not yet invoiced follow it to the new contract (the contract is
// read at invoice time); invoiced ones stay on the invoice they went out on.
export async function setAuthorizationContract(db: Db, authorizationId: string, contractId: string | null, actorId: string) {
  const [auth] = await db.select().from(csAuthorizations).where(eq(csAuthorizations.id, authorizationId));
  if (!auth) throw notFound("Authorization not found");
  if (auth.voidedAt) throw conflict("That authorization was voided");
  let contractName = "no contract";
  if (contractId) {
    const [contract] = await db.select().from(fundingSources).where(eq(fundingSources.id, contractId));
    if (!contract) throw notFound("Contract not found");
    if (!contract.active && auth.contractId !== contractId) {
      throw unprocessable(`${contract.name} has been retired, so nothing new is billed under it`);
    }
    contractName = contract.name;
  }
  if (auth.contractId === contractId) return auth;
  return db.transaction(async (raw) => {
    const t = tx(raw);
    const [row] = await t
      .update(csAuthorizations)
      .set({ contractId })
      .where(eq(csAuthorizations.id, authorizationId))
      .returning();
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.cs_authorization_contract",
      entityType: "participant",
      entityId: auth.participantId,
      detail: `${CS_SERVICE_LABELS[auth.service]} authorization ${auth.authorizationNumber ?? "(no number)"} billed under ${contractName}`,
    });
    return row!;
  });
}

// --- Rates --------------------------------------------------------------------

export async function setRate(db: Db, input: { contractId: string; hcpcsCodeId: string; rate: string }, actorId: string) {
  const [contract] = await db.select().from(fundingSources).where(eq(fundingSources.id, input.contractId));
  if (!contract) throw notFound("Contract not found");
  const [code] = await db.select().from(ecmHcpcsCodes).where(eq(ecmHcpcsCodes.id, input.hcpcsCodeId));
  if (!code || code.program !== "community_supports") throw unprocessable("Choose a Community Supports code");
  return db.transaction(async (raw) => {
    const t = tx(raw);
    // A new rate retires the one before it, under a lock so two at once
    // can't both be live.
    await t.execute(sql`select pg_advisory_xact_lock(hashtext(${`cs_rate:${input.contractId}:${input.hcpcsCodeId}`}))`);
    const [old] = await t
      .update(csRates)
      .set({ retiredAt: new Date(), retiredById: actorId })
      .where(and(eq(csRates.contractId, input.contractId), eq(csRates.hcpcsCodeId, input.hcpcsCodeId), isNull(csRates.retiredAt)))
      .returning({ rate: csRates.rate });
    const [row] = await t
      .insert(csRates)
      .values({ contractId: input.contractId, hcpcsCodeId: input.hcpcsCodeId, rate: input.rate, createdById: actorId })
      .returning();
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.cs_rate_set",
      entityType: "funding_source",
      entityId: input.contractId,
      detail: `${code.hcpcsCode}${code.modifier ? ` ${code.modifier}` : ""}: ${old ? `${old.rate} to ` : ""}${input.rate}`,
    });
    return row!;
  });
}

export async function retireRate(db: Db, id: string, actorId: string) {
  const [existing] = await db.select().from(csRates).where(eq(csRates.id, id));
  if (!existing) throw notFound("Rate not found");
  return db.transaction(async (raw) => {
    const t = tx(raw);
    const [row] = await t
      .update(csRates)
      .set({ retiredAt: new Date(), retiredById: actorId })
      .where(and(eq(csRates.id, id), isNull(csRates.retiredAt)))
      .returning();
    if (!row) throw conflict("That rate was already taken off");
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.cs_rate_retired",
      entityType: "funding_source",
      entityId: existing.contractId,
      detail: `Rate ${existing.rate} taken off`,
    });
    return row;
  });
}

// --- Invoices ------------------------------------------------------------------

// A contract's ready lines in a period: live, un-invoiced, under an
// authorization billed under the contract, on a day in the period, and,
// where the work was written as a note, that note approved (Cameron,
// 2026-12-30: as ECM does).
// Locked like ECM's, so one line can't go on two invoices.
export async function invoiceable(db: Db, contractId: string, from: string, to: string, lock: boolean, waiting = false) {
  const rows = await db.execute(sql`
    SELECT l.id, l.charge_amount::text AS "chargeAmount"
    FROM cs_billing_lines l
    JOIN cs_authorizations a ON a.id = l.authorization_id
    LEFT JOIN housing_services s ON s.id = l.housing_service_id
    LEFT JOIN housing_deposits d ON d.id = l.deposit_id
    LEFT JOIN notes n ON n.id = s.note_id
    WHERE l.invoice_id IS NULL AND l.voided_at IS NULL
      AND a.contract_id = ${contractId}::uuid
      AND ${waiting ? sql`n.status <> 'approved'` : sql`(n.id IS NULL OR n.status = 'approved')`}
      AND coalesce(s.service_date, d.paid_date) BETWEEN ${from}::date AND ${to}::date
    ORDER BY coalesce(s.service_date, d.paid_date), l.created_at
    ${lock ? sql`FOR UPDATE OF l` : sql``}
  `);
  return rows as unknown as { id: string; chargeAmount: string }[];
}

// Ones that would be ready but for their note's approval.
export async function waitingInPeriod(db: Db, contractId: string, from: string, to: string) {
  return (await invoiceable(db, contractId, from, to, false, true)).length;
}

// Lines in the period that no invoice can take yet, because their
// authorization isn't under any contract.
export async function withoutContractInPeriod(db: Db, from: string, to: string) {
  const rows = (await db.execute(sql`
    SELECT count(*)::int AS n
    FROM cs_billing_lines l
    JOIN cs_authorizations a ON a.id = l.authorization_id
    LEFT JOIN housing_services s ON s.id = l.housing_service_id
    LEFT JOIN housing_deposits d ON d.id = l.deposit_id
    WHERE l.invoice_id IS NULL AND l.voided_at IS NULL AND a.contract_id IS NULL
      AND coalesce(s.service_date, d.paid_date) BETWEEN ${from}::date AND ${to}::date
  `)) as unknown as { n: number }[];
  return rows[0]!.n;
}

// Every field the DHCS invoice wants, in the shape service.invoiceLine
// reads, plus the plan's authorization number (DHCS's optional field 40,
// which plans use to match Community Supports work to what they approved).
export async function invoiceRows(db: Db, invoiceId: string) {
  const rows = await db.execute(sql`
    SELECT
      u.npi AS rendering_npi, u.display_name AS rendering_name,
      p.medi_cal_cin AS cin, p.client_id,
      p.first_name, p.last_name, to_char(p.date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
      p.address_line1, p.city, p.postal_code,
      l.homelessness_indicator,
      f.invoice_payer_id, f.invoice_payer_name,
      c.hcpcs_code, c.modifier, c.service AS service_name,
      to_char(coalesce(s.service_date, d.paid_date), 'YYYY-MM-DD') AS service_date,
      l.unit_count::text AS unit_count, l.place_of_service, l.unit_cost::text AS unit_cost,
      l.charge_amount::text AS charge_amount,
      array_to_string(l.diagnosis_codes, ';') AS diagnosis_codes,
      a.authorization_number
    FROM cs_billing_lines l
    JOIN ecm_invoices i ON i.id = l.invoice_id
    JOIN funding_sources f ON f.id = i.contract_id
    JOIN ecm_hcpcs_codes c ON c.id = l.hcpcs_code_id
    JOIN participants p ON p.id = l.participant_id
    JOIN cs_authorizations a ON a.id = l.authorization_id
    LEFT JOIN housing_services s ON s.id = l.housing_service_id
    LEFT JOIN housing_deposits d ON d.id = l.deposit_id
    JOIN users u ON u.id = coalesce(s.author_id, d.requested_by_id)
    WHERE l.invoice_id = ${invoiceId}::uuid
    ORDER BY coalesce(s.service_date, d.paid_date), p.client_number, l.created_at
  `);
  return rows as unknown as Record<string, string | boolean | null>[];
}
