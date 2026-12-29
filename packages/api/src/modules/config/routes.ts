import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import {
  configItemCreateSchema,
  configItemUpdateSchema,
  configItemReorderSchema,
  configReorderSchema,
  duplicateNoteTemplateSchema,
  noteTemplateSchema,
  noteTemplateUpdateSchema,
  saveNoteTemplateItemsSchema,
  publishDraftSchema,
} from "@nmbm/shared";
import { z } from "zod";
import { authorize, authorizeAny, getPermissions, CAN_READ_PARTICIPANTS } from "../../plugins/authorize.js";
import { resolveScope } from "../../lib/caseload.js";
import { assertCanSee } from "../participants/service.js";
import { notFound } from "../../plugins/errors.js";
import * as service from "./service.js";
import * as builder from "./note-template-builder.js";

const templatesQuerySchema = z.object({ participantId: z.string().uuid().optional() });
const isUuid = (s: string) => z.string().uuid().safeParse(s).success;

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

  // The templates the note form offers this person, on this record when
  // one is named: a template can be kept to some roles, to clinical
  // staff, or to clients with some client tags. Naming a record takes
  // being able to see it, or the list would say which tags it has.
  fastify.get<{ Querystring: { participantId?: string } }>(
    "/api/note-templates",
    { preHandler: authorizeAny(["notes.write", "admin.settings.manage"]) },
    async (request) => {
      const { participantId } = templatesQuerySchema.parse(request.query);
      const userId = request.currentUser!.id;
      if (participantId) await assertCanSee(db, await resolveScope(db, userId), participantId);
      return service.activeTemplates(db, { userId, held: await getPermissions(db, userId), participantId });
    },
  );

  // A built template's version, for showing a note written on it: the
  // questions its answers belong to. Template wording only, nothing about
  // anyone, so whoever can read notes can read it.
  // `background`: an open builder asks for this on a timer, to notice
  // another tab's saves, and that mustn't keep an unattended computer
  // signed in. Its saves are what count as activity.
  fastify.get<{ Params: { id: string } }>(
    "/api/note-template-versions/:id",
    { preHandler: authorizeAny([...CAN_READ_PARTICIPANTS, "admin.settings.manage"]), config: { background: true } },
    async (request) => {
      if (!isUuid(request.params.id)) throw notFound("Template version not found");
      return builder.getVersion(db, request.params.id);
    },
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
      const { ids, parentId } = configItemReorderSchema.parse(request.body);
      return service.reorder(db, key, ids, parentId ?? null, request.currentUser!.id);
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

  // --- Building a template from fields: versions, drafts, publishing.

  fastify.get<{ Params: { id: string } }>(
    "/api/admin/note-templates/:id",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => {
      if (!isUuid(request.params.id)) throw notFound("No such template");
      return builder.getBuilder(db, request.params.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/admin/note-templates/:id/drafts",
    { preHandler: authorize("admin.settings.manage") },
    async (request, reply) => {
      if (!isUuid(request.params.id)) throw notFound("No such template");
      reply.code(201);
      return builder.newDraft(db, request.params.id, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/admin/note-templates/:id/duplicate",
    { preHandler: authorize("admin.settings.manage") },
    async (request, reply) => {
      if (!isUuid(request.params.id)) throw notFound("No such template");
      const { name } = duplicateNoteTemplateSchema.parse(request.body);
      reply.code(201);
      return service.duplicateTemplate(db, request.params.id, name, request.currentUser!.id);
    },
  );

  fastify.put<{ Params: { id: string } }>(
    "/api/admin/note-template-versions/:id/items",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => {
      if (!isUuid(request.params.id)) throw notFound("Template version not found");
      const { items, revision } = saveNoteTemplateItemsSchema.parse(request.body);
      return builder.saveDraftItems(db, request.params.id, items, request.currentUser!.id, revision);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/admin/note-template-versions/:id/publish",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => {
      if (!isUuid(request.params.id)) throw notFound("Template version not found");
      const { revision } = publishDraftSchema.parse(request.body ?? undefined);
      return builder.publish(db, request.params.id, request.currentUser!.id, revision);
    },
  );
}
