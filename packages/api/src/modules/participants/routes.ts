import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import {
  participantCreateSchema,
  intakeSchema,
  assignmentSchema,
  secondaryAssignmentSchema,
  participantListQuerySchema,
  participantSearchSchema,
  recentParticipantsSchema,
  participantDetailsUpdateSchema,
  ageOn,
  hiddenDetailFields,
  noSupportPeopleSchema,
  supportPersonSchema,
  type Permission,
} from "@nmbm/shared";
import { authorize, authorizeAny, CAN_READ_PARTICIPANTS, getPermissions } from "../../plugins/authorize.js";
import { AppError, forbidden, unprocessable } from "../../plugins/errors.js";
import { resolveScope } from "../../lib/caseload.js";
import * as service from "./service.js";
import * as supportPeople from "./support-people.js";
import * as intake from "./intake.js";
import { listCaseloadWorkers } from "../../lib/caseload.js";
import type { StorageProvider } from "../../lib/storage.js";
import * as intakeForms from "../intake-forms/service.js";
import * as kiosk from "../assessments/kiosk.js";
import * as links from "../assessments/links.js";

const CAN_SEARCH: Permission[] = ["participants.read.own", "participants.read.all", "participants.read.closed"];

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
      preHandler: authorizeAny(CAN_SEARCH),
    },
    async (request) => {
      const input = participantSearchSchema.parse(request.query);
      const caller = await resolveScope(db, request.currentUser!.id);
      return service.searchParticipants(db, caller, input);
    },
  );

  // Listed under the search box, on every page.
  fastify.get("/api/participants/recent", { preHandler: authorizeAny(CAN_SEARCH) }, async (request) => {
    const { ids } = recentParticipantsSchema.parse(request.query);
    return service.recentParticipants(db, await resolveScope(db, request.currentUser!.id), ids);
  });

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
      const held = await getPermissions(db, request.currentUser!.id);
      // Closing a referral is intake's queue to work, not every admitter's.
      if (input.incomingReferralId && !held.has("incoming_referrals.manage")) {
        throw forbidden("You can't work the referrals queue");
      }
      // A blank restricted detail is no detail; a filled one needs sight of it.
      service.assertMayWriteDetails(
        Object.fromEntries(hiddenDetailFields(held).filter((k) => input[k]).map((k) => [k, input[k]])),
        hiddenDetailFields(held),
      );
      // Every admission comes with its intake whenever NMBM have an
      // intake form in use (Cameron, 2026-12-09): filled in with staff
      // now, or handed to the participant on the kiosk or a link.
      if (input.intakeForm && input.intakeHandoff) {
        throw unprocessable("Either fill in the intake form now or send it to the participant, not both");
      }
      if (!input.intakeForm && !input.intakeHandoff && (await intakeForms.intakeRequired(db))) {
        throw new AppError(
          422,
          "intake_required",
          "The intake form is required: fill it in with the participant, or send it to them on the kiosk or a link.",
        );
      }
      // Filled in now: checked in full before anything is written, then
      // recorded in the admission's own transaction. A rule can follow
      // the health plan and the age on the enrollment date, so those come
      // from the admission fields.
      const prepared = input.intakeForm
        ? await intakeForms.prepare(db, input.intakeForm, {
            payer: input.payer ?? null,
            age: ageOn(input.dateOfBirth, input.startDate),
          })
        : null;
      const handoff = input.intakeHandoff;
      const actorId = request.currentUser!.id;
      const { extra, ...result } = await intake.admitParticipant(db, input, actorId, async (tx, admitted) => {
        if (prepared) return { ...(await intakeForms.record(tx, prepared, admitted, actorId)), kiosk: null, link: null };
        if (!handoff) return null;
        // Handed over: opened with the stay, so it can't be forgotten,
        // and the code or link made in the same transaction.
        const opened = await intakeForms.open(tx, handoff.formId, "self", admitted, actorId);
        return {
          intakeId: opened.id,
          pending: [],
          kiosk: handoff.to === "kiosk" ? await kiosk.issueForIntake(tx, opened.id, admitted.participantId, actorId) : null,
          link: handoff.to === "link" ? await links.issueForIntake(tx, opened.id, admitted.participantId, actorId) : null,
        };
      });
      reply.code(201);
      return {
        ...result,
        intake: extra
          ? {
              id: extra.intakeId,
              uploads: await intakeForms.uploadLinks(storage, extra.pending),
              kiosk: extra.kiosk,
              link: extra.link,
            }
          : null,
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
      return service.updateDetails(db, request.params.id, input, request.currentUser!.id, caller.hiddenDetails);
    },
  );

  // The people a client wants involved in their care. Details about the
  // client, so the same permission as their phone number.
  fastify.post<{ Params: { id: string } }>(
    "/api/participants/:id/support-people",
    { preHandler: authorize("participants.update") },
    async (request, reply) => {
      const input = supportPersonSchema.parse(request.body);
      const userId = request.currentUser!.id;
      await service.assertCanWrite(db, await resolveScope(db, userId), request.params.id);
      const person = await supportPeople.add(db, request.params.id, input, userId);
      reply.code(201);
      return person;
    },
  );

  fastify.put<{ Params: { id: string } }>(
    "/api/participants/:id/support-people/none",
    { preHandler: authorize("participants.update") },
    async (request) => {
      const { none } = noSupportPeopleSchema.parse(request.body);
      const userId = request.currentUser!.id;
      await service.assertCanWrite(db, await resolveScope(db, userId), request.params.id);
      await supportPeople.markNone(db, request.params.id, none, userId);
      return { none };
    },
  );

  async function ownPerson(id: string, userId: string) {
    const person = await supportPeople.find(db, id);
    await service.assertCanWrite(db, await resolveScope(db, userId), person.participantId, "Support person");
    return person;
  }

  fastify.patch<{ Params: { id: string } }>(
    "/api/support-people/:id",
    { preHandler: authorize("participants.update") },
    async (request) => {
      const input = supportPersonSchema.parse(request.body);
      const userId = request.currentUser!.id;
      return supportPeople.change(db, (await ownPerson(request.params.id, userId)).id, input, userId);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/support-people/:id/remove",
    { preHandler: authorize("participants.update") },
    async (request) => {
      const userId = request.currentUser!.id;
      return supportPeople.remove(db, (await ownPerson(request.params.id, userId)).id, userId);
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
