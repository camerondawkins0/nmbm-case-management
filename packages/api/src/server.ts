import Fastify from "fastify";
import { createDb, closeDb } from "@nmbm/db";
import authPlugin from "./plugins/auth.js";
import { registerErrorHandler } from "./plugins/errors.js";
import { registerSameOriginCheck } from "./plugins/same-origin.js";
import healthRoutes from "./modules/health/routes.js";
import meRoutes from "./modules/me/routes.js";
import participantRoutes from "./modules/participants/routes.js";
import episodeRoutes from "./modules/episodes/routes.js";
import noteRoutes from "./modules/notes/routes.js";
import carePlanRoutes from "./modules/care-plans/routes.js";
import dashboardRoutes from "./modules/dashboard/routes.js";
import complianceRoutes from "./modules/compliance/routes.js";
import feedbackRoutes from "./modules/feedback/routes.js";
import adminRoutes from "./modules/admin/routes.js";
import consentRoutes from "./modules/consents/routes.js";
import referralRoutes from "./modules/referrals/routes.js";
import programRoutes from "./modules/programs/routes.js";
import followUpRoutes from "./modules/follow-ups/routes.js";
import { registerWebApp, registerSecurityHeaders } from "./plugins/web-app.js";
import documentRoutes from "./modules/documents/routes.js";
import incomingReferralRoutes from "./modules/incoming-referrals/routes.js";
import recordExportRoutes from "./modules/record-export/routes.js";
import housingRoutes from "./modules/housing/routes.js";
import clientAssistanceRoutes from "./modules/client-assistance/routes.js";
import interimHousingRoutes from "./modules/interim-housing/routes.js";
import configRoutes from "./modules/config/routes.js";
import clientTagRoutes from "./modules/client-tags/routes.js";
import billingRoutes from "./modules/billing/routes.js";
import reportRoutes from "./modules/reports/routes.js";
import assessmentRoutes from "./modules/assessments/routes.js";
import intakeFormRoutes from "./modules/intake-forms/routes.js";
import selfServeRoutes from "./modules/assessments/self-serve-routes.js";
import partnerLinkRoutes from "./modules/partner-links/routes.js";
import notificationRoutes from "./modules/notifications/routes.js";
import partnerReferralRoutes from "./modules/partner-links/public-routes.js";
import kioskRoutes from "./modules/assessments/kiosk-routes.js";
import { trustCloudRun } from "./lib/client-address.js";
import { createMailer, type Mailer } from "./lib/mail.js";
import { createStorageProvider, registerLocalStorageRoutes, LocalStorageProvider } from "./lib/storage.js";

declare module "fastify" {
  interface FastifyInstance {
    db: ReturnType<typeof createDb>;
  }
}

export async function buildServer(options: { logger?: boolean; mailer?: Mailer | null } = {}) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");

  const fastify = Fastify({
    logger: options.logger ?? true,
    // Cloud Run ends TLS in front of the container and forwards plain
    // HTTP. Without trusting its X-Forwarded-Proto, every request looks
    // insecure and the session cookie (Secure in production) is never
    // set — sign-in would silently fail. Only on when told: trusting
    // those headers anywhere else would let a client forge them. And only
    // as far as the one proxy there is — see lib/client-address.ts.
    trustProxy: process.env.TRUST_PROXY === "true" ? trustCloudRun : false,
  });
  const db = createDb(databaseUrl);
  fastify.decorate("db", db);
  fastify.addHook("onClose", async () => closeDb(db));
  registerErrorHandler(fastify);
  registerSecurityHeaders(fastify, { https: process.env.NODE_ENV === "production" });
  registerSameOriginCheck(fastify);

  await fastify.register(authPlugin, { db });
  await fastify.register(healthRoutes);
  await fastify.register(meRoutes, { db });
  const storage = createStorageProvider();
  await fastify.register(participantRoutes, { db, storage });
  await fastify.register(episodeRoutes, { db });
  await fastify.register(noteRoutes, { db });
  await fastify.register(carePlanRoutes, { db });
  await fastify.register(dashboardRoutes, { db });
  await fastify.register(complianceRoutes, { db });
  await fastify.register(feedbackRoutes, { db, mailer: options.mailer === undefined ? createMailer() : options.mailer });
  await fastify.register(notificationRoutes, { db });
  await fastify.register(consentRoutes, { db });
  await fastify.register(referralRoutes, { db });
  await fastify.register(programRoutes, { db });
  await fastify.register(followUpRoutes, { db });

  await fastify.register(documentRoutes, { db, storage });
  await fastify.register(intakeFormRoutes, { db, storage });
  await fastify.register(incomingReferralRoutes, { db });
  await fastify.register(recordExportRoutes, { db });
  await fastify.register(assessmentRoutes, { db, storage });
  await fastify.register(housingRoutes, { db });
  await fastify.register(clientAssistanceRoutes, { db });
  await fastify.register(interimHousingRoutes, { db });
  await fastify.register(configRoutes, { db });
  await fastify.register(clientTagRoutes, { db });
  await fastify.register(billingRoutes, { db });
  await fastify.register(reportRoutes, { db });
  await fastify.register(selfServeRoutes, { db, storage });
  await fastify.register(partnerLinkRoutes, { db });
  await fastify.register(partnerReferralRoutes, { db });
  await fastify.register(kioskRoutes, { db, storage });
  // Only the development stand-in has routes of its own; production
  // signs URLs straight to Cloud Storage.
  if (storage instanceof LocalStorageProvider) await registerLocalStorageRoutes(fastify, storage);
  // Last, so every API and sign-in route is matched first.
  await registerWebApp(fastify);
  await fastify.register(adminRoutes, { db });

  return fastify;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT ?? 8080);
  buildServer()
    .then(async (fastify) => {
      // Cloud Run sends SIGTERM before stopping an instance. Closing lets
      // in-flight requests finish and releases database connections
      // instead of dropping them.
      process.once("SIGTERM", () => {
        fastify.log.info("SIGTERM: shutting down");
        fastify.close().then(() => process.exit(0), () => process.exit(1));
      });
      await fastify.listen({ port, host: "0.0.0.0" });
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
