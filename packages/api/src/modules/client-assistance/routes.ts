import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import {
  appointmentCreateSchema,
  appointmentOutcomeSchema,
  appointmentUpdateSchema,
  financialAssistanceCreateSchema,
  financialAssistanceUpdateSchema,
  rideCreateSchema,
  rideOutcomeSchema,
  rideUpdateSchema,
  voidSchema,
} from "@nmbm/shared";
import { authorize, authorizeAny, CAN_READ_PARTICIPANTS } from "../../plugins/authorize.js";
import { resolveScope } from "../../lib/caseload.js";
import { assertCanSee, assertCanWrite } from "../participants/service.js";
import * as service from "./service.js";

type ById = { Params: { id: string } };

// The record's Appointments, Transportation and Financial assistance tabs.
// As for housing: the permission, then whose record the id belongs to (out
// of reach answers exactly as missing), then the rule.
export default async function clientAssistanceRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;
  const writable = async (userId: string, participantId: string, what = "Participant") =>
    assertCanWrite(db, await resolveScope(db, userId), participantId, what);
  const visible = async (userId: string, participantId: string) => assertCanSee(db, await resolveScope(db, userId), participantId);

  // Appointments.
  fastify.get<ById>(
    "/api/participants/:id/appointments",
    { preHandler: authorizeAny([...CAN_READ_PARTICIPANTS, "participants.read.closed"]) },
    async (request) => {
      await visible(request.currentUser!.id, request.params.id);
      return service.appointmentsFor(db, request.params.id);
    },
  );

  fastify.post<ById>("/api/participants/:id/appointments", { preHandler: authorize("appointments.write") }, async (request, reply) => {
    const input = appointmentCreateSchema.parse(request.body);
    await writable(request.currentUser!.id, request.params.id);
    reply.code(201);
    return service.addAppointment(db, request.params.id, input, request.currentUser!.id);
  });

  fastify.patch<ById>("/api/appointments/:id", { preHandler: authorize("appointments.write") }, async (request) => {
    const input = appointmentUpdateSchema.parse(request.body);
    const row = await service.findAppointment(db, request.params.id);
    await writable(request.currentUser!.id, row.participantId, "Appointment");
    return service.updateAppointment(db, row.id, input, request.currentUser!.id);
  });

  fastify.post<ById>("/api/appointments/:id/outcome", { preHandler: authorize("appointments.write") }, async (request) => {
    const input = appointmentOutcomeSchema.parse(request.body);
    const row = await service.findAppointment(db, request.params.id);
    await writable(request.currentUser!.id, row.participantId, "Appointment");
    return service.recordAppointmentOutcome(db, row.id, input, request.currentUser!.id);
  });

  fastify.post<ById>("/api/appointments/:id/void", { preHandler: authorize("appointments.write") }, async (request) => {
    const { reason } = voidSchema.parse(request.body);
    const row = await service.findAppointment(db, request.params.id);
    await writable(request.currentUser!.id, row.participantId, "Appointment");
    return service.voidAppointment(db, row.id, reason, request.currentUser!.id);
  });

  // Transportation.
  fastify.get<ById>(
    "/api/participants/:id/rides",
    { preHandler: authorizeAny([...CAN_READ_PARTICIPANTS, "participants.read.closed"]) },
    async (request) => {
      await visible(request.currentUser!.id, request.params.id);
      return service.ridesFor(db, request.params.id);
    },
  );

  fastify.post<ById>("/api/participants/:id/rides", { preHandler: authorize("transportation.write") }, async (request, reply) => {
    const input = rideCreateSchema.parse(request.body);
    await writable(request.currentUser!.id, request.params.id);
    reply.code(201);
    return service.addRide(db, request.params.id, input, request.currentUser!.id);
  });

  fastify.patch<ById>("/api/rides/:id", { preHandler: authorize("transportation.write") }, async (request) => {
    const input = rideUpdateSchema.parse(request.body);
    const row = await service.findRide(db, request.params.id);
    await writable(request.currentUser!.id, row.participantId, "Ride");
    return service.updateRide(db, row.id, input, request.currentUser!.id);
  });

  fastify.post<ById>("/api/rides/:id/outcome", { preHandler: authorize("transportation.write") }, async (request) => {
    const input = rideOutcomeSchema.parse(request.body);
    const row = await service.findRide(db, request.params.id);
    await writable(request.currentUser!.id, row.participantId, "Ride");
    return service.recordRideOutcome(db, row.id, input, request.currentUser!.id);
  });

  fastify.post<ById>("/api/rides/:id/void", { preHandler: authorize("transportation.write") }, async (request) => {
    const { reason } = voidSchema.parse(request.body);
    const row = await service.findRide(db, request.params.id);
    await writable(request.currentUser!.id, row.participantId, "Ride");
    return service.voidRide(db, row.id, reason, request.currentUser!.id);
  });

  // Financial assistance.
  fastify.get<ById>(
    "/api/participants/:id/financial-assistance",
    { preHandler: authorizeAny([...CAN_READ_PARTICIPANTS, "participants.read.closed"]) },
    async (request) => {
      await visible(request.currentUser!.id, request.params.id);
      return service.assistanceFor(db, request.params.id);
    },
  );

  fastify.post<ById>(
    "/api/participants/:id/financial-assistance",
    { preHandler: authorize("financial_assistance.write") },
    async (request, reply) => {
      const input = financialAssistanceCreateSchema.parse(request.body);
      await writable(request.currentUser!.id, request.params.id);
      reply.code(201);
      return service.addAssistance(db, request.params.id, input, request.currentUser!.id);
    },
  );

  fastify.patch<ById>("/api/financial-assistance/:id", { preHandler: authorize("financial_assistance.write") }, async (request) => {
    const input = financialAssistanceUpdateSchema.parse(request.body);
    const row = await service.findAssistance(db, request.params.id);
    await writable(request.currentUser!.id, row.participantId, "Financial assistance");
    return service.updateAssistance(db, row.id, input, request.currentUser!.id);
  });

  fastify.post<ById>("/api/financial-assistance/:id/void", { preHandler: authorize("financial_assistance.write") }, async (request) => {
    const { reason } = voidSchema.parse(request.body);
    const row = await service.findAssistance(db, request.params.id);
    await writable(request.currentUser!.id, row.participantId, "Financial assistance");
    return service.voidAssistance(db, row.id, reason, request.currentUser!.id);
  });
}
