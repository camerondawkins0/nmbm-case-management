import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { consents, notes } from "@nmbm/db";
import { addDays, todayInOrg, CONSENT_EXPIRY_WARNING_DAYS, NOTE_REVIEW_LATE_DAYS, type ComplianceSummary } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, contacts, isoDaysAgo } from "./support/fixtures.js";

let app: FastifyInstance;
let db: Db;
let qa: Client;
let chwId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  qa = await signIn(app, (await staff(db, "quality_assurance_coordinator")).email);
  chwId = (await staff(db, "community_health_worker")).id;
});
afterAll(async () => app?.close());

async function summary(as: Client = qa) {
  const res = await as.get("/api/compliance");
  expect(res.status).toBe(200);
  return res.body as ComplianceSummary;
}

function findingsFor(data: ComplianceSummary, participantId: string) {
  return (data.clients.find((c) => c.participantId === participantId)?.findings ?? []).map((f) => f.issue);
}

async function consent(
  target: { participantId: string; episodeId: string },
  expiresDate: string,
  type: "general_services" | "release_of_information" = "general_services",
  revokedAt: Date | null = null,
) {
  await db.insert(consents).values({
    ...target,
    type,
    revokedAt,
    formName: "General consent",
    signedDate: isoDaysAgo(5),
    expiresDate,
  });
}

describe("Compliance monitoring (contract scope: QA and compliance monitoring)", () => {
  it("is for the roles that review the work, not front-line staff", async () => {
    const chw = await signIn(app, (await staff(db, "community_health_worker")).email);
    expect((await chw.get("/api/compliance")).status).toBe(403);
    expect((await (await signIn(app, (await staff(db, "program_manager")).email)).get("/api/compliance")).status).toBe(200);
    expect((await (await signIn(app, (await staff(db, "clinical_director")).email)).get("/api/compliance")).status).toBe(200);
  });

  it("lists a consent on file that ran out or runs out soon, not a client with none", async () => {
    const none = await admit(db, { workerId: chwId, actorId: chwId });
    const expired = await admit(db, { workerId: chwId, actorId: chwId });
    await consent(expired, isoDaysAgo(1));
    const soon = await admit(db, { workerId: chwId, actorId: chwId });
    await consent(soon, addDays(todayInOrg(), CONSENT_EXPIRY_WARNING_DAYS - 1));
    const fine = await admit(db, { workerId: chwId, actorId: chwId });
    await consent(fine, addDays(todayInOrg(), CONSENT_EXPIRY_WARNING_DAYS + 30));

    const data = await summary();
    // Which forms every client must sign is still open (M15), so having
    // none of a kind isn't a finding.
    expect(findingsFor(data, none.participantId)).toEqual([]);
    expect(findingsFor(data, expired.participantId)).toContain("consent_expired");
    expect(findingsFor(data, soon.participantId)).toContain("consent_expiring");
    expect(findingsFor(data, soon.participantId)).not.toContain("consent_expired");
    expect(findingsFor(data, fine.participantId)).not.toContain("consent_expired");
    expect(findingsFor(data, fine.participantId)).not.toContain("consent_expiring");
  });

  it("checks each kind of consent on its own, and only the newest of a kind", async () => {
    const release = await admit(db, { workerId: chwId, actorId: chwId });
    await consent(release, addDays(todayInOrg(), 200));
    await consent(release, isoDaysAgo(3), "release_of_information");
    const resigned = await admit(db, { workerId: chwId, actorId: chwId });
    await consent(resigned, isoDaysAgo(3));
    await consent(resigned, addDays(todayInOrg(), 200));
    const revoked = await admit(db, { workerId: chwId, actorId: chwId });
    await consent(revoked, isoDaysAgo(3), "general_services", new Date());

    const data = await summary();
    const finding = data.clients
      .find((c) => c.participantId === release.participantId)
      ?.findings.find((f) => f.issue === "consent_expired");
    expect(finding?.detail).toBe(`Release of information, ran out ${isoDaysAgo(3)}`);
    expect(findingsFor(data, resigned.participantId)).not.toContain("consent_expired");
    // A revocation is somebody's decision, not a lapse to chase.
    expect(findingsFor(data, revoked.participantId)).not.toContain("consent_expired");
  });

  it("uses the record's own care plan and missed-contact rules", async () => {
    const late = await admit(db, { workerId: chwId, actorId: chwId, startDate: isoDaysAgo(40) });
    const onTime = await admit(db, { workerId: chwId, actorId: chwId, startDate: isoDaysAgo(5) });
    const missed = await admit(db, { workerId: chwId, actorId: chwId });
    await contacts(db, { ...missed, authorId: chwId }, ["no_contact", "no_contact", "no_contact"]);

    const data = await summary();
    expect(findingsFor(data, late.participantId)).toContain("care_plan_overdue");
    expect(findingsFor(data, onTime.participantId)).not.toContain("care_plan_overdue");
    expect(findingsFor(data, missed.participantId)).toContain("no_contact");
    expect(findingsFor(data, onTime.participantId)).not.toContain("no_contact");
  });

  it("lists notes that have waited too long for sign-off, not ones written this week", async () => {
    const waited = await admit(db, { workerId: chwId, actorId: chwId });
    const fresh = await admit(db, { workerId: chwId, actorId: chwId });
    const old = new Date(Date.now() - (NOTE_REVIEW_LATE_DAYS + 2) * 86_400_000);
    await db.insert(notes).values({ ...waited, authorId: chwId, contactResult: "contacted", body: "Old note", createdAt: old });
    await db.insert(notes).values({ ...fresh, authorId: chwId, contactResult: "contacted", body: "New note" });

    const data = await summary();
    expect(findingsFor(data, waited.participantId)).toContain("note_review_late");
    expect(findingsFor(data, fresh.participantId)).not.toContain("note_review_late");
  });

  it("counts each case manager's clients, including a clean caseload", async () => {
    const worker = await staff(db, "community_health_worker");
    const a = await admit(db, { workerId: worker.id, actorId: worker.id });
    await consent(a, addDays(todayInOrg(), 200));
    const b = await admit(db, { workerId: worker.id, actorId: worker.id });
    await consent(b, isoDaysAgo(2));

    const row = (await summary()).caseManagers.find((m) => m.workerId === worker.id);
    expect(row).toMatchObject({ caseload: 2, clientsWithFindings: 1 });
    expect(row!.counts.consent_expired).toBe(1);
    expect(findingsFor(await summary(), b.participantId)).toContain("consent_expired");
  });

  // Holding compliance.view doesn't widen what somebody can see.
  it("shows somebody without read-all only their own clients", async () => {
    const lead = await staffWith(db, ["participants.read.own", "notes.write", "compliance.view"]);
    const mine = await admit(db, { workerId: lead.id, actorId: lead.id });
    const theirs = await admit(db, { workerId: chwId, actorId: chwId });
    // Both with a finding, so only the scope can keep theirs off the list.
    await consent(mine, isoDaysAgo(1));
    await consent(theirs, isoDaysAgo(1));

    const data = await summary(await signIn(app, lead.email));
    const ids = data.clients.map((c) => c.participantId);
    expect(ids).toContain(mine.participantId);
    expect(ids).not.toContain(theirs.participantId);
    expect(data.caseManagers.map((m) => m.workerId)).toEqual([lead.id]);
  });
});

describe("Access review on the staff screen", () => {
  it("shows when each person last signed in, and nothing for someone who never has", async () => {
    const admin = await signIn(app, (await staff(db, "system_administrator")).email);
    const signedIn = await staff(db, "community_health_worker");
    await signIn(app, signedIn.email);
    const never = await staff(db, "community_health_worker");

    const res = await admin.get("/api/admin/users");
    expect(res.status).toBe(200);
    const row = (id: string) => res.body.find((u: { id: string }) => u.id === id);
    expect(todayInOrg(new Date(row(signedIn.id).lastSignedInAt))).toBe(todayInOrg());
    expect(row(never.id).lastSignedInAt).toBeNull();
  });
});
