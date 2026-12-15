import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { roles } from "@nmbm/db";
import { eq, sql } from "drizzle-orm";
import {
  NOTE_CORE_FIELDS,
  caseManagementGirpItems,
  clinicalFormAsItems,
  noteAnswerProblems,
  noteTemplatePublishProblems,
  renderTemplateNote,
  visibleNoteTemplateItems,
  type NoteTemplateItem,
} from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, admit, unique } from "./support/fixtures.js";

// Built note templates (Cameron, 2026-12-15): fields laid out in
// Settings, with required-when-shown, show-if rules and versions; and
// every template offered only to some roles, client tags or clinical
// staff, optionally requiring a goal.

let app: FastifyInstance;
let db: Db;
let admin: Client;
let chw: Client;
let otherChw: Client;
let intern: Client;
let manager: Client;
let chwId: string;
let directorId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  admin = await signIn(app, (await staff(db, "system_administrator")).email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);
  intern = await signIn(app, (await staff(db, "apcc_acsw_intern")).email);
  manager = await signIn(app, (await staff(db, "program_manager")).email);
  directorId = (await staff(db, "clinical_director")).id;
});
afterAll(async () => app?.close());

const id = () => crypto.randomUUID();
const client = (workerId = chwId) => admit(db, { workerId, actorId: directorId });
const roleId = async (code: string) => (await db.select().from(roles).where(eq(roles.code, code)))[0].id;

// A small visit template: a method (Phone by default), a required
// duration, and a "Barriers" section asked only when the client was
// reached, whose follow-up shows only when barriers were found.
function visitItems() {
  const method = id();
  const minutes = id();
  const barriersSection = id();
  const anyBarriers = id();
  const which = id();
  const items = [
    { stableId: method, kind: "question", questionType: "single_choice", title: "Contact method", required: true, options: [{ value: "phone", label: "Phone" }, { value: "in_person", label: "In person" }], defaultValue: "phone" },
    { stableId: minutes, kind: "question", questionType: "number", title: "Minutes", required: true, placeholder: "e.g. 30" },
    { stableId: id(), kind: "question", questionType: "time", title: "Started at" },
    { stableId: barriersSection, kind: "section", title: "Barriers", showIf: { mode: "all", conditions: [{ questionId: NOTE_CORE_FIELDS.outcome, op: "eq", value: "contacted" }] } },
    { stableId: anyBarriers, kind: "question", questionType: "yes_no", title: "Any barriers?", required: true },
    { stableId: which, kind: "question", questionType: "long_text", title: "Which barriers", required: true, showIf: { mode: "all", conditions: [{ questionId: anyBarriers, op: "eq", value: "yes" }] } },
    { stableId: id(), kind: "info", title: "Reminder", body: "Offer a ride if transport is the barrier." },
  ];
  return { items, method, minutes, anyBarriers, which };
}

async function builtTemplate(extra: Record<string, unknown> = {}, items = visitItems().items) {
  const made = await admin.post("/api/admin/note-templates", { name: unique("Visit "), built: true, ...extra });
  expect(made.status).toBe(201);
  const draftId = made.body.draftVersionId as string;
  const saved = await admin.put(`/api/admin/note-template-versions/${draftId}/items`, { items });
  expect(saved.status).toBe(200);
  const published = await admin.post(`/api/admin/note-template-versions/${draftId}/publish`);
  expect(published.status).toBe(200);
  return { id: made.body.id as string, name: made.body.name as string, versionId: draftId };
}

const writeNote = (ids: { participantId: string; episodeId: string }, templateId: string, answers: unknown, extra: Record<string, unknown> = {}, as: Client = chw) =>
  as.post("/api/notes", { ...ids, contactResult: "contacted", templateId, answers, ...extra });

const offered = async (as: Client, participantId?: string) =>
  ((await as.get(`/api/note-templates${participantId ? `?participantId=${participantId}` : ""}`)).body as { id: string; items: unknown[] | null; versionId: string | null }[]);

describe("the engine (no database)", () => {
  const v = visitItems();
  const items = v.items.map((x, i) => ({ options: [], required: false, ...x, sortOrder: i })) as NoteTemplateItem[];

  it("asks a section only for the outcome it's for, and a follow-up only for the answer it follows", () => {
    const reached = visibleNoteTemplateItems(items, { [v.anyBarriers]: "yes" }, { contactResult: "contacted" });
    expect(reached.has(v.which)).toBe(true);
    const missed = visibleNoteTemplateItems(items, { [v.anyBarriers]: "yes" }, { contactResult: "no_contact" });
    expect(missed.has(v.anyBarriers)).toBe(false);
    expect(missed.has(v.which)).toBe(false);
  });

  it("says every problem at once, requires only what shows, and drops hidden answers", () => {
    const { problems } = noteAnswerProblems(items, { [v.method]: "fax" }, { contactResult: "contacted" });
    expect(problems).toEqual(['"Contact method" isn\'t one of the options', '"Minutes" is required', '"Any barriers?" is required']);
    const missed = noteAnswerProblems(items, { [v.method]: "phone", [v.minutes]: 5, [v.which]: "Hidden" }, { contactResult: "no_contact" });
    expect(missed.problems).toEqual([]);
    expect(missed.answers).toEqual({ [v.method]: "phone", [v.minutes]: 5 });
  });

  it("takes a time of day as hours and minutes and writes it as a clock reads", () => {
    const time = items.find((x) => x.questionType === "time")!;
    expect(noteAnswerProblems(items, { [time.stableId]: "25:00" }, {}).problems).toContain('"Started at" expects a time of day');
    const text = renderTemplateNote("Visit", items, { [v.method]: "in_person", [v.minutes]: 30, [time.stableId]: "14:05", [v.anyBarriers]: "no" }, { contactResult: "contacted" });
    expect(text).toBe("Visit\n\nContact method: In person\nMinutes: 30\nStarted at: 2:05 PM\n\nBarriers\nAny barriers?: No");
  });

  it("won't publish a template with no question, a lone option, a rule on nothing before it, or a starting answer that doesn't fit", () => {
    expect(noteTemplatePublishProblems([]).map((p) => p.message)).toEqual(["A note template needs at least one question"]);
    const q = id();
    const problems = noteTemplatePublishProblems([
      { stableId: q, kind: "question", questionType: "single_choice", title: "Pick", required: false, options: [{ value: "a", label: "A" }], sortOrder: 0, defaultValue: "z" },
      { stableId: id(), kind: "question", questionType: "short_text", title: "Next", required: false, options: [], sortOrder: 1, showIf: { mode: "all", conditions: [{ questionId: id(), op: "answered" }] } },
    ]).map((p) => p.message);
    expect(problems).toEqual([
      '"Pick" needs at least two options',
      '"Pick" has a starting answer that isn\'t one of the options',
      '"Next" depends on something that isn\'t a question before it',
    ]);
  });

  it("copies a clinical form, or the case manager's GIRP, into fields that publish as they are", () => {
    const cm = caseManagementGirpItems().map((x, i) => ({ ...x, sortOrder: i })) as NoteTemplateItem[];
    expect(noteTemplatePublishProblems(cm)).toEqual([]);
    for (const form of ["soap", "dap", "girp"] as const) {
      const copy = clinicalFormAsItems(form).map((x, i) => ({ ...x, sortOrder: i })) as NoteTemplateItem[];
      expect(noteTemplatePublishProblems(copy)).toEqual([]);
      expect(copy.filter((x) => x.kind === "question" && x.questionType === "long_text" && x.required).length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("building a template in Settings", () => {
  it("is the administrator's to make, change and publish", async () => {
    expect((await chw.post("/api/admin/note-templates", { name: unique("V "), built: true })).status).toBe(403);
    const made = await admin.post("/api/admin/note-templates", { name: unique("V "), built: true });
    expect((await chw.put(`/api/admin/note-template-versions/${made.body.draftVersionId}/items`, { items: visitItems().items })).status).toBe(403);
    expect((await chw.post(`/api/admin/note-template-versions/${made.body.draftVersionId}/publish`)).status).toBe(403);
    expect((await chw.get(`/api/admin/note-templates/${made.body.id}`)).status).toBe(403);
  });

  it("has no text of its own, in the API and in the database", async () => {
    expect((await admin.post("/api/admin/note-templates", { name: unique("V "), built: true, body: "Text" })).status).toBe(400);
    expect((await admin.post("/api/admin/note-templates", { name: unique("V "), built: true, form: "soap" })).status).toBe(400);
    const t = await builtTemplate();
    expect((await admin.patch(`/api/admin/note-templates/${t.id}`, { body: "Text" })).status).toBe(422);
    await expect(db.execute(sql`update note_templates set body = 'x' where id = ${t.id}`)).rejects.toThrow(/note_templates_body/);
    await expect(db.execute(sql`update note_templates set form = 'soap' where id = ${t.id}`)).rejects.toThrow(/note_templates_built_not_form/);
  });

  it("isn't offered on the note form until a version is published", async () => {
    const made = await admin.post("/api/admin/note-templates", { name: unique("V "), built: true });
    expect((await offered(chw)).some((t) => t.id === made.body.id)).toBe(false);
    const early = await writeNote(await client(), made.body.id, {});
    expect(early.status).toBe(422);
    expect(early.body.message).toMatch(/isn't published yet/);
    await admin.put(`/api/admin/note-template-versions/${made.body.draftVersionId}/items`, { items: visitItems().items });
    expect((await admin.post(`/api/admin/note-template-versions/${made.body.draftVersionId}/publish`)).status).toBe(200);
    const listed = (await offered(chw)).find((t) => t.id === made.body.id)!;
    expect(listed.versionId).toBe(made.body.draftVersionId);
    expect(listed.items).toHaveLength(7);
  });

  it("refuses to publish with problems, and says them all", async () => {
    const made = await admin.post("/api/admin/note-templates", { name: unique("V "), built: true });
    await admin.put(`/api/admin/note-template-versions/${made.body.draftVersionId}/items`, {
      items: [{ stableId: id(), kind: "info", title: "Only words" }],
    });
    const res = await admin.post(`/api/admin/note-template-versions/${made.body.draftVersionId}/publish`);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/at least one question.*needs some text/);
  });

  it("freezes a published version; a new draft starts from it with the same ids, and a kind change is refused", async () => {
    const t = await builtTemplate();
    expect((await admin.put(`/api/admin/note-template-versions/${t.versionId}/items`, { items: [] })).status).toBe(409);
    const draft = await admin.post(`/api/admin/note-templates/${t.id}/drafts`);
    expect(draft.status).toBe(201);
    expect((await admin.post(`/api/admin/note-templates/${t.id}/drafts`)).status).toBe(409);
    const v2 = (await admin.get(`/api/note-template-versions/${draft.body.id}`)).body;
    const v1 = (await admin.get(`/api/note-template-versions/${t.versionId}`)).body;
    expect(v2.items.map((i: { stableId: string }) => i.stableId)).toEqual(v1.items.map((i: { stableId: string }) => i.stableId));

    const changed = v2.items.map((i: { stableId: string; questionType: string; kind: string }) =>
      i.questionType === "number" ? { ...i, questionType: "short_text" } : i,
    );
    await admin.put(`/api/admin/note-template-versions/${draft.body.id}/items`, { items: changed });
    const res = await admin.post(`/api/admin/note-template-versions/${draft.body.id}/publish`);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/"Minutes" changed kind/);
  });

  it("starts a case manager's GIRP with only the diagnosis and the risk assessment before G, I, R and P", async () => {
    const made = await admin.post("/api/admin/note-templates", { name: unique("CM GIRP "), built: true, startFrom: "girp_cm" });
    expect(made.status).toBe(201);
    const items = (await admin.get(`/api/note-template-versions/${made.body.draftVersionId}`)).body.items as NoteTemplateItem[];
    expect(items.map((i) => i.title)).toEqual([
      "Diagnosis and safety",
      "Diagnosis",
      "Danger to",
      "Goal (G)",
      "Goal",
      "Intervention (I)",
      "Intervention",
      "Response (R)",
      "Response",
      "Plan (P)",
      "Plan",
    ]);
    expect(items.find((i) => i.title === "Danger to")).toMatchObject({ required: true, questionType: "multi_choice" });
    expect((await admin.post(`/api/admin/note-template-versions/${made.body.draftVersionId}/publish`)).status).toBe(200);
    expect((await admin.post("/api/admin/note-templates", { name: unique("X "), body: "x", startFrom: "girp_cm" })).status).toBe(400);
  });

  it("starts a built template from a clinical form's fields, and copies any template into a new draft", async () => {
    const fromSoap = await admin.post("/api/admin/note-templates", { name: unique("My SOAP "), built: true, startFrom: "soap" });
    expect(fromSoap.status).toBe(201);
    const soapDraft = (await admin.get(`/api/note-template-versions/${fromSoap.body.draftVersionId}`)).body;
    expect(soapDraft.items.some((i: { title: string }) => i.title === "Subjective")).toBe(true);
    expect((await admin.post(`/api/admin/note-template-versions/${fromSoap.body.draftVersionId}/publish`)).status).toBe(200);

    const text = await admin.post("/api/admin/note-templates", { name: unique("Plain "), body: "Visited at:\nNext step:" });
    const copy = await admin.post(`/api/admin/note-templates/${text.body.id}/duplicate`, { name: unique("Plain copy ") });
    expect(copy.status).toBe(201);
    const items = (await admin.get(`/api/note-template-versions/${copy.body.draftVersionId}`)).body.items;
    expect(items).toMatchObject([{ kind: "question", questionType: "long_text", required: true, defaultValue: "Visited at:\nNext step:" }]);

    const t = await builtTemplate({ clinicalStaffOnly: true });
    const again = await admin.post(`/api/admin/note-templates/${t.id}/duplicate`, { name: unique("Visit copy ") });
    expect(again.body).toMatchObject({ built: true, clinicalStaffOnly: true });
    const copied = (await admin.get(`/api/note-template-versions/${again.body.draftVersionId}`)).body.items as NoteTemplateItem[];
    const original = (await admin.get(`/api/note-template-versions/${t.versionId}`)).body.items as NoteTemplateItem[];
    // New ids, with the rules pointing at the copy's own questions.
    expect(copied.map((i) => i.stableId)).not.toContain(original[0].stableId);
    const rule = copied.find((i) => i.title === "Which barriers")!.showIf!;
    expect(rule.conditions[0].questionId).toBe(copied.find((i) => i.title === "Any barriers?")!.stableId);
    expect((await admin.post(`/api/admin/note-templates/${t.id}/duplicate`, { name: t.name })).status).toBe(409);
  });
});

describe("writing a note from a built template", () => {
  it("stores the version and the answers, and writes the text from them", async () => {
    const v = visitItems();
    const t = await builtTemplate({}, v.items);
    const ids = await client();
    const res = await writeNote(ids, t.id, { [v.method]: "in_person", [v.minutes]: 45, [v.anyBarriers]: "yes", [v.which]: "  No bus fare.  " });
    expect(res.status).toBe(201);
    const [note] = (await chw.get(`/api/participants/${ids.participantId}`)).body.notes;
    expect(note).toMatchObject({
      templateVersionId: t.versionId,
      templateAnswers: { [v.method]: "in_person", [v.minutes]: 45, [v.anyBarriers]: "yes", [v.which]: "No bus fare." },
      templateName: t.name,
      clinicalForm: null,
    });
    expect(note.body).toBe(`${t.name}\n\nContact method: In person\nMinutes: 45\n\nBarriers\nAny barriers?: Yes\nWhich barriers\nNo bus fare.`);
  });

  it("refuses missing required answers and answers that don't fit, all at once; text sent is ignored", async () => {
    const v = visitItems();
    const t = await builtTemplate({}, v.items);
    const ids = await client();
    const res = await writeNote(ids, t.id, { [v.method]: "carrier pigeon", [v.anyBarriers]: "yes" });
    expect(res.status).toBe(422);
    expect(res.body.message).toBe('"Contact method" isn\'t one of the options. "Minutes" is required. "Which barriers" is required');
    expect((await writeNote(ids, t.id, { [id()]: "x", [v.method]: "phone", [v.minutes]: 1, [v.anyBarriers]: "no" })).status).toBe(422);
    expect((await writeNote(ids, t.id, undefined)).status).toBe(422);
    expect((await writeNote(ids, t.id, { [v.method]: "phone", [v.minutes]: 1, [v.anyBarriers]: "no" }, { clinical: {} })).status).toBe(422);
    const ok = await writeNote(ids, t.id, { [v.method]: "phone", [v.minutes]: 1, [v.anyBarriers]: "no" }, { body: "Ignored" });
    expect(ok.status).toBe(201);
    expect(ok.body.note.body).not.toContain("Ignored");
  });

  it("logs a missed attempt without the section that's only for reaching them", async () => {
    const v = visitItems();
    const t = await builtTemplate({}, v.items);
    const ids = await client();
    const res = await writeNote(ids, t.id, { [v.method]: "phone", [v.minutes]: 2, [v.anyBarriers]: "yes", [v.which]: "Dropped" }, { contactResult: "no_contact" });
    expect(res.status).toBe(201);
    expect(res.body.note.templateAnswers).toEqual({ [v.method]: "phone", [v.minutes]: 2 });
    expect(res.body.noContact.count).toBe(1);
  });

  it("refuses answers on a plain or clinical note", async () => {
    const ids = await client();
    expect((await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "Visit", answers: {} })).status).toBe(422);
  });

  it("keeps an old note on its version when the template changes", async () => {
    const v = visitItems();
    const t = await builtTemplate({}, v.items);
    const ids = await client();
    const first = await writeNote(ids, t.id, { [v.method]: "phone", [v.minutes]: 10, [v.anyBarriers]: "no" });
    const draft = await admin.post(`/api/admin/note-templates/${t.id}/drafts`);
    const items = (await admin.get(`/api/note-template-versions/${draft.body.id}`)).body.items;
    const extra = { stableId: id(), kind: "question", questionType: "short_text", title: "Next appointment", required: true };
    await admin.put(`/api/admin/note-template-versions/${draft.body.id}/items`, { items: [...items, extra] });
    expect((await admin.post(`/api/admin/note-template-versions/${draft.body.id}/publish`)).status).toBe(200);

    // New notes use version 2 and its new required question.
    expect((await writeNote(ids, t.id, { [v.method]: "phone", [v.minutes]: 10, [v.anyBarriers]: "no" })).status).toBe(422);
    const second = await writeNote(ids, t.id, { [v.method]: "phone", [v.minutes]: 10, [v.anyBarriers]: "no", [extra.stableId]: "Friday" });
    expect(second.body.note.templateVersionId).toBe(draft.body.id);

    // A returned version-1 note is revised against version 1.
    expect((await manager.post(`/api/notes/${first.body.note.id}/return`, { reviewNote: "Say the method again." })).status).toBe(200);
    const revised = await chw.patch(`/api/notes/${first.body.note.id}`, { answers: { [v.method]: "in_person", [v.minutes]: 10, [v.anyBarriers]: "no" } });
    expect(revised.status).toBe(200);
    expect(revised.body).toMatchObject({ templateVersionId: t.versionId, status: "pending_review" });
    expect(revised.body.body).toContain("Contact method: In person");
    expect(revised.body.body).not.toContain("Next appointment");
    expect((await chw.patch(`/api/notes/${first.body.note.id}`, { body: "Plain now" })).status).toBe(422);
  });

  it("is refused by the database without both version and answers, or beside a clinical form", async () => {
    const v = visitItems();
    const t = await builtTemplate({}, v.items);
    const ids = await client();
    const res = await writeNote(ids, t.id, { [v.method]: "phone", [v.minutes]: 1, [v.anyBarriers]: "no" });
    await expect(db.execute(sql`update notes set template_answers = null where id = ${res.body.note.id}`)).rejects.toThrow(/notes_template_answers/);
    await expect(db.execute(sql`update notes set template_id = null where id = ${res.body.note.id}`)).rejects.toThrow(/notes_template_version_from_template/);
  });

  it("follows the caseload rule like any note", async () => {
    const v = visitItems();
    const t = await builtTemplate({}, v.items);
    const ids = await client();
    expect((await writeNote(ids, t.id, { [v.method]: "phone", [v.minutes]: 1, [v.anyBarriers]: "no" }, {}, otherChw)).status).toBe(404);
  });
});

describe("who a template is offered to", () => {
  it("offers a role-limited template only to that role, and refuses a note from it to anyone else", async () => {
    const v = visitItems();
    const t = await builtTemplate({ roleIds: [await roleId("apcc_acsw_intern")] }, v.items);
    expect((await offered(chw)).some((x) => x.id === t.id)).toBe(false);
    expect((await offered(intern)).some((x) => x.id === t.id)).toBe(true);
    const ids = await client();
    const res = await writeNote(ids, t.id, { [v.method]: "phone", [v.minutes]: 1, [v.anyBarriers]: "no" });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/isn't offered to your role/);
  });

  it("keeps a clinical-staff template from non-clinical staff, on text templates too", async () => {
    const t = await admin.post("/api/admin/note-templates", { name: unique("Clin "), body: "Session.", clinicalStaffOnly: true });
    expect(t.status).toBe(201);
    expect((await offered(chw)).some((x) => x.id === t.body.id)).toBe(false);
    expect((await offered(intern)).some((x) => x.id === t.body.id)).toBe(true);
    const ids = await client();
    const res = await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "Session.", templateId: t.body.id });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/clinical staff only/);
  });

  it("offers a tag-limited template only on records with that tag today", async () => {
    const tag = await admin.post("/api/admin/config/lists/client_tags/items", { label: unique("Contract ") });
    const t = await admin.post("/api/admin/note-templates", { name: unique("Contract visit "), body: "Visit.", tagIds: [tag.body.id] });
    expect(t.status).toBe(201);
    const tagged = await client();
    const untagged = await client();
    expect((await chw.post(`/api/participants/${tagged.participantId}/tags`, { tagId: tag.body.id })).status).toBe(201);
    expect((await offered(chw, tagged.participantId)).some((x) => x.id === t.body.id)).toBe(true);
    expect((await offered(chw, untagged.participantId)).some((x) => x.id === t.body.id)).toBe(false);
    const res = await chw.post("/api/notes", { ...untagged, contactResult: "contacted", body: "Visit.", templateId: t.body.id });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/client tag/);
    expect((await chw.post("/api/notes", { ...tagged, contactResult: "contacted", body: "Visit.", templateId: t.body.id })).status).toBe(201);

    // A tag that ended doesn't count.
    const ended = await client();
    await chw.post(`/api/participants/${ended.participantId}/tags`, { tagId: tag.body.id, startsOn: "2025-01-01", endsOn: "2025-12-31" });
    expect((await offered(chw, ended.participantId)).some((x) => x.id === t.body.id)).toBe(false);
  });

  it("won't say which tags a record it can't see has", async () => {
    const ids = await client();
    expect((await otherChw.get(`/api/note-templates?participantId=${ids.participantId}`)).status).toBe(404);
  });

  it("requires a goal when the template says so", async () => {
    const t = await admin.post("/api/admin/note-templates", { name: unique("Goal visit "), body: "Visit.", goalRequired: true });
    const ids = await client();
    const res = await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "Visit.", templateId: t.body.id });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/names the care plan goal/);
  });

  it("takes only real roles and client tags, and the administrator can clear them", async () => {
    const t = await admin.post("/api/admin/note-templates", { name: unique("R "), body: "x" });
    expect((await admin.patch(`/api/admin/note-templates/${t.body.id}`, { roleIds: [id()] })).status).toBe(422);
    const service = await admin.post("/api/admin/config/lists/note_services/items", { label: unique("Svc ") });
    expect((await admin.patch(`/api/admin/note-templates/${t.body.id}`, { tagIds: [service.body.id] })).status).toBe(422);
    const limited = await admin.patch(`/api/admin/note-templates/${t.body.id}`, { roleIds: [await roleId("community_health_worker")], clinicalStaffOnly: true });
    expect(limited.body).toMatchObject({ clinicalStaffOnly: true });
    const cleared = await admin.patch(`/api/admin/note-templates/${t.body.id}`, { roleIds: [], clinicalStaffOnly: false });
    expect(cleared.body).toMatchObject({ roleIds: [], clinicalStaffOnly: false });
  });
});
