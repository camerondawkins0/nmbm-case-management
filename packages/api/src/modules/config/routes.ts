import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import {
  configItemCreateSchema,
  configItemUpdateSchema,
  configReorderSchema,
  noteTemplateSchema,
  noteTemplateUpdateSchema,
} from "@nmbm/shared";
import { authorize, authorizeAny } from "../../plugins/authorize.js";
import * as service from "./service.js";

export default async function configRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  // What the forms offer. Readable by anyone who fills in one of the forms
  // the lists feed (client tags are chosen on the record), and by whoever
  // keeps them.
  fastify.get(
    "/api/config/lists",
    {
      preHandler: authorizeAny([
        "notes.write",
        "care_plans.write",
        "referrals.write",
        "consents.write",
        "housing.beds.manage",
        "participants.tag",
        "admin.settings.manage",
      ]),
    },
    async () => service.activeLists(db),
  );

  fastify.get(
    "/api/note-templates",
    { preHandler: authorizeAny(["notes.write", "admin.settings.manage"]) },
    async () => service.activeTemplates(db),
  );

  // --- Keeping the lists: the administrator's view and changes.

  fastify.get(
    "/api/admin/config",
    { preHandler: authorize("admin.settings.manage") },
    async () => service.adminView(db),
  );

  fastify.post<{ Params: { list: string } }>(
    "/api/admin/config/lists/:list/items",
    { preHandler: authorize("admin.settings.manage") },
    async (request, reply) => {
      const key = service.assertListKey(request.params.list);
      const input = configItemCreateSchema.parse(request.body);
      reply.code(201);
      return service.addItem(db, key, input, request.currentUser!.id);
    },
  );

  fastify.put<{ Params: { list: string } }>(
    "/api/admin/config/lists/:list/order",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => {
      const key = service.assertListKey(request.params.list);
      const { ids } = configReorderSchema.parse(request.body);
      return service.reorder(db, key, ids, request.currentUser!.id);
    },
  );

  fastify.patch<{ Params: { id: string } }>(
    "/api/admin/config/items/:id",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => service.updateItem(db, request.params.id, configItemUpdateSchema.parse(request.body), request.currentUser!.id),
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/admin/config/items/:id/retire",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => service.retireItem(db, request.params.id, request.currentUser!.id),
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/admin/config/items/:id/restore",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => service.restoreItem(db, request.params.id, request.currentUser!.id),
  );

  fastify.post(
    "/api/admin/note-templates",
    { preHandler: authorize("admin.settings.manage") },
    async (request, reply) => {
      const input = noteTemplateSchema.parse(request.body);
      reply.code(201);
      return service.addTemplate(db, input, request.currentUser!.id);
    },
  );

  fastify.put(
    "/api/admin/note-templates/order",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => service.reorderTemplates(db, configReorderSchema.parse(request.body).ids, request.currentUser!.id),
  );

  fastify.patch<{ Params: { id: string } }>(
    "/api/admin/note-templates/:id",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => service.updateTemplate(db, request.params.id, noteTemplateUpdateSchema.parse(request.body), request.currentUser!.id),
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/admin/note-templates/:id/retire",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => service.retireTemplate(db, request.params.id, request.currentUser!.id),
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/admin/note-templates/:id/restore",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => service.restoreTemplate(db, request.params.id, request.currentUser!.id),
  );
}
