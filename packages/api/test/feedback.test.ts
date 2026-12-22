import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { auditLog, feedbackRecipients, type Db } from "@nmbm/db";
import type { NotificationFeed } from "@nmbm/shared";
import { GmailMailer, MailError, mimeMessage, type Mail, type Mailer } from "../src/lib/mail.js";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, unique } from "./support/fixtures.js";

// Feedback: the report itself, the email to the addresses in Settings,
// and word back to whoever sent it (Cameron, 2026-12-21).

const sent: Mail[] = [];
let failure: Error | null = null;
const mailer: Mailer = {
  sender: "system@nmbm.example.org",
  async send(mail) {
    if (failure) throw failure;
    sent.push(mail);
  },
};

let app: FastifyInstance;
let db: Db;
let admin: Client;
let chw: Client;
let chwUser: { email: string; displayName: string };

const address = () => `${unique("inbox")}@nmbm.example.org`;
const recipients = (as = admin) => as.get("/api/admin/feedback-recipients");
const add = (email: string, as = admin) => as.post("/api/admin/feedback-recipients", { email });
const report = (over: Record<string, string> = {}, as = chw) =>
  as.post("/api/feedback", { category: "bug", subject: "Export button", description: "It does nothing.\nTried twice.", ...over });
const inQueue = async (id: string) =>
  ((await admin.get("/api/feedback")).body as { id: string; emailedAt: string | null; emailError: string | null }[]).find((i) => i.id === id)!;

beforeAll(async () => {
  ({ app, db } = await startApp({}, { mailer }));
  admin = await signIn(app, (await staff(db, "system_administrator")).email);
  chwUser = await staff(db, "community_health_worker", "Dana Lee");
  chw = await signIn(app, chwUser.email);
});
afterAll(async () => app?.close());
beforeEach(async () => {
  sent.length = 0;
  failure = null;
  for (const r of (await recipients()).body.recipients) await admin.post(`/api/admin/feedback-recipients/${r.id}/remove`);
});

describe("the email", () => {
  it("goes to every address on the list with everything that was written", async () => {
    const [one, two] = [address(), address()];
    await add(one);
    await add(two);
    const res = await report();
    expect(res.status).toBe(201);
    expect(sent).toHaveLength(1);
    expect(sent[0].to.sort()).toEqual([one, two].sort());
    expect(sent[0].replyTo).toBe(chwUser.email);
    expect(sent[0].subject).toBe("[NMBM feedback] Something's broken: Export button");
    for (const said of ["Dana Lee", chwUser.email, "Something's broken", "It does nothing.\nTried twice.", "http://localhost:8080/admin/feedback"]) {
      expect(sent[0].text).toContain(said);
    }
    expect(await inQueue(res.body.id)).toMatchObject({ emailedAt: expect.any(String), emailError: null });
  });

  it("isn't sent when nobody is on the list, and that isn't an error", async () => {
    const res = await report();
    expect(res.status).toBe(201);
    expect(sent).toHaveLength(0);
    expect(await inQueue(res.body.id)).toMatchObject({ emailedAt: null, emailError: null });
  });

  it("failing never loses the report, and the queue says so", async () => {
    await add(address());
    failure = new MailError("Gmail refused the message (403).", "a long answer from Google");
    const known = await report();
    expect(known.status).toBe(201);
    expect(await inQueue(known.body.id)).toMatchObject({ emailedAt: null, emailError: "Gmail refused the message (403)." });
    // Anything unexpected keeps its own words out of the page.
    failure = new Error("connect ECONNREFUSED 10.0.0.1");
    const unknown = await report();
    expect(unknown.status).toBe(201);
    expect((await inQueue(unknown.body.id)).emailError).toBe("The email couldn't be sent.");
  });

  it("not being set up is said in the queue and in Settings", async () => {
    const bare = await startApp();
    try {
      await add(address());
      const as = await signIn(bare.app, chwUser.email);
      const res = await report({}, as);
      expect(res.status).toBe(201);
      expect((await inQueue(res.body.id)).emailError).toMatch(/isn't set up/);
      const adminThere = await signIn(bare.app, (await staff(db, "system_administrator")).email);
      expect((await recipients(adminThere)).body.sender).toBeNull();
      expect((await adminThere.post("/api/admin/feedback-recipients/test")).status).toBe(409);
    } finally {
      await bare.app.close();
    }
  });
});

describe("who is on the list", () => {
  it("is the Settings permission's to change, not the queue's", async () => {
    const triage = await signIn(app, (await staffWith(db, ["feedback.manage"])).email);
    for (const as of [chw, triage]) {
      expect((await recipients(as)).status).toBe(403);
      expect((await add(address(), as)).status).toBe(403);
      expect((await as.post("/api/admin/feedback-recipients/test")).status).toBe(403);
    }
  });

  it("takes only NMBM's own addresses, once each", async () => {
    for (const outside of ["someone@gmail.com", "someone@nmbm.example.org.evil.com", "someone@sub.nmbm.example.org"]) {
      const res = await add(outside);
      expect(res.status, outside).toBe(422);
    }
    expect((await add("not an address")).status).toBe(400);
    const email = address();
    expect((await add(email.toUpperCase())).body.email).toBe(email);
    expect((await add(email)).status).toBe(409);
    expect((await recipients()).body.recipients).toHaveLength(1);
  });

  it("stops at once when one is taken off, and keeps who changed it", async () => {
    const email = address();
    const { id } = (await add(email)).body;
    expect((await admin.post(`/api/admin/feedback-recipients/${id}/remove`)).status).toBe(200);
    await report();
    expect(sent).toHaveLength(0);
    expect((await admin.post(`/api/admin/feedback-recipients/${id}/remove`)).status).toBe(404);

    const [kept] = await db.select().from(feedbackRecipients).where(eq(feedbackRecipients.id, id));
    expect(kept.removedAt).not.toBeNull();
    const trail = await db.select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(trail.map((t) => [t.action, t.detail]).sort()).toEqual([
      ["feedback_recipient.added", email],
      ["feedback_recipient.removed", email],
    ]);
    // Off the list, so it can go back on.
    expect((await add(email)).status).toBe(201);
  });

  it("can be tried with a test, which says what went wrong", async () => {
    expect((await admin.post("/api/admin/feedback-recipients/test")).body.message).toMatch(/Add an address/);
    const email = address();
    await add(email);
    expect((await admin.post("/api/admin/feedback-recipients/test")).body).toEqual({ sentTo: [email] });
    expect(sent).toHaveLength(1);
    failure = new MailError("Gmail refused the message (403).");
    expect(await admin.post("/api/admin/feedback-recipients/test")).toMatchObject({
      status: 409,
      body: { message: "Gmail refused the message (403)." },
    });
  });
});

describe("word inside the app", () => {
  const feed = async (as: Client) => (await as.get("/api/notifications")).body as NotificationFeed;

  it("reaches whoever works the queue, and then the person who sent it", async () => {
    const subject = unique("Report ");
    const { id } = (await report({ subject })).body;
    const told = (await feed(admin)).items.find((i) => i.detail?.includes(subject));
    expect(told).toMatchObject({ title: "Dana Lee sent feedback", detail: `Something's broken: ${subject}`, href: "/admin/feedback" });
    expect((await feed(chw)).items.some((i) => i.detail?.includes(subject))).toBe(false);

    await admin.patch(`/api/feedback/${id}/status`, { status: "in_review" });
    expect((await feed(chw)).items.find((i) => i.detail === subject)).toMatchObject({
      title: "Your report: in review",
      href: "/feedback",
      read: false,
    });

    // Saving the status it already has isn't news.
    await chw.post("/api/notifications/read");
    await admin.patch(`/api/feedback/${id}/status`, { status: "in_review" });
    expect((await feed(chw)).items.find((i) => i.detail === subject)).toMatchObject({ read: true });

    await admin.patch(`/api/feedback/${id}/status`, { status: "resolved" });
    expect((await feed(chw)).items.filter((i) => i.detail === subject).map((i) => i.title)).toEqual(["Your report: resolved"]);
    expect((await feed(admin)).items.some((i) => i.detail?.includes(subject))).toBe(false);
  });

  it("answers a report that doesn't exist with a 404", async () => {
    expect((await admin.patch("/api/feedback/00000000-0000-4000-8000-000000000000/status", { status: "resolved" })).status).toBe(404);
  });
});

describe("the message", () => {
  const decode = (raw: string) => {
    const [head, ...rest] = raw.split("\r\n\r\n");
    const lines = head.replace(/\r\n /g, " ").split("\r\n");
    const header = (name: string) =>
      lines
        .filter((l) => l.startsWith(`${name}: `))
        .map((l) =>
          l
            .slice(name.length + 2)
            .replace(/\?= =\?/g, "?==?")
            .replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_, b: string) => Buffer.from(b, "base64").toString()),
        );
    return { lines, header, body: Buffer.from(rest.join(""), "base64").toString() };
  };

  it("can't have a header slipped in through what somebody typed", async () => {
    const raw = mimeMessage("system@nmbm.example.org", {
      to: ["a@nmbm.example.org"],
      subject: "Hello\r\nBcc: thief@example.com",
      text: "Body\r\n\r\nBcc: thief@example.com",
    });
    const mail = decode(raw);
    expect(mail.lines.some((l) => /^bcc:/i.test(l))).toBe(false);
    expect(mail.header("Subject")).toEqual(["Hello Bcc: thief@example.com"]);
    expect(mail.body).toBe("Body\r\n\r\nBcc: thief@example.com");
  });

  it("carries a long subject in any language whole", () => {
    const subject = "El botón de exportación no funciona — ñandú 🙂 ".repeat(4).trim();
    const raw = mimeMessage("system@nmbm.example.org", { to: ["a@nmbm.example.org"], subject, text: "x".repeat(500) });
    expect(decode(raw).header("Subject")).toEqual([subject]);
    expect(decode(raw).body).toBe("x".repeat(500));
    // Two halves of one emoji either side of a break would both be lost.
    const faces = `abc${"🙂".repeat(30)}`;
    expect(decode(mimeMessage("s@nmbm.example.org", { to: [], subject: faces, text: "" })).header("Subject")).toEqual([faces]);
    for (const line of raw.split("\r\n")) expect(line.length).toBeLessThanOrEqual(90);
  });

  function google(answers: Record<string, () => Response>) {
    const calls: { url: string; init: RequestInit }[] = [];
    const request = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const host = Object.keys(answers).find((h) => url.includes(h));
      return answers[host!]();
    }) as unknown as typeof fetch;
    return { calls, mail: new GmailMailer("system@nmbm.example.org", async () => ({ email: "run@project.iam", accessToken: "run-token" }), request) };
  }
  const json = (body: object, status = 200) => () => new Response(JSON.stringify(body), { status });
  const working = {
    iamcredentials: json({ signedJwt: "signed" }),
    "oauth2.googleapis.com": json({ access_token: "mail-token", expires_in: 3600 }),
    "gmail.googleapis.com": json({ id: "1" }),
  };
  const mail = { to: ["a@nmbm.example.org"], subject: "Hi", text: "There" };

  it("asks Google for one thing only: to send as the one address", async () => {
    const { calls, mail: gmail } = google(working);
    await gmail.send(mail);
    expect(calls).toHaveLength(3);
    const claims = JSON.parse(JSON.parse(calls[0].init.body as string).payload);
    expect(claims).toMatchObject({
      iss: "run@project.iam",
      sub: "system@nmbm.example.org",
      scope: "https://www.googleapis.com/auth/gmail.send",
      aud: "https://oauth2.googleapis.com/token",
    });
    expect(claims.exp - claims.iat).toBe(3600);
    expect((calls[2].init.headers as Record<string, string>).authorization).toBe("Bearer mail-token");
    const raw = Buffer.from(JSON.parse(calls[2].init.body as string).raw, "base64url").toString();
    expect(decode(raw).header("To")).toEqual(["a@nmbm.example.org"]);
    // The token is good for an hour; a second message only sends.
    await gmail.send(mail);
    expect(calls).toHaveLength(4);
  });

  it("says in words what stopped it, with Google's answer kept for the log", async () => {
    const refused = google({ ...working, "oauth2.googleapis.com": json({ error: "unauthorized_client" }, 401) });
    await expect(refused.mail.send(mail)).rejects.toMatchObject({
      message: expect.stringMatching(/super admin/),
      detail: expect.stringContaining("unauthorized_client"),
    });
    const full = google({ ...working, "gmail.googleapis.com": json({ error: "quota" }, 429) });
    await expect(full.mail.send(mail)).rejects.toMatchObject({ message: "Gmail refused the message (429)." });
    const down = new GmailMailer("s@nmbm.example.org", async () => {
      throw new Error("no metadata server");
    });
    await expect(down.send(mail)).rejects.toBeInstanceOf(MailError);
  });
});
