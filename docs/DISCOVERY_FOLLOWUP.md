# Discovery follow-up — status

NMBM replied to the compliance/billing follow-up (Part 3 + M23) inline on
the doc we sent. Answers below are recorded as given; codes still match
the original discovery document.

This doc tracks what is **unanswered**. For what has been **built**
against the answers that did arrive, see "What is built" in
`docs/ARCHITECTURE.md` — as of migration `0008` that covers sign-in, intake,
episodes, readmission and search, follow-up calls, notes and the M6 ladder, care plans and the M9 clocks,
consents, referrals, programs and attendance, staff administration
and the audit log.

## Answered — Part 3 compliance

- **R2 / R3** — The Google Workspace Business Standard BAA is **signed and
  obtained**. Dayna Moore (CEO) signed it. This clears the hosting
  question that R2/R3 were blocking — Google Cloud hosting can proceed.
- **R5** — 42 CFR Part 2 is a real requirement, not a hypothetical: NMBM
  expects SUD referrals soon (mental health referrals generally already
  happen; DV-specific referrals are on hold pending LA County approval).
  NMBM asked directly whether this can be built and acknowledged it may
  cost extra. **Answer: yes, plan for it** — Part 2 needs its own
  consent/re-disclosure handling, separate from standard HIPAA-level
  consent, scoped as additional work once billing (M23) sets the
  baseline estimate. Exact activation timing still depends on the LA
  County DV approval.
- **R6** — Client records are kept per California's 7-year retention
  requirement. No other rulebook (FERPA, etc.) applies — contracts just
  require the system to be state/federal PHI-compliant generally.
- **R10** — Disenrollment should **immediately** move a participant out
  of the active-caseload view (so "who's active right now" stays
  accurate without manual cleanup), while the record stays fully
  retrievable — for a returning participant (the readmission-date case
  already discussed) or for a contractor/grantor request. This is a
  behavior requirement, not just a retention window. **Built**:
  closing an episode ends the assignment in the same transaction, the
  caseload and dashboard count only people with an open episode, closed
  records are listed separately, and readmission opens a fresh episode
  whose no-contact count starts at zero. The questions it raised are
  answered below. See `docs/agent/invariants.md`.
- **R11** — No prior incident. Response owner is QA/HR, who would notify
  affected participants by mail to the address on file. NMBM suggested
  signing that correspondence with a role name ("Quality Assurance
  Team") rather than an individual's name — use that as the default
  sender identity for any breach-notification template.

## Answered — R10 follow-ups (given by Cameron on NMBM's behalf)

- **Can the Intake Specialist readmit?** Yes — "especially if a
  directive is given to do so." Built as a new permission,
  `participants.read.closed`, granted to intake: it finds and opens any
  closed record and nothing active. Readmission itself was already
  `episodes.write`, which intake holds.
- **Does the worker keep sight after closing?** Yes, "especially if
  they are the last assigned case manager", capped at 90 days and
  adjustable. Built as: only the *last* assigned worker, read-only,
  for a window NMBM's system administrator sets on the Settings page.
  90 days is both the default and the maximum (confirmed); it can be
  shortened to anything down to 0. Changes are audited.
- **Does disenrollment withdraw someone from their classes?** No —
  "disenrollment typically means they are no longer receiving or
  participating in services with the provider." The roster flags them
  ("Services ended <date>") and leaves them enrolled; attendance can
  still be recorded.
- **Idle sign-out** — 60 minutes is sufficient. No change.

## Still needed

- **R4** — NMBM is still deciding whether a BAA is needed covering this
  system specifically (separate from the Workspace BAA), given a
  contractor other than Google will touch the data during build/hosting.
  Their answer: "we would look into that" — not yet resolved, and now
  more pressing: NMBM is adding the maintainer to their Workspace as a
  **super admin**, which reaches every user's mail and Drive, not just
  this application. That is a much wider boundary than "a contractor who
  builds the software", and it should be settled before real
  participant data exists rather than after. See `docs/GOOGLE_SETUP.md`.
- **Google Cloud BAA** — raised while preparing the deployment, not in
  the original discovery. The signed BAA (R2/R3) is Google *Workspace*'s,
  which covers Workspace services. Cloud Run, Cloud SQL, Secret Manager
  and Cloud Logging — where this system runs and its data lives — are
  under Google Cloud's separate BAA, which NMBM's Cloud organization has
  to accept. Needed before any real client information goes in.
- **R7** — KPIs are due out of the system by the 5th of every month for
  one contract, believed to be Full Circle Health Net. The exact fields
  are "in the contract" — **not yet delivered**, promised same-day as
  the reply.
- **R8** — Confirmed multiple distinct submission channels, not one:
  Kaiser ILS, Medicare, Medi-Cal, and Molina each have their own format
  or portal; Kaiser Medi-Cal, Blue Shield, and LA Health Net go through
  FCHN's Exym instead. Exact due dates per channel still to be gathered.
  **This means M23 is really several formats, not one** — see the
  updated billing note in `docs/ARCHITECTURE.md`.
- **R9** — NMBM confirmed they'll send the funder contract with the
  security/data clauses ("Ok") — **not yet received**.
- **M23** — Still open. NMBM named Dayna Moore as the person who can
  answer the payer file-layout/rejection-handling question. This is
  still the single biggest scope driver. ECM invoices to a health plan
  (DHCS layout) were built in December 2026 at Cameron's request; the
  other channels shouldn't be built until it lands.

## M22 — funding picture is more complex than first described

NMBM's expanded answer, worth carrying into billing design once M23
unblocks it:

- Medicare and Medi-Cal are billed **directly** by NMBM.
- Kaiser Independent Living Services (ILS) is billed under a separate
  **MCP contract**, for ILS/Community Supports work only — this is not
  routed through Full Circle Health Net.
- Full Circle Health Net (FCHN) is the billing channel for Kaiser
  Medi-Cal, Molina, Blue Shield, and **LA Health Net** (not previously
  named — add to the payer list).
- Molina, despite going through FCHN, appears to require NMBM to handle
  its own billing separately — NMBM flagged this as still unclear on
  their own end ("we are still navigating how to do each thing
  effectively").

Net effect: FCHN is a billing intermediary for *some* payers, not a
payer itself, and at least one of those (Molina) may not actually follow
the FCHN path in practice. Don't model "payer" and "billing channel" as
the same thing when M23 work starts.

## Reporting

- **M25** — Still unanswered: which report currently takes longest to
  put together, and where the time goes. The report builder is built
  (subjects, columns, counts, CSV, saved and shared reports); the answer
  tells us which saved reports to set up for NMBM first and which
  columns the catalog is missing.

## Decision, ownership, timing (Part 4) — all six still open

- **D1** — Who approves this going ahead? Board vote? When does the
  board next meet?
- **D2** — Budget to build, and separately, budget to run per year after
  launch.
- **D3** — Target live date, and what's driving it?
- **D4** — Who owns the system after launch, by name?
- **D5** — Who owns the software, and who owns the data?
- **D6** — One year out, what would make this a failure?

## Smaller loose ends inside otherwise-answered items

- **U1/U3** — Department/role list still needs final confirmation before
  permissions are designed against it.
- **Who closes an episode?** Surfaced while building the disenrollment
  gate, not from the original discovery. As the grid stands, a CHW can
  log the failed attempts and see the three-strike prompt, but cannot
  disenroll or record the Molina warning letter — only the Clinical
  Director and Intake Specialist hold `episodes.write`. That may well be
  right (a supervisor executes the exit), but M6 is worded as though the
  CHW drives it. Confirm before the grid is signed off, because it
  changes who sees which buttons on the participant record.
- **Who is told about a Molina letter?** The system can require the
  letter before closing, and records that it was sent. It does not
  generate or send it — confirm whether NMBM wants the letter text
  produced here or kept in their own templates.
- **Does every note need review, and whose?** U6 says a supervisor
  approves CHW notes and the Clinical Director reviews APCC/ACSW notes.
  Built as: every note starts awaiting review, except one written by
  somebody who can approve it — theirs is approved on the spot, since
  nobody is above them in the chain. Interns' notes go only to the
  Clinical Director; any role NMBM mark "Notes go to clinical review" on
  the Permissions page does the same. Two things to confirm: whether
  every routine contact note really needs a signature (it's currently
  ~20 queued items from eight participants' seed history, which hints
  at the real volume), and whether the Clinical Director's own notes
  should be reviewed by anyone.
- **Which consent forms do you actually use?** M15 said "we have
  consent forms" without listing them, and the blank intake packet is
  still outstanding. Built with four types (general services, release of
  information, photo/media, other) — the release is the one the referral
  gate keys on. The real list should replace this.
- **Expiry: a year from enrollment, or from signing?** M16 says "a year
  after the client is enrolled", which is what's built — so a release
  signed eleven months into an episode is valid for one month, not
  twelve. That may be exactly right, or it may be a slip in how the
  answer was phrased. Worth one sentence of confirmation, since it
  changes when every form on file lapses.
- **Referrals in — built on assumptions, to confirm.** M17's answer
  only covered outbound; R5 implies they arrive. Built as intake's queue
  with broad source types (plan, hospital, clinic, court/probation,
  community organization, self, other). To confirm: who actually sends
  them and whether any plan sends a file rather than a call or fax (that
  is the CalAIM data exchange question); who works the queue (granted to
  intake, Clinical Director, Program Manager); whether referrers want
  the outcome by a particular route or deadline. A substance-use
  referral is recorded like any other — 42 CFR Part 2 handling (R5) is
  still not built, so SUD detail should stay out of the free-text
  reason until it is.
- **Who may export a whole record?** Granted to the Clinical Director and
  QA, with a purpose and an audit line. NMBM may have a privacy officer
  or a records-request process this should match — and may want a
  second person to approve a legal-request export.
- **A partner directory?** Referrals name the partner agency as free
  text, because NMBM hasn't given their list of partners. Once they do,
  a directory makes outcomes reportable by agency ("how many did we send
  to X, and how many were seen").
- **Should an accepted referral keep nagging?** A referral stays on the
  home screen until it reaches a terminal status, so "partner accepted"
  keeps appearing until someone records that the service happened. That
  matches M17's "what happened with the client", but it means more
  chasing. Flag set at 14 days, which is a guess.
- **How many sessions complete a program?** NMBM will decide, so it's
  configurable rather than answered: each program sets a default number
  of classes for new cohorts, each cohort can change its own, and either
  can be left blank (the record then reports attendance without a
  verdict). Set on the Programs and cohort pages by whoever holds "Set
  up programs". The demo seed uses 12 as a placeholder.
- **What does a probation officer actually need on the page?** The
  participation record shows dates, topics, attendance and who marked
  each class. If POs or the courts expect a particular wording, a
  signature block, or a letterhead, that's worth seeing an example of
  before anyone relies on this.
- **Does an excused absence count toward completion?** NMBM will decide,
  per program: whether late and excused marks count are switches on the
  program (late on, excused off to start). The participation record
  states the rule in words. Changing it recounts past enrollments too,
  and is logged.
- **Who runs the classes — and every other who-does-what question
  below.** NMBM will decide and set it themselves on the Permissions page
  (System Administrator holds "Change permissions"). The grants in the
  code are only the starting point; NMBM's changes survive deploys. If
  none of the nine roles fits someone, NMBM can add a role of their own
  there.
- **Who may admit a participant?** Intake currently needs
  `participants.write`, held by the Intake Specialist and Clinical
  Director — a CHW cannot admit. Consistent with U3, worth confirming
  alongside the episode-closing question above.
- **M12 follow-up calls — three things we assumed.** Built from M12's
  answer; these weren't in it:
  - *How long a missed call stays worth making.* Built as: until the
    next call falls due (the 12-month one until 15 months).
  - *What QA asks.* Built as free text for how they're doing and how
    NMBM's services were received. If QA has a script or a fixed set of
    questions (a satisfaction scale, say), those should be fields —
    that's what makes the answers reportable.
  - *Who gets called.* Built as everyone whose case closed, whatever the
    reason — including "unable to contact" and "moved out of area".
    Worth confirming whether some exits should be skipped.
  QA and the Clinical Director can record calls; intake sees who asked
  to come back.
- **Housing Community Supports — built on assumptions, to confirm.**
  - *Which services.* Built for all three housing Community Supports
    (Transition Navigation, Deposits, Tenancy and Sustaining). Which are
    NMBM contracted for with ILS?
  - *How authorizations arrive.* Recorded by hand (number, dates, units
    or amount). Does ILS send them through a portal or a file, and does a
    plan ever authorize without a number?
  - *Units.* Each authorization says what its units count (15 minutes,
    hours, visits, days, months), because plans differ. Which does ILS
    use for each service?
  - *What ILS wants reported.* The service log exports date, client,
    CIN, plan, authorization number, service, activity, contact method,
    minutes and staff — not the notes. The real report layout should
    replace this (it overlaps M23).
  - *Deposits.* Asked for by the case manager, approved by somebody else
    (Clinical Director or Billing Coordinator to start), then recorded
    paid with a check number. Is that NMBM's process, and is there a
    lifetime limit to enforce beyond each authorization's amount?
  - *Billing (built December 2026, to confirm).* Work and paid deposits
    are billed under each authorization's contract in DHCS's standard
    invoice layout, with the plan's authorization number. Does ILS take
    that layout, or only its own (M23)? What does each contract pay per
    code? 15-minute units use the 8-minute rule per logged entry, not
    per day's total: is that how ILS counts? Each paid deposit is its own
    H0044 U2 line for its amount: or one line a month per authorization?
  - *Housing work as notes (built December 2026).* Which subcategories
    count, and under which service, is NMBM's to set in Settings. To
    confirm: that work done with a landlord and not the client may be
    billed, and that the plan accepts work dated inside an authorization
    but written, or done, before it was approved.
  - *Housing support plan.* Not a separate screen: build it, and the
    housing assessment, in the form builder, so it's NMBM's wording.
  - *Renewals.* Flagged 30 days before an authorization ends (a setting,
    0–90).
- **Appointments, transportation and financial assistance — built from a
  feedback request, to confirm.**
  - *The type lists.* Appointment, ride and assistance types are fixed
    in code (`packages/shared/src/client-assistance.ts`). Are they the
    right ones?
  - *Who records money.* Case managers, Program Managers, the Clinical
    Director and the Billing Coordinator can by default. The Permissions
    page changes it.
  - *Approval.* Financial assistance is a log of money already given.
    Nothing asks for sign-off first.
- **Interim housing (the bed board) — built from the WSL system, to
  confirm with NMBM.**
  - *The house.* Does NMBM run a house of its own, and what are its
    rooms, beds and rents? Nothing is set up until an administrator adds
    it on the Rooms and beds tab (the demo uses an invented "Example
    House").
  - *Bed types.* Each bed is emergency, transitional or interim (Cameron's
    three), set by room or bed, and every placement counts as the type
    of bed it was in. Do funders want the figures split by type, and does
    each type have its own length-of-stay limit or review cadence?
  - *Reviews and calls.* Built with WSL's 90-day and 6-month reviews in
    a stay and calls 30, 60 and 90 days after leaving. Are those NMBM's?
    Each is one constant.
  - *Exit outcomes.* Empty until NMBM add them in Settings, and an exit
    can't be recorded until they do. Which outcomes, and what does each
    count as (positive housing, employment, institution, family
    reunification)?
  - *Who places.* Case managers place their own clients; the Program
    Manager and Clinical Director can do everything; the system
    administrator sets up rooms. Right?
  - *Reporting.* WSL's KPI tab (quarterly bed nights, outcomes) isn't
    ported; what funder report, if any, should it feed? The placements
    CSV stands in until then.
- **M1** — "Clients" vs. "cases" as the record name — still needs one
  answer.
- **M3** — What has to be known before intake can proceed, and which of
  those a funder specifically requires — never answered. Intake now asks
  for phone, email, address, Medi-Cal CIN, plan member ID and an
  emergency contact, all optional; once M3 is answered, the ones a funder
  requires can be made required.
  Since 2026-12-08 NMBM can answer most of this themselves: the intake
  form (Settings → Intake) holds their own questions, required ones
  included, the documents to collect and the consent wording. The
  example it starts from has placeholder consent text that says so;
  NMBM's approved wording has to replace it before it's published.
- **Who can be assigned a case?** Built as anyone who can both write
  notes and see clients, so not the system administrator, QA, billing
  or intake. A role NMBM add qualifies once it has both.
- **First outreach within 72 hours** (built December 2026). Assumed until
  NMBM say otherwise: it applies to every health plan's referrals, not only
  Kaiser's; "urgent" is ILS's priority 1; any attempt counts, reached or
  not; and whoever works the referrals queue makes the first call until the
  person is admitted.
- **The compliance report** (built December 2026). Assumed until NMBM say
  otherwise: a reassessment is due every 180 days (a setting); "recent"
  contact means the last 90 days; a plan that sends referrals daily expects
  two attempts every 7 days, and a monthly list two every 30; and it covers
  every health plan's clients, not only Kaiser's. Needed from NMBM: which of
  their forms is the ECM assessment and which the preventive care screening,
  and which questions ask about long-term services, other programs,
  successes and strengths (Settings, Compliance report). Also open: whether
  NMBM is a Justice Involved provider (questions 7 to 11), and whether they
  want hospital stays and releases tracked (30 to 33).
- **M12** — 3/5/9/12-month follow-up cadence — still marked "are we all
  in agreement," not confirmed. Built with those four; changing them
  is one constant (`FOLLOW_UP_MONTHS`).
- **M16** — One-year consent expiry — still marked "are we in
  agreement," not confirmed.
- **M11/M13** — The form builder is built; NMBM's actual registration
  form and needs assessment haven't been seen. Also open: who should be
  able to change those forms (granted for now to the Clinical Director,
  Program Manager and system administrator), whether any answer should
  be scored or flag something. The participant's own link is built
  without any messaging service: decided in October 2026 that the case manager will
  hand over the link and passcode themselves, so no SMS provider (and
  BAA) is needed for it.

## What to bring to the next meeting

1. The funder contract with the reporting and data clauses (R9 — NMBM
   said yes, still pending delivery).
2. The FCHN KPI reporting spec (R7 — promised, still pending).
3. Payer file-layout/rejection documentation for Kaiser ILS, Medicare,
   Medi-Cal, Molina, and FCHN/Exym (M23 — Dayna Moore).
4. A blank intake packet, each consent form, and the current
   registration form and comprehensive needs assessment (M11/M13 — to
   enter into the form builder).
5. An export from Exym/current system, or a screenshot.

No price or date should go out before M23 and D2/D3 land.
