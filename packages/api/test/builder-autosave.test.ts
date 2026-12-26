import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { assessmentFormVersions, auditLog, intakeFormVersions, noteTemplateVersions } from "@nmbm/db";
import { and, eq, sql } from "drizzle-orm";
import { DEFAULT_SESSION_IDLE_MINUTES } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { retireIntakeForms, staff, staffWith, unique } from "./support/fixtures.js";

// Autosave in the three builders (migration 0042): a save names the
// revision it was made from and is refused over one it never saw; a
// publish is of the revision the publisher was looking at; a run of one
// person's saves is one line in the audit log. The same rules for the
// forms, the intake forms and the note templates, so each test runs on
// all three.

let app: FastifyInstance;
let db: Db;
let builder: Client;
let builderEmail: string;
let builderName: string;
let colleague: Client;
let colleagueName: string;
let chw: Client;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const can = ["assessments.manage", "intake.manage", "admin.settings.manage"] as const;
  const a = await staffWith(db, [...can]);
  builderEmail = a.email;
  builderName = a.displayName;
  builder = await signIn(app, a.email);
  const b = await staffWith(db, [...can]);
  colleagueName = b.displayName;
  colleague = await signIn(app, b.email);
  chw = await signIn(app, (await staff(db, "community_health_worker")).email);
});
afterAll(async () => {
  // A published intake form is required at every admission, and other
  // files admit people with the fixed fields alone.
  if (db) await retireIntakeForms(db);
  await app?.close();
});

afterEach(() => vi.useRealTimers());

type Kind = {
  name: string;
  // Makes the thing and returns its first draft's version id.
  create: () => Promise<{ ownerId: string; draftId: string }>;
  newDraft: (ownerId: string) => string;
  versionUrl: (id: string) => string;
  saveUrl: (id: string) => string;
  publishUrl: (id: string) => string;
  listKey: "questions" | "items";
  // A valid, publishable list with `title` as its first item's wording.
  content: (title: string) => unknown[];
  firstTitle: (version: { questions?: { prompt: string }[]; items?: { title: string }[] }) => string | undefined;
  table: typeof assessmentFormVersions | typeof intakeFormVersions | typeof noteTemplateVersions;
  auditAction: string;
  auditEntity: string;
};

const KINDS: Kind[] = [
  {
    name: "a form",
    create: async () => {
      const made = await builder.post("/api/assessment-forms", { name: unique("Autosave form ") });
      expect(made.status).toBe(201);
      return { ownerId: made.body.id, draftId: made.body.draftVersionId };
    },
    newDraft: (id) => `/api/assessment-forms/${id}/drafts`,
    versionUrl: (id) => `/api/assessment-versions/${id}`,
    saveUrl: (id) => `/api/assessment-versions/${id}/questions`,
    publishUrl: (id) => `/api/assessment-versions/${id}/publish`,
    listKey: "questions",
    content: (title) => [{ stableId: randomUUID(), type: "short_text", prompt: title, required: false, options: [] }],
    firstTitle: (v) => v.questions?.[0]?.prompt,
    table: assessmentFormVersions,
    auditAction: "assessment_form.draft_saved",
    auditEntity: "assessment_form",
  },
  {
    name: "an intake form",
    create: async () => {
      const made = await builder.post("/api/intake-forms", { name: unique("Autosave intake ") });
      expect(made.status).toBe(201);
      return { ownerId: made.body.id, draftId: made.body.draftVersionId };
    },
    newDraft: (id) => `/api/intake-forms/${id}/drafts`,
    versionUrl: (id) => `/api/intake-versions/${id}`,
    saveUrl: (id) => `/api/intake-versions/${id}/items`,
    publishUrl: (id) => `/api/intake-versions/${id}/publish`,
    listKey: "items",
    content: (title) => [{ stableId: randomUUID(), kind: "question", questionType: "short_text", title, required: false, options: [] }],
    firstTitle: (v) => v.items?.[0]?.title,
    table: intakeFormVersions,
    auditAction: "intake_form.draft_saved",
    auditEntity: "intake_form",
  },
  {
    name: "a note template",
    create: async () => {
      const made = await builder.post("/api/admin/note-templates", { name: unique("Autosave note "), built: true });
      expect(made.status).toBe(201);
      return { ownerId: made.body.id, draftId: made.body.draftVersionId };
    },
    newDraft: (id) => `/api/admin/note-templates/${id}/drafts`,
    versionUrl: (id) => `/api/note-template-versions/${id}`,
    saveUrl: (id) => `/api/admin/note-template-versions/${id}/items`,
    publishUrl: (id) => `/api/admin/note-template-versions/${id}/publish`,
    listKey: "items",
    content: (title) => [{ stableId: randomUUID(), kind: "question", questionType: "short_text", title, required: false, options: [] }],
    firstTitle: (v) => v.items?.[0]?.title,
    table: noteTemplateVersions,
    auditAction: "config.template_draft_saved",
    auditEntity: "note_template",
  },
];

const save = (as: Client, k: Kind, draftId: string, title: string, revision?: number) =>
  as.put(k.saveUrl(draftId), { [k.listKey]: k.content(title), ...(revision === undefined ? {} : { revision }) });

const draftAudits = (k: Kind, ownerId: string) =>
  db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.action, k.auditAction), eq(auditLog.entityType, k.auditEntity), eq(auditLog.entityId, ownerId)));

describe.each(KINDS)("autosaving $name", (k) => {
  // An open builder looks for other tabs' saves every half minute. That
  // once kept a computer nobody was at signed in for the whole 10 hours.
  it("signs out a builder left open, however often it looks for other saves, but not one being typed in", async () => {
    const { draftId } = await k.create();
    vi.useFakeTimers({ toFake: ["Date"] });
    const later = (minutes: number) => vi.setSystemTime(new Date(Date.now() + minutes * 60_000));
    const left = await signIn(app, builderEmail);
    const typing = await signIn(app, builderEmail);
    later(DEFAULT_SESSION_IDLE_MINUTES - 10);
    expect((await left.get(k.versionUrl(draftId))).status).toBe(200);
    expect((await save(typing, k, draftId, "Still here", 0)).status).toBe(200);
    later(20);
    expect((await left.get(k.versionUrl(draftId))).status).toBe(401);
    expect((await save(typing, k, draftId, "And still", 1)).status).toBe(200);
  });

  it("starts a draft at revision 0 and moves it on by one a save, saying who saved it and when", async () => {
    const { draftId } = await k.create();
    const fresh = await builder.get(k.versionUrl(draftId));
    expect(fresh.body.revision).toBe(0);
    expect(fresh.body.savedAt).toBeNull();
    expect(fresh.body.savedByName).toBeNull();

    const first = await save(builder, k, draftId, "First", 0);
    expect(first.status).toBe(200);
    expect(first.body.revision).toBe(1);
    expect(first.body.savedByName).toBe(builderName);
    expect(first.body.savedAt).toBeTruthy();
    const second = await save(builder, k, draftId, "Second", 1);
    expect(second.body.revision).toBe(2);

    const read = await builder.get(k.versionUrl(draftId));
    expect(read.body.revision).toBe(2);
    expect(k.firstTitle(read.body)).toBe("Second");
  });

  it("refuses a save from a revision somebody else has saved over, and keeps theirs", async () => {
    const { draftId } = await k.create();
    // Both tabs opened the draft at revision 0. The colleague saves first.
    expect((await save(colleague, k, draftId, "Theirs", 0)).status).toBe(200);

    const mine = await save(builder, k, draftId, "Mine", 0);
    expect(mine.status).toBe(409);
    expect(mine.body.error).toBe("draft_changed");

    const read = await builder.get(k.versionUrl(draftId));
    expect(k.firstTitle(read.body)).toBe("Theirs");
    expect(read.body.revision).toBe(1);
    expect(read.body.savedByName).toBe(colleagueName);

    // Keeping mine is a save from the revision now there: a decision
    // made having been told, not an accident.
    expect((await save(builder, k, draftId, "Mine", 1)).status).toBe(200);
    expect(k.firstTitle((await builder.get(k.versionUrl(draftId))).body)).toBe("Mine");
  });

  it("lets exactly one of two saves from the same revision through, even at the same moment", async () => {
    const { draftId } = await k.create();
    const results = await Promise.all([
      save(builder, k, draftId, "Tab one", 0),
      save(builder, k, draftId, "Tab two", 0),
      save(colleague, k, draftId, "Tab three", 0),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const winner = results.findIndex((r) => r.status === 200);
    const read = await builder.get(k.versionUrl(draftId));
    expect(read.body.revision).toBe(1);
    expect(k.firstTitle(read.body)).toBe(["Tab one", "Tab two", "Tab three"][winner]);
  });

  it("still saves from a page opened before autosave, which sends no revision", async () => {
    const { draftId } = await k.create();
    await save(colleague, k, draftId, "Theirs", 0);
    const old = await save(builder, k, draftId, "Old page");
    expect(old.status).toBe(200);
    expect(old.body.revision).toBe(2);
  });

  it("publishes only the revision the publisher was looking at", async () => {
    const { draftId } = await k.create();
    await save(builder, k, draftId, "Looked at", 0);
    // Somebody saves after the publisher last looked.
    await save(colleague, k, draftId, "Not looked at", 1);

    const stale = await builder.post(k.publishUrl(draftId), { revision: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe("draft_changed");
    expect((await builder.get(k.versionUrl(draftId))).body.status).toBe("draft");

    const current = await builder.post(k.publishUrl(draftId), { revision: 2 });
    expect(current.status).toBe(200);
    expect((await builder.get(k.versionUrl(draftId))).body.status).toBe("published");
  });

  it("refuses a save once the draft is published, saying so apart from a clash", async () => {
    const { draftId } = await k.create();
    await save(builder, k, draftId, "Ready", 0);
    expect((await colleague.post(k.publishUrl(draftId), { revision: 1 })).status).toBe(200);

    // The other tab, still open on the draft, autosaves.
    const late = await save(builder, k, draftId, "Too late", 1);
    expect(late.status).toBe(409);
    expect(late.body.error).toBe("not_a_draft");
    expect(k.firstTitle((await builder.get(k.versionUrl(draftId))).body)).toBe("Ready");
    // Publishing it again, from the same stale tab, is the same answer.
    expect((await builder.post(k.publishUrl(draftId), { revision: 1 })).body.error).toBe("not_a_draft");
  });

  it("starts the next draft at revision 0, not carrying the last one's", async () => {
    const { ownerId, draftId } = await k.create();
    await save(builder, k, draftId, "One", 0);
    await save(builder, k, draftId, "Two", 1);
    expect((await builder.post(k.publishUrl(draftId), { revision: 2 })).status).toBe(200);
    const next = await builder.post(k.newDraft(ownerId));
    expect(next.status).toBe(201);
    const read = await builder.get(k.versionUrl(next.body.id));
    expect(read.body.revision).toBe(0);
    expect(read.body.savedByName).toBeNull();
    expect(k.firstTitle(read.body)).toBe("Two");
  });

  it("writes one audit line for a sitting, a new one for somebody else or after a long gap", async () => {
    const { ownerId, draftId } = await k.create();
    for (let r = 0; r < 4; r++) expect((await save(builder, k, draftId, `Typing ${r}`, r)).status).toBe(200);
    let lines = await draftAudits(k, ownerId);
    expect(lines).toHaveLength(1);
    expect(lines[0].detail).toBe("version 1");
    // What was typed never goes in the log.
    expect(JSON.stringify(lines)).not.toMatch(/Typing/);

    await save(colleague, k, draftId, "Theirs", 4);
    await save(builder, k, draftId, "Mine again", 5);
    lines = await draftAudits(k, ownerId);
    expect(lines.map((l) => l.actorUserId)).toHaveLength(3);

    // The builder comes back after lunch: a new sitting.
    await db.update(k.table).set({ savedAt: sql`now() - interval '31 minutes'` }).where(eq(k.table.id, draftId));
    await save(builder, k, draftId, "After lunch", 6);
    expect(await draftAudits(k, ownerId)).toHaveLength(4);
    // Inside the gap, it isn't.
    await db.update(k.table).set({ savedAt: sql`now() - interval '29 minutes'` }).where(eq(k.table.id, draftId));
    await save(builder, k, draftId, "Still here", 7);
    expect(await draftAudits(k, ownerId)).toHaveLength(4);
  });

  it("is only for people who can build it, and a refused save changes nothing", async () => {
    const { draftId } = await k.create();
    const refused = await save(chw, k, draftId, "Not mine", 0);
    expect(refused.status).toBe(403);
    expect((await chw.post(k.publishUrl(draftId), { revision: 0 })).status).toBe(403);
    const [row] = await db.select({ revision: k.table.revision }).from(k.table).where(eq(k.table.id, draftId));
    expect(row.revision).toBe(0);
  });

  it("refuses a revision that isn't a whole number, and an unknown draft as not found", async () => {
    const { draftId } = await k.create();
    expect((await builder.put(k.saveUrl(draftId), { [k.listKey]: k.content("x"), revision: -1 })).status).toBe(400);
    expect((await builder.put(k.saveUrl(draftId), { [k.listKey]: k.content("x"), revision: "1" })).status).toBe(400);
    expect((await builder.post(k.publishUrl(draftId), { revision: 1.5 })).status).toBe(400);
    expect((await save(builder, k, randomUUID(), "Nowhere", 0)).status).toBe(404);
  });
});
