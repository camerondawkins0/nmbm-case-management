import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { z } from "zod";
import {
  incomingReferralCloseSchema,
  incomingReferralCreateSchema,
  incomingReferralLinkSchema,
  incomingReferralNoteSchema,
  lateReasonSchema,
  outreachCreateSchema,
  referralTimingSchema,
  voidSchema,
} from "@nmbm/shared";
import { authorize, authorizeAny, getPermissions } from "../../plugins/authorize.js";
import { resolveScope, canSeeParticipant } from "../../lib/caseload.js";
import { notFound } from "../../plugins/errors.js";
import { assertCanWrite } from "../participants/service.js";
import * as service from "./service.js";
import * as outreach from "./outreach.js";

export default async function incomingReferralRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  fastify.get<{ Querystring: { view?: string } }>("/api/incoming-referrals", { preHandler: authorize("incoming_referrals.manage") }, async (request) => {
    const { view } = z
      .object({ view: z.enum(["open", "outcome_owed", "all"]).default("open") })
      .parse(request.query);
    return service.list(db, view);
  });

  fastify.get("/api/incoming-referrals/counts", { preHandler: authorize("incoming_referrals.manage") }, async () => service.counts(db));

  fastify.post("/api/incoming-referrals", { preHandler: authorize("incoming_referrals.manage") }, async (request, reply) => {
    const input = incomingReferralCreateSchema.parse(request.body);
    reply.code(201);
    return service.create(db, input, request.currentUser!.id);
  });

  fastify.get<{ Params: { id: string } }>("/api/incoming-referrals/:id", { preHandler: authorize("incoming_referrals.manage") }, async (request) =>
    service.get(db, request.params.id),
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/incoming-referrals/:id/notes",
    { preHandler: authorize("incoming_referrals.manage") },
    async (request, reply) => {
      const { body } = incomingReferralNoteSchema.parse(request.body);
      reply.code(201);
      return service.addNote(db, request.params.id, body, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/incoming-referrals/:id/close",
    { preHandler: authorize("incoming_referrals.manage") },
    async (request) => {
      const input = incomingReferralCloseSchema.parse(request.body);
      return service.close(db, request.params.id, input, request.currentUser!.id);
    },
  );

  // Attaching a referral to somebody's record says something about that
  // record, so the caller has to be able to open it.
  fastify.post<{ Params: { id: string } }>(
    "/api/incoming-referrals/:id/link",
    { preHandler: authorize("incoming_referrals.manage") },
    async (request) => {
      const { participantId } = incomingReferralLinkSchema.parse(request.body);
      const caller = await resolveScope(db, request.currentUser!.id);
      // Sight, not the caseload: this writes to intake's queue, and the
      // record has to be open to link to, which only its own caseload,
      // or someone who reads everything, can see anyway. A closed one is
      // refused below with the way forward — readmit.
      if (!(await canSeeParticipant(db, caller, participantId))) throw notFound("Participant not found");
      return service.linkToParticipant(db, request.params.id, participantId, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/incoming-referrals/:id/outcome-reported",
    { preHandler: authorize("incoming_referrals.manage") },
    async (request) => service.reportOutcome(db, request.params.id, request.currentUser!.id),
  );

  // First outreach (outreach.ts): when it came in, how urgent, and each
  // attempt to reach the person.
  fastify.patch<{ Params: { id: string } }>(
    "/api/incoming-referrals/:id",
    { preHandler: authorize("incoming_referrals.manage") },
    async (request) => {
      const input = referralTimingSchema.parse(request.body);
      await outreach.changeTiming(db, request.params.id, input, request.currentUser!.id);
      return service.get(db, request.params.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/incoming-referrals/:id/outreach",
    { preHandler: authorize("incoming_referrals.manage") },
    async (request, reply) => {
      const input = outreachCreateSchema.parse(request.body);
      reply.code(201);
      return outreach.logAttempt(db, request.params.id, input, request.currentUser!.id);
    },
  );

  // The same from the client's record, for the case manager who has no
  // business in the queue: their own client, and a referral that's theirs.
  fastify.post<{ Params: { id: string; referralId: string } }>(
    "/api/participants/:id/referrals-in/:referralId/outreach",
    { preHandler: authorize("notes.write") },
    async (request, reply) => {
      const input = outreachCreateSchema.parse(request.body);
      const { id, referralId } = request.params;
      await assertCanWrite(db, await resolveScope(db, request.currentUser!.id), id);
      const referral = await service.find(db, referralId);
      if (referral.participantId !== id) throw notFound("Referral not found");
      reply.code(201);
      return outreach.logAttempt(db, referralId, input, request.currentUser!.id);
    },
  );

  // Why a first contact was late, when it was a contact note that answered
  // the question and there was no attempt form to ask on.
  fastify.post<{ Params: { id: string; referralId: string } }>(
    "/api/participants/:id/referrals-in/:referralId/late-reason",
    { preHandler: authorize("notes.write") },
    async (request) => {
      const input = lateReasonSchema.parse(request.body);
      const { id, referralId } = request.params;
      await assertCanWrite(db, await resolveScope(db, request.currentUser!.id), id);
      const referral = await service.find(db, referralId);
      if (referral.participantId !== id) throw notFound("Referral not found");
      await outreach.changeTiming(db, referralId, input, request.currentUser!.id);
      return { referralId };
    },
  );

  // Whoever works the queue may void any attempt; a case manager, only one
  // they logged, on a client who is still theirs.
  fastify.post<{ Params: { id: string } }>(
    "/api/referral-outreach/:id/void",
    { preHandler: authorizeAny(["incoming_referrals.manage", "notes.write"]) },
    async (request) => {
      const { reason } = voidSchema.parse(request.body);
      const userId = request.currentUser!.id;
      const attempt = await outreach.findAttempt(db, request.params.id);
      if (!(await getPermissions(db, userId)).has("incoming_referrals.manage")) {
        if (attempt.recordedById !== userId || !attempt.participantId) throw notFound("Attempt not found");
        await assertCanWrite(db, await resolveScope(db, userId), attempt.participantId, "Attempt");
      }
      return outreach.voidAttempt(db, attempt.id, reason, userId);
    },
  );
}
