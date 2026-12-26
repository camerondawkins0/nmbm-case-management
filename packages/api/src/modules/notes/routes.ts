import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { noteCreateSchema, noteDraftSaveSchema, noteEditDraftSaveSchema, noteReviseSchema } from "@nmbm/shared";
import { authorize, authorizeAny, getPermissions, CAN_READ_PARTICIPANTS } from "../../plugins/authorize.js";
import { resolveScope, canSeeParticipant, caseloadParticipantIds, visibleParticipantIds } from "../../lib/caseload.js";
import { notFound } from "../../plugins/errors.js";
import { assertCanWrite, getNote } from "../participants/service.js";
import * as drafts from "./drafts.js";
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

  // Notes while they're being written (drafts.ts), saved every few seconds
  // as their author types. Each save is a request the person made, so it
  // moves the idle clock like any other: somebody partway through a long
  // note isn't signed out for not having pressed anything.
  fastify.get<{ Querystring: { participantId?: string } }>(
    "/api/note-drafts",
    { preHandler: authorize("notes.write") },
    async (request) => {
      const caller = await resolveScope(db, request.currentUser!.id);
      const writable = caller.canReadAll ? "all" : new Set(await caseloadParticipantIds(db, caller.id));
      return drafts.listOpen(db, caller.id, writable, request.query.participantId);
    },
  );

  // Named by its author's id as well as its own, and by whether the client
  // is still theirs to write on.
  async function ownDraft(id: string, userId: string) {
    const draft = await drafts.getDraft(db, id, userId);
    await assertCanWrite(db, await resolveScope(db, userId), draft.participantId, "Draft");
    return draft;
  }

  // `background` on both reads: an open note asks for these on a timer, to
  // notice another tab, and that mustn't keep an unattended computer
  // signed in. Only saves, which follow typing, count as activity.
  fastify.get<{ Params: { id: string } }>(
    "/api/note-drafts/:id",
    { preHandler: authorize("notes.write"), config: { background: true } },
    async (request) => ownDraft(request.params.id, request.currentUser!.id),
  );

  fastify.put<{ Params: { id: string } }>(
    "/api/note-drafts/:id",
    { preHandler: authorize("notes.write") },
    async (request) => {
      const input = noteDraftSaveSchema.parse(request.body);
      const userId = request.currentUser!.id;
      await assertCanWrite(db, await resolveScope(db, userId), input.participantId);
      return drafts.saveNew(db, request.params.id, userId, input);
    },
  );

  // A draft of a new note or of changes to one: either is thrown away by
  // its own id.
  fastify.post<{ Params: { id: string } }>(
    "/api/note-drafts/:id/discard",
    { preHandler: authorize("notes.write") },
    async (request) => {
      const userId = request.currentUser!.id;
      const draft = await ownDraft(request.params.id, userId);
      return drafts.discard(db, draft.id, userId);
    },
  );

  // Changes to a submitted note, unfinished. By the note's id, so two tabs
  // editing it are on one draft.
  async function ownNote(id: string, userId: string) {
    const note = await review.findNote(db, id);
    await assertCanWrite(db, await resolveScope(db, userId), note.participantId, "Note");
    return note;
  }

  fastify.get<{ Params: { id: string } }>(
    "/api/notes/:id/draft",
    { preHandler: authorize("notes.write"), config: { background: true } },
    async (request) => {
      const userId = request.currentUser!.id;
      const note = await ownNote(request.params.id, userId);
      const draft = await drafts.getEditDraft(db, note.id, userId);
      if (!draft) throw notFound("Draft not found");
      return draft;
    },
  );

  fastify.put<{ Params: { id: string } }>(
    "/api/notes/:id/draft",
    { preHandler: authorize("notes.write") },
    async (request) => {
      const input = noteEditDraftSaveSchema.parse(request.body);
      const userId = request.currentUser!.id;
      return drafts.saveEdit(db, await ownNote(request.params.id, userId), userId, input, randomUUID());
    },
  );

  // One note, for its own page, with what it said before each change. Reading a note is reading the record it's
  // on, so it takes what the record takes, and the same caseload check.
  fastify.get<{ Params: { id: string } }>(
    "/api/notes/:id",
    { preHandler: authorizeAny(CAN_READ_PARTICIPANTS) },
    async (request) => {
      const note = await getNote(db, await resolveScope(db, request.currentUser!.id), request.params.id);
      return {
        ...note,
        earlierVersions: await review.listRevisions(db, note.id),
        // The reader's own unfinished changes to it: only ever its author's.
        draft: await drafts.getEditDraft(db, note.id, request.currentUser!.id),
      };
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
