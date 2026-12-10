import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import {
  housingBedCreateSchema,
  housingBedUpdateSchema,
  housingFollowUpSchema,
  housingMonthNoteSchema,
  housingOutageCreateSchema,
  housingOutageEndSchema,
  housingReviewSchema,
  housingRoomCreateSchema,
  housingRoomUpdateSchema,
  housingSiteSchema,
  housingSiteUpdateSchema,
  housingStayAdmitSchema,
  housingStayExitSchema,
  housingStayMoveSchema,
  housingStaysExportSchema,
  housingStayUpdateSchema,
  housingUtilizationQuerySchema,
  voidSchema,
} from "@nmbm/shared";
import { authorize, authorizeAny, CAN_READ_PARTICIPANTS } from "../../plugins/authorize.js";
import { resolveScope, visibleParticipantIds } from "../../lib/caseload.js";
import { assertCanSee, assertCanWrite } from "../participants/service.js";
import * as service from "./service.js";

// Interim housing: the bed board (ported from the WSL system). Every
// route checks the permission; every one that reads or changes a
// placement then checks whose record it is — out of reach answers exactly
// as missing — and a change needs the client on the caller's caseload now
// (canWriteParticipant), as everywhere else in this app. Lists name only
// the clients the caller can see.
export default async function interimHousingRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;
  const scope = (userId: string) => resolveScope(db, userId);
  const visibleTo = async (userId: string) => visibleParticipantIds(db, await scope(userId));
  const writableStay = async (userId: string, stayId: string, what = "Placement") => {
    const stay = await service.findStay(db, stayId);
    await assertCanWrite(db, await scope(userId), stay.participantId, what);
    return stay;
  };

  // --- Reading.

  fastify.get("/api/housing/sites", { preHandler: authorize("housing.beds.view") }, async () => service.listSites(db));

  fastify.get<{ Params: { id: string } }>(
    "/api/housing/sites/:id/board",
    { preHandler: authorize("housing.beds.view") },
    async (request) => service.board(db, request.params.id, await visibleTo(request.currentUser!.id)),
  );

  fastify.get<{ Params: { id: string } }>(
    "/api/housing/sites/:id/placements",
    { preHandler: authorize("housing.beds.view") },
    async (request) => service.placements(db, request.params.id, await visibleTo(request.currentUser!.id)),
  );

  fastify.get<{ Params: { id: string }; Querystring: { type?: string } }>(
    "/api/housing/sites/:id/utilization",
    { preHandler: authorize("housing.beds.view") },
    async (request) => {
      const { type } = housingUtilizationQuerySchema.parse(request.query);
      return service.utilization(db, request.params.id, type);
    },
  );

  fastify.get<{ Params: { id: string } }>(
    "/api/housing/sites/:id/setup",
    { preHandler: authorize("housing.beds.view") },
    async (request) => service.setup(db, request.params.id),
  );

  fastify.get<{ Params: { id: string } }>(
    "/api/housing/placements/:id",
    { preHandler: authorize("housing.beds.view") },
    async (request) => {
      const stay = await service.findStay(db, request.params.id);
      await assertCanSee(db, await scope(request.currentUser!.id), stay.participantId, "Placement");
      return service.placement(db, stay.id);
    },
  );

  // On the client's record: part of their file, so readable by anyone who
  // can open the record, as the rest of its Housing tab is.
  fastify.get<{ Params: { id: string } }>(
    "/api/participants/:id/housing-placements",
    { preHandler: authorizeAny([...CAN_READ_PARTICIPANTS, "participants.read.closed"]) },
    async (request) => {
      await assertCanSee(db, await scope(request.currentUser!.id), request.params.id);
      return service.placementsFor(db, request.params.id);
    },
  );

  // --- Placements.

  fastify.post("/api/housing/placements", { preHandler: authorize("housing.beds.manage") }, async (request, reply) => {
    const input = housingStayAdmitSchema.parse(request.body);
    await assertCanWrite(db, await scope(request.currentUser!.id), input.participantId);
    reply.code(201);
    return service.admit(db, input, request.currentUser!.id);
  });

  fastify.patch<{ Params: { id: string } }>(
    "/api/housing/placements/:id",
    { preHandler: authorize("housing.beds.manage") },
    async (request) => {
      const input = housingStayUpdateSchema.parse(request.body);
      const stay = await writableStay(request.currentUser!.id, request.params.id);
      return service.updateStay(db, stay.id, input, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/housing/placements/:id/exit",
    { preHandler: authorize("housing.beds.manage") },
    async (request) => {
      const input = housingStayExitSchema.parse(request.body);
      const stay = await writableStay(request.currentUser!.id, request.params.id);
      return service.exitStay(db, stay.id, input, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/housing/placements/:id/move",
    { preHandler: authorize("housing.beds.manage") },
    async (request) => {
      const { bedId } = housingStayMoveSchema.parse(request.body);
      const stay = await writableStay(request.currentUser!.id, request.params.id);
      return service.moveStay(db, stay.id, bedId, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/housing/placements/:id/void",
    { preHandler: authorize("housing.beds.manage") },
    async (request) => {
      const { reason } = voidSchema.parse(request.body);
      const stay = await writableStay(request.currentUser!.id, request.params.id);
      return service.voidStay(db, stay.id, reason, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/housing/placements/:id/reviews",
    { preHandler: authorize("housing.beds.follow_up") },
    async (request, reply) => {
      const input = housingReviewSchema.parse(request.body);
      const stay = await writableStay(request.currentUser!.id, request.params.id);
      reply.code(201);
      return service.recordReview(db, stay.id, input, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/housing/placements/:id/follow-ups",
    { preHandler: authorize("housing.beds.follow_up") },
    async (request, reply) => {
      const input = housingFollowUpSchema.parse(request.body);
      const stay = await writableStay(request.currentUser!.id, request.params.id);
      reply.code(201);
      return service.recordFollowUp(db, stay.id, input, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/housing/placement-reviews/:id/void",
    { preHandler: authorize("housing.beds.follow_up") },
    async (request) => {
      const { reason } = voidSchema.parse(request.body);
      const review = await service.findReview(db, request.params.id);
      await writableStay(request.currentUser!.id, review.stayId, "Review");
      return service.voidReview(db, review.id, reason, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/housing/placement-follow-ups/:id/void",
    { preHandler: authorize("housing.beds.follow_up") },
    async (request) => {
      const { reason } = voidSchema.parse(request.body);
      const call = await service.findFollowUp(db, request.params.id);
      await writableStay(request.currentUser!.id, call.stayId, "Follow-up");
      return service.voidFollowUp(db, call.id, reason, request.currentUser!.id);
    },
  );

  // A POST, like the other exports: it writes an audit line, and a
  // browser should never fetch it ahead of time.
  fastify.post("/api/housing/placements-export", { preHandler: authorize("housing.export") }, async (request, reply) => {
    const range = housingStaysExportSchema.parse(request.body);
    const userId = request.currentUser!.id;
    const caller = await scope(userId);
    const { csv } = await service.exportPlacements(
      db,
      range,
      await visibleTo(userId),
      userId,
      !caller.hiddenDetails.includes("externalId"),
    );
    reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="housing-placements-${range.from}-to-${range.to}.csv"`);
    return csv;
  });

  // --- Setting the house up.

  fastify.post("/api/housing/sites", { preHandler: authorize("housing.beds.configure") }, async (request, reply) => {
    const input = housingSiteSchema.parse(request.body);
    reply.code(201);
    return service.addSite(db, input, request.currentUser!.id);
  });

  fastify.patch<{ Params: { id: string } }>(
    "/api/housing/sites/:id",
    { preHandler: authorize("housing.beds.configure") },
    async (request) => service.updateSite(db, request.params.id, housingSiteUpdateSchema.parse(request.body), request.currentUser!.id),
  );

  fastify.post("/api/housing/rooms", { preHandler: authorize("housing.beds.configure") }, async (request, reply) => {
    const input = housingRoomCreateSchema.parse(request.body);
    reply.code(201);
    return service.addRoom(db, input, request.currentUser!.id);
  });

  fastify.patch<{ Params: { id: string } }>(
    "/api/housing/rooms/:id",
    { preHandler: authorize("housing.beds.configure") },
    async (request) => service.updateRoom(db, request.params.id, housingRoomUpdateSchema.parse(request.body), request.currentUser!.id),
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/housing/rooms/:id/beds",
    { preHandler: authorize("housing.beds.configure") },
    async (request, reply) => {
      const input = housingBedCreateSchema.parse(request.body);
      reply.code(201);
      return service.addBed(db, request.params.id, input, request.currentUser!.id);
    },
  );

  fastify.patch<{ Params: { id: string } }>(
    "/api/housing/beds/:id",
    { preHandler: authorize("housing.beds.configure") },
    async (request) => service.updateBed(db, request.params.id, housingBedUpdateSchema.parse(request.body), request.currentUser!.id),
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/housing/beds/:id/outages",
    { preHandler: authorize("housing.beds.configure") },
    async (request, reply) => {
      const input = housingOutageCreateSchema.parse(request.body);
      reply.code(201);
      return service.addOutage(db, request.params.id, input, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/housing/outages/:id/end",
    { preHandler: authorize("housing.beds.configure") },
    async (request) => {
      const { endsOn } = housingOutageEndSchema.parse(request.body);
      return service.endOutage(db, request.params.id, endsOn, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/housing/outages/:id/void",
    { preHandler: authorize("housing.beds.configure") },
    async (request) => {
      const { reason } = voidSchema.parse(request.body);
      return service.voidOutage(db, request.params.id, reason, request.currentUser!.id);
    },
  );

  fastify.put("/api/housing/month-notes", { preHandler: authorize("housing.beds.configure") }, async (request) =>
    service.saveMonthNote(db, housingMonthNoteSchema.parse(request.body), request.currentUser!.id),
  );
}
