import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { notificationsReadSchema } from "@nmbm/shared";
import * as service from "./service.js";

// Both are PUBLIC_BY_DESIGN in the route guard only in the sense that no
// permission is asked for: everyone who is signed in has a list, it holds
// nothing but their own, and each line in it is checked against what
// they may do and see now (service.ts). Nobody signed in gets a 401.
export default async function notificationRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  // Asked for by the page on a timer, not by the person, so it doesn't
  // count as activity: see `background` in plugins/auth.ts.
  fastify.get("/api/notifications", { config: { background: true } }, async (request, reply) => {
    if (!request.currentUser) return reply.code(401).send({ error: "unauthorized" });
    return service.feed(db, request.currentUser.id);
  });

  fastify.post("/api/notifications/read", async (request, reply) => {
    if (!request.currentUser) return reply.code(401).send({ error: "unauthorized" });
    const { ids } = notificationsReadSchema.parse(request.body ?? {});
    await service.markRead(db, request.currentUser.id, ids);
    return service.feed(db, request.currentUser.id);
  });
}
