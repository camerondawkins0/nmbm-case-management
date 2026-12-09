import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import {
  participantCreateSchema,
  intakeSchema,
  assignmentSchema,
  secondaryAssignmentSchema,
  participantListQuerySchema,
  participantSearchSchema,
  participantDetailsUpdateSchema,
  ageOn,
} from "@nmbm/shared";
import { authorize, authorizeAny, CAN_READ_PARTICIPANTS, getPermissions } from "../../plugins/authorize.js";
import { forbidden } from "../../plugins/errors.js";
import { resolveScope } from "../../lib/caseload.js";
import * as service from "./service.js";
import * as intake from "./intake.js";
import { listCaseloadWorkers } from "../../lib/caseload.js";
import type { StorageProvider } from "../../lib/storage.js";
import * as intakeForms from "../intake-forms/service.js";

// routes.ts: parse with Zod, authorize(), delegate. Never touches
// Drizzle directly — see docs/agent/map.md.
export default async function participantRoutes(fastify: FastifyInstance, opts: { db: Db; storage: StorageProvider }) {
  const { db, storage } = opts;

  fastify.get(
    "/api/participants",
    { preHandler: authorizeAny(CAN_READ_PARTICIPANTS) },
    async (request) => {
      const query = participantListQuerySchema.parse(request.query);
      const caller = await resolveScope(db, request.currentUser!.id);
      return service.listParticipants(db, caller, query);
    },
  );

  // Declared before /:id so "search" isn't read as an id.
  fastify.get(
    "/api/participants/search",
    {
      preHandler: authorizeAny([
        "participants.read.own",
        "participants.read.all",
        "participants.read.closed",
      ]),
    },
    async (request) => {
      const input = participantSearchSchema.parse(request.query);
      const caller = await resolveScope(db, request.currentUser!.id);
      return service.searchParticipants(db, caller, input);
    },
  );

  fastify.get<{ Params: { id: string } }>(
    "/api/participants/:id",
    { preHandler: authorizeAny(CAN_READ_PARTICIPANTS) },
    async (request) => {
      const caller = await resolveScope(db, request.currentUser!.id);
      return service.getParticipant(db, caller, request.params.id);
    },
  );

  // Who a case can be handed to. Needed before any participant exists,
  // so it hangs off permissions rather than a participant id — and
  // anyone who opens an episode names its worker, so intake and
  // readmission can read it as well as reassignment. Staff names only.
  // ?for=facilitator is everyone active, for the Programs pages: running
  // a class isn't holding a caseload.
  fastify.get<{ Querystring: { for?: string } }>(
    "/api/participants/assignable-workers",
    { preHandler: authorizeAny(["participants.assign", "participants.write", "episodes.write", "programs.manage"]) },
    async (request) =>
      request.query.for === "facilitator" ? intake.listActiveStaff(db) : listCaseloadWorkers(db),
  );

  fastify.post(
    "/api/participants/intake",
    { preHandler: authorize("participants.write") },
    async (request, reply) => {
      const input = intakeSchema.parse(request.body);
      // Closing a referral is intake's queue to work, not every admitter's.
      if (input.incomingReferralId) {
        const held = await getPermissions(db, request.currentUser!.id);
        if (!held.has("incoming_referrals.manage")) throw forbidden("You can't work the referrals queue");
      }
      // The intake form, when one was filled in, is checked in full
      // before anything is written, then recorded in the admission's own
      // transaction. A rule can follow the health plan and the age on the
      // enrollment date, so those come from the admission fields.
      const prepared = input.intakeForm
        ? await intakeForms.prepare(db, input.intakeForm, {
            payer: input.payer ?? null,
            age: ageOn(input.dateOfBirth, input.startDate),
          })
        : null;
      const actorId = request.currentUser!.id;
      const { extra, ...result } = await intake.admitParticipant(
        db,
        input,
        actorId,
        prepared ? (tx, admitted) => intakeForms.record(tx, prepared, admitted, actorId) : undefined,
      );
      reply.code(201);
      return {
        ...result,
        intake: extra ? { id: extra.intakeId, uploads: await intakeForms.uploadLinks(storage, extra.pending) } : null,
      };
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/participants/:id/assignment",
    { preHandler: authorize("participants.assign") },
    async (request) => {
      const { workerId } = assignmentSchema.parse(request.body);
      // Reassigning to yourself would otherwise be a way onto a record
      // you can't see.
      await service.assertCanWrite(db, await resolveScope(db, request.currentUser!.id), request.params.id);
      return intake.reassign(db, request.params.id, workerId, request.currentUser!.id);
    },
  );

  // The optional second case manager: the same permission and the same
  // record check as reassignment, since it puts the case on somebody's
  // caseload just the same.
  fastify.put<{ Params: { id: string } }>(
    "/api/participants/:id/secondary-assignment",
    { preHandler: authorize("participants.assign") },
    async (request) => {
      const { workerId } = secondaryAssignmentSchema.parse(request.body);
      await service.assertCanWrite(db, await resolveScope(db, request.currentUser!.id), request.params.id);
      return { secondary: await intake.setSecondary(db, request.params.id, workerId, request.currentUser!.id) };
    },
  );

  fastify.patch<{ Params: { id: string } }>(
    "/api/participants/:id/details",
    { preHandler: authorize("participants.update") },
    async (request) => {
      const input = participantDetailsUpdateSchema.parse(request.body);
      const caller = await resolveScope(db, request.currentUser!.id);
      await service.assertCanWrite(db, caller, request.params.id);
      return service.updateDetails(db, request.params.id, input, request.currentUser!.id);
    },
  );

  fastify.post(
    "/api/participants",
    { preHandler: authorize("participants.write") },
    async (request, reply) => {
      const input = participantCreateSchema.parse(request.body);
      const participant = await service.createParticipant(db, input, request.currentUser!.id);
      reply.code(201);
      return participant;
    },
  );
}
