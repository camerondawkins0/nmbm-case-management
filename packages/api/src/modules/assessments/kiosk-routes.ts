import type { FastifyInstance, FastifyReply } from "fastify";
import type { Db } from "@nmbm/db";
import { formFileSchema, kioskStartSchema, participantIntakeSubmitSchema, saveAnswersSchema } from "@nmbm/shared";
import { clientAddress } from "../../lib/client-address.js";
import type { StorageProvider } from "../../lib/storage.js";
import { writeAudit } from "../../plugins/audit.js";
import * as kiosk from "./kiosk.js";

// The kiosk's own routes (M13). No staff session is read here, and the
// one that could find one ends it. Each is listed in PUBLIC_BY_DESIGN:
// the code, then the cookie it earns, is the gate. See kiosk.ts.
const COOKIE = "nmbm_kiosk";
const PATH = "/api/kiosk";

export default async function kioskRoutes(fastify: FastifyInstance, opts: { db: Db; storage: StorageProvider }) {
  const { db, storage } = opts;
  const access = (request: { cookies: Record<string, string | undefined> }) => request.cookies[COOKIE];
  const clear = (reply: FastifyReply) => reply.clearCookie(COOKIE, { path: PATH });

  fastify.post("/api/kiosk/start", async (request, reply) => {
    // First, before the code is even looked at: a browser that becomes a
    // kiosk stops being anybody's staff session. A worker handing over
    // their own laptop, or a tablet somebody signed in on, can't leave
    // the record a tap of the back button away.
    const staffId = request.session.userId;
    if (staffId) {
      await writeAudit(db, {
        actorUserId: staffId,
        action: "auth.signed_out",
        entityType: "user",
        entityId: staffId,
        detail: "this browser was made a kiosk",
      });
      await request.session.destroy();
    }
    const { code } = kioskStartSchema.parse(request.body);
    const { access: value, idleMinutes } = await kiosk.redeem(db, code, clientAddress(request));
    reply.setCookie(COOKIE, value, {
      path: PATH,
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
    });
    return { idleMinutes };
  });

  fastify.get("/api/kiosk/form", async (request) => kiosk.view(db, access(request)));

  fastify.patch("/api/kiosk/answers", async (request) => {
    const { answers } = saveAnswersSchema.parse(request.body);
    return kiosk.save(db, access(request), answers);
  });

  fastify.post("/api/kiosk/submit", async (request, reply) => {
    const result = await kiosk.submit(db, access(request));
    clear(reply);
    return result;
  });

  // A file one of the form's document items asks for.
  fastify.post("/api/kiosk/files", async (request, reply) => {
    const input = formFileSchema.parse(request.body);
    const result = await kiosk.requestFile(db, storage, access(request), input);
    reply.code(201);
    return result;
  });

  fastify.post<{ Params: { documentId: string } }>("/api/kiosk/files/:documentId/confirm", async (request) =>
    kiosk.confirmFile(db, storage, access(request), request.params.documentId),
  );

  fastify.post<{ Params: { documentId: string } }>("/api/kiosk/files/:documentId/remove", async (request) =>
    kiosk.removeFile(db, access(request), request.params.documentId),
  );

  // An intake on the kiosk: submitting files it and hands back upload
  // links, keeping the cookie; finishing checks the files in and ends it.
  fastify.post("/api/kiosk/intake/submit", async (request) => {
    const body = participantIntakeSubmitSchema.parse(request.body);
    return kiosk.submitIntake(db, storage, access(request), body);
  });

  fastify.post("/api/kiosk/intake/finish", async (request, reply) => {
    const result = await kiosk.finishIntake(db, storage, access(request));
    clear(reply);
    return result;
  });

  fastify.post("/api/kiosk/leave", async (request, reply) => {
    const result = await kiosk.leave(db, access(request));
    clear(reply);
    return result;
  });
}
