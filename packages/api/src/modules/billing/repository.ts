import type { Db } from "@nmbm/db";
import type { EcmPopulation } from "@nmbm/shared";
import { billingProfile, configListItems, ecmEnrollments, ecmHcpcsCodes, ecmInvoices, fundingSources } from "@nmbm/db";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";

// Health plan billing queries. Raw SQL where an encounter is read through
// its note: the day, the client's approval state and the covering
// enrollment all come from joins, and the outer columns are qualified by
// hand (CLAUDE.md, raw `sql` subqueries).

export async function findProfile(db: Db) {
  const [row] = await db.select().from(billingProfile).limit(1);
  return row ?? null;
}

export async function listContracts(db: Db) {
  return db
    .select({
      id: fundingSources.id,
      name: fundingSources.name,
      payer: fundingSources.payer,
      invoicePayerName: fundingSources.invoicePayerName,
      invoicePayerId: fundingSources.invoicePayerId,
      unitRate: fundingSources.unitRate,
      active: fundingSources.active,
    })
    .from(fundingSources)
    .orderBy(desc(fundingSources.active), asc(fundingSources.name));
}

export async function findContract(db: Db, id: string) {
  const [row] = await db.select().from(fundingSources).where(eq(fundingSources.id, id));
  return row ?? null;
}

export async function listCodes(db: Db) {
  return db
    .select()
    .from(ecmHcpcsCodes)
    .orderBy(
      asc(ecmHcpcsCodes.program),
      desc(ecmHcpcsCodes.active),
      asc(ecmHcpcsCodes.service),
      asc(ecmHcpcsCodes.hcpcsCode),
      asc(ecmHcpcsCodes.modifier),
    );
}

// The one live ECM code for a combination. A team conference bills the
// same whoever attended and however, so its row has neither. Community
// Supports codes are never a note's code.
export async function findCode(db: Db, eventType: string, staffType: string | null, modality: string | null) {
  const [row] = await db
    .select()
    .from(ecmHcpcsCodes)
    .where(
      and(
        eq(ecmHcpcsCodes.active, true),
        eq(ecmHcpcsCodes.program, "ecm"),
        sql`${ecmHcpcsCodes.eventType} = ${eventType}::ecm_event_type`,
        staffType === null ? sql`${ecmHcpcsCodes.staffType} IS NULL` : sql`${ecmHcpcsCodes.staffType} = ${staffType}::ecm_staff_type`,
        modality === null ? sql`${ecmHcpcsCodes.modality} IS NULL` : sql`${ecmHcpcsCodes.modality} = ${modality}::ecm_modality`,
      ),
    );
  return row ?? null;
}

// The ECM codes a note could bill as, for its billing form: its writer's
// staff type (or anyone's, for a team conference), and outreach only for a
// note recording no contact. What's saved is still worked out on the
// server from the kind and delivery (service.derive); this is the menu.
export async function codesForNote(db: Db, note: { contactResult: string; authorClinical: boolean | null }) {
  // Housing work done without the client isn't ECM (service.derive).
  if (note.authorClinical === null || note.contactResult === "on_behalf") return [];
  const staffType = note.authorClinical ? "clinical" : "non_clinical";
  return db
    .select({
      id: ecmHcpcsCodes.id,
      hcpcsCode: ecmHcpcsCodes.hcpcsCode,
      modifier: ecmHcpcsCodes.modifier,
      eventType: ecmHcpcsCodes.eventType,
      modality: ecmHcpcsCodes.modality,
      staffType: ecmHcpcsCodes.staffType,
      description: ecmHcpcsCodes.description,
      unit: ecmHcpcsCodes.unit,
    })
    .from(ecmHcpcsCodes)
    .where(
      and(
        eq(ecmHcpcsCodes.active, true),
        eq(ecmHcpcsCodes.program, "ecm"),
        sql`(${ecmHcpcsCodes.staffType} = ${staffType}::ecm_staff_type OR ${ecmHcpcsCodes.staffType} IS NULL)`,
        note.contactResult === "no_contact" ? sql`${ecmHcpcsCodes.eventType} = 'outreach'` : undefined,
      ),
    )
    .orderBy(asc(ecmHcpcsCodes.eventType), asc(ecmHcpcsCodes.hcpcsCode), asc(ecmHcpcsCodes.modifier));
}

// NMBM's own diagnosis codes (Settings → Diagnosis codes), live ones in
// their order. The social needs codes come with the app (@nmbm/shared).
export async function diagnosisCodeList(db: Db) {
  return db
    .select({ code: configListItems.label, name: configListItems.description })
    .from(configListItems)
    .where(and(eq(configListItems.listKey, "diagnosis_codes"), isNull(configListItems.retiredAt)))
    .orderBy(asc(configListItems.sortOrder), asc(configListItems.label));
}

export async function listEnrollments(db: Db, participantId: string) {
  const rows = await db.execute(sql`
    SELECT e.id, e.contract_id AS "contractId", f.name AS "contractName", f.payer,
           e.population, e.population_of_focus AS "populationOfFocus",
           to_char(e.enrollment_date, 'YYYY-MM-DD') AS "enrollmentDate",
           to_char(e.disenrollment_date, 'YYYY-MM-DD') AS "disenrollmentDate",
           e.disenrollment_reason AS "disenrollmentReason",
           to_char(e.plan_notified_on, 'YYYY-MM-DD') AS "planNotifiedOn",
           to_char(e.end_notified_on, 'YYYY-MM-DD') AS "endNotifiedOn",
           (SELECT u.display_name FROM users u WHERE u.id = e.recorded_by_id) AS "recordedByName"
    FROM ecm_enrollments e
    JOIN funding_sources f ON f.id = e.contract_id
    WHERE e.participant_id = ${participantId}::uuid
    ORDER BY e.enrollment_date DESC, e.created_at DESC
  `);
  return rows as unknown as EnrollmentRow[];
}
export type EnrollmentRow = {
  id: string;
  contractId: string;
  contractName: string;
  payer: string | null;
  population: EcmPopulation | null;
  // As typed, before there was a list to choose from.
  populationOfFocus: string | null;
  enrollmentDate: string;
  disenrollmentDate: string | null;
  disenrollmentReason: string | null;
  planNotifiedOn: string | null;
  endNotifiedOn: string | null;
  recordedByName: string | null;
};

export async function findEnrollment(db: Db, id: string) {
  const [row] = await db.select().from(ecmEnrollments).where(eq(ecmEnrollments.id, id));
  return row ?? null;
}

// The enrollment covering a client on a day, if any. The service never
// lets two overlap, so there's at most one.
export async function enrollmentCovering(db: Db, participantId: string, day: string) {
  const rows = await db.execute(sql`
    SELECT e.id, e.contract_id AS "contractId", f.unit_rate AS "unitRate", f.name AS "contractName"
    FROM ecm_enrollments e JOIN funding_sources f ON f.id = e.contract_id
    WHERE e.participant_id = ${participantId}::uuid
      AND e.enrollment_date <= ${day}::date
      AND (e.disenrollment_date IS NULL OR e.disenrollment_date >= ${day}::date)
    LIMIT 1
  `);
  return (rows as unknown as { id: string; contractId: string; unitRate: string | null; contractName: string }[])[0] ?? null;
}

// An encounter as the record and the note page show it: with its note's
// day, author and approval, the code it bills as, the invoice it went on,
// the contract covering its day, and its state, all worked out here.
const ENCOUNTER_SELECT = sql`
  SELECT x.id, x.note_id AS "noteId", x.participant_id AS "participantId",
         to_char(n.service_date, 'YYYY-MM-DD') AS "serviceDate",
         n.status AS "noteStatus", n.contact_result AS "contactResult",
         (SELECT u.display_name FROM users u WHERE u.id = n.author_id) AS "renderedByName",
         CASE WHEN n.author_clinical THEN 'clinical' ELSE 'non_clinical' END AS "staffType",
         x.event_type AS "eventType", x.modality, x.outreach_outcome AS "outreachOutcome",
         c.hcpcs_code AS "hcpcsCode", c.modifier, c.description AS "codeDescription",
         x.place_of_service AS "placeOfService", x.homelessness_indicator AS "homelessnessIndicator",
         x.unit_count::text AS "unitCount", x.unit_cost::text AS "unitCost", x.charge_amount::text AS "chargeAmount",
         x.diagnosis_codes AS "diagnosisCodes",
         x.invoice_id AS "invoiceId", i.invoice_number AS "invoiceNumber", i.status AS "invoiceStatus",
         cov.contract_name AS "contractName",
         x.created_at AS "createdAt",
         (SELECT u.display_name FROM users u WHERE u.id = x.recorded_by_id) AS "recordedByName",
         x.voided_at AS "voidedAt", x.void_reason AS "voidReason",
         CASE
           WHEN x.voided_at IS NOT NULL THEN 'voided'
           WHEN x.invoice_id IS NOT NULL THEN 'invoiced'
           WHEN cov.contract_id IS NULL THEN 'not_covered'
           WHEN n.status <> 'approved' THEN 'awaiting_note_approval'
           ELSE 'ready'
         END AS state
  FROM ecm_encounters x
  JOIN notes n ON n.id = x.note_id
  JOIN ecm_hcpcs_codes c ON c.id = x.hcpcs_code_id
  LEFT JOIN ecm_invoices i ON i.id = x.invoice_id
  LEFT JOIN LATERAL (
    SELECT e.contract_id, f.name AS contract_name FROM ecm_enrollments e JOIN funding_sources f ON f.id = e.contract_id
    WHERE e.participant_id = "x"."participant_id"
      AND e.enrollment_date <= "n"."service_date"
      AND (e.disenrollment_date IS NULL OR e.disenrollment_date >= "n"."service_date")
    LIMIT 1
  ) cov ON true
`;

export type EncounterRow = {
  id: string;
  noteId: string;
  participantId: string;
  serviceDate: string;
  noteStatus: string;
  contactResult: string;
  renderedByName: string | null;
  staffType: string;
  eventType: string;
  modality: string;
  outreachOutcome: string | null;
  hcpcsCode: string;
  modifier: string | null;
  codeDescription: string;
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
  state: string;
};

export async function listEncounters(db: Db, participantId: string) {
  const rows = await db.execute(sql`${ENCOUNTER_SELECT}
    WHERE x.participant_id = ${participantId}::uuid
    ORDER BY n.service_date DESC, x.created_at DESC`);
  return rows as unknown as EncounterRow[];
}

export async function encountersForNote(db: Db, noteId: string) {
  const rows = await db.execute(sql`${ENCOUNTER_SELECT}
    WHERE x.note_id = ${noteId}::uuid
    ORDER BY x.created_at DESC`);
  return rows as unknown as EncounterRow[];
}

export async function findEncounter(db: Db, id: string) {
  const rows = await db.execute(sql`${ENCOUNTER_SELECT} WHERE x.id = ${id}::uuid`);
  return (rows as unknown as EncounterRow[])[0] ?? null;
}

// What an invoice for a contract and a period would take: live,
// un-invoiced encounters on approved notes, whose day falls in the period
// and is covered by an enrollment under that contract. Locked, so two
// people invoicing at once can't put one encounter on two invoices: the
// second waits, then finds it taken.
export async function invoiceable(db: Db, contractId: string, from: string, to: string, lock: boolean) {
  const rows = await db.execute(sql`
    SELECT x.id, x.charge_amount::text AS "chargeAmount"
    FROM ecm_encounters x
    JOIN notes n ON n.id = x.note_id
    WHERE x.invoice_id IS NULL AND x.voided_at IS NULL
      AND n.status = 'approved'
      AND n.service_date BETWEEN ${from}::date AND ${to}::date
      AND EXISTS (
        SELECT 1 FROM ecm_enrollments e
        WHERE e.participant_id = "x"."participant_id" AND e.contract_id = ${contractId}::uuid
          AND e.enrollment_date <= "n"."service_date"
          AND (e.disenrollment_date IS NULL OR e.disenrollment_date >= "n"."service_date")
      )
    ORDER BY n.service_date, x.created_at
    ${lock ? sql`FOR UPDATE OF x` : sql``}
  `);
  return rows as unknown as { id: string; chargeAmount: string }[];
}

// The same period's encounters that aren't ready yet, so the page can say
// what an invoice would leave out and why.
export async function waitingInPeriod(db: Db, contractId: string, from: string, to: string) {
  const rows = await db.execute(sql`
    SELECT count(*)::int AS n
    FROM ecm_encounters x
    JOIN notes n ON n.id = x.note_id
    WHERE x.invoice_id IS NULL AND x.voided_at IS NULL
      AND n.status <> 'approved'
      AND n.service_date BETWEEN ${from}::date AND ${to}::date
      AND EXISTS (
        SELECT 1 FROM ecm_enrollments e
        WHERE e.participant_id = "x"."participant_id" AND e.contract_id = ${contractId}::uuid
          AND e.enrollment_date <= "n"."service_date"
          AND (e.disenrollment_date IS NULL OR e.disenrollment_date >= "n"."service_date")
      )
  `);
  return (rows as unknown as { n: number }[])[0]!.n;
}

export async function listInvoices(db: Db) {
  const rows = await db.execute(sql`
    SELECT i.id, i.contract_id AS "contractId", f.name AS "contractName",
           to_char(i.period_start, 'YYYY-MM-DD') AS "periodStart", to_char(i.period_end, 'YYYY-MM-DD') AS "periodEnd",
           i.invoice_number AS "invoiceNumber", to_char(i.invoice_date, 'YYYY-MM-DD') AS "invoiceDate",
           i.program, i.status, i.total_amount::text AS "totalAmount", i.encounter_count AS "encounterCount",
           (SELECT u.display_name FROM users u WHERE u.id = i.generated_by_id) AS "generatedByName",
           i.generated_at AS "generatedAt", i.status_changed_at AS "statusChangedAt"
    FROM ecm_invoices i JOIN funding_sources f ON f.id = i.contract_id
    ORDER BY i.generated_at DESC
  `);
  return rows as unknown as Record<string, unknown>[];
}

export async function findInvoice(db: Db, id: string) {
  const [row] = await db.select().from(ecmInvoices).where(eq(ecmInvoices.id, id));
  return row ?? null;
}

// Every field the DHCS invoice wants, read in one query inside the
// invoice's own transaction, so the file is one moment's truth.
export async function invoiceRows(db: Db, invoiceId: string) {
  const rows = await db.execute(sql`
    SELECT
      u.npi AS rendering_npi, u.display_name AS rendering_name,
      p.medi_cal_cin AS cin, p.client_id,
      p.first_name, p.last_name, to_char(p.date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
      p.address_line1, p.city, p.postal_code,
      x.homelessness_indicator,
      f.invoice_payer_id, f.invoice_payer_name,
      c.hcpcs_code, c.modifier, c.description AS service_name,
      to_char(n.service_date, 'YYYY-MM-DD') AS service_date,
      x.unit_count::text AS unit_count, x.place_of_service, x.unit_cost::text AS unit_cost,
      x.charge_amount::text AS charge_amount,
      array_to_string(x.diagnosis_codes, ';') AS diagnosis_codes
    FROM ecm_encounters x
    JOIN notes n ON n.id = x.note_id
    JOIN ecm_invoices i ON i.id = x.invoice_id
    JOIN funding_sources f ON f.id = i.contract_id
    JOIN ecm_hcpcs_codes c ON c.id = x.hcpcs_code_id
    JOIN participants p ON p.id = x.participant_id
    JOIN users u ON u.id = n.author_id
    WHERE x.invoice_id = ${invoiceId}::uuid
    ORDER BY n.service_date, p.client_number, x.created_at
  `);
  return rows as unknown as Record<string, string | boolean | null>[];
}

// Staff whose notes can be billed: anyone who has written a note, plus
// anyone active, with their NPI.
export async function listStaffNpis(db: Db) {
  const rows = await db.execute(sql`
    SELECT u.id, u.display_name AS "displayName", u.email, u.npi, u.active
    FROM users u
    WHERE u.active OR EXISTS (SELECT 1 FROM notes n WHERE n.author_id = "u"."id")
    ORDER BY u.active DESC, u.display_name
  `);
  return rows as unknown as { id: string; displayName: string; email: string; npi: string | null; active: boolean }[];
}
