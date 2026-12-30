import { describe, it, expect } from "vitest";
import {
  COVERAGE_ITEMS,
  filterReport,
  gapsInArea,
  REPORT_QUESTIONS,
  REPORT_TOPICS,
  tally,
  type CarePlanCoverage,
  type CheckResult,
  type ContactActivity,
  type OutreachMethod,
  type ReportClient,
} from "@nmbm/shared";
import { addMonths, checkClient, type CheckRules, type ClientFacts } from "../src/modules/compliance/checks.js";

/* ------------------------------------------------------------------ *
 * What each of the compliance report's questions decides, no database.
 * One client whose record has everything, then one thing changed at a
 * time: so a failure names the rule that broke.
 * ------------------------------------------------------------------ */

const today = "2026-12-01";
const enrolled = "2026-08-01"; // 60 days is 2026-09-30, 30 is 2026-08-31
const rules: CheckRules = { today, reassessmentDays: 180, setUp: new Set(REPORT_TOPICS) };

type Note = ClientFacts["notes"][number];
const note = (serviceDate: string, activities: ContactActivity[] = [], extra: Partial<Note> = {}): Note => {
  const details = "details" in extra ? extra.details! : ({ time: "10:00", method: "phone", activities, attendees: activities.includes("case_conference") ? "Dr. Lee" : null } as Note["details"]);
  return { serviceDate, reached: true, goalId: "g1", method: details?.method ?? null, hasSessionTime: false, ...extra, details };
};
const all = (mark: "yes" | "not_needed" = "yes") => Object.fromEntries(COVERAGE_ITEMS.map((k) => [k, mark])) as CarePlanCoverage;

const complete: ClientFacts = {
  workerId: "w1",
  stayStart: "2026-07-20",
  enrollment: { population: "homelessness", enrollmentDate: enrolled, planNotifiedOn: "2026-08-10" },
  ended: [],
  referral: { fromPlan: true, receivedDate: "2026-07-10", hasTime: true, planReferralDate: "2026-07-01", planAssignedDate: "2026-07-08", planFeed: "monthly" },
  attempts: [
    { day: "2026-07-11", method: "phone", reached: false },
    { day: "2026-07-13", method: "in_person", reached: true },
  ],
  notes: [note("2026-11-20", ["case_conference", "health_coaching", "provider_contact"])],
  plan: { firstApprovedOn: "2026-09-01", coverage: all(), shares: [{ recipients: ["health_plan"] }], goals: [{ id: "g1", createdOn: "2026-08-15", closed: false }] },
  referralsOut: [{ status: "completed", day: "2026-09-01", longTerm: true }],
  assessments: ["2026-08-20"],
  screenings: ["2026-08-20"],
  answers: { long_term_services: "answered", other_programs: "answered", successes: "answered", strengths: "answered" },
  hasAppointment: false,
  hasRide: false,
  primaryCare: true,
  support: { people: [{ releaseCurrent: true }], none: false },
};
const outsideEcm: ClientFacts = { ...complete, enrollment: null, referral: null, attempts: [] };

const check = (no: number, change: Partial<ClientFacts> = {}, r: Partial<CheckRules> = {}) => checkClient({ ...complete, ...change }, { ...rules, ...r })[no]!;
const result = (no: number, change: Partial<ClientFacts> = {}, r: Partial<CheckRules> = {}) => check(no, change, r).result;
const plan = (change: Partial<NonNullable<ClientFacts["plan"]>>) => ({ plan: { ...complete.plan!, ...change } });
const referral = (change: Partial<NonNullable<ClientFacts["referral"]>>) => ({ referral: { ...complete.referral!, ...change } });
const enrollment = (change: Partial<NonNullable<ClientFacts["enrollment"]>>) => ({ enrollment: { ...complete.enrollment!, ...change } });
// Enrolled 10 days ago: nothing with a deadline is late.
const recent = { ...enrollment({ enrollmentDate: "2026-11-21", planNotifiedOn: null }), ...referral({ receivedDate: "2026-11-10", planReferralDate: "2026-11-05", planAssignedDate: "2026-11-09" }) };

describe("the whole list", () => {
  it("answers all 37, and a complete record meets every one it checks", () => {
    const checks = checkClient(complete, rules);
    expect(Object.keys(checks)).toHaveLength(37);
    for (const q of REPORT_QUESTIONS) expect([q.no, checks[q.no]!.result]).toEqual([q.no, q.notChecked ? "not_checked" : "met"]);
  });

  it("leaves what depends on ECM out for a client who isn't in it, and checks the rest", () => {
    const checks = checkClient(outsideEcm, rules);
    const na = REPORT_QUESTIONS.filter((q) => checks[q.no]!.result === "na").map((q) => q.no);
    expect(na).toEqual([1, 2, 3, 4, 5, 12, 13, 15, 16, 21, 22, 23, 24, 25, 26, 28, 29, 35]);
  });

  it("asks the referral's own questions of anyone a plan referred", () => {
    const checks = checkClient({ ...outsideEcm, ...referral({ hasTime: false }) }, rules);
    expect(checks[1]!.result).toBe("not_met");
    expect(checks[3]!.result).toBe("met");
    expect(checks[4]!.result).toBe("na");
    expect(checkClient({ ...outsideEcm, ...referral({ fromPlan: false }) }, rules)[1]!.result).toBe("na");
  });

  it("calls nothing late that's still inside its time", () => {
    const fresh: ClientFacts = {
      ...complete,
      ...recent,
      notes: [],
      plan: null,
      referralsOut: [],
      assessments: [],
      screenings: [],
      answers: { long_term_services: "none", other_programs: "none", successes: "none", strengths: "none" },
      primaryCare: false,
      support: { people: [], none: false },
    };
    const checks = checkClient(fresh, rules);
    for (const no of [4, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25, 26, 27, 28, 29, 34, 35, 36]) {
      expect([no, checks[no]!.result, checks[no]!.why]).toEqual([no, "na", expect.stringMatching(/^Due by 20/)]);
    }
    // Half done is still on its way, not partly met.
    for (const [no, half] of [[16, { answers: { ...complete.answers, long_term_services: "some" as const } }], [23, plan({ firstApprovedOn: null })], [25, { primaryCare: false }]] as const) {
      expect([no, result(no, { ...recent, ...half })]).toEqual([no, "na"]);
    }
    // The day it's due is still in time; the day after isn't.
    expect(checkClient(fresh, { ...rules, today: "2027-01-20" })[14]!.result).toBe("na");
    expect(checkClient(fresh, { ...rules, today: "2027-01-21" })[14]!.result).toBe("not_met");
  });

  it("doesn't check a topic nobody has pointed at a form", () => {
    const none = checkClient(complete, { ...rules, setUp: new Set() });
    const unchecked = REPORT_QUESTIONS.filter((q) => !q.notChecked && none[q.no]!.result === "not_checked").map((q) => q.no);
    expect(unchecked).toEqual([12, 13, 16, 22, 23, 28, 35]);
  });
});

describe("outreach and communication", () => {
  it("1 and 3: the referral's time, and the plan's five business days", () => {
    expect(result(1, { referral: null })).toBe("not_met");
    expect(result(1, referral({ hasTime: false }))).toBe("not_met");
    // July 1 to 8, 2026 is five business days; the 9th is six.
    expect(result(3, referral({ planAssignedDate: "2026-07-09" }))).toBe("not_met");
    expect(check(3, referral({ planAssignedDate: null }))).toMatchObject({ result: "not_met", why: "The plan's assignment date isn't on the referral" });
  });

  it("2: a population of focus on the enrollment", () => {
    expect(result(2, enrollment({ population: null }))).toBe("not_met");
  });

  it("4: enrolled, and the plan told, in three months of the plan's referral", () => {
    expect(result(4, enrollment({ planNotifiedOn: "2026-10-01" }))).toBe("met");
    expect(result(4, enrollment({ planNotifiedOn: "2026-10-02" }))).toBe("not_met");
    // Told ahead of an enrollment that was itself late.
    expect(result(4, enrollment({ enrollmentDate: "2026-10-02", planNotifiedOn: "2026-09-30" }))).toBe("not_met");
    expect(result(4, enrollment({ planNotifiedOn: null }))).toBe("not_met");
    expect(result(4, enrollment({ enrollmentDate: "2026-10-02", planNotifiedOn: "2026-10-02" }))).toBe("not_met");
    // Counted from the day NMBM got it when the plan gave no date.
    expect(result(4, { ...enrollment({ planNotifiedOn: "2026-10-05" }), ...referral({ planReferralDate: null }) })).toBe("met");
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
  });

  it("5: two attempts in each whole period until they're reached, more than one way", () => {
    const tries = (...days: [string, OutreachMethod, boolean][]) => days.map(([day, method, reached]) => ({ day, method, reached }));
    const waiting = { ...enrollment({ enrollmentDate: "2026-09-20" }), notes: [] };
    const good = tries(["2026-07-11", "phone", false], ["2026-07-20", "text", false], ["2026-08-12", "phone", false], ["2026-08-20", "mail", false], ["2026-09-15", "in_person", true]);
    expect(result(5, { ...waiting, attempts: good })).toBe("met");
    // One in the second 30 days.
    expect(result(5, { ...waiting, attempts: good.filter((t) => t.day !== "2026-08-20") })).toBe("partly");
    // The same count, for a plan that sends referrals daily: every 7 days.
    expect(result(5, { ...waiting, ...referral({ planFeed: "daily" }), attempts: good })).toBe("partly");
    expect(result(5, { ...waiting, attempts: good.map((t) => ({ ...t, method: "phone" as const })) })).toBe("partly");
    expect(result(5, { ...waiting, attempts: [] })).toBe("not_met");
    // Reached the first time: nothing more was owed.
    expect(result(5, { ...waiting, attempts: tries(["2026-07-12", "phone", true]) })).toBe("met");
    // What came after they were reached makes up for nothing before it.
    expect(result(5, { ...waiting, attempts: [...tries(["2026-09-15", "in_person", true], ["2026-09-16", "phone", true])] })).toBe("partly");
    // Nor does another way of trying, once they'd enrolled.
    const byPhone = good.slice(0, 4).map((t) => ({ ...t, method: "phone" as const }));
    expect(result(5, { ...waiting, attempts: [...byPhone, ...tries(["2026-09-25", "in_person", false])] })).toBe("partly");
    // Not reached, and the first 30 days aren't over.
    expect(result(5, { enrollment: null, ...referral({ receivedDate: "2026-11-20" }), attempts: [], notes: [] })).toBe("na");
    // A contact note counts, like the 72 hours.
    expect(result(5, { ...waiting, attempts: [], notes: [note("2026-07-15")] })).toBe("met");
  });

  it("6: a case manager", () => {
    expect(result(6, { workerId: null })).toBe("not_met");
  });
});

describe("assessment and care plan", () => {
  it("12 and 13: completed inside 60 and 30 days, and late stays late", () => {
    expect(result(12, { assessments: ["2026-09-30"] })).toBe("met");
    expect(check(12, { assessments: ["2026-10-01"] })).toEqual({ result: "not_met", why: "Assessment completed 2026-10-01, after 2026-09-30" });
    expect(result(12, { assessments: [] })).toBe("not_met");
    expect(result(13, { screenings: ["2026-08-31"] })).toBe("met");
    expect(result(13, { screenings: ["2026-09-01"] })).toBe("not_met");
    // Done late once doesn't undo it having been done in time.
    expect(result(12, { assessments: ["2026-11-01", "2026-08-20"] })).toBe("met");
  });

  it("14: first approved in 60 days, from the stay's first day outside ECM", () => {
    expect(result(14, plan({ firstApprovedOn: "2026-09-30" }))).toBe("met");
    expect(result(14, plan({ firstApprovedOn: "2026-10-01" }))).toBe("not_met");
    expect(result(14, plan({ firstApprovedOn: null }))).toBe("not_met");
    // 60 days from 2026-07-20 is 2026-09-18.
    expect(checkClient({ ...outsideEcm, ...plan({ firstApprovedOn: "2026-09-18" }) }, rules)[14]!.result).toBe("met");
    expect(checkClient({ ...outsideEcm, ...plan({ firstApprovedOn: "2026-09-19" }) }, rules)[14]!.result).toBe("not_met");
  });

  it("15: shared with the plan or the care team, not only the client", () => {
    expect(result(15, plan({ shares: [{ recipients: ["client_family"] }] }))).toBe("not_met");
    expect(result(15, plan({ shares: [{ recipients: ["client_family"] }, { recipients: ["care_team"] }] }))).toBe("met");
    expect(result(15, plan({ shares: [] }))).toBe("not_met");
  });

  it("16: the questions answered, and a referral when the plan covers it", () => {
    const answers = (long_term_services: "answered" | "some" | "none") => ({ answers: { ...complete.answers, long_term_services } });
    expect(result(16, answers("some"))).toBe("partly");
    expect(result(16, answers("none"))).toBe("not_met");
    expect(check(16, { referralsOut: [] })).toMatchObject({ result: "partly", fix: "referrals" });
    expect(result(16, { referralsOut: [{ status: "withdrawn", day: "2026-09-01", longTerm: true }] })).toBe("partly");
    expect(result(16, { referralsOut: [], ...plan({ coverage: all("not_needed") }) })).toBe("met");
  });

  it("17 to 19: every area marked, one way or the other, and the unmarked ones named", () => {
    const without = (...keys: (typeof COVERAGE_ITEMS)[number][]) => plan({ coverage: Object.fromEntries(Object.entries(all("not_needed")).filter(([k]) => !keys.includes(k as never))) });
    for (const no of [17, 18, 19]) expect(result(no, without())).toBe("met");
    expect(check(17, without("mental_health", "oral_health")).why).toBe("Mental health and oral health not marked on the care plan");
    expect(result(18, without("mental_health"))).toBe("met");
    expect(result(18, without("palliative_care"))).toBe("not_met");
    expect(result(19, without("case_conferences"))).toBe("not_met");
    expect(result(17, { plan: null })).toBe("not_met");
  });

  it("20: an outcome on every referral out once it's two weeks old", () => {
    const sent = (day: string, status = "sent") => ({ referralsOut: [{ status, day, longTerm: false }] });
    expect(result(20, sent("2026-11-16"))).toBe("not_met");
    expect(result(20, sent("2026-11-17"))).toBe("na");
    expect(result(20, sent("2026-11-16", "accepted"))).toBe("not_met");
    expect(result(20, sent("2026-11-16", "declined"))).toBe("met");
  });

  it("21: recent contacts each name a goal, from when the plan had one", () => {
    expect(result(21, { notes: [note("2026-11-20"), note("2026-11-21", [], { goalId: null })] })).toBe("not_met");
    // A missed contact, one before the first goal and one 91 days back don't count.
    const outside = [note("2026-11-21", [], { goalId: null, reached: false }), note("2026-08-31", [], { goalId: null })];
    expect(result(21, { notes: [note("2026-11-20"), ...outside] })).toBe("met");
    expect(result(21, { ...plan({ goals: [{ id: "g1", createdOn: "2026-11-15", closed: false }] }), notes: [note("2026-11-14", [], { goalId: null }), note("2026-11-20")] })).toBe("met");
    expect(result(21, { notes: [] })).toBe("na");
    expect(result(21, plan({ goals: [] }))).toBe("not_met");
  });

  it("22: other programs asked about, and the plan told when ECM ended", () => {
    const asked = (other_programs: "answered" | "none") => ({ answers: { ...complete.answers, other_programs } });
    const ended = (endNotifiedOn: string | null) => ({ ended: [{ endNotifiedOn }] });
    expect(result(22, asked("none"))).toBe("not_met");
    expect(check(22, ended(null))).toMatchObject({ result: "partly", fix: "case" });
    expect(result(22, ended("2026-10-01"))).toBe("met");
    expect(result(22, { ...asked("none"), ...ended("2026-10-01") })).toBe("partly");
    expect(result(22, { ...asked("none"), ...ended(null) })).toBe("not_met");
    // Left ECM and still a client: it's still asked.
    expect(result(22, { enrollment: null, ...ended(null) })).toBe("partly");
  });

  it("23: reassessed when it's due, and the plan signed off", () => {
    // 180 days after 2026-06-04 is 2026-12-01.
    expect(result(23, { assessments: ["2026-06-04"] })).toBe("met");
    expect(check(23, { assessments: ["2026-06-03"] })).toMatchObject({ result: "partly", why: "Reassessment was due 2026-11-30", fix: "forms" });
    expect(result(23, { assessments: ["2026-06-03"] }, { reassessmentDays: 365 })).toBe("met");
    expect(result(23, { assessments: ["2026-01-01", "2026-08-20"] })).toBe("met");
    expect(check(23, plan({ firstApprovedOn: null }))).toMatchObject({ result: "partly", fix: "care-plan" });
    expect(result(23, { assessments: [], ...plan({ firstApprovedOn: null }) })).toBe("not_met");
  });
});

describe("care coordination and health promotion", () => {
  it("24: a case conference note that says who was there", () => {
    expect(result(24, { notes: [note("2026-11-20")] })).toBe("not_met");
    expect(result(24, { notes: [note("2026-11-20", ["case_conference"], { reached: false })] })).toBe("not_met");
  });

  it("25: a primary care provider, and contact with the team in 90 days", () => {
    expect(result(25, { primaryCare: false })).toBe("partly");
    expect(result(25, { notes: [note("2026-09-01", ["provider_contact"])] })).toBe("partly");
    expect(result(25, { notes: [note("2026-09-02", ["provider_contact"])] })).toBe("met");
    expect(result(25, { notes: [], primaryCare: false })).toBe("not_met");
  });

  it("26: each practical support given or marked, reading rides and appointments too", () => {
    const bare = plan({ coverage: { accompaniment: "not_needed", barriers: "yes" } });
    const given = { ...bare, notes: [note("2026-11-20", ["medication_review"])] };
    expect(check(26, given)).toMatchObject({ result: "partly", why: "Scheduling appointments and transportation not given, offered or marked not needed" });
    expect(result(26, { ...given, hasRide: true })).toBe("partly");
    expect(result(26, { ...given, hasRide: true, hasAppointment: true })).toBe("met");
    expect(result(26, { ...plan({ coverage: {} }), notes: [] })).toBe("not_met");
  });

  it("27: a goal closed, or a contact linked to one", () => {
    expect(result(27, { notes: [note("2026-11-20", [], { goalId: null })] })).toBe("not_met");
    expect(result(27, { notes: [note("2026-11-20", [], { reached: false })] })).toBe("not_met");
    expect(result(27, { notes: [], ...plan({ goals: [{ id: "g1", createdOn: "2026-08-15", closed: true }] }) })).toBe("met");
  });

  it("28 and 35: every one of the questions, not some", () => {
    for (const [no, topic] of [[28, "successes"], [35, "strengths"]] as const) {
      expect(result(no, { answers: { ...complete.answers, [topic]: "some" } })).toBe("not_met");
      expect(result(no, { answers: { ...complete.answers, [topic]: "none" } })).toBe("not_met");
    }
  });

  it("29: coaching with a time and a method, a clinical note's session time included", () => {
    const coaching = (time: string | null, method: OutreachMethod | null, hasSessionTime = false) => ({
      notes: [note("2026-11-20", ["health_coaching"], { hasSessionTime, details: { time, method, activities: ["health_coaching"], attendees: null } })],
    });
    expect(result(29, coaching("10:00", "phone"))).toBe("met");
    expect(result(29, coaching(null, "phone"))).toBe("not_met");
    expect(result(29, coaching(null, "phone", true))).toBe("met");
    expect(result(29, coaching("10:00", null))).toBe("not_met");
  });
});

describe("family and community", () => {
  it("34: somebody with a current release, or none marked", () => {
    const people = (...releases: (boolean | null)[]) => ({ support: { people: releases.map((releaseCurrent) => ({ releaseCurrent })), none: false } });
    expect(result(34, people(null))).toBe("not_met");
    expect(check(34, people(false)).why).toMatch(/run out/);
    expect(result(34, people(false, true))).toBe("met");
    expect(result(34, people())).toBe("not_met");
    expect(result(34, { support: { people: [], none: true } })).toBe("met");
  });

  it("36: referred out, not counting one taken back", () => {
    expect(result(36, { referralsOut: [] })).toBe("not_met");
    expect(result(36, { referralsOut: [{ status: "withdrawn", day: "2026-09-01", longTerm: false }] })).toBe("not_met");
  });

  it("37: accepted referrals finished once they're two weeks old", () => {
    const one = (status: string, day: string) => ({ referralsOut: [{ status, day, longTerm: false }] });
    expect(result(37, one("accepted", "2026-11-16"))).toBe("not_met");
    expect(result(37, one("accepted", "2026-11-17"))).toBe("na");
    expect(result(37, one("completed", "2026-11-30"))).toBe("met");
    expect(result(37, one("declined", "2026-09-01"))).toBe("na");
  });
});

describe("adding it up", () => {
  const of = (...results: CheckResult[]) => tally(results.map((r) => ({ result: r, why: null })));
  it("scores 2, 1 and 0, leaving out what doesn't apply, and never rounds a gap away", () => {
    expect(of("met", "partly", "not_met").percent).toBe(50);
    expect(of("met", "na", "not_checked").percent).toBe(100);
    expect(of("na").percent).toBeNull();
    expect(of(...Array<CheckResult>(499).fill("met"), "partly").percent).toBe(99);
  });

  const client = (id: string, extra: Partial<ReportClient>, checks = checkClient(complete, rules)): ReportClient => ({
    participantId: id, clientId: id, firstName: "A", lastName: "B", workerId: "w1", workerName: "W", payer: "kaiser", tags: [], inEcm: true, checks, ...extra,
  });
  it("filters by case manager, plan, tag and ECM together", () => {
    const list = [
      client("1", { tags: [{ id: "t", label: "T" }] }),
      client("2", { workerId: null, workerName: null }),
      client("3", { payer: "molina" }),
      client("4", { inEcm: false }),
    ];
    const ids = (f: Parameters<typeof filterReport>[1]) => filterReport(list, f).map((c) => c.participantId);
    expect(ids({})).toEqual(["1", "2", "3", "4"]);
    expect(ids({ worker: "unassigned" })).toEqual(["2"]);
    expect(ids({ worker: "w1", payer: "kaiser", ecm: "only" })).toEqual(["1"]);
    expect(ids({ tag: "t" })).toEqual(["1"]);
  });

  it("lists an area's questions with gaps only, the lowest score first", () => {
    const list = [client("1", {}), client("2", {}, checkClient({ ...complete, workerId: null }, rules)), client("3", {}, checkClient({ ...complete, workerId: null, ...enrollment({ population: null }) }, rules))];
    expect(gapsInArea(list, "outreach").map((g) => [g.question.no, g.tally.percent])).toEqual([[6, 33], [2, 66]]);
    expect(gapsInArea(list, "community")).toEqual([]);
  });
});
