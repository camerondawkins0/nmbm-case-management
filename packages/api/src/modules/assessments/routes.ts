import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import {
  createFormSchema,
  formFileSchema,
  saveAnswersSchema,
  saveQuestionsSchema,
  publishDraftSchema,
  sendToParticipantSchema,
  setFormClinicalSchema,
  startAssessmentSchema,
  voidAssessmentSchema,
} from "@nmbm/shared";
import { z } from "zod";
import { authorize, authorizeAny, CAN_READ_PARTICIPANTS } from "../../plugins/authorize.js";
import { resolveScope, canSeeParticipant, canWriteParticipant } from "../../lib/caseload.js";
import { notFound } from "../../plugins/errors.js";
import type { StorageProvider } from "../../lib/storage.js";
import * as service from "./service.js";
import * as files from "./files.js";
import * as links from "./links.js";
import * as kiosk from "./kiosk.js";

// Reading a form's questions is needed to fill one in as much as to
// build one.
const FORM_READERS = ["assessments.manage", "assessments.write"] as const;
const RECORD_READERS = [...CAN_READ_PARTICIPANTS, "participants.read.closed"] as const;

export default async function assessmentRoutes(fastify: FastifyInstance, opts: { db: Db; storage: StorageProvider }) {
  const { db, storage } = opts;

  // An assessment is part of the participant's record and is scoped
  // exactly as the record is; out of scope answers as not found.
  async function assertVisible(userId: string, participantId: string, what = "Participant") {
    const caller = await resolveScope(db, userId);
    if (!(await canSeeParticipant(db, caller, participantId))) throw notFound(`${what} not found`);
    return caller;
  }

  // Starting, answering, completing, voiding or sending a form is a
  // write: only on a record that's the caller's now (see
  // canWriteParticipant). Out of reach answers the same as not found.
  async function assertWritable(userId: string, participantId: string, what = "Participant") {
    const caller = await resolveScope(db, userId);
    if (!(await canWriteParticipant(db, caller, participantId))) throw notFound(`${what} not found`);
    return caller;
  }

  // A clinical form's answers, and any work on one, are clinical staff's
  // only. Checked after the caseload, so an id out of reach still reads
  // as not found, exactly like one that doesn't exist.
  async function writableAssessment(userId: string, id: string) {
    const row = await service.find(db, id);
    const caller = await assertWritable(userId, row.participantId, "Assessment");
    service.assertClinicalAllowed(row, caller);
    return row;
  }

  async function writableForm(userId: string, participantId: string, formId: string) {
    const caller = await assertWritable(userId, participantId);
    service.assertClinicalAllowed(await service.findForm(db, formId), caller);
  }

  fastify.get(
    "/api/assessment-forms",
    { preHandler: authorizeAny([...FORM_READERS]) },
    async () => service.listForms(db),
  );

  fastify.post(
    "/api/assessment-forms",
    { preHandler: authorize("assessments.manage") },
    async (request, reply) => {
      const input = createFormSchema.parse(request.body);
      reply.code(201);
      return service.createForm(db, input, request.currentUser!.id);
    },
  );

  fastify.get<{ Params: { id: string } }>(
    "/api/assessment-forms/:id",
    { preHandler: authorizeAny([...FORM_READERS]) },
    async (request) => service.getForm(db, request.params.id),
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/assessment-forms/:id/drafts",
    { preHandler: authorize("assessments.manage") },
    async (request, reply) => {
      reply.code(201);
      return service.newDraft(db, request.params.id, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/assessment-forms/:id/active",
    { preHandler: authorize("assessments.manage") },
    async (request) => {
      const { active } = z.object({ active: z.boolean() }).parse(request.body);
      return service.setFormActive(db, request.params.id, active, request.currentUser!.id);
    },
  );

  fastify.put<{ Params: { id: string } }>(
    "/api/assessment-forms/:id/clinical",
    { preHandler: authorize("assessments.manage") },
    async (request) => {
      const { clinical } = setFormClinicalSchema.parse(request.body);
      const caller = await resolveScope(db, request.currentUser!.id);
      return service.setFormClinical(db, request.params.id, clinical, caller);
    },
  );

  // `background`: an open builder asks for this on a timer, to notice
  // another tab's saves, and that mustn't keep an unattended computer
  // signed in. Its saves are what count as activity.
  fastify.get<{ Params: { id: string } }>(
    "/api/assessment-versions/:id",
    { preHandler: authorizeAny([...FORM_READERS]), config: { background: true } },
    async (request) => service.getVersion(db, request.params.id),
  );

  fastify.put<{ Params: { id: string } }>(
    "/api/assessment-versions/:id/questions",
    { preHandler: authorize("assessments.manage") },
    async (request) => {
      const { questions, revision } = saveQuestionsSchema.parse(request.body);
      return service.saveDraftQuestions(db, request.params.id, questions, request.currentUser!.id, revision);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/assessment-versions/:id/publish",
    { preHandler: authorize("assessments.manage") },
    async (request) => {
      const { revision } = publishDraftSchema.parse(request.body ?? undefined);
      return service.publish(db, request.params.id, request.currentUser!.id, revision);
    },
  );

  fastify.get<{ Params: { id: string } }>(
    "/api/participants/:id/assessments",
    { preHandler: authorizeAny([...RECORD_READERS]) },
    async (request) => {
      const caller = await assertVisible(request.currentUser!.id, request.params.id);
      const rows = await service.listForParticipant(db, request.params.id);
      const own = rows.filter((r) => r.mode === "self").map((r) => r.id);
      const states = await links.linkStates(db, own);
      const kiosks = await kiosk.kioskStates(db, own);
      return rows.map((r) => {
        // Someone who isn't clinical staff sees that a clinical form was
        // done and when, and nothing written on it: a void's reason can
        // say as much as an answer, and the link and kiosk are theirs
        // to manage only if the form is.
        const restricted = r.clinical && !caller.clinical;
        if (restricted) return { ...r, voidReason: null, restricted, link: null, kiosk: null };
        return { ...r, restricted, link: states.get(r.id) ?? null, kiosk: kiosks.get(r.id) ?? null };
      });
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/participants/:id/assessments",
    { preHandler: authorize("assessments.write") },
    async (request, reply) => {
      const input = startAssessmentSchema.parse(request.body);
      await writableForm(request.currentUser!.id, request.params.id, input.formId);
      reply.code(201);
      return service.start(db, request.params.id, input, request.currentUser!.id);
    },
  );

  fastify.get<{ Params: { id: string } }>(
    "/api/assessments/:id",
    { preHandler: authorizeAny([...RECORD_READERS]) },
    async (request) => {
      const row = await service.find(db, request.params.id);
      const caller = await assertVisible(request.currentUser!.id, row.participantId, "Assessment");
      service.assertClinicalAllowed(row, caller);
      const detail = await service.get(db, request.params.id);
      const own = row.mode === "self" ? [row.id] : [];
      const states = await links.linkStates(db, own);
      const kiosks = await kiosk.kioskStates(db, own);
      return { ...detail, files: await files.listFor(db, row), link: states.get(row.id) ?? null, kiosk: kiosks.get(row.id) ?? null };
    },
  );

  fastify.patch<{ Params: { id: string } }>(
    "/api/assessments/:id/answers",
    { preHandler: authorize("assessments.write") },
    async (request) => {
      const { answers } = saveAnswersSchema.parse(request.body);
      await writableAssessment(request.currentUser!.id, request.params.id);
      return service.saveAnswers(db, request.params.id, answers, request.currentUser!.id);
    },
  );

  // Files on a form are part of filling it in, so they take the form's
  // permission and not documents.write, as the intake's do.
  fastify.post<{ Params: { id: string } }>(
    "/api/assessments/:id/files",
    { preHandler: authorize("assessments.write") },
    async (request, reply) => {
      const input = formFileSchema.parse(request.body);
      await writableAssessment(request.currentUser!.id, request.params.id);
      reply.code(201);
      return files.requestUpload(db, storage, request.params.id, input, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string; documentId: string } }>(
    "/api/assessments/:id/files/:documentId/confirm",
    { preHandler: authorize("assessments.write") },
    async (request) => {
      await writableAssessment(request.currentUser!.id, request.params.id);
      return files.confirmUpload(db, storage, request.params.id, request.params.documentId, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string; documentId: string } }>(
    "/api/assessments/:id/files/:documentId/remove",
    { preHandler: authorize("assessments.write") },
    async (request) => {
      await writableAssessment(request.currentUser!.id, request.params.id);
      return files.remove(db, request.params.id, request.params.documentId, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/assessments/:id/complete",
    { preHandler: authorize("assessments.write") },
    async (request) => {
      await writableAssessment(request.currentUser!.id, request.params.id);
      return service.complete(db, request.params.id, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/assessments/:id/void",
    { preHandler: authorize("assessments.write") },
    async (request) => {
      const { reason } = voidAssessmentSchema.parse(request.body);
      await writableAssessment(request.currentUser!.id, request.params.id);
      return service.voidAssessment(db, request.params.id, reason, request.currentUser!.id);
    },
  );

  // M13: the participant fills the form in themselves. What comes back
  // — the link's secret and the passcode — is shown to the case manager
  // once and can't be fetched again.
  fastify.post<{ Params: { id: string } }>(
    "/api/participants/:id/assessment-links",
    { preHandler: authorize("assessments.write") },
    async (request, reply) => {
      const { formId } = sendToParticipantSchema.parse(request.body);
      await writableForm(request.currentUser!.id, request.params.id, formId);
      reply.code(201);
      return links.sendToParticipant(db, request.params.id, formId, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/assessments/:id/link",
    { preHandler: authorize("assessments.write") },
    async (request, reply) => {
      await writableAssessment(request.currentUser!.id, request.params.id);
      reply.code(201);
      return links.reissue(db, request.params.id, request.currentUser!.id);
    },
  );

  // The kiosk: the participant fills the form in on a tablet at NMBM.
  // What comes back is a short code, shown to the worker once.
  fastify.post<{ Params: { id: string } }>(
    "/api/participants/:id/kiosk-sessions",
    { preHandler: authorize("assessments.write") },
    async (request, reply) => {
      const { formId } = sendToParticipantSchema.parse(request.body);
      await writableForm(request.currentUser!.id, request.params.id, formId);
      reply.code(201);
      return kiosk.startOnKiosk(db, request.params.id, formId, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/assessments/:id/kiosk",
    { preHandler: authorize("assessments.write") },
    async (request, reply) => {
      await writableAssessment(request.currentUser!.id, request.params.id);
      reply.code(201);
      return kiosk.reissue(db, request.params.id, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/assessments/:id/kiosk/end",
    { preHandler: authorize("assessments.write") },
    async (request) => {
      await writableAssessment(request.currentUser!.id, request.params.id);
      return kiosk.end(db, request.params.id, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/assessments/:id/link/revoke",
    { preHandler: authorize("assessments.write") },
    async (request) => {
      await writableAssessment(request.currentUser!.id, request.params.id);
      return links.revoke(db, request.params.id, request.currentUser!.id);
    },
  );
}
