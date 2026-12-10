import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { episodeCreateSchema, episodeCloseSchema } from "@nmbm/shared";
import { authorize, getPermissions } from "../../plugins/authorize.js";
import { resolveScope } from "../../lib/caseload.js";
import { assertCanSee, assertCanWrite } from "../participants/service.js";
import * as service from "./service.js";
import * as repository from "./repository.js";
import { AppError, forbidden, notFound } from "../../plugins/errors.js";
import * as intakeForms from "../intake-forms/service.js";
import * as kiosk from "../assessments/kiosk.js";
import * as links from "../assessments/links.js";

export default async function episodeRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  async function assertEpisodeWritable(userId: string, episodeId: string) {
    const episode = await repository.findById(db, episodeId);
    if (!episode) throw notFound("Episode not found");
    await assertCanWrite(db, await resolveScope(db, userId), episode.participantId, "Episode");
    return episode;
  }

  fastify.post(
    "/api/episodes",
    { preHandler: authorize("episodes.write") },
    async (request, reply) => {
      const input = episodeCreateSchema.parse(request.body);
      const caller = await resolveScope(db, request.currentUser!.id);
      // Readmission is the write that's made on a closed record, so it's
      // checked against sight of the record (intake's read.closed, the
      // former worker's window), not the caseload.
      await assertCanSee(db, caller, input.participantId);
      if (input.incomingReferralId) {
        const held = await getPermissions(db, request.currentUser!.id);
        if (!held.has("incoming_referrals.manage")) throw forbidden("You can't work the referrals queue");
      }
      // A new stay's intake, as at admission (Cameron, 2026-12-09: "An
      // intake is always necessary"): opened with the stay whenever an
      // intake form is in use, for staff to fill in on the record next
      // or for the participant on the kiosk or a link.
      const wanted = input.intake;
      if (!wanted && (await intakeForms.intakeRequired(db))) {
        throw new AppError(
          422,
          "intake_required",
          "Choose the intake form for the new stay and who fills it in: staff, or the participant on the kiosk or a link.",
        );
      }
      const actorId = request.currentUser!.id;
      const { extra, ...episode } = await service.openEpisode(
        db,
        input,
        actorId,
        wanted
          ? async (tx, opened) => {
              const intake = await intakeForms.open(tx, wanted.formId, wanted.to === "staff" ? "staff" : "self", opened, actorId);
              return {
                id: intake.id,
                kiosk: wanted.to === "kiosk" ? await kiosk.issueForIntake(tx, intake.id, opened.participantId, actorId) : null,
                link: wanted.to === "link" ? await links.issueForIntake(tx, intake.id, opened.participantId, actorId) : null,
              };
            }
          : undefined,
      );
      reply.code(201);
      return { ...episode, intake: extra };
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/episodes/:id/close",
    { preHandler: authorize("episodes.write") },
    async (request) => {
      const input = episodeCloseSchema.parse(request.body);
      await assertEpisodeWritable(request.currentUser!.id, request.params.id);
      return service.closeEpisode(db, request.params.id, input, request.currentUser!.id);
    },
  );

  // M6: recording the Molina warning letter is what unblocks a
  // no-contact disenrollment for those participants.
  fastify.post<{ Params: { id: string } }>(
    "/api/episodes/:id/disenrollment-letter",
    { preHandler: authorize("episodes.write") },
    async (request) => {
      await assertEpisodeWritable(request.currentUser!.id, request.params.id);
      return service.recordDisenrollmentLetter(db, request.params.id, request.currentUser!.id);
    },
  );
}
