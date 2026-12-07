import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog, carePlanGoals } from "@nmbm/db";
import { and, eq } from "drizzle-orm";
import { addDays, todayInOrg } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, unique, isoDaysAgo } from "./support/fixtures.js";

// Goals under a care plan, each tagged with a category from Settings, and
// notes that may say which goal they were for.

let app: FastifyInstance;
let db: Db;
let admin: Client;
let chw: Client;
let otherChw: Client;
let director: Client;
let chwId: string;
let otherChwId: string;
let directorId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  admin = await signIn(app, (await staff(db, "system_administrator")).email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  const o = await staff(db, "community_health_worker");
  otherChwId = o.id;
  otherChw = await signIn(app, o.email);
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
});
afterAll(async () => app?.close());

type Goal = {
  id: string;
  title: string;
  categoryId: string | null;
  categoryName: string | null;
  categoryRetired: boolean;
  outcome: string | null;
  closedOn: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  noteCount: number;
  lastNoteDate: string | null;
};

const category = async (label = unique("Housing ")) => {
  const res = await admin.post("/api/admin/config/lists/care_plan_goal_categories/items", { label });
  expect(res.status).toBe(201);
  return res.body as { id: string; label: string };
};

// A client on the CHW's caseload with a care plan written.
async function clientWithPlan(workerId = chwId, as: Client = chw) {
  const ids = await admit(db, { workerId, actorId: directorId });
  const plan = await as.post("/api/care-plans", { ...ids, goals: "Needs stable housing and help with benefits." });
  expect(plan.status).toBe(201);
  return { ...ids, planId: plan.body.id as string };
}

const record = async (participantId: string, as: Client = chw) => (await as.get(`/api/participants/${participantId}`)).body;
const goalsOf = async (participantId: string, as: Client = chw) => (await record(participantId, as)).goals as Goal[];
const addGoal = (planId: string, body: Record<string, unknown>, as: Client = chw) => as.post(`/api/care-plans/${planId}/goals`, body);
const note = (ids: { participantId: string; episodeId: string }, extra: Record<string, unknown> = {}, as: Client = chw) =>
  as.post("/api/notes", { ...ids, contactResult: "contacted", body: "Home visit.", ...extra });
const auditFor = async (entityId: string, action: string) =>
  db.select().from(auditLog).where(and(eq(auditLog.entityId, entityId), eq(auditLog.action, action)));

describe("goals under a care plan", () => {
  it("adds a goal with a category, shows it on the record with the category's name, and audits it", async () => {
    const cat = await category();
    const c = await clientWithPlan();
    const res = await addGoal(c.planId, { title: "Move into permanent housing", categoryId: cat.id, targetDate: addDays(todayInOrg(), 30) });
    expect(res.status).toBe(201);
    const [goal] = await goalsOf(c.participantId);
    expect(goal).toMatchObject({ id: res.body.id, title: "Move into permanent housing", categoryName: cat.label, outcome: null, noteCount: 0 });
    expect((await auditFor(goal.id, "care_plan_goal.added")).length).toBe(1);
  });

  it("takes a goal with no category, and refuses an empty one", async () => {
    const c = await clientWithPlan();
    expect((await addGoal(c.planId, { title: "Reconnect with family" })).status).toBe(201);
    expect((await addGoal(c.planId, { title: "   " })).status).toBe(400);
    expect((await goalsOf(c.participantId))[0].categoryName).toBeNull();
  });

  it("takes a category only from the goal categories list, and never a retired one on a new goal", async () => {
    const c = await clientWithPlan();
    const service = await admin.post("/api/admin/config/lists/note_services/items", { label: unique("Svc ") });
    const wrongList = await addGoal(c.planId, { title: "Goal", categoryId: service.body.id });
    expect(wrongList.status).toBe(422);
    expect(wrongList.body.message).toBe("Choose one of the goal categories");

    const cat = await category();
    const tagged = await addGoal(c.planId, { title: "Keep me", categoryId: cat.id });
    expect((await admin.post(`/api/admin/config/items/${cat.id}/retire`)).status).toBe(200);
    expect((await addGoal(c.planId, { title: "New", categoryId: cat.id })).status).toBe(422);
    // The goal that had it keeps it, by name, and can still be edited without
    // losing it.
    expect((await chw.patch(`/api/care-plan-goals/${tagged.body.id}`, { title: "Keep me, renamed", categoryId: cat.id })).status).toBe(200);
    const kept = (await goalsOf(c.participantId)).find((g) => g.id === tagged.body.id)!;
    expect(kept).toMatchObject({ categoryName: cat.label, categoryRetired: true, title: "Keep me, renamed" });
  });

  it("counts a category's goals for the administrator, voided ones aside", async () => {
    const cat = await category();
    const c = await clientWithPlan();
    await addGoal(c.planId, { title: "One", categoryId: cat.id });
    const two = await addGoal(c.planId, { title: "Two", categoryId: cat.id });
    await chw.post(`/api/care-plan-goals/${two.body.id}/void`, { reason: "Duplicate" });
    const item = (await admin.get("/api/admin/config")).body.lists.care_plan_goal_categories.items.find((i: { id: string }) => i.id === cat.id);
    expect(item.goalsUsing).toBe(1);
  });

  it("lets anyone who writes care plans read the categories", async () => {
    const cat = await category();
    const planner = await signIn(app, (await staffWith(db, ["care_plans.write", "participants.read.own"])).email);
    const res = await planner.get("/api/config/lists");
    expect(res.status).toBe(200);
    expect(res.body.care_plan_goal_categories.map((i: { id: string }) => i.id)).toContain(cat.id);
  });
});

describe("who can change goals", () => {
  it("needs care_plans.write", async () => {
    const c = await clientWithPlan();
    const reader = await signIn(app, (await staffWith(db, ["participants.read.all"])).email);
    expect((await addGoal(c.planId, { title: "Goal" }, reader)).status).toBe(403);
  });

  // U5: writing a plan's goals needs the client on your caseload, like
  // writing the plan. Someone else's answers as not found, and nothing changes.
  it("refuses another worker's client as not found, for every goal write", async () => {
    const c = await clientWithPlan();
    const goal = await addGoal(c.planId, { title: "Mine" });
    const attempts = [
      await addGoal(c.planId, { title: "Theirs" }, otherChw),
      await otherChw.patch(`/api/care-plan-goals/${goal.body.id}`, { title: "Changed" }),
      await otherChw.post(`/api/care-plan-goals/${goal.body.id}/close`, { outcome: "met" }),
      await otherChw.post(`/api/care-plan-goals/${goal.body.id}/void`, { reason: "Nope" }),
      await otherChw.post(`/api/care-plan-goals/${goal.body.id}/reopen`),
    ];
    expect(attempts.map((r) => r.status)).toEqual([404, 404, 404, 404, 404]);
    expect(attempts[1].body.message).toBe("Goal not found");
    const missing = await chw.patch(`/api/care-plan-goals/${crypto.randomUUID()}`, { title: "x" });
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual(attempts[1].body);
    expect((await goalsOf(c.participantId)).map((g) => [g.title, g.outcome, g.voidedAt])).toEqual([["Mine", null, null]]);
  });

  it("locks goals while the plan is with the Clinical Director, and opens them when it comes back", async () => {
    const c = await clientWithPlan();
    const goal = await addGoal(c.planId, { title: "Before review" });
    expect((await chw.post(`/api/care-plans/${c.planId}/submit`)).status).toBe(200);
    const locked = await addGoal(c.planId, { title: "During review" });
    expect(locked.status).toBe(409);
    expect(locked.body.message).toMatch(/with the Clinical Director/);
    expect((await chw.patch(`/api/care-plan-goals/${goal.body.id}`, { title: "Changed" })).status).toBe(409);
    expect((await chw.post(`/api/care-plan-goals/${goal.body.id}/close`, { outcome: "met" })).status).toBe(409);
    expect((await chw.post(`/api/care-plan-goals/${goal.body.id}/void`, { reason: "x" })).status).toBe(409);
    expect((await director.post(`/api/care-plans/${c.planId}/return`, { reviewNote: "Add a target date." })).status).toBe(200);
    expect((await chw.patch(`/api/care-plan-goals/${goal.body.id}`, { targetDate: addDays(todayInOrg(), 14) })).status).toBe(200);
  });

  it("refuses goals on a stay that has ended, and a closed record shows no current goals", async () => {
    const c = await clientWithPlan();
    const goal = await addGoal(c.planId, { title: "Before closing" });
    expect((await director.post(`/api/episodes/${c.episodeId}/close`, { closureReason: "completed" })).status).toBe(200);
    // The director can see every record, but the stay is over.
    const late = await addGoal(c.planId, { title: "After closing" }, director);
    expect(late.status).toBe(409);
    expect(late.body.message).toMatch(/stay that has ended/);
    expect((await director.post(`/api/care-plan-goals/${goal.body.id}/close`, { outcome: "met" })).status).toBe(409);
  });
});

describe("closing, reopening and voiding", () => {
  it("closes with an outcome, today, by the closer; reopens; and the trail keeps both", async () => {
    const c = await clientWithPlan();
    const goal = await addGoal(c.planId, { title: "CalFresh enrollment" });
    expect((await chw.post(`/api/care-plan-goals/${goal.body.id}/close`, { outcome: "finished" })).status).toBe(400);
    const closed = await chw.post(`/api/care-plan-goals/${goal.body.id}/close`, { outcome: "met", note: "Card arrived." });
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({ outcome: "met", closedOn: todayInOrg(), closedById: chwId, closingNote: "Card arrived." });
    expect((await chw.post(`/api/care-plan-goals/${goal.body.id}/close`, { outcome: "met" })).status).toBe(409);
    // A closed goal isn't edited; it's reopened first.
    expect((await chw.patch(`/api/care-plan-goals/${goal.body.id}`, { title: "x" })).status).toBe(409);
    const reopened = await chw.post(`/api/care-plan-goals/${goal.body.id}/reopen`);
    expect(reopened.status).toBe(200);
    expect(reopened.body).toMatchObject({ outcome: null, closedOn: null, closedById: null, closingNote: null });
    expect((await chw.post(`/api/care-plan-goals/${goal.body.id}/reopen`)).status).toBe(409);
    expect((await auditFor(goal.body.id, "care_plan_goal.closed"))[0].detail).toBe("met");
    expect((await auditFor(goal.body.id, "care_plan_goal.reopened"))[0].detail).toBe(`was met, closed ${todayInOrg()}`);
  });

  it("voids with a reason, keeps the row, and refuses anything after", async () => {
    const c = await clientWithPlan();
    const goal = await addGoal(c.planId, { title: "Added by mistake" });
    expect((await chw.post(`/api/care-plan-goals/${goal.body.id}/void`, { reason: " " })).status).toBe(400);
    expect((await chw.post(`/api/care-plan-goals/${goal.body.id}/void`, { reason: "Wrong client" })).status).toBe(200);
    const [kept] = await goalsOf(c.participantId);
    expect(kept).toMatchObject({ title: "Added by mistake", voidReason: "Wrong client" });
    expect(kept.voidedAt).not.toBeNull();
    expect((await chw.post(`/api/care-plan-goals/${goal.body.id}/void`, { reason: "Again" })).status).toBe(409);
    expect((await chw.patch(`/api/care-plan-goals/${goal.body.id}`, { title: "x" })).status).toBe(409);
    expect((await chw.post(`/api/care-plan-goals/${goal.body.id}/close`, { outcome: "met" })).status).toBe(409);
  });

  it("refuses a half-closed or half-voided row in the database itself", async () => {
    const c = await clientWithPlan();
    const goal = await addGoal(c.planId, { title: "Constraint" });
    await expect(db.update(carePlanGoals).set({ outcome: "met" }).where(eq(carePlanGoals.id, goal.body.id))).rejects.toThrow();
    await expect(db.update(carePlanGoals).set({ voidedAt: new Date() }).where(eq(carePlanGoals.id, goal.body.id))).rejects.toThrow();
  });
});

describe("notes for a goal", () => {
  it("takes a note with no goal, as before", async () => {
    const c = await clientWithPlan();
    const res = await note(c);
    expect(res.status).toBe(201);
    expect(res.body.note.goalId).toBeNull();
  });

  it("links a note to a goal, names the goal and its category on the note, and counts it on the goal", async () => {
    const cat = await category();
    const c = await clientWithPlan();
    const goal = await addGoal(c.planId, { title: "Move into permanent housing", categoryId: cat.id });
    const res = await note(c, { goalId: goal.body.id, serviceDate: isoDaysAgo(2) });
    expect(res.status).toBe(201);
    expect(res.body.note.goalId).toBe(goal.body.id);
    await note(c, { goalId: goal.body.id, serviceDate: isoDaysAgo(1) });
    await note(c);
    const r = await record(c.participantId);
    const linked = r.notes.filter((n: { goalId: string | null }) => n.goalId === goal.body.id);
    expect(linked).toHaveLength(2);
    expect(linked[0]).toMatchObject({ goalTitle: "Move into permanent housing", goalCategoryName: cat.label });
    expect(r.goals[0]).toMatchObject({ noteCount: 2, lastNoteDate: isoDaysAgo(1) });
  });

  // A note on the wrong goal would sit on the wrong person's plan, or a plan
  // from a stay that's over.
  it("refuses another client's goal the same as one that doesn't exist", async () => {
    const mine = await clientWithPlan();
    const other = await clientWithPlan(otherChwId, otherChw);
    const theirGoal = await addGoal(other.planId, { title: "Theirs" }, otherChw);
    const crossed = await note(mine, { goalId: theirGoal.body.id });
    const missing = await note(mine, { goalId: crypto.randomUUID() });
    expect(crossed.status).toBe(422);
    expect(crossed.body).toEqual(missing.body);
    expect(crossed.body.message).toBe("Choose one of this client's care plan goals");
    expect((await goalsOf(other.participantId, otherChw))[0].noteCount).toBe(0);
  });

  it("refuses a goal from an earlier stay's plan", async () => {
    const c = await clientWithPlan();
    const old = await addGoal(c.planId, { title: "From the first stay" });
    await director.post(`/api/episodes/${c.episodeId}/close`, { closureReason: "completed" });
    const readmit = await director.post("/api/episodes", { participantId: c.participantId, startDate: isoDaysAgo(0), assignedWorkerId: chwId });
    expect(readmit.status).toBe(201);
    const res = await note({ participantId: c.participantId, episodeId: readmit.body.id }, { goalId: old.body.id });
    expect(res.status).toBe(422);
    // The new stay has no plan yet, so the record lists no goals.
    expect(await goalsOf(c.participantId)).toEqual([]);
  });

  it("refuses a closed or voided goal on a new note", async () => {
    const c = await clientWithPlan();
    const done = await addGoal(c.planId, { title: "Done" });
    const wrong = await addGoal(c.planId, { title: "Wrong" });
    await chw.post(`/api/care-plan-goals/${done.body.id}/close`, { outcome: "met" });
    await chw.post(`/api/care-plan-goals/${wrong.body.id}/void`, { reason: "Mistake" });
    expect((await note(c, { goalId: done.body.id })).body.message).toBe("That goal is closed. Reopen it, or choose another.");
    expect((await note(c, { goalId: wrong.body.id })).body.message).toBe("That goal was voided. Choose another, or none.");
  });

  it("lets the author change or remove a returned note's goal, and keeps it when the revision doesn't say", async () => {
    const manager = await signIn(app, (await staff(db, "program_manager")).email);
    const c = await clientWithPlan();
    const first = await addGoal(c.planId, { title: "First" });
    const second = await addGoal(c.planId, { title: "Second" });
    const n = (await note(c, { goalId: first.body.id })).body.note;
    const send = () => manager.post(`/api/notes/${n.id}/return`, { reviewNote: "Wrong goal." });

    await send();
    // Kept: the revision doesn't mention the goal, and the goal has since closed.
    await chw.post(`/api/care-plan-goals/${first.body.id}/close`, { outcome: "met" });
    expect((await chw.patch(`/api/notes/${n.id}`, { body: "Home visit, revised." })).body.goalId).toBe(first.body.id);
    await send();
    expect((await chw.patch(`/api/notes/${n.id}`, { body: "Again.", goalId: first.body.id })).body.goalId).toBe(first.body.id);
    await send();
    expect((await chw.patch(`/api/notes/${n.id}`, { body: "Moved.", goalId: second.body.id })).body.goalId).toBe(second.body.id);
    await send();
    expect((await chw.patch(`/api/notes/${n.id}`, { body: "None.", goalId: null })).body.goalId).toBeNull();
    // Taken off, a closed goal can't be put back.
    await send();
    expect((await chw.patch(`/api/notes/${n.id}`, { body: "Back.", goalId: first.body.id })).status).toBe(422);
  });

  it("keeps naming a goal on its notes after the goal is voided", async () => {
    const c = await clientWithPlan();
    const goal = await addGoal(c.planId, { title: "Voided later" });
    await note(c, { goalId: goal.body.id });
    await chw.post(`/api/care-plan-goals/${goal.body.id}/void`, { reason: "Merged into another goal" });
    const r = await record(c.participantId);
    expect(r.notes[0].goalTitle).toBe("Voided later");
    expect(r.goals[0].noteCount).toBe(1);
  });
});

describe("goals elsewhere", () => {
  it("puts each plan's goals, and each note's goal, in the whole-record export", async () => {
    const cat = await category();
    const c = await clientWithPlan();
    const goal = await addGoal(c.planId, { title: "Exported goal", categoryId: cat.id });
    await note(c, { goalId: goal.body.id });
    const res = await director.post(`/api/participants/${c.participantId}/record-export`, { purpose: "participant_request" });
    expect(res.status).toBe(200);
    expect(res.body.carePlans[0].goalList[0]).toMatchObject({ title: "Exported goal", categoryName: cat.label, noteCount: 1 });
    expect(res.body.notes[0]).toMatchObject({ goalTitle: "Exported goal", goalCategoryName: cat.label });
  });

  it("reports goals by category with status and notes, only for the runner's caseload, and past target derived", async () => {
    const cat = await category();
    // A worker who can run reports, on their own caseload only.
    const r = await staffWith(db, ["notes.write", "participants.read.own", "care_plans.write", "reports.run"]);
    const reporter = await signIn(app, r.email);
    const mine = await clientWithPlan(r.id, reporter);
    const late = await addGoal(mine.planId, { title: "Late", categoryId: cat.id, targetDate: isoDaysAgo(3) }, reporter);
    await addGoal(mine.planId, { title: "Met", categoryId: cat.id, targetDate: isoDaysAgo(3) }, reporter).then((g) =>
      reporter.post(`/api/care-plan-goals/${g.body.id}/close`, { outcome: "met" }),
    );
    const voided = await addGoal(mine.planId, { title: "Voided", categoryId: cat.id }, reporter);
    await reporter.post(`/api/care-plan-goals/${voided.body.id}/void`, { reason: "Mistake" });
    await note(mine, { goalId: late.body.id }, reporter);
    const theirs = await clientWithPlan(otherChwId, otherChw);
    await addGoal(theirs.planId, { title: "Theirs", categoryId: cat.id }, otherChw);

    const res = await reporter.post("/api/reports/run", {
      subject: "care_plan_goals",
      columns: ["category", "status", "past_target", "notes"],
      filters: [{ column: "category", op: "eq", value: cat.label }],
    });
    expect(res.status).toBe(200);
    const rows = res.body.rows.map((r: Record<string, unknown>) => [r.status, r.past_target, r.notes]).sort();
    expect(rows).toEqual([
      ["Met", false, 0],
      ["Open", true, 1],
    ]);
  });
});

// Cameron (2026-12-07): the Clinical Director approved the plan and its
// goals, so changing either afterwards needs their review again. Back to
// draft, for the worker to finish and submit; closing a goal is progress,
// not a change.
describe("changing an approved plan", () => {
  async function approvedPlan() {
    const c = await clientWithPlan();
    const goal = await addGoal(c.planId, { title: "Approved goal", detail: "Steps" });
    expect((await chw.post(`/api/care-plans/${c.planId}/submit`)).status).toBe(200);
    expect((await director.post(`/api/care-plans/${c.planId}/approve`)).status).toBe(200);
    expect((await record(c.participantId)).flags.carePlan.status).toBe("approved");
    return { ...c, goalId: goal.body.id as string };
  }
  const planOf = async (participantId: string) => {
    const r = await record(participantId);
    return { status: r.flags.carePlan.status as string, text: r.carePlanGoals as string };
  };
  const reopenedTrail = async (planId: string) => auditFor(planId, "care_plan.changed_after_approval");

  it("goes back to draft when a goal is added, and the trail says why", async () => {
    const c = await approvedPlan();
    expect((await addGoal(c.planId, { title: "New goal" })).status).toBe(201);
    expect((await planOf(c.participantId)).status).toBe("draft");
    expect((await reopenedTrail(c.planId)).map((a) => a.detail)).toEqual(["a goal added"]);
    // Then the usual way back: submitted and approved again.
    expect((await chw.post(`/api/care-plans/${c.planId}/submit`)).status).toBe(200);
    expect((await director.post(`/api/care-plans/${c.planId}/approve`)).status).toBe(200);
  });

  it("goes back to draft when a goal is edited or voided", async () => {
    const edited = await approvedPlan();
    expect((await chw.patch(`/api/care-plan-goals/${edited.goalId}`, { title: "Changed goal" })).status).toBe(200);
    expect((await planOf(edited.participantId)).status).toBe("draft");

    const voided = await approvedPlan();
    expect((await chw.post(`/api/care-plan-goals/${voided.goalId}/void`, { reason: "Mistake" })).status).toBe(200);
    expect((await planOf(voided.participantId)).status).toBe("draft");
  });

  it("goes back to draft when the overall plan's text changes", async () => {
    const c = await approvedPlan();
    expect((await chw.patch(`/api/care-plans/${c.planId}`, { goals: "A different overall plan." })).status).toBe(200);
    expect(await planOf(c.participantId)).toEqual({ status: "draft", text: "A different overall plan." });
    expect((await reopenedTrail(c.planId))[0].detail).toBe("the overall plan");
  });

  it("stays approved when a goal is closed or reopened, or a save changes nothing", async () => {
    const c = await approvedPlan();
    await chw.post(`/api/care-plan-goals/${c.goalId}/close`, { outcome: "met" });
    await chw.post(`/api/care-plan-goals/${c.goalId}/reopen`);
    expect((await chw.patch(`/api/care-plan-goals/${c.goalId}`, { title: "Approved goal", detail: "Steps" })).status).toBe(200);
    expect((await chw.patch(`/api/care-plans/${c.planId}`, { goals: "Needs stable housing and help with benefits." })).status).toBe(200);
    expect((await planOf(c.participantId)).status).toBe("approved");
    expect(await reopenedTrail(c.planId)).toEqual([]);
    expect(await auditFor(c.goalId, "care_plan_goal.updated")).toEqual([]);
  });

  it("leaves a plan that was never approved, or was returned, where it was", async () => {
    const draft = await clientWithPlan();
    await addGoal(draft.planId, { title: "On a draft" });
    expect((await planOf(draft.participantId)).status).toBe("draft");

    const returned = await clientWithPlan();
    await chw.post(`/api/care-plans/${returned.planId}/submit`);
    await director.post(`/api/care-plans/${returned.planId}/return`, { reviewNote: "Add goals." });
    await addGoal(returned.planId, { title: "Added as asked" });
    expect((await planOf(returned.participantId)).status).toBe("needs_revision");
    expect(await reopenedTrail(returned.planId)).toEqual([]);
  });
});
