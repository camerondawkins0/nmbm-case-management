import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import {
  ageOn,
  createIntakeFormSchema,
  intakeFormActiveSchema,
  intakeFormSubmissionSchema,
  saveIntakeItemsSchema,
  publishDraftSchema,
} from "@nmbm/shared";
import { z } from "zod";
import { authorize, authorizeAny, CAN_READ_PARTICIPANTS } from "../../plugins/authorize.js";
import { resolveScope, canSeeParticipant, canWriteParticipant } from "../../lib/caseload.js";
import { notFound } from "../../plugins/errors.js";
import type { StorageProvider } from "../../lib/storage.js";
import { confirmUpload } from "../documents/service.js";
import * as service from "./service.js";
import * as kiosk from "../assessments/kiosk.js";
import * as links from "../assessments/links.js";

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
    // episodes.write: readmission picks the new stay's intake form too.
    { preHandler: authorizeAny([...INTAKE_FILLERS, "episodes.write", "intake.manage"]) },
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

  // `background`: an open builder asks for this on a timer, to notice
  // another tab's saves, and that mustn't keep an unattended computer
  // signed in. Its saves are what count as activity.
  fastify.get("/api/intake-versions/:id", { preHandler: authorize("intake.manage"), config: { background: true } }, async (request) =>
    service.getVersion(db, parseId(request.params, "Intake form version")),
  );

  fastify.put("/api/intake-versions/:id/items", { preHandler: authorize("intake.manage") }, async (request) => {
    const { items, revision } = saveIntakeItemsSchema.parse(request.body);
    return service.saveDraftItems(db, parseId(request.params, "Intake form version"), items, request.currentUser!.id, revision);
  });

  fastify.post("/api/intake-versions/:id/publish", { preHandler: authorize("intake.manage") }, async (request) => {
    const { revision } = publishDraftSchema.parse(request.body ?? undefined);
    return service.publish(db, parseId(request.params, "Intake form version"), request.currentUser!.id, revision);
  });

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
      const rows = await service.listForParticipant(db, participantId);
      // Where an intake under way stands with the participant: whether
      // their kiosk code or link still works, and whether they've started.
      const pending = rows.filter((r) => !r.completedAt).map((r) => r.id);
      const kiosks = await kiosk.intakeKioskStates(db, pending);
      const sent = await links.intakeLinkStates(db, pending);
      return rows.map((r) => ({ ...r, kiosk: kiosks.get(r.id) ?? null, link: sent.get(r.id) ?? null }));
    },
  );

  fastify.get("/api/intakes/:id", { preHandler: authorizeAny([...RECORD_READERS]) }, async (request) => {
    const intakeId = parseId(request.params, "Intake");
    const intake = await service.findIntake(db, intakeId);
    await assertVisible(request.currentUser!.id, intake.participantId, "Intake");
    return service.getIntake(db, intakeId);
  });

  // Staff finishing the open stay's intake on the record: one opened for
  // them at readmission, one the participant didn't finish on the kiosk
  // or a link (that version, their answers so far, and their code or
  // link stops working), or a stay from before the intake form. A write
  // on the record, so only on a record that's the caller's now.
  fastify.post(
    "/api/participants/:id/intakes",
    { preHandler: authorizeAny([...INTAKE_FILLERS]) },
    async (request, reply) => {
      const participantId = parseId(request.params, "Participant");
      const submission = intakeFormSubmissionSchema.parse(request.body);
      const caller = await resolveScope(db, request.currentUser!.id);
      if (!(await canWriteParticipant(db, caller, participantId))) throw notFound("Participant not found");
      const { intake: under } = await service.openStayIntake(db, participantId);
      const core = await service.participantCore(db, participantId);
      const prepared = await service.prepare(
        db,
        submission,
        { payer: core.payer, age: core.startDate ? ageOn(core.dateOfBirth, core.startDate) : null },
        under && !under.completedAt ? under.versionId : undefined,
      );
      const actorId = request.currentUser!.id;
      const { intakeId, pending } = await service.recordOnRecord(db, participantId, prepared, actorId, async (tx, id) => {
        await kiosk.endIntakeQuietly(tx, id, actorId);
        await links.revokeIntakeQuietly(tx, id, actorId);
      });
      reply.code(201);
      return { intakeId, uploads: await service.uploadLinks(storage, pending) };
    },
  );

  // An intake under way with the participant: a new kiosk code or link
  // (lost, expired, locked, or they'd rather finish the other way), or
  // stopping the one they have. A write on the record.
  async function writableIntake(userId: string, params: unknown) {
    const intake = await service.findIntake(db, parseId(params, "Intake"));
    const caller = await resolveScope(db, userId);
    if (!(await canWriteParticipant(db, caller, intake.participantId))) throw notFound("Intake not found");
    return intake;
  }

  fastify.post("/api/intakes/:id/kiosk", { preHandler: authorizeAny([...INTAKE_FILLERS]) }, async (request) => {
    const intake = await writableIntake(request.currentUser!.id, request.params);
    return kiosk.reissueForIntake(db, intake.id, request.currentUser!.id);
  });

  fastify.post("/api/intakes/:id/kiosk/end", { preHandler: authorizeAny([...INTAKE_FILLERS]) }, async (request) => {
    const intake = await writableIntake(request.currentUser!.id, request.params);
    return kiosk.endForIntake(db, intake.id, request.currentUser!.id);
  });

  fastify.post("/api/intakes/:id/link", { preHandler: authorizeAny([...INTAKE_FILLERS]) }, async (request) => {
    const intake = await writableIntake(request.currentUser!.id, request.params);
    return links.reissueForIntake(db, intake.id, request.currentUser!.id);
  });

  fastify.post("/api/intakes/:id/link/revoke", { preHandler: authorizeAny([...INTAKE_FILLERS]) }, async (request) => {
    const intake = await writableIntake(request.currentUser!.id, request.params);
    return links.revokeForIntake(db, intake.id, request.currentUser!.id);
  });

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
