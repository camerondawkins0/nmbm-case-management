import type { FastifyInstance } from "fastify";
import { notes, type Db } from "@nmbm/db";
import { eq } from "drizzle-orm";
import {
  billingContractSchema,
  billingContractUpdateSchema,
  billingProfileSchema,
  ecmDisenrollSchema,
  ecmEncounterSchema,
  ecmEncounterUpdateSchema,
  ecmEnrollmentSchema,
  ecmInvoiceSchema,
  ecmInvoiceStatusSchema,
  staffNpiSchema,
  voidReasonSchema,
} from "@nmbm/shared";
import { authorize, authorizeAny } from "../../plugins/authorize.js";
import { forbidden, notFound } from "../../plugins/errors.js";
import { resolveScope } from "../../lib/caseload.js";
import { assertCanSee, assertCanWrite } from "../participants/service.js";
import * as repo from "./repository.js";
import * as service from "./service.js";

// Health plan billing (CalAIM ECM), from the WSL system. Two halves that
// answer to different people: on a record, who is enrolled and what their
// notes billed, scoped to the caller's caseload like everything else on
// it; and the Billing page, where invoices are raised and the contracts
// and NMBM's billing details are kept. routes.ts parses, authorizes and
// checks whose record it is; the rules are in service.ts.
export default async function billingRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;
  const scope = (userId: string) => resolveScope(db, userId);

  // --- On a record -------------------------------------------------------

  fastify.get<{ Params: { id: string } }>(
    "/api/participants/:id/billing",
    { preHandler: authorize("billing.view") },
    async (request) => {
      await assertCanSee(db, await scope(request.currentUser!.id), request.params.id);
      const [enrollments, encounters] = await Promise.all([
        repo.listEnrollments(db, request.params.id),
        repo.listEncounters(db, request.params.id),
      ]);
      return { enrollments, encounters };
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/participants/:id/ecm-enrollments",
    { preHandler: authorize("billing.enroll") },
    async (request, reply) => {
      const input = ecmEnrollmentSchema.parse(request.body);
      await assertCanWrite(db, await scope(request.currentUser!.id), request.params.id);
      reply.code(201);
      return service.enroll(db, request.params.id, input, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/ecm-enrollments/:id/disenroll",
    { preHandler: authorize("billing.enroll") },
    async (request) => {
      const input = ecmDisenrollSchema.parse(request.body);
      const enrollment = await repo.findEnrollment(db, request.params.id);
      if (!enrollment) throw notFound("Enrollment not found");
      await assertCanWrite(db, await scope(request.currentUser!.id), enrollment.participantId, "Enrollment");
      return service.disenroll(db, request.params.id, input, request.currentUser!.id);
    },
  );

  // A note's billing, for the note's own page: the live encounter and any
  // voided before it, and the enrollment covering the note's day.
  fastify.get<{ Params: { id: string } }>(
    "/api/notes/:id/billing",
    { preHandler: authorize("billing.view") },
    async (request) => {
      const note = await noteOf(request.params.id);
      await assertCanSee(db, await scope(request.currentUser!.id), note.participantId, "Note");
      const [encounters, covering, codes, diagnosisCodes] = await Promise.all([
        repo.encountersForNote(db, note.id),
        repo.enrollmentCovering(db, note.participantId, note.serviceDate),
        repo.codesForNote(db, note),
        repo.diagnosisCodeList(db),
      ]);
      return { encounters, covering, codes, diagnosisCodes };
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/notes/:id/billing",
    { preHandler: authorize("billing.encounters.record") },
    async (request, reply) => {
      const input = ecmEncounterSchema.parse(request.body);
      const note = await noteOf(request.params.id);
      await assertCanWrite(db, await scope(request.currentUser!.id), note.participantId, "Note");
      reply.code(201);
      return service.recordEncounter(db, note.id, input, request.currentUser!.id);
    },
  );

  async function writableEncounter(userId: string, id: string) {
    const encounter = await repo.findEncounter(db, id);
    if (!encounter) throw notFound("Billing not found");
    await assertCanWrite(db, await scope(userId), encounter.participantId, "Billing");
    return encounter;
  }

  fastify.patch<{ Params: { id: string } }>(
    "/api/ecm-encounters/:id",
    { preHandler: authorize("billing.encounters.record") },
    async (request) => {
      const input = ecmEncounterUpdateSchema.parse(request.body);
      await writableEncounter(request.currentUser!.id, request.params.id);
      return service.updateEncounter(db, request.params.id, input, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/ecm-encounters/:id/void",
    { preHandler: authorize("billing.encounters.void") },
    async (request) => {
      const { reason } = voidReasonSchema.parse(request.body);
      await writableEncounter(request.currentUser!.id, request.params.id);
      return service.voidEncounter(db, request.params.id, reason, request.currentUser!.id);
    },
  );

  async function noteOf(id: string) {
    const [note] = await db
      .select({
        id: notes.id,
        participantId: notes.participantId,
        serviceDate: notes.serviceDate,
        contactResult: notes.contactResult,
        authorClinical: notes.authorClinical,
      })
      .from(notes)
      .where(eq(notes.id, id));
    if (!note) throw notFound("Note not found");
    return note;
  }

  // --- The Billing page --------------------------------------------------

  // The contracts, by name: offered when enrolling and invoicing. Names
  // and rates only, nothing about anybody.
  fastify.get(
    "/api/billing/contracts",
    { preHandler: authorizeAny(["billing.view", "billing.enroll", "billing.invoice", "billing.configure"]) },
    async () => repo.listContracts(db),
  );

  fastify.get("/api/billing/invoices", { preHandler: authorize("billing.invoice") }, async () => repo.listInvoices(db));

  // An invoice covers every client under the contract, so raising one
  // needs sight of every client, not just a caseload.
  async function assertSeesEveryone(userId: string) {
    if (!(await scope(userId)).canReadAll) {
      throw forbidden("An invoice covers every client under the contract, so raising one needs See every client");
    }
  }

  fastify.post("/api/billing/invoices/preview", { preHandler: authorize("billing.invoice") }, async (request) => {
    const input = ecmInvoiceSchema.parse(request.body);
    await assertSeesEveryone(request.currentUser!.id);
    return service.previewInvoice(db, input);
  });

  fastify.post("/api/billing/invoices", { preHandler: authorize("billing.invoice") }, async (request, reply) => {
    const input = ecmInvoiceSchema.parse(request.body);
    await assertSeesEveryone(request.currentUser!.id);
    reply.code(201);
    return service.generateInvoice(db, input, request.currentUser!.id);
  });

  fastify.patch<{ Params: { id: string } }>(
    "/api/billing/invoices/:id",
    { preHandler: authorize("billing.invoice") },
    async (request) => {
      const { status } = ecmInvoiceStatusSchema.parse(request.body);
      return service.setInvoiceStatus(db, request.params.id, status, request.currentUser!.id);
    },
  );

  // A POST, not a GET: it writes the audit line, and a browser should
  // never fetch it ahead of time or replay it from history.
  fastify.post<{ Params: { id: string } }>(
    "/api/billing/invoices/:id/file",
    { preHandler: authorize("billing.invoice") },
    async (request, reply) => {
      await assertSeesEveryone(request.currentUser!.id);
      const { csv, invoiceNumber } = await service.invoiceFile(db, request.params.id, request.currentUser!.id);
      reply
        .header("content-type", "text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="ecm-invoice-${invoiceNumber}.csv"`);
      return csv;
    },
  );

  fastify.get("/api/billing/setup", { preHandler: authorize("billing.configure") }, async () => {
    const [profile, contracts, codes, staff] = await Promise.all([
      repo.findProfile(db),
      repo.listContracts(db),
      repo.listCodes(db),
      repo.listStaffNpis(db),
    ]);
    return { profile, contracts, codes, staff };
  });

  fastify.put("/api/billing/profile", { preHandler: authorize("billing.configure") }, async (request) =>
    service.saveProfile(db, billingProfileSchema.parse(request.body), request.currentUser!.id),
  );

  fastify.post("/api/billing/contracts", { preHandler: authorize("billing.configure") }, async (request, reply) => {
    const input = billingContractSchema.parse(request.body);
    reply.code(201);
    return service.addContract(db, input, request.currentUser!.id);
  });

  fastify.patch<{ Params: { id: string } }>(
    "/api/billing/contracts/:id",
    { preHandler: authorize("billing.configure") },
    async (request) =>
      service.updateContract(db, request.params.id, billingContractUpdateSchema.parse(request.body), request.currentUser!.id),
  );

  fastify.put<{ Params: { id: string } }>(
    "/api/billing/staff/:id/npi",
    { preHandler: authorize("billing.configure") },
    async (request) => {
      const { npi } = staffNpiSchema.parse(request.body);
      return service.setStaffNpi(db, request.params.id, npi ?? null, request.currentUser!.id);
    },
  );
}
