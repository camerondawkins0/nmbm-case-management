import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { z } from "zod";
import { noteCreateSchema, noteReviseSchema } from "@nmbm/shared";
import { authorize, authorizeAny, getPermissions, CAN_READ_PARTICIPANTS } from "../../plugins/authorize.js";
import { resolveScope, canSeeParticipant, visibleParticipantIds } from "../../lib/caseload.js";
import { notFound } from "../../plugins/errors.js";
import { assertCanWrite, getNote } from "../participants/service.js";
import * as service from "./service.js";
import * as review from "./review.js";

// `revision` is how many changes the note had when the reviewer read it.
const approveNoteSchema = z.object({ revision: z.number().int().min(0).optional() }).nullish();
const reviewNoteSchema = z.object({ reviewNote: z.string().min(1).optional(), revision: z.number().int().min(0).optional() });

export default async function noteRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  fastify.post(
    "/api/notes",
    { preHandler: authorize("notes.write") },
    async (request, reply) => {
      const input = noteCreateSchema.parse(request.body);
      const userId = request.currentUser!.id;
      const caller = await resolveScope(db, userId);
      // notes.write says you may write notes; it doesn't say whose.
      await assertCanWrite(db, caller, input.participantId);
      const result = await service.recordNote(db, input, userId, await getPermissions(db, userId));
      reply.code(201);
      return result;
    },
  );

  // The author's own bounced work. No extra permission: writing notes
  // is what earns you the right to see the ones sent back to you.
  fastify.get(
    "/api/notes/returned",
    { preHandler: authorize("notes.write") },
    async (request) => review.listReturnedToAuthor(db, request.currentUser!.id),
  );

  // One note, for its own page, with what it said before each change. Reading a note is reading the record it's
  // on, so it takes what the record takes, and the same caseload check.
  fastify.get<{ Params: { id: string } }>(
    "/api/notes/:id",
    { preHandler: authorizeAny(CAN_READ_PARTICIPANTS) },
    async (request) => {
      const note = await getNote(db, await resolveScope(db, request.currentUser!.id), request.params.id);
      return { ...note, earlierVersions: await review.listRevisions(db, note.id) };
    },
  );

  fastify.patch<{ Params: { id: string } }>(
    "/api/notes/:id",
    { preHandler: authorize("notes.write") },
    async (request) => {
      const input = noteReviseSchema.parse(request.body);
      // Authorship isn't enough once the client has moved to somebody
      // else's caseload.
      const note = await review.findNote(db, request.params.id);
      await assertCanWrite(db, await resolveScope(db, request.currentUser!.id), note.participantId, "Note");
      const userId = request.currentUser!.id;
      return review.editNote(db, request.params.id, userId, await getPermissions(db, userId), input);
    },
  );

  // Either chain's reviewer gets in; which notes they may sign is
  // checked per note (review.ts).
  const REVIEWS_NOTES = ["notes.approve", "notes.approve.clinical"] as const;

  // A note on a record the reviewer can't see answers as not found.
  async function assertReviewable(userId: string, noteId: string) {
    const note = await review.findNote(db, noteId);
    const caller = await resolveScope(db, userId);
    if (!(await canSeeParticipant(db, caller, note.participantId))) throw notFound("Note not found");
  }

  fastify.get(
    "/api/notes/awaiting-review",
    { preHandler: authorizeAny([...REVIEWS_NOTES]) },
    async (request) => {
      const userId = request.currentUser!.id;
      const visible = await visibleParticipantIds(db, await resolveScope(db, userId));
      return review.listAwaitingReview(db, await getPermissions(db, userId), visible);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/notes/:id/approve",
    { preHandler: authorizeAny([...REVIEWS_NOTES]) },
    async (request) => {
      const input = approveNoteSchema.parse(request.body);
      const userId = request.currentUser!.id;
      await assertReviewable(userId, request.params.id);
      return review.approve(db, request.params.id, userId, await getPermissions(db, userId), input?.revision);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/notes/:id/return",
    { preHandler: authorizeAny([...REVIEWS_NOTES]) },
    async (request) => {
      const input = reviewNoteSchema.parse(request.body);
      const userId = request.currentUser!.id;
      await assertReviewable(userId, request.params.id);
      return review.returnForRevision(db, request.params.id, userId, input.reviewNote, await getPermissions(db, userId), input.revision);
    },
  );
}
