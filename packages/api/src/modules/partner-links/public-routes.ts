import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "@nmbm/db";
import { partnerReferralSubmitSchema } from "@nmbm/shared";
import { clientAddress } from "../../lib/client-address.js";
import { fixedWindowLimiter } from "../../lib/rate-limit.js";
import * as service from "./service.js";

// A partner agency sending a referral in (the link in the address is the
// only credential). No staff session is involved, and both routes are
// listed in PUBLIC_BY_DESIGN. This is the one place in the app where
// somebody who isn't signed in can put a person's details into it, so:
//
// - the link's secret is 256 random bits, stored only as a hash;
// - a link that doesn't work says the same thing whether it never
//   existed, expired or was revoked;
// - each link takes a capped number of referrals an hour, counted in
//   the database, and each address a capped number of requests;
// - nothing that was sent is ever sent back — not on success, and not
//   in a refusal, which names the fields at fault and never their values;
// - every referral received is in the audit log against its link.
export const PARTNER_REQUESTS_PER_ADDRESS = 60;
const WINDOW_MS = 10 * 60_000;

export default async function partnerReferralRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;
  const perAddress = fixedWindowLimiter({ max: PARTNER_REQUESTS_PER_ADDRESS, windowMs: WINDOW_MS });

  async function throttle(request: FastifyRequest, reply: FastifyReply) {
    const allowed = perAddress.hit(clientAddress(request));
    if (allowed !== true) {
      request.log.warn({ route: "partner-referrals" }, "per-address limit reached");
      return reply
        .code(429)
        .header("retry-after", String(allowed))
        .send({ error: "too_many", message: "Too many requests from here. Please wait a few minutes and try again." });
    }
  }

  fastify.get<{ Params: { token: string } }>(
    "/api/partner-referrals/:token",
    { preHandler: throttle },
    async (request) => service.partnerView(db, request.params.token),
  );

  fastify.post<{ Params: { token: string } }>(
    "/api/partner-referrals/:token",
    // A referral is a few short fields; nothing legitimate comes near this.
    { preHandler: throttle, bodyLimit: 16 * 1024 },
    async (request, reply) => {
      const parsed = partnerReferralSubmitSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        // Which fields, and what's wrong with them, in words written
        // here — never Zod's issue objects, which can carry what was sent.
        // The link is checked first, so a dead link answers as dead
        // whatever is in the body.
        await service.partnerView(db, request.params.token);
        const fields: Record<string, string> = {};
        for (const issue of parsed.error.issues) {
          // A bad id in the ticked list is a problem with the list as a whole.
          const field = issue.path[0] === "needIds" ? "needs" : String(issue.path[0] ?? "form");
          // The general wording for these two (shared/zod-wording.ts) lists
          // codes or types. The consent tick is a value too, with its own.
          fields[field] ??=
            issue.code === "invalid_value" && field !== "consent"
              ? "Choose one from the list"
              : issue.code === "invalid_type" && issue.message.startsWith("Expected ")
                ? "Check this one"
                : issue.message;
        }
        // The "something they need" rule sits on the whole form, so Zod
        // only checks it once every field passes. Checked here too, so the
        // partner hears about it with everything else.
        const body = (request.body ?? {}) as Record<string, unknown>;
        const ticked = Array.isArray(body.needIds) && body.needIds.length > 0;
        const written = typeof body.additionalNeeds === "string" && body.additionalNeeds.trim() !== "";
        if (!ticked && !written) fields.needs ??= "Tick at least one need, or describe what they need";
        reply.code(400);
        return { error: "bad_request", message: "Some of the form needs another look.", fields };
      }
      if (parsed.data.website) {
        // Only something that fills in every field fills in this one.
        // It gets the answer a real referral gets, and nothing is kept.
        await service.partnerView(db, request.params.token);
        request.log.warn({ route: "partner-referrals" }, "honeypot field filled; nothing stored");
        return service.decoyReceipt();
      }
      try {
        return await service.submit(db, request.params.token, parsed.data);
      } catch (e) {
        if (e instanceof service.NeedsRefused) {
          reply.code(400);
          return {
            error: "bad_request",
            message: "Some of the form needs another look.",
            fields: { needs: "The list of needs has changed. Reload the page and tick them again." },
          };
        }
        if (e instanceof service.HourlyLimitReached) {
          request.log.warn({ route: "partner-referrals" }, "partner link hourly limit reached");
          reply.header("retry-after", "3600");
        }
        throw e;
      }
    },
  );
}
