import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { notes, roles, userRoles } from "@nmbm/db";
import { eq, sql } from "drizzle-orm";
import { parseClinicalContent, renderClinicalNote } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, unique } from "./support/fixtures.js";

// SOAP, DAP and GIRP: clinical session notes, offered through note
// templates the administrator keeps, written section by section.

let app: FastifyInstance;
let db: Db;
let admin: Client;
let chw: Client;
let otherChw: Client;
let intern: Client;
let director: Client;
let chwId: string;
let internId: string;
let directorId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  admin = await signIn(app, (await staff(db, "system_administrator")).email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);
  const i = await staff(db, "apcc_acsw_intern");
  internId = i.id;
  intern = await signIn(app, i.email);
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
});
afterAll(async () => app?.close());

const formTemplate = async (form: "soap" | "dap" | "girp", extra: Record<string, unknown> = {}) => {
  const res = await admin.post("/api/admin/note-templates", { name: unique(`${form.toUpperCase()} `), form, ...extra });
  expect(res.status).toBe(201);
  return res.body as { id: string; name: string; form: string };
};

const header = {
  sessionType: "individual",
  startTime: "10:00",
  endTime: "10:50",
  diagnosis: "F41.1 Generalized anxiety disorder",
  dangerTo: ["none"],
  progress: "improvement",
  response: ["cooperative", "engaged"],
  changes: "Started a new job on Monday.",
  mentalStatus: { mood: ["anxious"], appearance: ["appropriate"], thought_process: ["logical"] },
};
const soap = {
  ...header,
  sections: {
    subjective: "Reports feeling on edge; trouble sleeping.",
    objective: "Good eye contact, normal speech.",
    assessment: "Anxiety persists; using coping skills.",
    plan: "Sleep hygiene routine nightly; next session in a week.",
  },
};

const clinicalNote = (
  ids: { participantId: string; episodeId: string },
  templateId: string,
  clinical: unknown,
  extra: Record<string, unknown> = {},
  as: Client = chw,
) => as.post("/api/notes", { ...ids, contactResult: "contacted", templateId, clinical, ...extra });

const client = (workerId = chwId) => admit(db, { workerId, actorId: directorId });
const contactsOf = async (participantId: string, as: Client = chw) => (await as.get(`/api/participants/${participantId}`)).body.notes;

describe("clinical form templates in Settings", () => {
  it("offers a template with a form and no text, in the list note writers read", async () => {
    const t = await formTemplate("soap");
    const offered = (await chw.get("/api/note-templates")).body as { id: string; form: string | null; body: string }[];
    expect(offered.find((x) => x.id === t.id)).toMatchObject({ form: "soap", body: "" });
  });

  it("refuses text on a form template, a form template for a missed contact, and a text template with no text", async () => {
    expect((await admin.post("/api/admin/note-templates", { name: unique("SOAP "), form: "soap", body: "Some text" })).status).toBe(400);
    expect((await admin.post("/api/admin/note-templates", { name: unique("SOAP "), form: "soap", contactResult: "no_contact" })).status).toBe(400);
    expect((await admin.post("/api/admin/note-templates", { name: unique("Plain ") })).status).toBe(400);
    expect((await admin.post("/api/admin/note-templates", { name: unique("Odd "), form: "birp" })).status).toBe(400);

    const t = await formTemplate("dap");
    const withText = await admin.patch(`/api/admin/note-templates/${t.id}`, { body: "Now with text" });
    expect(withText.status).toBe(422);
    expect((await admin.patch(`/api/admin/note-templates/${t.id}`, { contactResult: "no_contact" })).status).toBe(422);
    // Its name can change; its form can't, because the schema has no such field.
    expect((await admin.patch(`/api/admin/note-templates/${t.id}`, { name: unique("DAP renamed ") })).status).toBe(200);

    const plain = await admin.post("/api/admin/note-templates", { name: unique("Plain "), body: "Visited." });
    expect((await admin.patch(`/api/admin/note-templates/${plain.body.id}`, { body: "" })).status).toBe(422);
  });

  it("is refused by the database too: a form template with text", async () => {
    const t = await formTemplate("girp");
    await expect(db.execute(sql`update note_templates set body = 'x' where id = ${t.id}`)).rejects.toThrow(/note_templates_body/);
  });

  it("is the administrator's to make, not a note writer's", async () => {
    expect((await chw.post("/api/admin/note-templates", { name: unique("SOAP "), form: "soap" })).status).toBe(403);
  });
});

describe("writing a clinical note", () => {
  it("stores the form, the template and the content, and writes the text in section order", async () => {
    const t = await formTemplate("soap");
    const ids = await client();
    const res = await clinicalNote(ids, t.id, soap);
    expect(res.status).toBe(201);

    const [note] = await contactsOf(ids.participantId);
    expect(note.clinicalForm).toBe("soap");
    expect(note.templateName).toBe(t.name);
    expect(note.clinicalContent.sections).toEqual(soap.sections);
    // Checkboxes in the paper form's order, whatever order they were sent in.
    expect(note.clinicalContent.response).toEqual(["engaged", "cooperative"]);
    // The client's name and date of birth are the record's, not copied in.
    expect(JSON.stringify(note.clinicalContent)).not.toMatch(/firstName|dateOfBirth/);

    const body = note.body as string;
    const at = (s: string) => body.indexOf(s);
    expect(body.startsWith("SOAP note")).toBe(true);
    expect(at("Session: Individual, 10:00 AM to 10:50 AM")).toBeGreaterThan(0);
    expect(at("Danger to: None")).toBeGreaterThan(0);
    expect(at("Subjective (S)")).toBeLessThan(at("Objective (O)"));
    expect(at("Objective (O)")).toBeLessThan(at("Assessment (A)"));
    expect(at("Assessment (A)")).toBeLessThan(at("Plan (P)"));
    // SOAP's mental status sits inside Objective.
    expect(at("Mood: Anxious")).toBeGreaterThan(at("Objective (O)"));
    expect(at("Mood: Anxious")).toBeLessThan(at("Assessment (A)"));
  });

  it("takes DAP and GIRP with their own sections, mental status in the opening page", async () => {
    const dap = await formTemplate("dap");
    const girp = await formTemplate("girp");
    const ids = await client();
    const d = await clinicalNote(ids, dap.id, { ...header, sections: { data: "Said and done.", assessment: "Better.", plan: "Next week." } });
    expect(d.status).toBe(201);
    expect(d.body.note.body).toMatch(/^DAP note[\s\S]*Mental status[\s\S]*Data \(D\)[\s\S]*Assessment \(A\)[\s\S]*Plan \(P\)/);

    const g = await clinicalNote(ids, girp.id, {
      ...header,
      sections: { goal: "Sleep through the night.", intervention: "Relaxation.", response: "Engaged.", plan: "Practice nightly." },
    });
    expect(g.status).toBe(201);
    expect(g.body.note.body).toMatch(/^GIRP note[\s\S]*Mental status[\s\S]*Goal \(G\)[\s\S]*Intervention \(I\)[\s\S]*Response \(R\)[\s\S]*Plan \(P\)/);
  });

  it("refuses a missing or foreign section, an incomplete risk assessment, and a session that ends before it starts", async () => {
    const t = await formTemplate("soap");
    const ids = await client();
    const { assessment: _a, ...threeSections } = soap.sections;

    const missing = await clinicalNote(ids, t.id, { ...soap, sections: threeSections });
    expect(missing.status).toBe(422);
    expect(missing.body.message).toMatch(/Write the Assessment section/);

    const blank = await clinicalNote(ids, t.id, { ...soap, sections: { ...soap.sections, plan: "   " } });
    expect(blank.body.message).toMatch(/Write the Plan section/);

    const foreign = await clinicalNote(ids, t.id, { ...soap, sections: { ...soap.sections, data: "From a DAP." } });
    expect(foreign.status).toBe(422);
    expect(foreign.body.message).toMatch(/no "data" section/);

    expect((await clinicalNote(ids, t.id, { ...soap, dangerTo: [] })).body.message).toMatch(/risk assessment/);
    expect((await clinicalNote(ids, t.id, { ...soap, dangerTo: ["none", "self"] })).body.message).toMatch(/None can't be ticked/);
    expect((await clinicalNote(ids, t.id, { ...soap, endTime: "09:30" })).body.message).toMatch(/end after it starts/);
    expect((await clinicalNote(ids, t.id, { ...soap, sessionType: "family" })).status).toBe(422);
    expect((await clinicalNote(ids, t.id, { ...soap, mentalStatus: { mood: ["sunny"] } })).status).toBe(422);
    expect((await clinicalNote(ids, t.id, { ...soap, mentalStatus: { aura: ["blue"] } })).status).toBe(422);
    // All of it said at once.
    const many = await clinicalNote(ids, t.id, { ...soap, dangerTo: [], sections: threeSections });
    expect(many.body.message).toMatch(/risk assessment[\s\S]*Assessment|Assessment[\s\S]*risk assessment/);

    expect(await contactsOf(ids.participantId)).toHaveLength(0);
  });

  it("is for a session that happened: a missed contact can't be a clinical note", async () => {
    const t = await formTemplate("soap");
    const ids = await client();
    const res = await clinicalNote(ids, t.id, soap, { contactResult: "no_contact" });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/session that happened/);
  });

  it("keeps the plain note as it was: text, no template needed, sections refused", async () => {
    const ids = await client();
    const plain = await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "Phone check-in." });
    expect(plain.status).toBe(201);
    expect(plain.body.note).toMatchObject({ body: "Phone check-in.", clinicalForm: null, clinicalContent: null, templateId: null });

    expect((await chw.post("/api/notes", { ...ids, contactResult: "contacted" })).status).toBe(422);
    expect((await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "  " })).status).toBe(422);
    const sectionsNoForm = await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "x", clinical: soap });
    expect(sectionsNoForm.status).toBe(422);

    // A text template's id is kept, and the note is still plain.
    const textTemplate = await admin.post("/api/admin/note-templates", { name: unique("Visit "), body: "Visited." });
    const fromText = await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "Visited today.", templateId: textTemplate.body.id });
    expect(fromText.body.note).toMatchObject({ templateId: textTemplate.body.id, clinicalForm: null, body: "Visited today." });
  });

  it("ignores text sent with a clinical note: the text is always written from the sections", async () => {
    const t = await formTemplate("soap");
    const ids = await client();
    const res = await clinicalNote(ids, t.id, soap, { body: "Something else entirely" });
    expect(res.status).toBe(201);
    expect(res.body.note.body).not.toMatch(/Something else entirely/);
    expect(res.body.note.body).toMatch(/^SOAP note/);
  });

  it("is offered only while its template is: a retired form takes no new notes", async () => {
    const t = await formTemplate("soap");
    const ids = await client();
    expect((await admin.post(`/api/admin/note-templates/${t.id}/retire`)).status).toBe(200);
    const res = await clinicalNote(ids, t.id, soap);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/no longer offered/);
    expect((await clinicalNote(ids, "00000000-0000-0000-0000-000000000000", soap)).status).toBe(422);
  });

  it("can name a care plan goal, like any note", async () => {
    const t = await formTemplate("girp");
    const ids = await client();
    const plan = await chw.post("/api/care-plans", { ...ids, goals: "Stable mood and sleep." });
    const goal = await chw.post(`/api/care-plans/${plan.body.id}/goals`, { title: "Sleep through the night" });
    expect(goal.status).toBe(201);
    const res = await clinicalNote(ids, t.id, { ...header, sections: { goal: "Sleep.", intervention: "PMR.", response: "Calmer.", plan: "Nightly." } }, { goalId: goal.body.id });
    expect(res.status).toBe(201);
    const [note] = await contactsOf(ids.participantId);
    expect(note).toMatchObject({ goalId: goal.body.id, goalTitle: "Sleep through the night", clinicalForm: "girp" });
  });

  it("stays under the notes rules: not on somebody else's client, and nothing to a role without notes.write", async () => {
    const t = await formTemplate("soap");
    const ids = await client();
    expect((await clinicalNote(ids, t.id, soap, {}, otherChw)).status).toBe(404);
    const qa = await signIn(app, (await staff(db, "quality_assurance_coordinator")).email);
    expect((await clinicalNote(ids, t.id, soap, {}, qa)).status).toBe(403);
    expect(await contactsOf(ids.participantId)).toHaveLength(0);
  });

  it("is checked by the database: a form with no content, no template, or a missed contact", async () => {
    const t = await formTemplate("soap");
    const ids = await client();
    const res = await clinicalNote(ids, t.id, soap);
    const id = res.body.note.id as string;
    await expect(db.update(notes).set({ clinicalContent: null }).where(eq(notes.id, id))).rejects.toThrow(/notes_clinical_content/);
    await expect(db.update(notes).set({ templateId: null }).where(eq(notes.id, id))).rejects.toThrow(/notes_clinical_from_template/);
    await expect(db.update(notes).set({ contactResult: "no_contact" }).where(eq(notes.id, id))).rejects.toThrow(/notes_clinical_contacted/);
  });
});

describe("reviewing and revising a clinical note", () => {
  it("reaches the clinical reviewer with its sections, and goes back to the author to revise section by section", async () => {
    const t = await formTemplate("soap");
    const ids = await client(internId);
    const res = await clinicalNote(ids, t.id, soap, {}, intern);
    expect(res.status).toBe(201);
    const id = res.body.note.id as string;

    const queue = (await director.get("/api/notes/awaiting-review")).body as { id: string; clinicalForm: string; clinicalContent: { sections: object } }[];
    expect(queue.find((n) => n.id === id)).toMatchObject({ clinicalForm: "soap", clinicalContent: { sections: soap.sections } });

    expect((await director.post(`/api/notes/${id}/return`, { reviewNote: "Say more in Assessment." })).status).toBe(200);
    // Its template retired since: the note is still revised in its own form.
    await admin.post(`/api/admin/note-templates/${t.id}/retire`);

    expect((await intern.patch(`/api/notes/${id}`, { body: "Plain text instead" })).status).toBe(422);
    const bad = await intern.patch(`/api/notes/${id}`, { clinical: { ...soap, sections: { ...soap.sections, assessment: "" } } });
    expect(bad.status).toBe(422);

    const revised = { ...soap, sections: { ...soap.sections, assessment: "Anxiety lower than last month; sleep improving." } };
    const ok = await intern.patch(`/api/notes/${id}`, { clinical: revised });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: "pending_review", clinicalForm: "soap", templateId: t.id });
    expect(ok.body.clinicalContent.sections.assessment).toBe("Anxiety lower than last month; sleep improving.");
    expect(ok.body.body).toMatch(/Assessment \(A\)\nAnxiety lower than last month/);
  });

  it("revises a plain note by its text, and refuses sections on it", async () => {
    const ids = await client();
    const res = await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "Visit." });
    const id = res.body.note.id as string;
    const manager = await signIn(app, (await staff(db, "program_manager")).email);
    expect((await manager.post(`/api/notes/${id}/return`, { reviewNote: "More detail." })).status).toBe(200);
    expect((await chw.patch(`/api/notes/${id}`, { clinical: soap })).status).toBe(422);
    expect((await chw.patch(`/api/notes/${id}`, { body: "Visit; discussed housing." })).status).toBe(200);
  });
});

describe("a clinical note elsewhere", () => {
  it("is in the record export with its sections", async () => {
    const t = await formTemplate("dap");
    const ids = await client();
    await clinicalNote(ids, t.id, { ...header, sections: { data: "Said and done.", assessment: "Better.", plan: "Next week." } });
    const qa = await signIn(app, (await staff(db, "quality_assurance_coordinator")).email);
    const exp = await qa.post(`/api/participants/${ids.participantId}/record-export`, { purpose: "participant_request" });
    expect(exp.status).toBe(200);
    expect(exp.body.notes[0]).toMatchObject({ clinicalForm: "dap", clinicalContent: { sections: { data: "Said and done." } } });
  });

  it("is in the contacts report by form and template, never its text", async () => {
    const t = await formTemplate("girp");
    const ids = await client();
    await clinicalNote(ids, t.id, { ...header, sections: { goal: "G.", intervention: "I.", response: "R.", plan: "P." } });
    const res = await director.post("/api/reports/run", { subject: "contacts", columns: ["client_ref", "note_form", "template"] });
    expect(res.status).toBe(200);
    expect(res.body.rows).toContainEqual(expect.objectContaining({ note_form: "GIRP", template: t.name }));
  });
});

describe("clinical or non-clinical staff (Cameron, 2026-12-07)", () => {
  it("marks each note by who wrote it, whatever the form, on the record and in review", async () => {
    const t = await formTemplate("soap");
    const chwClient = await client();
    const internClient = await client(internId);
    await chw.post("/api/notes", { ...chwClient, contactResult: "contacted", body: "Visit." });
    await clinicalNote(chwClient, t.id, soap);
    const internNote = await clinicalNote(internClient, t.id, soap, {}, intern);
    expect(internNote.body.note.authorClinical).toBe(true);

    const chwNotes = (await contactsOf(chwClient.participantId)) as { authorClinical: boolean | null }[];
    expect(chwNotes.map((n) => n.authorClinical)).toEqual([false, false]);
    expect((await contactsOf(internClient.participantId, intern))[0].authorClinical).toBe(true);

    const queue = (await director.get("/api/notes/awaiting-review")).body as { id: string; authorClinical: boolean }[];
    expect(queue.find((n) => n.id === internNote.body.note.id)?.authorClinical).toBe(true);

    // The Clinical Director's own notes too: they hold it by default.
    const directorClient = await client(directorId);
    expect((await clinicalNote(directorClient, t.id, soap, {}, director)).body.note.authorClinical).toBe(true);
  });

  it("is fixed when the note is written: a later change to the author's roles leaves it, and so does a revision", async () => {
    const worker = await staffWith(db, ["notes.write", "participants.read.own"]);
    const as = await signIn(app, worker.email);
    const ids = await admit(db, { workerId: worker.id, actorId: directorId });
    const before = await as.post("/api/notes", { ...ids, contactResult: "contacted", body: "Before." });
    expect(before.body.note.authorClinical).toBe(false);

    const [{ code }] = await db.select({ code: roles.code }).from(userRoles).innerJoin(roles, eq(roles.id, userRoles.roleId)).where(eq(userRoles.userId, worker.id));
    expect((await admin.put(`/api/admin/roles/${code}/permissions/notes.clinical_staff`, { granted: true })).status).toBe(200);

    const after = await as.post("/api/notes", { ...ids, contactResult: "contacted", body: "After." });
    expect(after.body.note.authorClinical).toBe(true);
    const [first] = (await contactsOf(ids.participantId, as)).filter((n: { id: string }) => n.id === before.body.note.id);
    expect(first.authorClinical).toBe(false);

    const manager = await signIn(app, (await staff(db, "program_manager")).email);
    await manager.post(`/api/notes/${before.body.note.id}/return`, { reviewNote: "More." });
    const revised = await as.patch(`/api/notes/${before.body.note.id}`, { body: "Before, with more." });
    expect(revised.body.authorClinical).toBe(false);
  });

  it("is in the contacts report as clinical or non-clinical staff", async () => {
    const internClient = await client(internId);
    await intern.post("/api/notes", { ...internClient, contactResult: "contacted", body: unique("Session ") });
    const res = await director.post("/api/reports/run", { subject: "contacts", columns: ["client_ref", "author_staff"] });
    expect(res.status).toBe(200);
    const values = new Set(res.body.rows.map((r: { author_staff: string | null }) => r.author_staff));
    expect(values).toContain("Clinical staff");
    expect(values).toContain("Non-clinical staff");
  });
});

describe("the forms themselves (no database)", () => {
  it("tidies content: trimmed, unanswered dropped, checkboxes in the form's order", () => {
    const c = parseClinicalContent("soap", {
      ...soap,
      diagnosis: "  ",
      changes: "",
      response: [],
      mentalStatus: { mood: ["elevated", "anxious"], speech: [] },
      sections: { ...soap.sections, plan: "  Next week.  " },
    });
    expect(c).not.toHaveProperty("diagnosis");
    expect(c).not.toHaveProperty("changes");
    expect(c).not.toHaveProperty("response");
    expect(c.mentalStatus).toEqual({ mood: ["anxious", "elevated"] });
    expect(c.sections.plan).toBe("Next week.");
  });

  it("writes the text without the lines nobody answered", () => {
    const text = renderClinicalNote(
      "dap",
      parseClinicalContent("dap", { sessionType: "group", startTime: "13:00", endTime: "14:30", dangerTo: ["self", "ideations"], sections: { data: "D", assessment: "A", plan: "P" } }),
    );
    expect(text).toBe(
      "DAP note\n\nSession: Group, 1:00 PM to 2:30 PM\nDanger to: Self, Ideations\n\nData (D)\nD\n\nAssessment (A)\nA\n\nPlan (P)\nP",
    );
  });
});
