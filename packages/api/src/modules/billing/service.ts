import type { Db } from "@nmbm/db";
import { billingProfile, csBillingLines, ecmEncounters, ecmEnrollments, ecmInvoices, fundingSources, notes, users } from "@nmbm/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  addDays,
  chargeFor,
  sumMoney,
  todayInOrg,
  ECM_EVENT_TYPE_LABELS,
  ECM_MODALITY_LABELS,
  ECM_STAFF_TYPE_LABELS,
  HCPCS_PROGRAM_LABELS,
  PAYER_LABELS,
  type BillingContractInput,
  type BillingProfileInput,
  type EcmEncounterInput,
  type EcmEncounterUpdate,
  type EcmEnrollmentInput,
  type EcmEnrollmentUpdate,
  type EcmEventType,
  type EcmInvoiceInput,
  type EcmInvoiceStatus,
  type EcmModality,
  type EcmStaffType,
} from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { toCsv } from "../../lib/csv.js";
import { lockClient } from "../../lib/client-lock.js";
import * as repo from "./repository.js";
import * as cs from "./community-supports.js";

// Health plan billing (CalAIM ECM), from the WSL system's ecm-billing
// module. What the server decides rather than accepts, because a client
// shouldn't be trusted to assert it:
//
// - the code: worked out from the kind of encounter, how it was delivered
//   and the note's staff type against DHCS's table. Nobody sends one;
// - the staff type: the note's clinical-staff mark, fixed when the note
//   was written, because your own licensure isn't a field you fill in;
// - the outreach outcome: the note's contact result;
// - whether it's covered, and under which contract: the enrollment
//   covering the note's day, worked out whenever it's read.

const tx = (raw: unknown) => raw as Db;

// --- Setup --------------------------------------------------------------

export async function saveProfile(db: Db, input: BillingProfileInput, actorId: string) {
  const existing = await repo.findProfile(db);
  return db.transaction(async (raw) => {
    const t = tx(raw);
    const values = { ...input, tin: input.tin.replace("-", ""), updatedById: actorId, updatedAt: new Date() };
    const [row] = existing
      ? await t.update(billingProfile).set(values).where(eq(billingProfile.id, existing.id)).returning()
      : await t.insert(billingProfile).values(values).returning();
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.profile_saved",
      entityType: "billing_profile",
      entityId: row!.id,
      detail: existing ? "Changed NMBM's billing details" : "Set up NMBM's billing details",
    });
    return row!;
  });
}

export async function addContract(db: Db, input: BillingContractInput, actorId: string) {
  return db.transaction(async (raw) => {
    const t = tx(raw);
    const [row] = await t
      .insert(fundingSources)
      .values({
        name: input.name,
        payer: input.payer,
        invoicePayerName: input.invoicePayerName,
        invoicePayerId: input.invoicePayerId ?? null,
        unitRate: input.unitRate ?? null,
        createdById: actorId,
      })
      .returning();
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.contract_added",
      entityType: "funding_source",
      entityId: row!.id,
      detail: `${input.name} (${PAYER_LABELS[input.payer]})`,
    });
    return row!;
  });
}

export async function updateContract(
  db: Db,
  id: string,
  input: Partial<BillingContractInput> & { active?: boolean },
  actorId: string,
) {
  const existing = await repo.findContract(db, id);
  if (!existing) throw notFound("Contract not found");
  const values: Partial<typeof fundingSources.$inferInsert> = {};
  if (input.name !== undefined) values.name = input.name;
  if (input.payer !== undefined) values.payer = input.payer;
  if (input.invoicePayerName !== undefined) values.invoicePayerName = input.invoicePayerName;
  if (input.invoicePayerId !== undefined) values.invoicePayerId = input.invoicePayerId ?? null;
  if (input.unitRate !== undefined) values.unitRate = input.unitRate ?? null;
  if (input.active !== undefined) values.active = input.active;
  return db.transaction(async (raw) => {
    const t = tx(raw);
    const [row] = await t.update(fundingSources).set(values).where(eq(fundingSources.id, id)).returning();
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.contract_changed",
      entityType: "funding_source",
      entityId: id,
      detail: `Changed: ${Object.keys(values).join(", ")}`,
    });
    return row!;
  });
}

export async function setStaffNpi(db: Db, userId: string, npi: string | null, actorId: string) {
  const [user] = await db.select({ id: users.id, npi: users.npi }).from(users).where(eq(users.id, userId));
  if (!user) throw notFound("Staff member not found");
  if (user.npi === npi) return { id: userId, npi };
  return db.transaction(async (raw) => {
    const t = tx(raw);
    await t.update(users).set({ npi }).where(eq(users.id, userId));
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.staff_npi_changed",
      entityType: "user",
      entityId: userId,
      detail: npi ? `NPI set to ${npi}` : "NPI cleared",
    });
    return { id: userId, npi };
  });
}

// --- Enrollment -----------------------------------------------------------

export async function enroll(db: Db, participantId: string, input: EcmEnrollmentInput, actorId: string) {
  const contract = await repo.findContract(db, input.contractId);
  if (!contract) throw notFound("Contract not found");
  assertToldAlready(input.planNotifiedOn);
  if (!contract.active) throw unprocessable(`${contract.name} has been retired, so nobody new is enrolled under it`);
  return db.transaction(async (raw) => {
    const t = tx(raw);
    await lockClient(t, participantId);
    // One enrollment covers any day, so which contract a visit bills is
    // never a choice somebody has to make later. An ended enrollment still
    // covers its last day, so ending one today and starting the next today
    // would cover today twice: the refusal says which day is the first free
    // one, because "still enrolled" about an enrollment marked ended reads
    // as a bug to whoever sees it.
    const overlapping = await t.execute(sql`
      SELECT f.name, to_char(e.disenrollment_date, 'YYYY-MM-DD') AS "lastDay"
      FROM ecm_enrollments e JOIN funding_sources f ON f.id = e.contract_id
      WHERE e.participant_id = ${participantId}::uuid
        AND (e.disenrollment_date IS NULL OR e.disenrollment_date >= ${input.enrollmentDate}::date)
      ORDER BY e.disenrollment_date DESC NULLS FIRST
      LIMIT 1
    `);
    const clash = (overlapping as unknown as { name: string; lastDay: string | null }[])[0];
    if (clash && !clash.lastDay) {
      throw conflict(`They're still enrolled under ${clash.name}, with no end date. End that enrollment first.`);
    }
    if (clash) {
      throw conflict(
        `Their enrollment under ${clash.name} covers them through ${clash.lastDay}, its last day covered, and only one enrollment can cover a day. Start this one on ${addDays(clash.lastDay!, 1)} or later.`,
      );
    }
    const [row] = await t
      .insert(ecmEnrollments)
      .values({
        participantId,
        contractId: input.contractId,
        population: input.population ?? null,
        planNotifiedOn: input.planNotifiedOn ?? null,
        enrollmentDate: input.enrollmentDate,
        recordedById: actorId,
      })
      .returning();
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.enrolled",
      entityType: "participant",
      entityId: participantId,
      detail: `ECM under ${contract.name} from ${input.enrollmentDate}`,
    });
    return row!;
  });
}

// Encounters already recorded stay as they are: they were delivered while
// the client was authorized, and some may be invoiced. A visit after the
// end date would be stranded — billable when recorded, not once the
// enrollment closed behind it — so that's refused with what to do.
export async function disenroll(
  db: Db,
  enrollmentId: string,
  input: { disenrollmentDate: string; disenrollmentReason: string; endNotifiedOn?: string | null },
  actorId: string,
) {
  const existing = await repo.findEnrollment(db, enrollmentId);
  if (!existing) throw notFound("Enrollment not found");
  if (existing.disenrollmentDate) throw conflict("That enrollment has already ended");
  if (input.disenrollmentDate < existing.enrollmentDate) throw unprocessable("An enrollment can't end before it started");
  assertToldAlready(input.endNotifiedOn);
  return db.transaction(async (raw) => {
    const t = tx(raw);
    await lockClient(t, existing.participantId);
    const stranded = (await t.execute(sql`
      SELECT count(*)::int AS n FROM ecm_encounters x JOIN notes n ON n.id = x.note_id
      WHERE x.participant_id = ${existing.participantId}::uuid AND x.voided_at IS NULL
        AND n.service_date > ${input.disenrollmentDate}::date
    `)) as unknown as { n: number }[];
    const n = stranded[0]!.n;
    if (n > 0) {
      throw unprocessable(
        `${n} billed note${n === 1 ? " is" : "s are"} dated after ${input.disenrollmentDate}. Void that billing, or end the enrollment later.`,
      );
    }
    const [row] = await t
      .update(ecmEnrollments)
      .set({ ...input, endNotifiedOn: input.endNotifiedOn ?? null, disenrolledById: actorId })
      .where(and(eq(ecmEnrollments.id, enrollmentId), isNull(ecmEnrollments.disenrollmentDate)))
      .returning();
    if (!row) throw conflict("That enrollment has already ended");
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.disenrolled",
      entityType: "participant",
      entityId: existing.participantId,
      detail: `ECM ended ${input.disenrollmentDate}: ${input.disenrollmentReason}`,
    });
    return row;
  });
}

// The plan can be told before an enrollment ends or starts, never tomorrow.
function assertToldAlready(day: string | null | undefined) {
  if (day && day > todayInOrg()) throw unprocessable("That day hasn't come yet. Record it once the plan has been told.");
}

/** Fills in what an enrollment didn't say when it was recorded. */
export async function updateEnrollment(db: Db, enrollmentId: string, input: EcmEnrollmentUpdate, actorId: string) {
  assertToldAlready(input.planNotifiedOn);
  assertToldAlready(input.endNotifiedOn);
  return db.transaction(async (raw) => {
    const t = tx(raw);
    const [existing] = await t.select().from(ecmEnrollments).where(eq(ecmEnrollments.id, enrollmentId)).for("update");
    if (!existing) throw notFound("Enrollment not found");
    if (input.endNotifiedOn && !existing.disenrollmentDate) throw conflict("That enrollment hasn't ended");
    const changed: string[] = [];
    if (input.population !== undefined && input.population !== existing.population) changed.push("population of focus");
    for (const [key, name] of [["planNotifiedOn", "plan told"], ["endNotifiedOn", "plan told it ended"]] as const) {
      if (input[key] !== undefined && input[key] !== existing[key]) changed.push(`${name} ${existing[key] ?? "none"} to ${input[key] ?? "none"}`);
    }
    if (changed.length === 0) return existing;
    const [row] = await t.update(ecmEnrollments).set(input).where(eq(ecmEnrollments.id, enrollmentId)).returning();
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.enrollment_changed",
      entityType: "participant",
      entityId: existing.participantId,
      detail: `Changed: ${changed.join("; ")}`,
    });
    return row!;
  });
}

// --- The encounter -----------------------------------------------------------

async function findNote(db: Db, noteId: string) {
  const [note] = await db
    .select({
      id: notes.id,
      participantId: notes.participantId,
      serviceDate: notes.serviceDate,
      contactResult: notes.contactResult,
      authorClinical: notes.authorClinical,
    })
    .from(notes)
    .where(eq(notes.id, noteId));
  return note ?? null;
}

// The code, and the outcome outreach records, from the note and the
// encounter's kind and delivery.
async function derive(
  db: Db,
  note: { contactResult: string; authorClinical: boolean | null },
  eventType: EcmEventType,
  modality: EcmModality,
) {
  if (note.authorClinical === null) {
    throw unprocessable(
      "This note was written before notes recorded whether clinical staff wrote them, so what it bills as can't be worked out.",
    );
  }
  // Housing work done without the client bills as Community Supports, or
  // not at all: every ECM code here is a contact with them or an attempt.
  if (note.contactResult === "on_behalf") {
    throw unprocessable("Work done on their behalf can't bill as ECM. Bill it as housing work, on the Housing tab.");
  }
  // A missed contact is outreach that didn't reach them, and nothing else.
  if (note.contactResult === "no_contact" && eventType !== "outreach") {
    throw unprocessable("A note recording no contact can only bill as outreach that didn't reach them.");
  }
  const staffType: EcmStaffType = note.authorClinical ? "clinical" : "non_clinical";
  const conference = eventType === "team_conference";
  const code = await repo.findCode(db, eventType, conference ? null : staffType, conference ? null : modality);
  if (!code) {
    throw unprocessable(
      `DHCS has no active code for ${ECM_EVENT_TYPE_LABELS[eventType].toLowerCase()} ${ECM_MODALITY_LABELS[modality].toLowerCase()} by ${ECM_STAFF_TYPE_LABELS[staffType].toLowerCase()}.`,
    );
  }
  const outreachOutcome =
    eventType === "outreach" ? (note.contactResult === "contacted" ? "successful" : "unsuccessful") : null;
  return { code, outreachOutcome: outreachOutcome as "successful" | "unsuccessful" | null };
}

export async function recordEncounter(db: Db, noteId: string, input: EcmEncounterInput, actorId: string) {
  const note = await findNote(db, noteId);
  if (!note) throw notFound("Note not found");
  const covering = await repo.enrollmentCovering(db, note.participantId, note.serviceDate);
  if (!covering) {
    throw unprocessable(`They had no ECM enrollment on ${note.serviceDate}, so nothing that day can be billed.`);
  }
  const { code, outreachOutcome } = await derive(db, note, input.eventType, input.modality);
  const unitCost = input.unitCost ?? covering.unitRate;
  if (!unitCost) throw unprocessable(`${covering.contractName} has no rate set, so give the cost of a unit.`);
  const chargeAmount = chargeFor(input.unitCount, unitCost);

  return db.transaction(async (raw) => {
    const t = tx(raw);
    // One contact is paid for once: not as ECM and Community Supports both
    // (community-supports.assertNotEcm is the other way).
    await lockClient(t, note.participantId);
    const housing = (await t.execute(sql`
      SELECT count(*)::int AS n FROM cs_billing_lines l JOIN housing_services s ON s.id = l.housing_service_id
      WHERE s.note_id = ${noteId}::uuid AND l.voided_at IS NULL
    `)) as unknown as { n: number }[];
    if (housing[0]!.n > 0) throw conflict("This note is already billed as housing work, and one contact is billed once. Void that billing first.");
    let row;
    try {
      [row] = await t
        .insert(ecmEncounters)
        .values({
          noteId,
          participantId: note.participantId,
          eventType: input.eventType,
          modality: input.modality,
          outreachOutcome,
          hcpcsCodeId: code.id,
          placeOfService: input.placeOfService,
          homelessnessIndicator: input.homelessnessIndicator,
          unitCount: input.unitCount,
          unitCost,
          chargeAmount,
          diagnosisCodes: input.diagnosisCodes,
          recordedById: actorId,
        })
        .returning();
    } catch (e) {
      if ((e as { constraint_name?: string }).constraint_name === "ecm_encounters_one_per_note") {
        throw conflict("This note already has its billing. Correct that, or void it first.");
      }
      throw e;
    }
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.encounter_recorded",
      entityType: "note",
      entityId: noteId,
      detail: `${code.hcpcsCode}${code.modifier ? ` ${code.modifier}` : ""}, ${input.unitCount} × ${unitCost} = ${chargeAmount}`,
    });
    return repo.findEncounter(t, row!.id);
  });
}

// Corrected before it's invoiced. Once the plan has been sent it, an edit
// nobody outside can see is worse than a void they can.
export async function updateEncounter(db: Db, id: string, input: EcmEncounterUpdate, actorId: string) {
  const existing = await repo.findEncounter(db, id);
  if (!existing) throw notFound("Billing not found");
  if (existing.voidedAt) throw conflict("Voided billing can't be changed");
  if (existing.invoiceId) throw conflict("This is on an invoice. Void it rather than change what the plan was sent.");
  const note = (await findNote(db, existing.noteId))!;
  const eventType = (input.eventType ?? existing.eventType) as EcmEventType;
  const modality = (input.modality ?? existing.modality) as EcmModality;
  const { code, outreachOutcome } = await derive(db, note, eventType, modality);
  const unitCount = input.unitCount ?? existing.unitCount;
  const unitCost = input.unitCost ?? existing.unitCost;
  const chargeAmount = chargeFor(unitCount, unitCost);
  return db.transaction(async (raw) => {
    const t = tx(raw);
    // Only while still un-invoiced and live: an invoice raised a moment
    // ago wins, and this answers as it would have.
    const [row] = await t
      .update(ecmEncounters)
      .set({
        eventType,
        modality,
        outreachOutcome,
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
      .where(and(eq(ecmEncounters.id, id), isNull(ecmEncounters.invoiceId), isNull(ecmEncounters.voidedAt)))
      .returning({ id: ecmEncounters.id });
    if (!row) throw conflict("This was invoiced or voided while you were editing it.");
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.encounter_corrected",
      entityType: "note",
      entityId: existing.noteId,
      detail: `Was ${existing.hcpcsCode}${existing.modifier ? ` ${existing.modifier}` : ""} ${existing.chargeAmount}, now ${code.hcpcsCode}${code.modifier ? ` ${code.modifier}` : ""} ${chargeAmount}`,
    });
    return repo.findEncounter(t, id);
  });
}

// Withdrawn, never deleted. A voided encounter drops out of future
// invoices and stays on the record: withdrawn from an invoice is a thing
// that happened, and the plan may ask about it.
export async function voidEncounter(db: Db, id: string, reason: string, actorId: string) {
  const existing = await repo.findEncounter(db, id);
  if (!existing) throw notFound("Billing not found");
  return db.transaction(async (raw) => {
    const t = tx(raw);
    const [row] = await t
      .update(ecmEncounters)
      .set({ voidedAt: new Date(), voidedById: actorId, voidReason: reason })
      .where(and(eq(ecmEncounters.id, id), isNull(ecmEncounters.voidedAt)))
      .returning({ id: ecmEncounters.id });
    if (!row) throw conflict("This billing has already been voided");
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.encounter_voided",
      entityType: "note",
      entityId: existing.noteId,
      detail: `${existing.invoiceNumber ? `On invoice ${existing.invoiceNumber}. ` : ""}${reason}`,
    });
    return repo.findEncounter(t, id);
  });
}

// Keeps a note's billing true to it when its author changes the day or
// whether the client was reached: both are read or copied from the note.
// Called inside the edit's own transaction, before the note is changed.
//
// - On an invoice, neither can change: the plan has been told both. The
//   billing is voided first, by somebody who may.
// - Not invoiced, outreach follows the note's new outcome, and a new day
//   is read from the note, so nothing needs saving. Anything but outreach
//   can't bill a contact that didn't happen, so it is voided, saying why:
//   left alone it would be ready to invoice once the note is approved.
//
// Returns whether it voided the billing, for the author to be told.
export async function followNoteEdit(
  t: Db,
  before: { id: string; serviceDate: string; contactResult: string },
  after: { serviceDate: string; contactResult: string },
  actorId: string,
): Promise<{ voided: boolean }> {
  // Waits for an invoice being raised, and makes the next one wait: its
  // query reads the note as well as the billing, so locking the billing
  // alone would let it go out with the day this edit is replacing.
  await t.execute(sql`select pg_advisory_xact_lock(hashtext('ecm_invoice_number'))`);
  const live = (await repo.encountersForNote(t, before.id)).find((e) => !e.voidedAt);
  if (!live) return { voided: false };
  const moved = before.serviceDate !== after.serviceDate;
  const outcome = before.contactResult !== after.contactResult;
  if (!moved && !outcome) return { voided: false };
  if (live.invoiceId) {
    throw conflict(
      `This note is billed on invoice ${live.invoiceNumber}, with its date of service and outcome. Ask for that billing to be voided before changing either. The rest of the note can be changed.`,
    );
  }
  if (!outcome) return { voided: false };
  if (after.contactResult === "on_behalf") {
    await voidEncounter(t, live.id, "The note was changed to work done on their behalf, which isn't ECM", actorId);
    return { voided: true };
  }
  if (live.eventType === "outreach") {
    await t
      .update(ecmEncounters)
      .set({
        outreachOutcome: after.contactResult === "contacted" ? "successful" : "unsuccessful",
        updatedById: actorId,
        updatedAt: new Date(),
      })
      .where(eq(ecmEncounters.id, live.id));
    return { voided: false };
  }
  if (after.contactResult === "no_contact") {
    await voidEncounter(t, live.id, "The note was changed to a missed contact, which bills only as outreach", actorId);
    return { voided: true };
  }
  return { voided: false };
}

// --- Invoices ----------------------------------------------------------------

// What an invoice for this contract and period would take, and what it
// would leave out because the note isn't approved yet.
// Community Supports waits on it too, for work written as a note, and also
// on its authorization naming a contract.
export async function previewInvoice(db: Db, input: Omit<EcmInvoiceInput, "invoiceDate">) {
  const contract = await repo.findContract(db, input.contractId);
  if (!contract) throw notFound("Contract not found");
  const ready = await invoiceableFor(db, input, false);
  const ecm = input.program === "ecm";
  return {
    program: input.program,
    encounterCount: ready.length,
    totalAmount: sumMoney(ready.map((r) => r.chargeAmount)),
    awaitingNoteApproval: await (ecm ? repo : cs).waitingInPeriod(db, input.contractId, input.periodStart, input.periodEnd),
    withoutContract: ecm ? 0 : await cs.withoutContractInPeriod(db, input.periodStart, input.periodEnd),
  };
}

function invoiceableFor(db: Db, input: Pick<EcmInvoiceInput, "program" | "contractId" | "periodStart" | "periodEnd">, lock: boolean) {
  return input.program === "ecm"
    ? repo.invoiceable(db, input.contractId, input.periodStart, input.periodEnd, lock)
    : cs.invoiceable(db, input.contractId, input.periodStart, input.periodEnd, lock);
}

// The DHCS invoice's minimum data elements, in the order the spec lists
// them; the MCP's template mirrors it, so the order is the contract.
function invoiceLine(
  profile: NonNullable<Awaited<ReturnType<typeof repo.findProfile>>>,
  invoice: { invoiceNumber: string; invoiceDate: string },
  r: Record<string, string | boolean | null>,
) {
  const homeless = r.homelessness_indicator === true;
  return {
    "Billing NPI": profile.npi,
    "Billing TIN": profile.tin,
    "Billing name": profile.legalName,
    "Billing phone": profile.phone,
    "Billing address": profile.address,
    "Billing city": profile.city,
    "Billing state": profile.state,
    "Billing zip": profile.zip,
    "Rendering NPI": r.rendering_npi ?? "",
    "Rendering name": r.rendering_name ?? "",
    // NMBM's number: staff have none of their own in the system, and the
    // plan calls the organization.
    "Rendering phone": profile.phone,
    CIN: r.cin ?? "",
    MRN: r.client_id ?? "",
    "Member first name": r.first_name ?? "",
    "Member last name": r.last_name ?? "",
    "Homelessness indicator": homeless ? "Y" : "N",
    // DHCS asks for the word itself where the member is unhoused, rather
    // than an address that would be wrong.
    "Member address": homeless ? "HOMELESS" : (r.address_line1 ?? ""),
    "Member city": homeless ? "HOMELESS" : (r.city ?? ""),
    "Member zip": homeless ? "HOMELESS" : (r.postal_code ?? ""),
    "Member DOB": r.date_of_birth ?? "",
    "Payer ID": r.invoice_payer_id ?? "",
    "Payer name": r.invoice_payer_name ?? "",
    "Procedure code": r.hcpcs_code ?? "",
    Modifier: r.modifier ?? "",
    "Service start date": r.service_date ?? "",
    "Service end date": r.service_date ?? "",
    "Service name": r.service_name ?? "",
    "Unit count": r.unit_count ?? "",
    "Place of service": r.place_of_service ?? "",
    "Diagnosis codes": r.diagnosis_codes ?? "",
    "Unit cost": r.unit_cost ?? "",
    "Charge amount": r.charge_amount ?? "",
    "Invoice date": invoice.invoiceDate,
    "Invoice number": invoice.invoiceNumber,
  };
}

// A Community Supports line adds DHCS's optional Authorization Number
// (field 40), the plan's own number for what it approved. ECM's file is
// left exactly as it was.
function csInvoiceLine(
  profile: NonNullable<Awaited<ReturnType<typeof repo.findProfile>>>,
  invoice: { invoiceNumber: string; invoiceDate: string },
  r: Record<string, string | boolean | null>,
) {
  return { ...invoiceLine(profile, invoice, r), "Authorization number": r.authorization_number ?? "" };
}

export const INVOICE_COLUMNS = Object.keys(
  invoiceLine(
    { npi: "", tin: "", legalName: "", phone: "", address: "", city: "", state: "", zip: "" } as never,
    { invoiceNumber: "", invoiceDate: "" },
    {},
  ),
);

// Sweep a contract's ready encounters for a period onto one invoice, and
// write its file, in one transaction: an invoice with nothing on it, or
// encounters on an invoice with no file, are both worse than the whole
// thing failing and being run again.
export async function generateInvoice(db: Db, input: EcmInvoiceInput, actorId: string) {
  const profile = await repo.findProfile(db);
  if (!profile) throw unprocessable("Set up NMBM's billing details first: the invoice heading comes from them.");
  const contract = await repo.findContract(db, input.contractId);
  if (!contract) throw notFound("Contract not found");
  if (!contract.invoicePayerName) throw unprocessable(`${contract.name} doesn't say who the invoice goes to yet.`);
  const invoiceDate = input.invoiceDate ?? todayInOrg();

  return db.transaction(async (raw) => {
    const t = tx(raw);
    // Invoice numbers run in order with no gaps from collisions: whoever
    // invoices second waits here for the first.
    await t.execute(sql`select pg_advisory_xact_lock(hashtext('ecm_invoice_number'))`);
    const ready = await invoiceableFor(t, input, true);
    if (ready.length === 0) {
      throw unprocessable(
        input.program === "ecm"
          ? `Nothing on ${contract.name} is ready to invoice between ${input.periodStart} and ${input.periodEnd}. Billing goes on an invoice once its note is approved.`
          : `No Community Supports work on ${contract.name} is ready to invoice between ${input.periodStart} and ${input.periodEnd}. Work goes on an invoice once it's billed, its note is approved, and its authorization is under this contract.`,
      );
    }
    const [{ current }] = (await t.execute(sql`
      SELECT coalesce(max(invoice_number::bigint), 1000000000)::text AS current FROM ecm_invoices
    `)) as unknown as { current: string }[];
    const invoiceNumber = String(BigInt(current) + 1n).padStart(10, "0");
    const totalAmount = sumMoney(ready.map((r) => r.chargeAmount));

    const [invoice] = await t
      .insert(ecmInvoices)
      .values({
        contractId: input.contractId,
        program: input.program,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        invoiceNumber,
        invoiceDate,
        totalAmount,
        encounterCount: ready.length,
        fileCsv: "",
        generatedById: actorId,
      })
      .returning();
    const ids = ready.map((r) => r.id);
    let fileCsv: string;
    // Through lib/csv.ts (hard rule 10): names and addresses came from people.
    if (input.program === "ecm") {
      await t.update(ecmEncounters).set({ invoiceId: invoice!.id }).where(inArray(ecmEncounters.id, ids));
      const rows = await repo.invoiceRows(t, invoice!.id);
      fileCsv = toCsv(rows.map((r) => invoiceLine(profile, { invoiceNumber, invoiceDate }, r)));
    } else {
      await t.update(csBillingLines).set({ invoiceId: invoice!.id }).where(inArray(csBillingLines.id, ids));
      const rows = await cs.invoiceRows(t, invoice!.id);
      fileCsv = toCsv(rows.map((r) => csInvoiceLine(profile, { invoiceNumber, invoiceDate }, r)));
    }
    await t.update(ecmInvoices).set({ fileCsv }).where(eq(ecmInvoices.id, invoice!.id));
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.invoice_generated",
      entityType: "ecm_invoice",
      entityId: invoice!.id,
      detail: `Invoice ${invoiceNumber}, ${HCPCS_PROGRAM_LABELS[input.program]}, ${contract.name}, ${input.periodStart} to ${input.periodEnd}: ${ready.length} ${input.program === "ecm" ? "encounters" : "lines"}, ${totalAmount}`,
    });
    return { ...invoice!, fileCsv: undefined };
  });
}

// Where an invoice has got to with the plan. Voiding releases its
// encounters to go on another invoice: a rejected invoice still describes
// work that was done. The file stays with the voided invoice, so what was
// sent can still be shown.
export async function setInvoiceStatus(db: Db, id: string, status: EcmInvoiceStatus, actorId: string) {
  const existing = await repo.findInvoice(db, id);
  if (!existing) throw notFound("Invoice not found");
  if (existing.status === status) return { ...existing, fileCsv: undefined };
  if (existing.status === "voided") throw conflict("A voided invoice can't be brought back. Raise a new one.");
  return db.transaction(async (raw) => {
    const t = tx(raw);
    const [row] = await t
      .update(ecmInvoices)
      .set({ status, statusChangedById: actorId, statusChangedAt: new Date() })
      .where(and(eq(ecmInvoices.id, id), sql`${ecmInvoices.status} <> 'voided'`))
      .returning();
    if (!row) throw conflict("A voided invoice can't be brought back. Raise a new one.");
    if (status === "voided") {
      await t.update(ecmEncounters).set({ invoiceId: null }).where(eq(ecmEncounters.invoiceId, id));
      await t.update(csBillingLines).set({ invoiceId: null }).where(eq(csBillingLines.invoiceId, id));
    }
    await writeAudit(t, {
      actorUserId: actorId,
      action: "billing.invoice_status_changed",
      entityType: "ecm_invoice",
      entityId: id,
      detail: `Invoice ${existing.invoiceNumber}: ${existing.status} to ${status}`,
    });
    return { ...row, fileCsv: undefined };
  });
}

// The file as it was sent. Names, dates of birth and CINs leave the
// building in it, so every download is logged.
export async function invoiceFile(db: Db, id: string, actorId: string) {
  const invoice = await repo.findInvoice(db, id);
  if (!invoice) throw notFound("Invoice not found");
  await writeAudit(db, {
    actorUserId: actorId,
    action: "billing.invoice_downloaded",
    entityType: "ecm_invoice",
    entityId: id,
    detail: `Invoice ${invoice.invoiceNumber}`,
  });
  return { csv: invoice.fileCsv, invoiceNumber: invoice.invoiceNumber, program: invoice.program };
}
