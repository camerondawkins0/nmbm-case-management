import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { sessions } from "@nmbm/db";
import { eq, sql } from "drizzle-orm";
import { Signer } from "@fastify/cookie";
import { PostgresSessionStore } from "../src/plugins/session-store.js";
import { startApp, signIn, client, sessionCookie } from "./support/app.js";
import { staff } from "./support/fixtures.js";

// A stand-in for the web build, so these tests don't depend on Vite.
const webDir = mkdtempSync(join(tmpdir(), "nmbm-web-"));
mkdirSync(join(webDir, "assets"));
writeFileSync(join(webDir, "index.html"), "<!doctype html><title>NMBM</title><div id=root></div>");
writeFileSync(join(webDir, "assets", "index-abc123.js"), "console.log(1)");

let app: FastifyInstance;
let db: Db;
const html = { accept: "text/html,application/xhtml+xml" };

beforeAll(async () => ({ app, db } = await startApp({ WEB_DIST_DIR: webDir })));
afterAll(async () => app?.close());

// The two ids a session cookie carries, under its signature: the one its
// row is kept by, and the one replaced at sign-in.
function idsIn(cookie: string): [storeId: string, sessionId: string] {
  const raw = decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1));
  const value = raw.slice(0, raw.lastIndexOf("."));
  return JSON.parse(Buffer.from(value.replace("@fastify/session:v1.", ""), "base64url").toString());
}
const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

const rowCount = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(sessions))[0].n;

describe("sessions are shared, and survive a restart", () => {
  // Cloud Run runs more than one instance and replaces them on every
  // deploy. With sessions in memory, each of those signed people out.
  it("honors a session on another instance of the server", async () => {
    const user = await staff(db, "community_health_worker");
    const first = await signIn(app, user.email);
    const second = await startApp({ WEB_DIST_DIR: webDir });
    try {
      const res = await client(second.app, first.cookie).get("/api/me");
      expect(res.status).toBe(200);
      expect(res.body.email).toBe(user.email);
    } finally {
      await second.app.close();
    }
  });

  it("signs out everywhere when signed out on one instance", async () => {
    const user = await staff(db, "community_health_worker");
    const as = await signIn(app, user.email);
    const second = await startApp({ WEB_DIST_DIR: webDir });
    try {
      await second.app.inject({ method: "POST", url: "/auth/logout", headers: { cookie: as.cookie! } });
      expect((await as.get("/api/me")).status).toBe(401);
    } finally {
      await second.app.close();
    }
  });

  // Anyone who could read the table could otherwise become any
  // signed-in user.
  it("stores a hash of the session id, never the id", async () => {
    const user = await staff(db, "community_health_worker");
    const as = await signIn(app, user.email);
    const [id] = idsIn(as.cookie!);
    const rows = await db.select().from(sessions);
    expect(rows.map((r) => r.idHash)).toContain(sha256(id));
    // Nowhere in the row's data either.
    expect(JSON.stringify(rows)).not.toContain(id);
  });

  // Cookies and rows as they were before @fastify/session 11 (December
  // 2026): one id, signed as it stands, and no generation in the row. The
  // deploy that brings the new version signs nobody out.
  it("keeps somebody signed in whose session is from before the plugin was updated", async () => {
    const user = await staff(db, "community_health_worker");
    const id = randomBytes(24).toString("base64url");
    const now = Date.now();
    const maxAge = 10 * 3_600_000;
    const expiresAt = new Date(now + maxAge);
    const cookie = { path: "/", secure: false, httpOnly: true, sameSite: "lax", originalMaxAge: maxAge, expires: expiresAt };
    await db.insert(sessions).values({
      idHash: sha256(id),
      data: { cookie, userId: user.id, signedInAt: now, lastSeenAt: now },
      expiresAt,
    });
    const signed = new Signer("dev-only-change-me-32-characters+").sign(id);
    const old = client(app, `sessionId=${encodeURIComponent(signed)}`);
    const first = await old.get("/api/me");
    expect(first.status).toBe(200);
    expect(first.body.email).toBe(user.email);
    // Handed a cookie in the new form, which works; and until the browser
    // has it, a request already on its way with the old one does too.
    const fresh = client(app, sessionCookie(first.headers["set-cookie"])!);
    expect((await fresh.get("/api/me")).status).toBe(200);
    expect((await old.get("/api/me")).status).toBe(200);
    await fresh.post("/auth/logout");
    expect((await old.get("/api/me")).status).toBe(401);
  });

  it("gives a new id at sign-in, so one planted in the browser beforehand is no use after", async () => {
    const user = await staff(db, "community_health_worker");
    const login = await app.inject({ method: "GET", url: "/auth/google/login" });
    const planted = sessionCookie(login.headers["set-cookie"])!;
    const res = await app.inject({ method: "GET", url: `/auth/dev-login?email=${user.email}`, headers: { cookie: planted } });
    const signedIn = sessionCookie(res.headers["set-cookie"])!;
    expect((await client(app, signedIn).get("/api/me")).status).toBe(200);
    expect((await client(app, planted).get("/api/me")).status).toBe(401);
  });

  // A slow request reads the session, the person signs out, and then the
  // request finishes and saves what it read.
  it("isn't brought back by a request that was still running at sign-out", async () => {
    const user = await staff(db, "community_health_worker");
    const as = await signIn(app, user.email);
    const [id] = idsIn(as.cookie!);
    const [row] = await db.select().from(sessions).where(eq(sessions.idHash, sha256(id)));
    const store = new PostgresSessionStore(db, 60_000);
    const [, generation] = idsIn(as.cookie!);
    const save = (expected: string) =>
      new Promise<unknown>((done) => store.compareAndSet(id, expected, row.data as never, (err) => done(err ?? null)));
    // While it's live, only the session this request read can be saved.
    expect(await save(generation)).toBeNull();
    expect(await save("another-sign-in")).toMatchObject({ code: "ENOENT" });
    await as.post("/auth/logout");
    expect(await save(generation)).toMatchObject({ code: "ENOENT" });
    expect((await as.get("/api/me")).status).toBe(401);
  });

  it("refuses a session past its expiry, whatever the cookie says", async () => {
    const user = await staff(db, "community_health_worker");
    const as = await signIn(app, user.email);
    const hash = sha256(idsIn(as.cookie!)[0]);
    await db.execute(sql`update sessions set expires_at = now() - interval '1 minute' where id_hash = ${hash}`);
    expect((await as.get("/api/me")).status).toBe(401);
  });

  // Cloud Run's health checks would otherwise add a row every few seconds.
  it("doesn't write a session for anonymous requests", async () => {
    const before = await rowCount();
    for (let i = 0; i < 5; i++) {
      await app.inject({ method: "GET", url: "/api/health" });
      await app.inject({ method: "GET", url: "/api/me" });
      await app.inject({ method: "GET", url: "/", headers: html });
    }
    expect(await rowCount()).toBe(before);
  });
});

describe("one service serves the app and the API", () => {
  it("serves the app at / and at any path the app's router owns", async () => {
    for (const url of ["/", "/participants/abc", "/follow-ups"]) {
      const res = await app.inject({ method: "GET", url, headers: html });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('<div id=root>');
      expect(res.headers["cache-control"]).toBe("no-cache");
    }
  });

  it("caches hashed assets for good", async () => {
    const res = await app.inject({ method: "GET", url: "/assets/index-abc123.js" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("immutable");
  });

  it("keeps unknown API and sign-in paths as JSON 404s, not the app", async () => {
    for (const url of ["/api/nothing-here", "/auth/nothing-here"]) {
      const res = await app.inject({ method: "GET", url, headers: html });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: "not_found" });
    }
    expect((await app.inject({ method: "POST", url: "/participants" })).statusCode).toBe(404);
  });
});

describe("security headers", () => {
  it("sets them on pages and API responses", async () => {
    const page = await app.inject({ method: "GET", url: "/", headers: html });
    expect(page.headers["x-frame-options"]).toBe("DENY");
    expect(page.headers["x-content-type-options"]).toBe("nosniff");
    expect(page.headers["referrer-policy"]).toBe("same-origin");
    expect(page.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(page.headers["content-security-policy"]).not.toContain("unsafe-inline");
    // Documents upload straight to Cloud Storage; without this every
    // upload in production would be blocked by the browser.
    expect(page.headers["content-security-policy"]).toContain("connect-src 'self' https://storage.googleapis.com");
    // The document viewer shows a photo from memory.
    expect(page.headers["content-security-policy"]).toContain("img-src 'self' data: blob:");
  });

  it("never lets an API response be cached", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.headers["cache-control"]).toBe("no-store");
  });
});

describe("in production", () => {
  const production = {
    NODE_ENV: "production",
    SESSION_SECRET: "x".repeat(40),
    WEB_DIST_DIR: webDir,
    DOCUMENTS_BUCKET: "nmbm-test-documents",
  };

  // Local disk on Cloud Run is an instance's scratch space, gone on the
  // next restart — client documents can't land there.
  it("refuses to start without a documents bucket", async () => {
    await expect(startApp({ ...production, DOCUMENTS_BUCKET: "" })).rejects.toThrow(/DOCUMENTS_BUCKET/);
  });

  it("has no local file-storage routes", async () => {
    const prod = await startApp(production);
    try {
      const res = await prod.app.inject({ method: "PUT", url: "/api/local-storage/documents/00000000-0000-0000-0000-000000000000" });
      expect(res.statusCode).toBe(404);
    } finally {
      await prod.app.close();
    }
  });

  it("refuses to start without a session secret", async () => {
    await expect(startApp({ ...production, SESSION_SECRET: "" })).rejects.toThrow(/SESSION_SECRET/);
  });

  // With a real account: for someone who doesn't exist the route would
  // answer 404 "no such user" even if it were wrongly switched on.
  it("has no development sign-in route at all", async () => {
    const user = await staff(db, "system_administrator");
    const prod = await startApp({ ...production, ALLOW_DEV_LOGIN: "true" });
    try {
      const res = await prod.app.inject({ method: "GET", url: `/auth/dev-login?email=${user.email}` });
      expect(res.statusCode).toBe(404);
      expect(sessionCookie(res.headers["set-cookie"])).toBeNull();
    } finally {
      await prod.app.close();
    }
  });

  it("sends HSTS", async () => {
    const prod = await startApp({ ...production, TRUST_PROXY: "true" });
    try {
      const res = await prod.app.inject({ method: "GET", url: "/api/health" });
      expect(res.headers["strict-transport-security"]).toContain("max-age=");
    } finally {
      await prod.app.close();
    }
  });

  // Cloud Run forwards plain HTTP and says so in X-Forwarded-Proto. If
  // the server doesn't trust that, the Secure cookie never goes out and
  // sign-in fails without an error.
  it("sets the secure session cookie behind Cloud Run's proxy only when told to trust it", async () => {
    const behindProxy = { "x-forwarded-proto": "https" };
    const trusting = await startApp({ ...production, TRUST_PROXY: "true" });
    const untrusting = await startApp({ ...production, TRUST_PROXY: "false" });
    try {
      const ok = await trusting.app.inject({ method: "GET", url: "/auth/google/login", headers: behindProxy });
      const cookie = String(ok.headers["set-cookie"] ?? "");
      expect(sessionCookie(ok.headers["set-cookie"])).not.toBeNull();
      expect(cookie).toContain("Secure");

      const lost = await untrusting.app.inject({ method: "GET", url: "/auth/google/login", headers: behindProxy });
      expect(sessionCookie(lost.headers["set-cookie"])).toBeNull();
    } finally {
      await trusting.app.close();
      await untrusting.app.close();
    }
  });
});
