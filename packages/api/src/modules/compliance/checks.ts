import {
  addDays,
  businessDaysBetween,
  CONTACT_ACTIVITIES,
  COVERAGE_LABELS,
  PRACTICAL_SUPPORTS,
  REFERRAL_FOLLOW_UP_DAYS,
  REPORT_QUESTIONS,
  todayInOrg,
  type CarePlanArea,
  type CarePlanCoverage,
  type CarePlanRecipient,
  type NoteContactDetails,
  type OutreachMethod,
  type PlanFeed,
  type ReportCheck,
  type ReportFix,
  type ReportTopic,
} from "@nmbm/shared";

/* ------------------------------------------------------------------ *
 * What the compliance report decides, one function per question. Pure:
 * the facts come in, a result comes out, and nothing here reads the
 * database (report.ts does that).
 *
 * Three rules run through all of them:
 *
 * - Something still inside its time isn't a gap. It's N/A, saying when
 *   it's due. What the plans give no deadline of its own is due with the
 *   care plan, 60 days after enrollment.
 * - What depends on being in ECM is N/A for a client who isn't.
 * - A question nobody has pointed at one of NMBM's own forms isn't
 *   checked, rather than failed by everyone.
 * ------------------------------------------------------------------ */

export const ASSESSMENT_DAYS = 60;
export const SCREENING_DAYS = 30;
export const RECENT_DAYS = 90;
const ENROLL_MONTHS = 3;

/** How a form topic stands for one client. */
export type AnswerState = "answered" | "some" | "none";

export type ClientFacts = {
  workerId: string | null;
  stayStart: string;
  /** The ECM enrollment covering today. */
  enrollment: { population: string | null; enrollmentDate: string; planNotifiedOn: string | null } | null;
  /** ECM enrollments on this stay that have ended. */
  ended: { endNotifiedOn: string | null }[];
  /** The referral this stay came from. */
  referral: {
    fromPlan: boolean;
    receivedDate: string;
    hasTime: boolean;
    planReferralDate: string | null;
    planAssignedDate: string | null;
    planFeed: PlanFeed | null;
  } | null;
  /** Attempts logged on that referral. */
  attempts: { day: string; method: OutreachMethod; reached: boolean }[];
  /** Every contact note on the stay. */
  notes: { serviceDate: string; reached: boolean; goalId: string | null; details: NoteContactDetails | null; method: OutreachMethod | "video" | null; hasSessionTime: boolean }[];
  plan: {
    firstApprovedOn: string | null;
    coverage: CarePlanCoverage;
    shares: { recipients: CarePlanRecipient[] }[];
    goals: { id: string; createdOn: string; closed: boolean }[];
  } | null;
  referralsOut: { status: string; day: string; longTerm: boolean }[];
  /** Days the ECM assessment and the preventive screening were completed. */
  assessments: string[];
  screenings: string[];
  answers: Record<"long_term_services" | "other_programs" | "successes" | "strengths", AnswerState>;
  hasAppointment: boolean;
  hasRide: boolean;
  primaryCare: boolean;
  support: { people: { releaseCurrent: boolean | null }[]; none: boolean };
};

export type CheckRules = {
  today: string;
  reassessmentDays: number;
  /** Topics somebody has pointed at a form, question or service. */
  setUp: ReadonlySet<ReportTopic>;
};

const met: ReportCheck = { result: "met", why: null };
const na = (why: string): ReportCheck => ({ result: "na", why });
const gap = (why: string): ReportCheck => ({ result: "not_met", why });
const partly = (why: string): ReportCheck => ({ result: "partly", why });
const notChecked = (why: string): ReportCheck => ({ result: "not_checked", why });

const NOT_IN_ECM = na("Not enrolled in ECM");
const SETTINGS = notChecked("Nobody has chosen which form answers this, in Settings");
const HOSPITAL = notChecked("Hospital stays and releases aren't on the record yet");

const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// "2026-11-30" and 3 is the last of February: a date that doesn't exist
// isn't rolled into the next month.
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

export function checkClient(f: ClientFacts, rules: CheckRules): Record<number, ReportCheck> {
  const { today } = rules;
  const inEcm = f.enrollment !== null;
  // Where the clocks run from: the ECM enrollment, or for somebody who
  // isn't in ECM the day their stay began.
  const start = f.enrollment?.enrollmentDate ?? f.stayStart;
  const due = addDays(start, ASSESSMENT_DAYS);
  // Missing, but not late until `by` has passed.
  const missing = (why: string, by = due): ReportCheck => (today <= by ? na(`Due by ${by}`) : gap(why));
  // The same where some of it is there.
  const some = (why: string, by = due, fix?: ReportFix): ReportCheck =>
    today <= by ? na(`Due by ${by}`) : { ...partly(why), ...(fix && { fix }) };
  const ecmOnly = (check: () => ReportCheck) => (inEcm ? check() : NOT_IN_ECM);
  const fromForm = (topic: ReportTopic, check: () => ReportCheck) =>
    ecmOnly(() => (rules.setUp.has(topic) ? check() : SETTINGS));

  // The referral's own questions: the plans ask them of whoever they sent,
  // and of anyone in ECM, who can only have come from one.
  const referred = (check: (r: NonNullable<ClientFacts["referral"]>) => ReportCheck): ReportCheck => {
    if (!inEcm && !f.referral?.fromPlan) return na("Not referred by a health plan");
    return f.referral ? check(f.referral) : gap("No referral on the record for this stay");
  };

  const reached = f.notes.filter((n) => n.reached);
  const since = (day: string) => reached.filter((n) => n.serviceDate >= day);
  const did = (activity: (typeof CONTACT_ACTIVITIES)[number], notes = reached) =>
    notes.filter((n) => n.details?.activities.includes(activity));

  /** Completed within so many days of enrolling; done late stays late. */
  const doneBy = (days: string[], limit: number, what: string): ReportCheck => {
    const by = addDays(start, limit);
    // On this stay, so one done before the enrollment counts.
    const first = [...days].sort()[0];
    if (!first) return missing(`No ${what} completed. It was due ${by}`, by);
    return first <= by ? met : gap(`${capital(what)} completed ${first}, after ${by}`);
  };

  const covered = (areas: readonly CarePlanArea[]): ReportCheck => {
    const blank = areas.filter((a) => !f.plan?.coverage[a]).map((a) => COVERAGE_LABELS[a]);
    if (blank.length === 0) return met;
    if (!f.plan) return missing("No care plan");
    return missing(`${capital(list(blank.map(lower)))} not marked on the care plan`);
  };

  const answered = (state: AnswerState, allowsPart: boolean): ReportCheck => {
    if (state === "answered") return met;
    if (state === "none") return missing("Not answered on a completed form");
    return allowsPart ? some("Some of the questions weren't answered") : missing("Some of the questions weren't answered");
  };

  // One taken back was never made, as far as the client is concerned.
  const made = f.referralsOut.filter((r) => r.status !== "withdrawn");
  const overdueReferral = (r: ClientFacts["referralsOut"][number]) => r.day < addDays(today, -REFERRAL_FOLLOW_UP_DAYS);

  const checks: Record<number, () => ReportCheck> = {
    1: () => referred((r) => (r.hasTime ? met : gap("The referral has a date but no time"))),
    2: () => ecmOnly(() => (f.enrollment!.population ? met : gap("No population of focus on the ECM enrollment"))),
    3: () =>
      referred((r) => {
        if (!r.planReferralDate || !r.planAssignedDate) {
          const blank = [!r.planReferralDate && "referral date", !r.planAssignedDate && "assignment date"].filter((x): x is string => !!x);
          return gap(`The plan's ${list(blank)} ${blank.length === 1 ? "isn't" : "aren't"} on the referral`);
        }
        const days = businessDaysBetween(r.planReferralDate, r.planAssignedDate);
        return days <= 5 ? met : gap(`The plan took ${days} business days to assign them`);
      }),
    4: () =>
      ecmOnly(() =>
        referred((r) => {
          const by = addMonths(r.planReferralDate ?? r.receivedDate, ENROLL_MONTHS);
          const { enrollmentDate, planNotifiedOn } = f.enrollment!;
          if (enrollmentDate > by) return gap(`Enrolled ${enrollmentDate}, after ${by}`);
          if (!planNotifiedOn) return missing("No date the plan was told they enrolled", by);
          return planNotifiedOn <= by ? met : gap(`The plan was told ${planNotifiedOn}, after ${by}`);
        }),
      ),
    5: () => referred((r) => outreachCheck(f, r, today)),
    6: () => (f.workerId ? met : gap("No case manager")),
    12: () => fromForm("ecm_assessment", () => doneBy(f.assessments, ASSESSMENT_DAYS, "assessment")),
    13: () => fromForm("preventive_screening", () => doneBy(f.screenings, SCREENING_DAYS, "screening")),
    14: () => {
      const approved = f.plan?.firstApprovedOn;
      if (!approved) return missing(`${f.plan ? "The care plan hasn't been approved" : "No care plan"}. It was due ${due}`);
      return approved <= due ? met : gap(`Care plan first approved ${approved}, after ${due}`);
    },
    15: () =>
      ecmOnly(() => {
        const shares = f.plan?.shares ?? [];
        if (shares.some((s) => s.recipients.some((r) => r === "health_plan" || r === "primary_care" || r === "care_team"))) return met;
        if (!f.plan) return missing("No care plan to share");
        return missing(shares.length > 0 ? "Not shared with the health plan or care team" : "No date the care plan was shared");
      }),
    16: () =>
      fromForm("long_term_services", () => {
        const state = answered(f.answers.long_term_services, true);
        if (state.result !== "met" || f.plan?.coverage.long_term_services !== "yes") return state;
        if (made.some((r) => r.longTerm)) return met;
        return some("Answered, and the care plan covers long-term services, but there's no referral for them", due, "referrals");
      }),
    17: () => covered(["physical_health", "mental_health", "oral_health"]),
    18: () => covered(["substance_use", "long_term_services", "palliative_care"]),
    19: () => covered(["social_supports", "social_needs", "case_conferences"]),
    20: () => {
      const old = f.referralsOut.filter(overdueReferral);
      if (old.length === 0) return na(`No referral out older than ${REFERRAL_FOLLOW_UP_DAYS} days`);
      const open = old.filter((r) => r.status === "sent" || r.status === "accepted").length;
      return open === 0 ? met : gap(`${open} of ${old.length} referrals out ${open === 1 ? "has" : "have"} no outcome`);
    },
    21: () =>
      ecmOnly(() => {
        const goals = f.plan?.goals ?? [];
        // Nothing to link to until the plan has a goal.
        if (goals.length === 0) return missing(f.plan ? "The care plan has no goals to link contacts to" : "No care plan to link contacts to");
        const firstGoal = goals.map((g) => g.createdOn).sort()[0]!;
        const from = [start, firstGoal, addDays(today, -RECENT_DAYS)].sort().at(-1)!;
        const contacts = since(from);
        if (contacts.length === 0) return na(`No contacts since ${from}`);
        const unlinked = contacts.filter((n) => !n.goalId).length;
        return unlinked === 0 ? met : gap(`${unlinked} of ${contacts.length} contacts since ${from} ${unlinked === 1 ? "names" : "name"} no goal`);
      }),
    22: () => {
      if (!inEcm && f.ended.length === 0) return NOT_IN_ECM;
      if (!rules.setUp.has("other_programs")) return SETTINGS;
      const asked = f.answers.other_programs === "answered";
      const notAsked = "The question about other programs isn't answered";
      if (f.ended.length === 0) return asked ? met : missing(notAsked);
      // Once ECM has ended there are two halves, and the plan being told is
      // owed from that day, not from day 60.
      const untold = f.ended.some((e) => !e.endNotifiedOn) && "No date the plan was told ECM ended";
      if (untold) return asked ? { ...partly(untold), fix: "case" } : gap(`${notAsked}. ${untold}`);
      return asked ? met : some(notAsked);
    },
    23: () =>
      fromForm("ecm_assessment", () => {
        const last = [...f.assessments].sort().at(-1);
        const next = last && addDays(last, rules.reassessmentDays);
        const assessed = !!next && today <= next;
        const signed = !!f.plan?.firstApprovedOn;
        if (assessed && signed) return met;
        const why = [
          !assessed && (next ? `Reassessment was due ${next}` : "No assessment"),
          !signed && "The care plan has never been approved",
        ].filter((x): x is string => !!x);
        return assessed || signed ? some(why.join(". "), due, assessed ? "care-plan" : "forms") : missing(why.join(". "));
      }),
    24: () =>
      ecmOnly(() => {
        const held = did("case_conference");
        if (held.some((n) => n.details!.attendees)) return met;
        return missing("No case conference note");
      }),
    25: () =>
      ecmOnly(() => {
        const recent = since(addDays(today, -RECENT_DAYS));
        const contact = did("case_conference", recent).length + did("provider_contact", recent).length > 0;
        if (contact && f.primaryCare) return met;
        const why = [
          !f.primaryCare && "No primary care provider",
          !contact && `No case conference or provider contact in the last ${RECENT_DAYS} days`,
        ].filter((x): x is string => !!x);
        return contact || f.primaryCare ? some(why.join(". ")) : missing(why.join(". "));
      }),
    26: () =>
      ecmOnly(() => {
        const blank = PRACTICAL_SUPPORTS.filter(
          (s) =>
            !f.plan?.coverage[s] &&
            did(s).length === 0 &&
            // Already on the record in their own tabs.
            !(s === "scheduling" && f.hasAppointment) &&
            !(s === "transportation" && f.hasRide),
        );
        if (blank.length === 0) return met;
        const why = `${capital(list(blank.map((s) => lower(COVERAGE_LABELS[s]))))} not given, offered or marked not needed`;
        return blank.length < PRACTICAL_SUPPORTS.length ? some(why) : missing(why);
      }),
    27: () => {
      const goals = f.plan?.goals ?? [];
      if (goals.some((g) => g.closed || f.notes.some((n) => n.reached && n.goalId === g.id))) return met;
      if (!f.plan) return missing("No care plan");
      return missing(goals.length === 0 ? "The care plan has no goals" : "No goal closed, and no contact linked to one");
    },
    28: () => fromForm("successes", () => answered(f.answers.successes, false)),
    29: () =>
      ecmOnly(() => {
        const coaching = did("health_coaching");
        if (coaching.some((n) => (n.details!.time || n.hasSessionTime) && n.method)) return met;
        return missing(coaching.length > 0 ? "The coaching note has no time or method" : "No health education or coaching note");
      }),
    34: () => {
      const { people, none } = f.support;
      if (none || people.some((p) => p.releaseCurrent)) return met;
      if (people.length === 0) return missing("No support person, and none isn't marked");
      return missing(people.some((p) => p.releaseCurrent === false) ? "The support person's release has run out" : "The support person has no release");
    },
    35: () => fromForm("strengths", () => answered(f.answers.strengths, false)),
    36: () => (made.length > 0 ? met : missing("No referral out")),
    37: () => {
      const taken = f.referralsOut.filter((r) => (r.status === "accepted" && overdueReferral(r)) || r.status === "completed");
      if (taken.length === 0) return na("No accepted referral old enough to have finished");
      const open = taken.filter((r) => r.status === "accepted").length;
      return open === 0 ? met : gap(`${open} accepted ${open === 1 ? "referral isn't" : "referrals aren't"} marked completed`);
    },
  };

  return Object.fromEntries(REPORT_QUESTIONS.map((q) => [q.no, q.notChecked ? HOSPITAL : checks[q.no]!()]));
}

// Enough attempts until somebody got through. The time from the referral
// to the first contact, or the enrollment, or today, is cut into the
// plan's own periods, and each whole one needs two attempts. The period
// still running isn't judged: there's time left in it. More than one way
// of trying is only asked of someone who took more than one try.
export function outreachCheck(f: ClientFacts, r: NonNullable<ClientFacts["referral"]>, today: string): ReportCheck {
  const from = r.receivedDate;
  const tries = [
    ...f.attempts,
    ...f.notes.filter((n) => n.serviceDate >= from).map((n) => ({ day: n.serviceDate, method: n.method, reached: n.reached })),
  ].sort((a, b) => a.day.localeCompare(b.day));
  const firstReached = tries.find((t) => t.reached)?.day ?? null;
  const until = [firstReached, f.enrollment?.enrollmentDate ?? null, today].filter((d): d is string => d !== null && d >= from).sort()[0] ?? today;
  const counted = tries.filter((t) => t.day <= until);

  const length = r.planFeed === "daily" ? 7 : 30;
  let whole = 0;
  let short = 0;
  for (let begin = from; addDays(begin, length) <= until; begin = addDays(begin, length)) {
    whole += 1;
    const end = addDays(begin, length);
    if (counted.filter((t) => t.day >= begin && t.day < end).length < 2) short += 1;
  }
  if (counted.length === 0) {
    if (whole === 0 && !firstReached && !f.enrollment) return na(`First ${length} days not over`);
    return gap("No outreach on the record");
  }
  if (short > 0) {
    return partly(`Fewer than 2 attempts in ${short} of the first ${whole} ${whole === 1 ? "period" : "periods"} of ${length} days`);
  }
  // A note that doesn't say how it was made can't show that the ways
  // varied, and can't show that they didn't.
  const known = new Set(counted.map((t) => t.method).filter((m) => m !== null));
  if (counted.length > 1 && known.size < 2) {
    return partly(counted.some((t) => t.method === null) ? "Only one method is recorded" : "Every attempt was made the same way");
  }
  return met;
}

/** The Long Beach day of a moment, for the facts that come with a time. */
export const dayOf = (at: Date | string) => todayInOrg(new Date(at));
