import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { feedbackCreateSchema, feedbackRecipientSchema, feedbackStatusUpdateSchema } from "@nmbm/shared";
import { authorize } from "../../plugins/authorize.js";
import type { Mailer } from "../../lib/mail.js";
import * as service from "./service.js";
import * as emails from "./emails.js";

export default async function feedbackRoutes(fastify: FastifyInstance, opts: { db: Db; mailer: Mailer | null }) {
  const { db, mailer } = opts;

  // Any logged-in user can submit — NMBM has no dedicated IT/dev staff,
  // see docs/SUPPORT.md.
  fastify.post(
    "/api/feedback",
    { preHandler: authorize("feedback.submit") },
    async (request, reply) => {
      const input = feedbackCreateSchema.parse(request.body);
      const item = await service.submitFeedback(db, input, request.currentUser!.id);
      await emails.emailFeedback(db, mailer, item, request.currentUser!, request.log);
      reply.code(201);
      return item;
    },
  );

  // A submitter can see the status of their own tickets without the
  // broader feedback.manage permission.
  fastify.get(
    "/api/feedback/mine",
    { preHandler: authorize("feedback.submit") },
    async (request) => service.listMyFeedback(db, request.currentUser!.id),
  );

  fastify.get(
    "/api/feedback",
    { preHandler: authorize("feedback.manage") },
    async () => service.listAllFeedback(db),
  );

  fastify.patch<{ Params: { id: string } }>(
    "/api/feedback/:id/status",
    { preHandler: authorize("feedback.manage") },
    async (request) => {
      const input = feedbackStatusUpdateSchema.parse(request.body);
      return service.updateFeedbackStatus(db, request.params.id, input, request.currentUser!.id);
    },
  );

  // Who is emailed when a report comes in. A setting, so it takes the
  // Settings permission rather than the queue's.
  fastify.get(
    "/api/admin/feedback-recipients",
    { preHandler: authorize("admin.settings.manage") },
    async () => emails.listRecipients(db, mailer),
  );

  fastify.post(
    "/api/admin/feedback-recipients",
    { preHandler: authorize("admin.settings.manage") },
    async (request, reply) => {
      const { email } = feedbackRecipientSchema.parse(request.body);
      const row = await emails.addRecipient(db, email, request.currentUser!.id);
      reply.code(201);
      return row;
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/admin/feedback-recipients/:id/remove",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => emails.removeRecipient(db, request.params.id, request.currentUser!.id),
  );

  fastify.post(
    "/api/admin/feedback-recipients/test",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => emails.sendTest(db, mailer, request.currentUser!, request.log),
  );
}
