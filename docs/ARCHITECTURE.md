# Architecture — NMBM Case Management

Status: **partly built.** The scoping decisions below came from the
discovery document and NMBM's compliance follow-up; everything under
"What is built" is running code that can be signed into and used. The
BAA is signed (see below), so hosting can proceed; D2/D3 (budget,
timeline) and M23 (billing) still aren't closed — see
`docs/DISCOVERY_FOLLOWUP.md` for current status on every item.

Jump to **What is built** and **What is not built** at the bottom for
the current state. The sections in between are the reasoning that
produced it, and they haven't changed.

## Why this looks like the WSL system

WSL's case management system (Fastify + Drizzle + Postgres + React SPA, one
Cloud Run service) is the reference implementation this scaffold is adapted
from: participant record + episode, named-worker caseloads, notes with a
no-contact counter, care plans with review clocks, versioned assessments,
grants with scoped services, append-only audit log, void-not-delete. NMBM's
discovery answers land on "yes" or "yes with a twist" for nearly all of it
(see the item-by-item mapping below). The differences are real, though, and
they're concentrated in two places: **billing** and **the specific automated
prompts NMBM described that WSL doesn't have.**

## Hosting: Google Cloud, not Azure

The WSL system runs on Cloud Run against a plain (no-BAA) setup, with an
Azure port documented separately (`docs/AZURE.md` in that repo). NMBM's
**Google Workspace Business Standard BAA is signed** (R2/R3 — CEO Dayna
Moore signed it), and that was part of why Google was picked. **It does
not by itself cover this system.** The Workspace BAA covers Workspace
services; Cloud Run, Cloud SQL, Secret Manager and Cloud Logging are
under Google Cloud's own BAA, which NMBM's Cloud organization has to
accept separately before real client data goes in (`docs/DEPLOY.md`).
R4 (whether a BAA is also needed with whoever builds and hosts this) is
still open too. Don't treat "the BAA is signed" as "hosting is cleared"
until both are settled.

| Concern | Choice | Why |
|---|---|---|
| Compute | Cloud Run (single service, same shape as WSL: Fastify API serves the built React SPA) | Matches proven architecture; scales to zero between the ~10 staff logins (U8), which matters for cost at this size |
| Database | Cloud SQL for Postgres | Drizzle schema/migrations port directly; covered once the Google Cloud BAA is accepted |
| File storage (documents, consent uploads, photos) | Cloud Storage, private bucket, signed URLs | Built. Adapted from WSL's `lib/storage.ts` rather than reused as-is: uploads are confirmed against storage before they count, signed upload links carry the type and size limit, reading goes through the app, and the bucket has no delete for the app |
| Auth | Google OIDC (Workspace SSO) as the only login path | NMBM is already a Google Workspace org (M27); no separate Entra ID path needed unlike WSL, which supports both |
| Secrets | Secret Manager | DB credentials, OIDC client secret |
| CI/CD | Cloud Build, same `cloudbuild.yaml` pattern as WSL: migrate then deploy in one run | Reuse the pattern, not the file — NMBM's migrations start from zero |
| Backups | Cloud SQL automated backups + point-in-time recovery | Non-negotiable given this is PHI once R1 resolves either way |

Open question this whole table depends on: **R1 — is NMBM a HIPAA covered
entity, business associate, or neither?** They answered "not right now,"
but they bill Medicare/Medi-Cal/health plans (M22) and hold clinical notes,
which is usually what makes that answer stop being "not right now." Build
for covered-entity-grade handling regardless (encryption at rest and in
transit, audit log, BAA-covered services only) — it costs little extra now
and a lot to retrofit.

**42 CFR Part 2 (R5) is now a real, near-term requirement, not a
hypothetical.** NMBM expects SUD referrals soon and already receives
general mental-health referrals (DV-specific referrals are on hold
pending LA County approval). They asked directly whether this can be
built and acknowledged it's likely additional cost — treat that as a
yes: Part 2 needs its own consent and re-disclosure handling, distinct
from standard HIPAA-level consent (`packages/db/src/schema/consents.ts`
will need a Part-2-specific flag and a stricter disclosure-gate rule
once this is scoped), priced as an add-on once M23 sets the baseline
estimate. Retention separately confirmed at 7 years, per California
state requirement (R6) — feeds directly into whatever the R10 archive
behavior below computes against.

## What carries over from the WSL pattern directly

- **Module split**: `routes.ts` (parse + `authorize()`, no Drizzle) /
  `service.ts` (rules, transactions, no HTTP) / `repository.ts` (Drizzle
  queries, no rules). Kept as-is in this scaffold — see
  `docs/agent/map.md`.
- **Void, not delete**: matches NMBM's own answer to M30 exactly
  ("I like the voiding of it to be able to get the information"). Same
  hard rule as WSL, unchanged.
- **Named-worker caseload**: U5 ("own assignments") and M4 map directly
  onto WSL's `lib/caseload.ts` pattern — a front-line CHW's queries are
  scoped to their own assignments server-side, not just hidden in the UI.
- **Append-only audit log**: U9 (archive on departure, reassign caseload)
  and M30 both want this; same `audit_log` table shape.
- **Money as a string, numeric columns end to end**: applies the moment
  stipends (M18/M19) or billing (M22) are built — carried over from WSL's
  hard rule #5, for the same reason (float rounding on currency).

## Where NMBM diverges from WSL

**Billing is new and is the biggest single piece — and it's more layered
than the first pass suggested.** WSL doesn't bill a payer per unit of
service; NMBM's follow-up on M22 broke the funding picture into four
distinct channels, not one:

- Medicare and Medi-Cal, billed **directly** by NMBM.
- Kaiser Independent Living Services (ILS), billed under a separate
  **MCP contract**, for ILS/Community Supports work only — not routed
  through Full Circle Health Net at all.
- Kaiser Medi-Cal, Molina, Blue Shield, and LA Health Net, billed
  through **Full Circle Health Net (FCHN)** as the intermediary.
- Molina, though nominally under the FCHN contract, appears to actually
  require NMBM to self-bill — which NMBM themselves flagged as still
  unclear on their end.

FCHN is a billing channel for *some* payers, not a payer itself, and at
least one payer under it may not really follow that path. Don't model
`funding_sources` as one payer = one channel when this module gets
built. R8 confirmed the same fragmentation from the submission side:
Kaiser ILS, Medicare, Medi-Cal, and Molina each have their own file
format or portal; the rest go through FCHN's Exym instead.

This is real eligibility checking, code lookup, encounter recording, and
payer-specific batch export, times at least four channels — and **M23
(each channel's required layout, and what happens on a rejected line) is
still unanswered and is still the one item that swings the estimate
most**, more so now that it's confirmed to be plural, not singular.
**Built so far: invoices to a health plan in DHCS's standard layout**
(`modules/billing`, December 2026, at Cameron's request): health plan
contracts on `funding_sources`, ECM enrollments, a billed line per
approved contact note (ported from WSL), and Community Supports billing
for the three housing services, a line per logged housing service or
paid deposit under an authorization put under a contract
(`community-supports.ts`). Plans must accept DHCS's layout from ECM and
Community Supports providers; the other channels' own formats (Kaiser
ILS's included) still wait on M23.

**Automated prompts that don't exist in WSL, described specifically by
NMBM.** All four below are built.

- **Built.** 3 consecutive no-contact attempts → prompt to prepare exit
  documentation, and the CHW needs 2 more non-contacts before
  disenrollment is allowed (M6). For Molina clients specifically, the
  3rd attempt also triggers a required disenrollment-warning letter.
  This is a stricter, state-specific version of WSL's no-contact
  counter/flag, not a new concept — same `v_no_contact_counts`-style
  view, plus a payer-conditional letter template and a hard gate on the
  disenrollment action itself.
- **Built.** 30-day care-plan-completion countdown from enrollment, then a nudge
  every 2 weeks while services are ongoing, then a close-out prompt at
  exit (M9). WSL has review clocks on existing plans; NMBM additionally
  wants a *completion* deadline from enrollment, which is a new clock
  type, not a variant of the existing one.
- **Built.** Follow-up QA calls at 3/5/9/12 months **after
  disenrollment** (M12),
  potentially leading to re-enrollment. This is a participant lifecycle
  state WSL doesn't have — closed-but-being-followed-up — and needs its
  own status rather than overloading "closed."
- **Built.** Disenrollment **immediately** moves a participant out of
  the active caseload view (R10) — not a batch job, not eventual, so
  "who's active right now" is never stale. Closing an episode ends the
  assignment in the same transaction; the caseload and dashboard only
  count people with an open episode; closed records are listed
  separately and stay fully retrievable, with readmission opening a
  fresh episode. See `docs/agent/invariants.md`.

**Smaller-scale, but not smaller-complexity.** 10 total users (U8) means
the permission *grid* still needs to be right (U2–U7 describe real
sign-off chains — Clinical Director approves CHW care plans and APCC/ACSW
notes; Program Manager or CHW supervisor approves CHW notes), but there's
no multi-department scale problem to design around. Build the same
role/permission engine as WSL, seeded with NMBM's roles instead of WSL's.

**Housing Community Supports.** M24 was "not yet, future" in discovery;
NMBM then named it a go-live need ("we are maintaining our Community
Supports for Independent Living Systems"). Built around the plan's
authorization: the three housing services DHCS defines, work logged in
minutes against an authorization that covers it (as contact notes, for
the services Settings counts as housing work), deposits as money
against theirs with a separate approver, tenancies and the housing
situation over time, and a service-log CSV for reporting. What ILS
requires in that report, and which services NMBM are contracted for,
are still to confirm (`docs/DISCOVERY_FOLLOWUP.md`); billing waits on
M23 with everything else. `modules/housing/`, `docs/agent/invariants.md`.

**Interim housing: the WSL bed board, beside Community Supports.**
Cameron asked for the housing component to be close to WSL's, and chose
to add it next to the Community Supports work rather than replace it:
the bed board is a house NMBM run (rooms, beds, who is in which, rent,
90-day and 6-month reviews, 30/60/90-day calls after leaving, monthly and
quarterly utilization), while Community Supports is housing a plan pays
for elsewhere. The workflow and screens follow WSL's. What differs, on
purpose: names are scoped to the caseload (a bed off it shows as taken,
unnamed); reviews and calls are derived from the dates, not stored as a
schedule; everything is voided, never deleted; agreements, referral
sources, target populations and exit outcomes are Settings lists, with
what an outcome counts as stored as a flag rather than matched on its
name; a placement needs an open enrollment; utilization is computed in
TypeScript on Long Beach's day rather than in SQL views; and the KPI
"Reporting" tab waits on the reports work, with a placements CSV in its
place. `modules/interim-housing/`, `docs/agent/invariants.md`.

**The assessment kiosk follows WSL's pattern.** M13 — NMBM already
sends the comprehensive needs assessment by email/text and fills it on
tablets. The email/text route is the participant's link (`/f/:token`);
the tablet route is the kiosk (`/kiosk`). A worker starts the form on
the record ("The participant, on the kiosk") and gets a six-character
code; the tablet takes it and shows that one form and nothing else. As
in WSL, the tablet never holds a staff session — entering a code signs
out any there — and it locks itself when left. Unlike WSL there's no
separate instrument engine: a kiosk session is one more way into an
ordinary `self` assessment, so it shares every rule the link follows.
`modules/assessments/kiosk.ts`, `docs/agent/invariants.md`.

## Data model note

M1 is unresolved in the discovery doc itself ("Clients and we can call
them cases — are there any thoughts to this ladies?"). The schema uses
`participants` as the table name (internal, matches WSL) and leaves the
**user-facing label** ("Client" vs "Case") as a single string constant
in `@nmbm/shared` so it can be changed without a migration once NMBM
picks one. Still unpicked; the constant is currently "Client", so
that is what every page reads.

## What is built

Everything below is running code: a migration, a module, and in most
cases a page reachable after signing in. Current as of migration `0018`.

| Area | What works | Where |
|---|---|---|
| Deployment | One Docker image for the service and its release job; Cloud Build tests, migrates and deploys; sessions in Postgres so restarts and extra instances don't sign anyone out; the API serves the web build with strict security headers | `Dockerfile`, `cloudbuild.yaml`, `deploy/`, `docs/DEPLOY.md` |
| Sign-in (M27) | Google OIDC against a named Workspace domain with a one-use `state` token, a fresh session id at sign-in, an idle timeout and a hard ceiling, audited sign-in and sign-out; a login page that says why a sign-in was refused and what to do next; a holding page for accounts with no role; sign-out in the header. Dev login is double-gated behind `NODE_ENV !== "production"` and `ALLOW_DEV_LOGIN` | `plugins/auth.ts`, `pages/login-page.tsx`, `docs/GOOGLE_SETUP.md` |
| Authorization | Permission codes, never role names, read from the database at request time. NMBM change which role holds what on the Permissions page; their choices survive deploys, and add roles of their own. A change that would leave nobody able to administer the system is refused, and nobody who only manages staff can give a role that does more than they can. A test reads the source and fails on any route with no permission check that isn't listed as public on purpose, with a reason. Past the permission, every id is checked against whose record it is — reading, writing (current caseload only) and lists — a record out of reach answers exactly as a missing one, and changes from another site's page are refused | `plugins/authorize.ts`, `lib/caseload.ts`, `plugins/same-origin.ts`, `packages/shared/src/permissions.ts`, `test/routes-authorized.test.ts`, `test/direct-access.test.ts` |
| Caseload (U5) | A front-line worker's list, dashboard and participant record are scoped server-side to their own assignments | `lib/caseload.ts` |
| Participants and intake (M3/M4/R10) | Admission opens the record, the episode and the assignment in one transaction; reassignment; assignable-worker list. The list is active people only. Closed records: all of them for intake and supervisors, and a worker's own former clients for up to 90 days (adjustable downward) | `modules/participants/`, `lib/caseload.ts` |
| Episodes (M2/M6/R10) | Close — which ends the assignment — and readmission, which opens a new linked episode with a named worker. The payer-conditional disenrollment-warning letter gate | `modules/episodes/` |
| Notes and the no-contact ladder (M6/U6) | Write, submit, approve, return for revision, revise and resubmit (a returned note is listed to its author on Today), and change any part of a submitted note, with earlier versions kept; a note is autosaved while it's written, as a draft only its author sees; three consecutive failed contacts prompt exit documentation and two more are required before disenrollment is allowed | `modules/notes/`, `lib/rules.ts` |
| Care plans (M9/U6) | Authoring, goals, submit, approve, return; the 30-day completion clock and the 2-week review nudge derived side by side | `modules/care-plans/`, `lib/rules.ts` |
| Consents (M15/M16) | Four form types, expiry derived at read time from the episode start date, revocation | `modules/consents/` |
| Forms and assessments (M11/M13) | NMBM build their own forms — the registration form, the needs assessment — with sections, choice lists, document uploads, information to read, and sections or follow-up questions that appear only when an earlier answer calls for them; preview, then publish. Published versions never change; editing makes a new version and old answers stay with the wording they were given against. Staff fill one in with the participant or from a paper copy, saved as they go, completed once every required question that's shown is answered, then final — corrected by voiding. Files uploaded on a form are documents on the record. Printable | `modules/assessments/`, `packages/shared/src/assessments.ts`, `/admin/forms`, `/assessments/:id` |
| Participants filling in forms (M13) | The case manager makes a link and a 6-digit passcode on the record and passes them on themselves — no SMS or email service involved. The participant enters the passcode and sees that one form and nothing else, saves as they go, and sends it; it lands on the record as their own words. Links lapse after a set number of days (adjustable, up to 30), lock after five wrong passcodes, and can be replaced or withdrawn | `modules/assessments/links.ts`, `self-serve-routes.ts`, `/f/:token` |
| Referrals in (M17, R5) | Intake's queue of people referred to NMBM — source, reason, contact attempts — each ending admitted (as a new client, readmitted from the referral, or added to a current stay) or closed with a reason; the referrer's outcome tracked until someone records telling them; who referred a participant shown on their record | `modules/incoming-referrals/`, `/referrals-in` |
| Whole-record export | The complete record as one document to print, save as PDF or download as data, for a participant's own request, a legal request, a transfer of care or an audit; restricted, purpose required, audited as a disclosure | `modules/record-export/`, `/participants/:id/export` |
| Documents (M15/M30) | Scans and photos uploaded from the record straight to a private Cloud Storage bucket on a short-lived signed link, shown only once the server has confirmed the file arrived; optionally linked to the consent form it's a scan of; opened in a viewer inside the app (PDFs and photos; an iPhone HEIC photo only in Safari, downloaded elsewhere), from the app's own address; every opening audited; voided rather than deleted, and a voided file can't be opened | `modules/documents/`, `lib/storage.ts`, `components/documents-section.tsx` |
| Referrals (M17) | Refuses to send without a usable release and distinguishes the three reasons; records the outcome that came back | `modules/referrals/` |
| Programs and attendance (M14) | Programs, cohorts, class dates, rosters, whole-roster marking in one request, and a printable participation record, all set up on screen by whoever holds `programs.manage`, including what completing a program takes (how many classes, and whether late and excused count), which the participation record states: new programs and cohorts, class dates, enrolling by search, withdrawing with a reason, and starting, completing, canceling or reopening a cohort. Disenrolled participants stay on the roster, flagged | `modules/programs/` |
| Follow-up calls (M12) | QA's queue of 3/5/9/12-month calls, derived from each closed episode's end date; every attempt recorded with who made it; "wants services again" puts the person on intake's list until they're readmitted | `modules/follow-ups/`, `lib/follow-ups.ts`, `/follow-ups` |
| Readmission search (R10) | Find a record by name or date of birth, limited to what the searcher can open; intake checks for a returning client as the form is filled in, and refuses a likely duplicate unless told it's a different person (audited) | `participants/repository.ts`, `components/participant-search.tsx` |
| Interim housing | The bed board for NMBM's own house: rooms and beds set up on screen, each bed emergency, transitional or interim (filterable across the board, placements and figures), beds out of service for a while, placing a client in a bed (one at a time, no overlaps), rent per resident, moving within the house, holds, exits with an outcome from Settings, 90-day and 6-month reviews and 30/60/90-day calls derived from the dates, monthly and quarterly utilization with notes, a placements CSV; and the client's placements on their record | `modules/interim-housing/`, `/housing` |
| Settings (M31) | Values NMBM's administrator changes without a deploy, audited. One so far: the former-worker access window | `lib/settings.ts`, `/admin/settings` |
| Staff administration (U9) | Grant and revoke roles, deactivate and reactivate — refused while a worker still holds open assignments | `modules/admin/` |
| Reports (R7/R8/M25) | A report builder ported from WSL's: pick a subject (clients, stays, contacts, care plans, referrals out and in, consents, follow-ups, forms, program enrollments and attendance, five Community Supports housing subjects, and the interim housing bed board: stays, reviews and follow-up calls), its columns or what to count by, dates and filters; run it on screen, print it, download it as CSV, save and share it. Every report covers only the clients the person running it can see; names need their own permission and are logged; downloads are logged | `lib/reporting.ts`, `modules/reports/`, `/reports` |
| CSV safety | One function every export goes through, which stops a spreadsheet running text a participant typed as a formula | `lib/csv.ts` |
| Audit (M30) | Append-only, written inside the transaction that performs the action, read-only endpoint | `plugins/audit.ts` |
| Feedback (M31) | In-app issue reporting and a triage queue, because NMBM has no IT staff; each report emailed to addresses chosen in Settings | `modules/feedback/`, `docs/SUPPORT.md` |
| Notifications (Cameron, December 2026) | A bell on every page: work to review, work returned, a client assigned, a partner's referral, feedback. The page asks every 15 seconds; Cloud Run ends a request at 60, so there's no open stream | `modules/notifications/`, `lib/notify.ts` |
| Compliance monitoring (contract: QA and compliance) | One page for QA and supervisors: overdue care plans and reviews, missed contact, consents on file that ran out or run out within 30 days, notes waiting a week or more for review and referrals with no outcome, by client and by case manager, for the clients the viewer can see. Derived at read time, nothing stored | `modules/compliance/`, `packages/shared/src/compliance.ts`, `/compliance` |
| Compliance report (NMBM, December 2026) | Every active client checked against the 37 questions the health plans audit an ECM provider on, read off the record: by area, question and client, each gap linked to where it's fixed; on paper and as a spreadsheet. Nine questions about hospital stays and releases aren't checked yet | `modules/compliance/checks.ts`, `report.ts`, `packages/shared/src/compliance-report.ts`, `/compliance?tab=report` |
| Access review (contract: access termination) | Each staff account shows when it last signed in, and anyone active who hasn't for 60 days is flagged for the quarterly review in `docs/SECURITY.md` | `modules/admin/service.ts`, `/admin/users` |

`docs/agent/map.md` lists every route and page, with current counts.
The contract's requirements are mapped to all of this in
`docs/CONTRACT_COVERAGE.md`.

Two properties hold across all of it: state a person could be wrong
about is **derived at read time** rather than stored (consent expiry,
the no-contact run, the participation outcome), and every consequential
action writes an audit line inside the transaction that performs it.

## What is not built

Two different reasons, and they shouldn't be reported as one number.

**Blocked on an answer from NMBM:**

- **Billing and claims (M22/M23).** ECM and housing Community Supports
  invoices to a health plan are built (DHCS layout); everything else is
  not.
  Confirmed to be at least four submission channels rather than one,
  and neither the other file layouts nor the rejection-handling process
  have arrived. Still the largest single
  scope driver in the discovery document; hard rule 7 in `CLAUDE.md`
  exists to stop this being guessed at.
- **Fixed funder reports (R7/R8/M25).** The FCHN KPI spec was promised
  and hasn't been delivered. The report builder (above) is deliberately
  not a guessed field list: it reports over a catalog of subjects and
  columns, so when the spec arrives its reports become saved, shared
  reports, plus whatever columns the catalog turns out to be missing.
- **42 CFR Part 2 handling (R5).** Confirmed real and near-term, but it
  needs its own consent and re-disclosure rules rather than a flag on
  the existing ones, and its timing depends on the LA County DV
  approval.

**Not blocked — ours to do:**

- **Test coverage stops at the API.** 438 tests run through the real
  server against a real Postgres on every push, covering every rule in
  `docs/agent/invariants.md`, and each has been proved by breaking the
  rule and watching it fail. The web app has no automated tests; its
  pages have been checked by hand in a browser. See
  `docs/agent/testing.md`.
- **Deployment is written but has never run against Google Cloud.**
  The image, the pipeline and the one-time setup script exist, and
  everything that can be run without a Google Cloud project has been —
  see "What has and hasn't been verified" in `docs/DEPLOY.md`. The rest
  waits on a project in NMBM's organization, the Workspace super-admin
  access, and the Google Cloud BAA.
- **Exym migration (M27-M29).** Needs an export or a screenshot of the
  current system first — item 5 on the next-meeting list in
  `docs/DISCOVERY_FOLLOWUP.md`.
