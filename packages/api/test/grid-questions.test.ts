import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { assessmentQuestions } from "@nmbm/db";
import { eq, sql } from "drizzle-orm";
import {
  answerProblem,
  answerText,
  intakePublishProblems,
  intakeSubmissionProblems,
  isAnswered,
  noteAnswerProblems,
  noteTemplatePublishProblems,
  publishProblems,
  requiredAnswered,
  visibleQuestionIds,
  type FormQuestionInput,
  type IntakeItem,
  type NoteTemplateItem,
} from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, admit, unique } from "./support/fixtures.js";

/* ------------------------------------------------------------------ *
 * Grid questions, a dropdown and a rating scale (migration 0046) in
 * all three builders: forms, intake forms and note templates.
 * ------------------------------------------------------------------ */

const opt = (value: string, label = value) => ({ value, label });
const AGREE = [opt("sd", "Strongly disagree"), opt("d", "Disagree"), opt("a", "Agree"), opt("sa", "Strongly agree")];
const ROWS = [opt("sleep", "I sleep well"), opt("eat", "I eat regularly"), opt("safe", "I feel safe")];
const MONTHS = [opt("last", "Last month"), opt("now", "This month")];
const NEEDS = [opt("food", "Food"), opt("rent", "Rent"), opt("ride", "Transport")];

const rating = { type: "rating_grid" as const, options: AGREE, subquestions: ROWS };
const ticks = { type: "checkbox_grid" as const, options: NEEDS, subquestions: MONTHS };

describe("a grid's answer (no database)", () => {
  it("takes one of the scale for each row of a rating grid, and only rows and points it has", () => {
    expect(answerProblem(rating, { sleep: "a", eat: "sd" })).toBeNull();
    expect(answerProblem(rating, { sleep: "a", nap: "a" })).toMatch(/row the grid doesn't have/);
    expect(answerProblem(rating, { sleep: "maybe" })).toMatch(/isn't one of the choices/);
    // Ticks are a checkbox grid's answer, not a rating grid's.
    expect(answerProblem(rating, { sleep: ["a"] })).toMatch(/isn't one of the choices/);
    expect(answerProblem(rating, "a")).toMatch(/expects an answer for each row/);
    expect(answerProblem(rating, ["a"])).toMatch(/expects an answer for each row/);
  });

  it("takes any number of choices under each question of a checkbox grid, each once", () => {
    expect(answerProblem(ticks, { last: ["food", "rent"], now: ["ride"] })).toBeNull();
    expect(answerProblem(ticks, { last: "food" })).toMatch(/isn't one of the choices/);
    expect(answerProblem(ticks, { last: [] })).toMatch(/isn't one of the choices/);
    expect(answerProblem(ticks, { last: ["food", "food"] })).toMatch(/isn't one of the choices/);
    expect(answerProblem(ticks, { last: ["pets"] })).toMatch(/isn't one of the choices/);
  });

  it("is never accepted for a question that isn't a grid", () => {
    for (const type of ["short_text", "single_choice", "multi_choice", "yes_no", "number", "dropdown", "rating_scale"] as const) {
      expect(answerProblem({ type, options: AGREE }, { sleep: "a" })).not.toBeNull();
    }
  });

  it("counts as answered with any row, and as required-met only with every row", () => {
    expect(isAnswered({})).toBe(false);
    expect(isAnswered({ sleep: "" })).toBe(false);
    expect(isAnswered({ sleep: "a" })).toBe(true);
    expect(requiredAnswered(rating, { sleep: "a", eat: "d" })).toBe(false);
    expect(requiredAnswered(rating, { sleep: "a", eat: "d", safe: "sa" })).toBe(true);
    expect(requiredAnswered(ticks, { last: ["food"] })).toBe(false);
    expect(requiredAnswered(ticks, { last: ["food"], now: ["rent"] })).toBe(true);
    // Anything else is required-met by any answer, as before.
    expect(requiredAnswered({ type: "short_text" }, "x")).toBe(true);
  });

  it("reads back as a line a row, in the grid's order, with labels and blank rows left out", () => {
    expect(answerText(rating, { safe: "sa", sleep: "d" })).toBe("I sleep well: Disagree\nI feel safe: Strongly agree");
    expect(answerText(ticks, { now: ["food", "ride"] })).toBe("This month: Food, Transport");
  });
});

describe("a dropdown and a rating scale (no database)", () => {
  it("are one choice: checked, read back and followed by rules as one", () => {
    for (const type of ["dropdown", "rating_scale"] as const) {
      expect(answerProblem({ type, options: AGREE }, "a")).toBeNull();
      expect(answerProblem({ type, options: AGREE }, "nope")).toMatch(/isn't one of the options/);
      expect(answerProblem({ type, options: AGREE }, ["a"])).toMatch(/isn't one of the options/);
      expect(answerText({ type, options: AGREE }, "sa")).toBe("Strongly agree");
      const first = randomUUID();
      const then = randomUUID();
      const qs = [
        { stableId: first, sortOrder: 0, type, prompt: "How much?", required: false, options: AGREE },
        { stableId: then, sortOrder: 1, type: "short_text" as const, prompt: "Why?", required: false, options: [], showIf: { mode: "all" as const, conditions: [{ questionId: first, op: "eq" as const, value: "sd" }] } },
      ];
      expect(publishProblems(qs)).toEqual([]);
      expect(visibleQuestionIds(qs, { [first]: "sd" }).has(then)).toBe(true);
      expect(visibleQuestionIds(qs, { [first]: "a" }).has(then)).toBe(false);
      // A rule naming a point the scale no longer has is caught, as for any choice.
      const broken = [qs[0], { ...qs[1], showIf: { mode: "all" as const, conditions: [{ questionId: first, op: "eq" as const, value: "gone" }] } }];
      expect(publishProblems(broken).map((p) => p.message).join()).toMatch(/option the earlier question no longer has/);
    }
  });
});

describe("publishing a grid (no database)", () => {
  const grid = randomUUID();
  const after = randomUUID();
  const base = (extra: Partial<FormQuestionInput> = {}) => [
    { stableId: grid, sortOrder: 0, prompt: "How is it going?", required: false, ...rating, ...extra },
    { stableId: after, sortOrder: 1, type: "long_text" as const, prompt: "Tell us more", required: false, options: [] },
  ];
  const messages = (qs: (FormQuestionInput & { sortOrder: number })[]) => publishProblems(qs).map((p) => p.message).join(" | ");

  it("needs a question in the grid and two choices, each distinct", () => {
    expect(messages(base())).toBe("");
    expect(messages(base({ subquestions: [] }))).toMatch(/needs at least one question in the grid/);
    expect(messages(base({ options: [AGREE[0]] }))).toMatch(/needs at least two choices/);
    expect(messages(base({ subquestions: [ROWS[0], ROWS[0]] }))).toMatch(/two grid questions with the same value/);
  });

  it("lets a rule follow a grid only as answered or not", () => {
    const rule = (op: "answered" | "eq", value?: string) => {
      const qs = base();
      qs[1] = { ...qs[1], showIf: { mode: "all", conditions: [{ questionId: grid, op, ...(value ? { value } : {}) }] } } as never;
      return qs;
    };
    expect(messages(rule("answered"))).toBe("");
    expect(messages(rule("eq", "a"))).toMatch(/can only check whether a grid was answered/);
    expect(visibleQuestionIds(rule("answered"), { [grid]: { sleep: "a" } }).has(after)).toBe(true);
    expect(visibleQuestionIds(rule("answered"), { [grid]: {} }).has(after)).toBe(false);
    // Even unpublished, a rule asking what a grid says holds for
    // nothing: not "is", and not "is not" either.
    expect(visibleQuestionIds(rule("eq", "a"), { [grid]: { sleep: "a" } }).has(after)).toBe(false);
    const isNot = base();
    isNot[1] = { ...isNot[1], showIf: { mode: "all", conditions: [{ questionId: grid, op: "ne", value: "a" }] } };
    expect(visibleQuestionIds(isNot, { [grid]: { sleep: "d" } }).has(after)).toBe(false);
  });

  it("is checked the same way in an intake form and a note template", () => {
    const item = (extra: object) => ({ stableId: grid, sortOrder: 0, kind: "question", questionType: "rating_grid", title: "How is it going?", required: false, options: AGREE, subquestions: ROWS, signature: "none", ...extra });
    expect(intakePublishProblems([item({}) as IntakeItem])).toEqual([]);
    expect(intakePublishProblems([item({ subquestions: [] }) as IntakeItem]).map((p) => p.message).join()).toMatch(/question in the grid/);
    expect(noteTemplatePublishProblems([item({}) as NoteTemplateItem])).toEqual([]);
    expect(noteTemplatePublishProblems([item({ options: [] }) as NoteTemplateItem]).map((p) => p.message).join()).toMatch(/two choices/);
    // A grid starts blank on a new note.
    expect(noteTemplatePublishProblems([item({ defaultValue: { sleep: "a" } }) as NoteTemplateItem]).map((p) => p.message).join()).toMatch(/can't have a starting answer/);
  });

  it("is required row by row in an intake and on a note", () => {
    const item = { stableId: grid, sortOrder: 0, kind: "question", questionType: "checkbox_grid", title: "Needs", required: true, options: NEEDS, subquestions: MONTHS, signature: "none" };
    const intake = (answers: object) => intakeSubmissionProblems([item as IntakeItem], { answers: answers as never, documents: [] }, {}).problems;
    expect(intake({ [grid]: { last: ["food"] } })).toEqual([`"Needs" needs every row answered`]);
    expect(intake({})).toEqual([`"Needs" is required`]);
    expect(intake({ [grid]: { last: ["food"], now: ["rent"] } })).toEqual([]);
    const note = (answers: object) => noteAnswerProblems([item as NoteTemplateItem], answers as never, { contactResult: "contacted" }).problems;
    expect(note({ [grid]: { now: ["rent"] } })).toEqual([`"Needs" needs every row answered`]);
    expect(note({ [grid]: { last: ["food"], now: ["rent"] } })).toEqual([]);
    expect(note({ [grid]: { last: ["pets"], now: ["rent"] } })[0]).toMatch(/isn't one of the choices/);
  });
});

/* ------------------------------------------------------------------ *
 * Over HTTP.
 * ------------------------------------------------------------------ */

let app: FastifyInstance;
let db: Db;
let director: Client;
let admin: Client;
let chw: Client;
let qa: Client;
let chwId: string;
let directorId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  admin = await signIn(app, (await staff(db, "system_administrator")).email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  qa = await signIn(app, (await staff(db, "quality_assurance_coordinator")).email);
});
afterAll(async () => app?.close());

function wellbeingForm() {
  const s = { grid: randomUUID(), needs: randomUUID(), pick: randomUUID(), scale: randomUUID(), why: randomUUID() };
  const questions: FormQuestionInput[] = [
    { stableId: s.grid, type: "rating_grid", prompt: "How are things?", required: true, options: AGREE, subquestions: ROWS },
    { stableId: s.needs, type: "checkbox_grid", prompt: "What did you need?", required: false, options: NEEDS, subquestions: MONTHS },
    { stableId: s.pick, type: "dropdown", prompt: "Best day to call", required: false, options: [opt("mon", "Monday"), opt("tue", "Tuesday")] },
    { stableId: s.scale, type: "rating_scale", prompt: "Overall, 1 to 3", required: false, options: [opt("1"), opt("2"), opt("3")] },
    {
      stableId: s.why,
      type: "long_text",
      prompt: "Anything about those needs?",
      required: false,
      options: [],
      showIf: { mode: "all", conditions: [{ questionId: s.needs, op: "answered" }] },
    },
  ];
  return { s, questions };
}

async function publishedForm(questions = wellbeingForm().questions) {
  const form = await director.post("/api/assessment-forms", { name: unique("Wellbeing ") });
  expect(form.status).toBe(201);
  const versionId = form.body.draftVersionId as string;
  const saved = await director.put(`/api/assessment-versions/${versionId}/questions`, { questions });
  expect(saved.status).toBe(200);
  const published = await director.post(`/api/assessment-versions/${versionId}/publish`);
  expect(published.status).toBe(200);
  return { formId: form.body.id as string, versionId };
}

describe("a form with grids", () => {
  it("keeps a grid's questions through saving, publishing and the next draft, and nothing else gets any", async () => {
    const { s, questions } = wellbeingForm();
    // A grid's questions sent on a question that isn't a grid aren't kept.
    questions[2] = { ...questions[2], subquestions: ROWS };
    const { formId, versionId } = await publishedForm(questions);
    const v = (await director.get(`/api/assessment-versions/${versionId}`)).body;
    const byId = (id: string) => v.questions.find((q: { stableId: string }) => q.stableId === id);
    expect(byId(s.grid).subquestions).toEqual(ROWS);
    expect(byId(s.needs).subquestions).toEqual(MONTHS);
    expect(byId(s.pick).subquestions).toEqual([]);
    expect(byId(s.pick).options).toHaveLength(2);
    const draft = (await director.post(`/api/assessment-forms/${formId}/drafts`)).body;
    const next = (await director.get(`/api/assessment-versions/${draft.id}`)).body;
    expect(next.questions.find((q: { stableId: string }) => q.stableId === s.grid).subquestions).toEqual(ROWS);
  });

  it("refuses a grid without its questions, and a rule asking what a grid says", async () => {
    const { s, questions } = wellbeingForm();
    const form = (await director.post("/api/assessment-forms", { name: unique("Broken ") })).body;
    questions[0] = { ...questions[0], subquestions: [] };
    questions[4] = { ...questions[4], showIf: { mode: "all", conditions: [{ questionId: s.needs, op: "eq", value: "food" }] } };
    await director.put(`/api/assessment-versions/${form.draftVersionId}/questions`, { questions });
    const res = await director.post(`/api/assessment-versions/${form.draftVersionId}/publish`);
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toMatch(/question in the grid/);
    expect(JSON.stringify(res.body)).toMatch(/can only check whether a grid was answered/);
  });

  it("saves grid answers row by row, refuses ones that don't fit, and won't complete a required grid with a row blank", async () => {
    const { s, questions } = wellbeingForm();
    const { formId } = await publishedForm(questions);
    const { participantId } = await admit(db, { workerId: chwId, actorId: directorId });
    const a = (await chw.post(`/api/participants/${participantId}/assessments`, { formId, mode: "with_staff" })).body;
    const save = (answers: Record<string, unknown>) => chw.patch(`/api/assessments/${a.id}/answers`, { answers });

    expect((await save({ [s.grid]: { sleep: "never" } })).status).toBe(422);
    expect((await save({ [s.grid]: { nap: "a" } })).status).toBe(422);
    expect((await save({ [s.needs]: { last: "food" } })).status).toBe(422);
    expect((await save({ [s.pick]: "wed" })).status).toBe(422);
    expect((await save({ [s.grid]: "Agree" })).status).toBe(422);

    expect((await save({ [s.grid]: { sleep: "a", eat: "d" }, [s.needs]: { now: ["rent", "food"] }, [s.pick]: "tue", [s.scale]: "3" })).status).toBe(200);
    const blocked = await chw.post(`/api/assessments/${a.id}/complete`);
    expect(blocked.status).toBe(422);
    expect(blocked.body.message).toMatch(/How are things\?/);

    expect((await save({ [s.grid]: { sleep: "a", eat: "d", safe: "sa" } })).status).toBe(200);
    const done = await chw.post(`/api/assessments/${a.id}/complete`);
    expect(done.status).toBe(200);
    expect(done.body.answers[s.grid]).toEqual({ sleep: "a", eat: "d", safe: "sa" });
    expect(done.body.answers[s.needs]).toEqual({ now: ["rent", "food"] });

    // In the whole-record export as words, a line a row.
    const exported = await qa.post(`/api/participants/${participantId}/record-export`, { purpose: "participant_request" });
    expect(exported.status).toBe(200);
    const answers = exported.body.assessments[0].answers as { question: string; answer: string }[];
    expect(answers.find((x) => x.question === "How are things?")!.answer).toBe(
      "I sleep well: Agree\nI eat regularly: Disagree\nI feel safe: Strongly agree",
    );
    expect(answers.find((x) => x.question === "What did you need?")!.answer).toBe("This month: Rent, Food");
    expect(answers.find((x) => x.question === "Best day to call")!.answer).toBe("Tuesday");
  });

  it("reaches the participant's own link with its questions, and takes their grid answers", async () => {
    const { s, questions } = wellbeingForm();
    const { formId } = await publishedForm(questions);
    const { participantId } = await admit(db, { workerId: chwId, actorId: directorId });
    const link = await chw.post(`/api/participants/${participantId}/assessment-links`, { formId });
    expect(link.status).toBe(201);
    let cookie: string | undefined;
    const call = async (method: "GET" | "POST" | "PATCH", path: string, payload?: unknown) => {
      const res = await app.inject({ method, url: `/api/self-serve/${link.body.token}${path}`, payload: payload as never, headers: cookie ? { cookie } : {} });
      const set = [res.headers["set-cookie"]].flat().find((c) => c?.startsWith("nmbm_form="));
      if (set) cookie = set.split(";")[0];
      return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
    };
    expect((await call("POST", "/unlock", { passcode: link.body.passcode })).status).toBe(200);
    const view = await call("GET", "");
    expect(view.status).toBe(200);
    const grid = view.body.questions.find((q: { stableId: string }) => q.stableId === s.grid);
    expect(grid.subquestions).toEqual(ROWS);
    expect((await call("PATCH", "/answers", { answers: { [s.grid]: { sleep: "nope" } } })).status).toBe(422);
    expect((await call("PATCH", "/answers", { answers: { [s.grid]: { sleep: "sa", eat: "sa", safe: "a" } } })).status).toBe(200);
  });

  it("is stored with its own column, checked by the database to be a list", async () => {
    const { versionId } = await publishedForm();
    const rows = await db.select().from(assessmentQuestions).where(eq(assessmentQuestions.versionId, versionId));
    expect(rows.filter((r) => r.subquestions.length > 0)).toHaveLength(2);
    await expect(
      db.execute(sql`UPDATE assessment_questions SET subquestions = '{}'::jsonb WHERE version_id = ${versionId}`),
    ).rejects.toThrow(/check/);
  });
});

describe("an intake form with a grid", () => {
  it("keeps the grid's questions on the draft, and drops them from a question that isn't a grid", async () => {
    const created = await admin.post("/api/intake-forms", { name: unique("Intake ") });
    expect(created.status).toBe(201);
    const grid = randomUUID();
    const plain = randomUUID();
    const items = [
      { stableId: grid, kind: "question", questionType: "rating_grid", title: "How are things?", required: true, options: AGREE, subquestions: ROWS },
      { stableId: plain, kind: "question", questionType: "dropdown", title: "Language", required: false, options: [opt("en", "English"), opt("es", "Spanish")], subquestions: ROWS },
    ];
    const saved = await admin.put(`/api/intake-versions/${created.body.draftVersionId}/items`, { items });
    expect(saved.status).toBe(200);
    const v = (await admin.get(`/api/intake-versions/${created.body.draftVersionId}`)).body;
    const byId = (id: string) => v.items.find((i: { stableId: string }) => i.stableId === id);
    expect(byId(grid).subquestions).toEqual(ROWS);
    expect(byId(plain).subquestions).toEqual([]);
    expect(byId(plain).options).toHaveLength(2);
  });
});

describe("a note template with a grid", () => {
  it("is published, written on, and read back in the note's text a row a line", async () => {
    const made = await admin.post("/api/admin/note-templates", { name: unique("Check-in "), built: true });
    expect(made.status).toBe(201);
    const draftId = made.body.draftVersionId as string;
    const grid = randomUUID();
    const scale = randomUUID();
    const items = [
      { stableId: grid, kind: "question", questionType: "checkbox_grid", title: "Needs", required: true, options: NEEDS, subquestions: MONTHS },
      { stableId: scale, kind: "question", questionType: "rating_scale", title: "Mood", required: false, options: [opt("1", "Low"), opt("2", "OK"), opt("3", "Good")] },
    ];
    expect((await admin.put(`/api/admin/note-template-versions/${draftId}/items`, { items })).status).toBe(200);
    expect((await admin.post(`/api/admin/note-template-versions/${draftId}/publish`)).status).toBe(200);

    const ids = await admit(db, { workerId: chwId, actorId: directorId });
    const write = (answers: unknown) => chw.post("/api/notes", { ...ids, contactResult: "contacted", templateId: made.body.id, answers });
    const partial = await write({ [grid]: { last: ["food"] } });
    expect(partial.status).toBe(422);
    expect(JSON.stringify(partial.body)).toMatch(/needs every row answered/);
    const note = await write({ [grid]: { last: ["food"], now: ["rent", "ride"] }, [scale]: "3" });
    expect(note.status).toBe(201);
    expect(note.body.note.body).toContain("Needs\nLast month: Food\nThis month: Rent, Transport");
    expect(note.body.note.body).toContain("Mood: Good");
  });

  it("takes a grid in the database's own check on note template questions", async () => {
    const made = await admin.post("/api/admin/note-templates", { name: unique("Kinds "), built: true });
    await db.execute(sql`
      INSERT INTO note_template_items (version_id, stable_id, sort_order, kind, question_type, title)
      VALUES (${made.body.draftVersionId}, ${randomUUID()}, 0, 'question', 'rating_grid', 'A grid')`);
    await expect(
      db.execute(sql`
        INSERT INTO note_template_items (version_id, stable_id, sort_order, kind, question_type, title)
        VALUES (${made.body.draftVersionId}, ${randomUUID()}, 1, 'question', 'matrix', 'Not a kind')`),
    ).rejects.toThrow(/check/);
  });
});
