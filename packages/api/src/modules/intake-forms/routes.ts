import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import {
  ageOn,
  createIntakeFormSchema,
  intakeFormActiveSchema,
  intakeFormSubmissionSchema,
  saveIntakeItemsSchema,
} from "@nmbm/shared";
import { z } from "zod";
import { authorize, authorizeAny, CAN_READ_PARTICIPANTS } from "../../plugins/authorize.js";
import { resolveScope, canSeeParticipant, canWriteParticipant } from "../../lib/caseload.js";
import { notFound } from "../../plugins/errors.js";
import type { StorageProvider } from "../../lib/storage.js";
import { confirmUpload } from "../documents/service.js";
import * as service from "./service.js";

const RECORD_READERS = [...CAN_READ_PARTICIPANTS, "participants.read.closed"] as const;
// Filling in an intake: admitting somebody, or completing the intake on
// a client's record afterward (a case manager with their client).
const INTAKE_FILLERS = ["participants.write", "assessments.write"] as const;
const id = z.object({ id: z.string().uuid() });

export default async function intakeFormRoutes(fastify: FastifyInstance, opts: { db: Db; storage: StorageProvider }) {
  const { db, storage } = opts;

  // A malformed id is a missing one, not a 500 from Postgres.
  const parseId = (params: unknown, what: string) => {
    const parsed = id.safeParse(params);
    if (!parsed.success) throw notFound(`${what} not found`);
    return parsed.data.id;
  };

  /* -------------------------- building -------------------------- */

  fastify.get("/api/intake-forms", { preHandler: authorize("intake.manage") }, async () => service.listForms(db));

  fastify.post("/api/intake-forms", { preHandler: authorize("intake.manage") }, async (request, reply) => {
    const input = createIntakeFormSchema.parse(request.body);
    reply.code(201);
    return service.createForm(db, input, request.currentUser!.id);
  });

  // What the intake page offers. Declared before /:id so "in-use" isn't
  // read as an id.
  fastify.get(
    "/api/intake-forms/in-use",
    { preHandler: authorizeAny([...INTAKE_FILLERS, "intake.manage"]) },
    async () => service.formsInUse(db),
  );

  fastify.get("/api/intake-forms/:id", { preHandler: authorize("intake.manage") }, async (request) =>
    service.getForm(db, parseId(request.params, "Intake form")),
  );

  fastify.post("/api/intake-forms/:id/drafts", { preHandler: authorize("intake.manage") }, async (request, reply) => {
    const draft = await service.newDraft(db, parseId(request.params, "Intake form"), request.currentUser!.id);
    reply.code(201);
    return draft;
  });

  fastify.post("/api/intake-forms/:id/active", { preHandler: authorize("intake.manage") }, async (request) => {
    const { active } = intakeFormActiveSchema.parse(request.body);
    return service.setActive(db, parseId(request.params, "Intake form"), active, request.currentUser!.id);
  });

  fastify.post("/api/intake-forms/:id/default", { preHandler: authorize("intake.manage") }, async (request) =>
    service.makeDefault(db, parseId(request.params, "Intake form"), request.currentUser!.id),
  );

  fastify.get("/api/intake-versions/:id", { preHandler: authorize("intake.manage") }, async (request) =>
    service.getVersion(db, parseId(request.params, "Intake form version")),
  );

  fastify.put("/api/intake-versions/:id/items", { preHandler: authorize("intake.manage") }, async (request) => {
    const { items } = saveIntakeItemsSchema.parse(request.body);
    return service.saveDraftItems(db, parseId(request.params, "Intake form version"), items);
  });

  fastify.post("/api/intake-versions/:id/publish", { preHandler: authorize("intake.manage") }, async (request) =>
    service.publish(db, parseId(request.params, "Intake form version"), request.currentUser!.id),
  );

  /* ------------------------ on a record ------------------------- */

  async function assertVisible(userId: string, participantId: string, what: string) {
    const caller = await resolveScope(db, userId);
    if (!(await canSeeParticipant(db, caller, participantId))) throw notFound(`${what} not found`);
  }

  fastify.get(
    "/api/participants/:id/intakes",
    { preHandler: authorizeAny([...RECORD_READERS]) },
    async (request) => {
      const participantId = parseId(request.params, "Participant");
      await assertVisible(request.currentUser!.id, participantId, "Participant");
      return service.listForParticipant(db, participantId);
    },
  );

  fastify.get("/api/intakes/:id", { preHandler: authorizeAny([...RECORD_READERS]) }, async (request) => {
    const intakeId = parseId(request.params, "Intake");
    const intake = await service.findIntake(db, intakeId);
    await assertVisible(request.currentUser!.id, intake.participantId, "Intake");
    return service.getIntake(db, intakeId);
  });

  // Completing the intake form on a stay that was admitted without one.
  // A write on the record, so only on a record that's the caller's now.
  fastify.post(
    "/api/participants/:id/intakes",
    { preHandler: authorizeAny([...INTAKE_FILLERS]) },
    async (request, reply) => {
      const participantId = parseId(request.params, "Participant");
      const submission = intakeFormSubmissionSchema.parse(request.body);
      const caller = await resolveScope(db, request.currentUser!.id);
      if (!(await canWriteParticipant(db, caller, participantId))) throw notFound("Participant not found");
      const core = await service.participantCore(db, participantId);
      const prepared = await service.prepare(db, submission, {
        payer: core.payer,
        age: core.startDate ? ageOn(core.dateOfBirth, core.startDate) : null,
      });
      const { intakeId, pending } = await service.recordOnRecord(db, participantId, prepared, request.currentUser!.id);
      reply.code(201);
      return { intakeId, uploads: await service.uploadLinks(storage, pending) };
    },
  );

  // The second half of an intake's uploads: the file is in storage, and
  // the server checks before the record shows it. Only the person who
  // filled in the intake, and only that intake's files (see
  // assertOwnIntakeDocument).
  fastify.post(
    "/api/intakes/:id/documents/:documentId/confirm",
    { preHandler: authorizeAny([...INTAKE_FILLERS]) },
    async (request) => {
      const params = z.object({ id: z.string().uuid(), documentId: z.string().uuid() }).safeParse(request.params);
      if (!params.success) throw notFound("Document not found");
      await service.assertOwnIntakeDocument(db, params.data.id, params.data.documentId, request.currentUser!.id);
      const row = await confirmUpload(db, storage, params.data.documentId, request.currentUser!.id);
      return { id: row.id, status: row.status };
    },
  );
}
