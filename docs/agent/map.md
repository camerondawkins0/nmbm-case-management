# Map

Where things are. Current as of migration `0054`.

## Packages

| Package | Holds | Consumed as |
|---|---|---|
| `@nmbm/shared` | Zod schemas, enums, permission codes, role seed data | `dist` |
| `@nmbm/db` | Drizzle schema, migrations, `migrate.ts`, seeds | `dist` |
| `@nmbm/api` | Fastify server, plugins, modules | runtime |
| `@nmbm/web` | React SPA | static build |

Dependency direction: `web` and `api` both depend on `shared`; `api`
depends on `db`; `db` depends on `shared`. Nothing depends on `web`.

## API module layout

`packages/api/src/modules/<area>/` holds up to three files:

- `routes.ts` — parse with Zod, `authorize()`, delegate. Never touches Drizzle.
- `service.ts` — rules and transactions. Never touches HTTP objects.
- `repository.ts` — Drizzle queries. Never holds a rule.

`repository.ts` is the one that's optional, and four modules don't have
one: `consents`, `referrals`, `programs` and `admin` query Drizzle from
the service directly. The split earns its keep when the same query is
reached from several rules, or is awkward enough to want a name; an
empty indirection layer added to satisfy the pattern would make those
files harder to read, not easier. The rule that is not optional runs the
other way — a `routes.ts` never touches Drizzle.

Two modules split their service layer where one file would have grown
unwieldy: `participants/intake.ts` (admission, reassignment and the
secondary case manager, all transactional) and `notes/review.ts` (the U6 approval chain). `admin`
splits out `audit.ts` for the same reason.

## API routes

307 routes across 28 modules, plus five on the auth plugin and two on the
local storage stand-in. Every route outside `PUBLIC_BY_DESIGN` carries
an `authorize()` or `authorizeAny()` preHandler, and the permission it
requires is named in the file. `test/routes-authorized.test.ts` reads
the source and fails on any route that has neither — see testing.md.

| Module | Routes |
|---|---|
| `health` | `GET /api/health` — PUBLIC_BY_DESIGN, Cloud Run health check |
| `me` | `GET /api/me` — PUBLIC_BY_DESIGN, answers "is anyone signed in?" |
| `participants` | `GET /api/participants` (`?status=closed` for former participants — R10), `GET /api/participants/search?q=&dob=` (`q` is a name, a client ID however it's typed — `NMBM-0012`, `12` — or the start of an external ID), `GET /api/participants/recent?ids=` (the same rows for up to five ids the browser remembers opening, in that order, less any the caller can no longer open), `GET /api/participants/:id`, `GET /api/participants/assignable-workers` (caseload workers; `?for=facilitator` for everyone active), `POST /api/participants`, `POST /api/participants/intake`, `POST /api/participants/:id/assignment`, `PUT /api/participants/:id/secondary-assignment` (`{ workerId }`, or `null` to take them off), `PATCH /api/participants/:id/details` (contact, address, insurance IDs, External ID, primary care, emergency contact). Support people (`support-people.ts`, `participants.update`): `POST /api/participants/:id/support-people`, `PUT …/support-people/none`, `PATCH /api/support-people/:id`, `POST /api/support-people/:id/remove`. Every row and record carries `clientId` (NMBM-0001), which the database assigns and nothing writes |
| `episodes` | `POST /api/episodes` (readmission — see invariants, R10), `POST /api/episodes/:id/close`, `POST /api/episodes/:id/disenrollment-letter` |
| `notes` | `POST /api/notes`, `GET /api/notes/:id` (one note for its page: the record's read permission and caseload check, with who it's about, the current goals and what it said before each change), `PATCH /api/notes/:id` (its author's changes to any part of it, whatever its review says), `GET /api/notes/awaiting-review`, `GET /api/notes/returned`, `POST /api/notes/:id/approve`, `POST /api/notes/:id/return`. Unfinished ones, their author's only (`drafts.ts`): `GET /api/note-drafts?participantId=`, `GET` and `PUT /api/note-drafts/:id` (a new note, by an id the page chose), `GET` and `PUT /api/notes/:id/draft` (changes to a submitted one), `POST /api/note-drafts/:id/discard` |
| `care-plans` | `POST /api/care-plans`, `PATCH /api/care-plans/:id` (the plan's text: the overall picture), `POST /api/care-plans/:id/submit`, `GET /api/care-plans/awaiting-review`, `POST /api/care-plans/:id/approve`, `POST /api/care-plans/:id/return`. Goals (`goals.ts`, all `care_plans.write` and the client on the caller's caseload): `POST /api/care-plans/:id/goals`, `PATCH /api/care-plan-goals/:id`, `…/close` (with an outcome), `…/reopen`, `…/void`; read through `GET /api/participants/:id` (`goals`, the current stay's plan). What it covers and who it was shared with (`coverage.ts`, same permission): `PATCH /api/care-plans/:id/coverage` (only the areas sent), `POST /api/care-plans/:id/shares`, `POST /api/care-plan-shares/:id/void` |
| `consents` | `POST /api/consents`, `POST /api/consents/:id/revoke` |
| `referrals` | `POST /api/referrals`, `POST /api/referrals/:id/outcome` |
| `programs` | `GET /api/programs`, `POST /api/programs`, `POST /api/cohorts`, `GET /api/cohorts/:id`, `POST /api/cohorts/:id/status` (start, complete, cancel, reopen), `PATCH /api/programs/:id`, `PATCH /api/cohorts/:id`, `POST /api/cohorts/:id/sessions`, `POST /api/cohorts/:id/enrollments`, `POST /api/enrollments/:id/withdraw`, `POST /api/sessions/:id/attendance`, `GET /api/enrollments/:id/participation` |
| `assessments` | Question kinds (migration 0046) include a dropdown, a rating scale, a rating scale grid and a checkbox grid; a grid's own questions are `subquestions` beside `options`, on forms, intake items and note template items alike, and its answer is an object keyed by subquestion value (`@nmbm/shared` assessments.ts). Forms: `GET /api/assessment-forms`, `POST /api/assessment-forms`, `GET /api/assessment-forms/:id`, `POST /api/assessment-forms/:id/drafts`, `POST /api/assessment-forms/:id/active`, `PUT /api/assessment-forms/:id/clinical` (`{ clinical }`; only clinical staff may unmark — see invariants), `GET /api/assessment-versions/:id`, `PUT /api/assessment-versions/:id/questions` (draft only), `POST /api/assessment-versions/:id/publish`. On a record: `GET /api/participants/:id/assessments`, `POST /api/participants/:id/assessments`, `GET /api/assessments/:id`, `PATCH /api/assessments/:id/answers`, `POST /api/assessments/:id/complete`, `POST /api/assessments/:id/void`. A form's items (migration 0050) are questions, section headings, document uploads and information; a file for an upload item (`files.ts`) goes `POST /api/assessments/:id/files` (returns a signed upload link), `…/files/:documentId/confirm`, `…/files/:documentId/remove`, and the same three sit under `/api/self-serve/:token/files` and `/api/kiosk/files`, public by design like the rest of those two. The participant's link: `POST /api/participants/:id/assessment-links` (make one), `POST /api/assessments/:id/link` (replace it), `POST /api/assessments/:id/link/revoke`; and, public by design in `self-serve-routes.ts`, `POST /api/self-serve/:token/unlock`, `GET /api/self-serve/:token`, `PATCH /api/self-serve/:token/answers`, `POST /api/self-serve/:token/submit`. The kiosk: `POST /api/participants/:id/kiosk-sessions` (start a form on it, returns a code), `POST /api/assessments/:id/kiosk` (a new code, to carry on), `POST /api/assessments/:id/kiosk/end`; and, public by design in `kiosk-routes.ts`, `POST /api/kiosk/start` (takes the code, signs out any staff session), `GET /api/kiosk/form`, `PATCH /api/kiosk/answers`, `POST /api/kiosk/submit`, `POST /api/kiosk/leave`. An intake on either (migration 0033): `POST /api/kiosk/intake/submit` and `…/intake/finish`, `POST /api/self-serve/:token/intake/submit` and `…/intake/finish`; `GET` and `PATCH answers` serve both, with `kind: "form" \| "intake"` |
| `intake-forms` | Building (`intake.manage`): `GET /api/intake-forms`, `POST /api/intake-forms` (`fromExample` starts from the example), `GET /api/intake-forms/:id`, `POST /api/intake-forms/:id/drafts`, `…/active`, `…/default`, `GET /api/intake-versions/:id`, `PUT /api/intake-versions/:id/items` (draft only), `POST /api/intake-versions/:id/publish`. Filling in: `GET /api/intake-forms/in-use` (admitters, form-fillers, readmitters); at admission through `POST /api/participants/intake`'s `intakeForm` or `intakeHandoff` (kiosk or link), at readmission `POST /api/episodes`'s `intake`; on the record `POST /api/participants/:id/intakes` finishes the open stay's (one under way, or none); with the participant `POST /api/intakes/:id/kiosk`, `…/kiosk/end`, `…/link`, `…/link/revoke`; then `POST /api/intakes/:id/documents/:documentId/confirm` (the intake's own recorder only). Reading: `GET /api/participants/:id/intakes`, `GET /api/intakes/:id` |
| `incoming-referrals` | `GET /api/incoming-referrals?view=open\|outcome_owed\|all`, `GET /api/incoming-referrals/counts`, `POST /api/incoming-referrals`, `GET /api/incoming-referrals/:id`, `POST /api/incoming-referrals/:id/notes`, `POST /api/incoming-referrals/:id/close`, `POST /api/incoming-referrals/:id/link` (to an already-active record), `POST /api/incoming-referrals/:id/outcome-reported`, `PATCH /api/incoming-referrals/:id` (received time, priority, the plan's dates, why outreach was late). First outreach within 72 hours (`outreach.ts`): `POST /api/incoming-referrals/:id/outreach`, the case manager's way in from the record `POST /api/participants/:id/referrals-in/:referralId/outreach` and `…/late-reason` (`notes.write`), and `POST /api/referral-outreach/:id/void`. Admitting from one goes through intake or readmission with `incomingReferralId` |
| `partner-links` | Links partner agencies use to send referrals in, signed out (`partner_links.manage`): `GET /api/partner-links`, `POST /api/partner-links` (returns the secret once), `POST /api/partner-links/:id/replace`, `POST /api/partner-links/:id/revoke`. And, public by design in `public-routes.ts`, `GET /api/partner-referrals/:token` (the partner's name and the `partner_referral_needs` list only) and `POST /api/partner-referrals/:token` (a receipt and reference only; capped per link per hour in the database and per address in memory; a honeypot field; refusals name fields, never values). What arrives is an ordinary row in `incoming_referrals` with `partner_link_id` and no `recorded_by_id` |
| `record-export` | `POST /api/participants/:id/record-export` — the whole record, with a purpose; audited |
| `documents` | `GET /api/participants/:id/documents`, `POST /api/participants/:id/documents` (returns a signed upload link), `POST /api/documents/:id/confirm`, `GET /api/documents/:id/file` (the file itself, for the viewer), `POST /api/documents/:id/void` |
| `client-assistance` | Appointments, transportation and financial assistance, a log each. Read by anyone who can see the client: `GET /api/participants/:id/appointments`, `…/rides` (with `spent`, rides that are over only), `…/financial-assistance` (with its totals, and what the Housing tab's paid deposits come to). Write, each with its own permission (`appointments.write`, `transportation.write`, `financial_assistance.write`) and the caseload rule: `POST` on the same three paths (an appointment or ride with `repeat`, `{ everyWeeks, times }`, adds that many separate entries, `REPEAT_MOST` at most), `PATCH /api/appointments/:id`, `/api/rides/:id`, `/api/financial-assistance/:id`; `POST /api/appointments/:id/outcome`, `POST /api/rides/:id/outcome` (with the final price); `POST …/:id/void` on all three |
| `follow-ups` | `GET /api/follow-ups` (QA's queue), `POST /api/follow-ups` (record a call), `GET /api/follow-ups/re-enrollment-requests` |
| `dashboard` | `GET /api/dashboard` (with `schedule`: appointments for `SCHEDULE_DAYS` days from today, the first and last of those days, and past ones with no outcome, `scheduleFor` in `client-assistance`; null without `appointments.write`) |
| `compliance` | `GET /api/compliance` (`compliance.view`): every finding on the clients the caller can see, per client and per case manager, derived at read time from the same rules as the dashboard plus consents on file (run out, or running out within 30 days, each kind on its own; none on file isn't a finding) and notes waiting 7 days or more for review. `GET /api/compliance/outreach`: health plan referrals by month, reached out to on time, late or not at all, and the late and missed ones. The compliance report (`report.ts` reads the facts, `checks.ts` decides, no database): `GET /api/compliance/report`, `POST /api/compliance/report/export` (CSV; `reports.export` as well), `GET /api/participants/:id/compliance` (one client, for whoever can open the record). Which forms it reads (`setup.ts`, `admin.settings.manage`): `GET /api/compliance/setup`, `PUT /api/compliance/setup/:topic` |
| `reports` | `GET /api/reports/subjects` (the catalog, as the caller may use it), `POST /api/reports/run` (on screen, first 500 rows), `POST /api/reports/export` (CSV, audited). Saved: `GET /api/saved-reports` (own and shared), `POST /api/saved-reports`, `PATCH /api/saved-reports/:id` (owner only), `POST /api/saved-reports/:id/retire`, `POST /api/saved-reports/:id/run`, `POST /api/saved-reports/:id/export`. The catalog itself is `lib/reporting.ts` |
| `client-tags` | Tags on a client: the contract or funded program they're served under (`participants.tag`, and the client the caller's to change). `POST /api/participants/:id/tags` (`{ tagId, startsOn?, endsOn? }`), `PATCH /api/participant-tags/:id` (the days only), `POST /api/participant-tags/:id/remove`. Read through `GET /api/participants/:id` (`tags`: every live one with its derived `state`) and `GET /api/participants` (`tags`: chips for the ones current today, closed list too) |
| `billing` | ECM invoices to a health plan (DHCS file layout, ported from WSL). On a record (`billing.view`, caseload checked): `GET /api/participants/:id/billing` (enrollments, billed notes with their derived state); `POST /api/participants/:id/ecm-enrollments` and `POST /api/ecm-enrollments/:id/disenroll` (`billing.enroll`). On a note: `GET /api/notes/:id/billing` (with `codes`, the ECM codes that fit the note for its billing code dropdown, and `diagnosisCodes`, NMBM's Settings list), `POST /api/notes/:id/billing` (`billing.encounters.record`; day, staff type, contract and HCPCS code are derived, never sent), `PATCH /api/ecm-encounters/:id` (until invoiced), `POST /api/ecm-encounters/:id/void` (`billing.encounters.void`). Invoices (`billing.invoice`, and every client visible): `GET /api/billing/invoices`, `POST /api/billing/invoices/preview`, `POST /api/billing/invoices`, `PATCH /api/billing/invoices/:id` (paid, rejected, voided — voiding frees its lines), `POST /api/billing/invoices/:id/file` (the CSV, audited). Invoices carry a `program` (`ecm` default, or `community_supports`), one program each. Community Supports (`community-supports.ts`, migration 0043): `GET`/`POST /api/housing-services/:id/billing` and `/api/housing-deposits/:id/billing` (the DHCS codes for the authorization's service with the units and rate each would bill; units and a deposit's charge are derived, never sent), `PATCH /api/cs-billing-lines/:id` (until invoiced), `POST /api/cs-billing-lines/:id/void`, `PUT /api/cs-authorizations/:id/contract` (`billing.enroll`); the record's `GET /api/participants/:id/billing` also returns `csLines`. Rates by code: `POST /api/billing/cs-rates`, `POST /api/billing/cs-rates/:id/retire` (`billing.configure`), listed in setup as `csRates`. Setup (`billing.configure`): `GET /api/billing/setup`, `PUT /api/billing/profile`, `POST /api/billing/contracts`, `PATCH /api/billing/contracts/:id`, `PUT /api/billing/staff/:id/npi`. `GET /api/billing/contracts` for anyone holding a billing permission |
| `config` | The lists other pages offer, kept by the administrator (`CONFIG_LISTS` in `@nmbm/shared`: note services, care plan goal categories, referral services, partner agencies, consent forms, the four interim housing lists, and the needs a partner can tick on a referral link — exit outcomes carry `exit_counts`, what each counts as in the figures, and a note service can have subcategories, `parentId`, and count as housing work, `housingWork`) and note templates. Read: `GET /api/config/lists` (any form-filler, `participants.tag`, and `housing.beds.manage`), `GET /api/note-templates?participantId=` (note writers: only the templates offered to them on that record, built ones with their published questions), `GET /api/note-template-versions/:id` (a built template's questions, for showing a note). Admin (`admin.settings.manage`): `GET /api/admin/config`, `POST /api/admin/config/lists/:list/items`, `PUT /api/admin/config/lists/:list/order` (`parentId` for one service's subcategories), `PATCH /api/admin/config/items/:id`, `POST /api/admin/config/items/:id/retire`, `…/restore`; templates `POST /api/admin/note-templates` (`built` for one built from questions, `startFrom` a clinical form's fields), `PUT /api/admin/note-templates/order`, `PATCH /api/admin/note-templates/:id` (also who it's offered to: `roleIds`, `tagIds`, `clinicalStaffOnly`, `goalRequired`), `…/retire`, `…/restore`, `…/duplicate` (any template into a new built draft); built templates (`config/note-template-builder.ts`) `GET /api/admin/note-templates/:id`, `POST …/:id/drafts`, `PUT /api/admin/note-template-versions/:id/items` (draft only), `POST …/:id/publish` |
| `housing` | Read: `GET /api/participants/:id/housing`, `GET /api/housing/overview`. Situation: `POST /api/participants/:id/housing-statuses`, `POST /api/housing-statuses/:id/void`. Authorizations: `POST /api/participants/:id/cs-authorizations`, `POST /api/cs-authorizations/:id/decision`, `…/end`, `…/void`. Work: `POST /api/participants/:id/housing-services`, `POST /api/housing-services/:id/void`. Work written as a note (`work-notes.ts`, which keeps the log in step with notes; the note routes call it): `POST /api/notes/:id/housing-log/off` (with a reason), `…/on`; the record's read also returns `waiting` and `logsAsNotes`. `POST …/housing-services` is refused once a note service counts as housing work. Homes: `POST /api/participants/:id/tenancies`, `POST /api/tenancies/:id/move-out`, `…/void`. Deposits: `POST /api/participants/:id/housing-deposits`, `POST /api/housing-deposits/:id/decision`, `…/paid`, `…/void`. `POST /api/housing/service-export` (CSV, audited) |
| `interim-housing` | The bed board (`housing.beds.view` to read). Read: `GET /api/housing/sites`, `GET /api/housing/sites/:id/board` (beds, who is in each — a client off the viewer's caseload shows as taken, unnamed — and the reviews and calls due), `…/placements` (with `notShown`), `…/utilization` (monthly and quarterly; `?type=` for one bed type), `…/setup`, `GET /api/housing/placements/:id`; on a record, `GET /api/participants/:id/housing-placements`. Placements (`housing.beds.manage`, and the client on the caller's caseload): `POST /api/housing/placements`, `PATCH /api/housing/placements/:id` (rent, details, hold), `…/exit`, `…/move`, `…/void`. Reviews and calls (`housing.beds.follow_up`): `POST /api/housing/placements/:id/reviews`, `…/follow-ups`, `POST /api/housing/placement-reviews/:id/void`, `POST /api/housing/placement-follow-ups/:id/void`. `POST /api/housing/placements-export` (`housing.export`, CSV, audited). Setup (`housing.beds.configure`): `POST /api/housing/sites`, `PATCH /api/housing/sites/:id`, `POST /api/housing/rooms`, `PATCH /api/housing/rooms/:id`, `POST /api/housing/rooms/:id/beds`, `PATCH /api/housing/beds/:id`, `POST /api/housing/beds/:id/outages`, `POST /api/housing/outages/:id/end`, `…/void`, `PUT /api/housing/month-notes` |
| `admin` | `GET /api/admin/users` (each with `lastSignedInAt`, the newest `auth.signed_in` audit line), `GET /api/admin/roles`, `POST /api/admin/users/:id/roles`, `DELETE /api/admin/users/:id/roles/:roleCode`, `POST /api/admin/users/:id/deactivate`, `POST /api/admin/users/:id/reactivate`, `POST /api/admin/users/:id/permission-extras` (`{ permission, reason, expiresOn? }`) and `POST /api/admin/permission-extras/:id/revoke` (`admin/extras.ts`; each person's extras come with `GET /api/admin/users`, current ones with `GET /api/admin/permissions`), `GET /api/admin/staff-invites` (with the Workspace domain), `POST /api/admin/staff-invites`, `PATCH /api/admin/staff-invites/:id`, `POST /api/admin/staff-invites/:id/withdraw` (`admin/invites.ts`, which also holds `findOrProvisionUser`, the first sign-in), `GET /api/admin/audit`, `GET /api/admin/settings`, `PUT /api/admin/settings/:key`, `GET /api/admin/permissions`, `PUT /api/admin/roles/:role/permissions/:permission`, `POST /api/admin/roles`, `PATCH /api/admin/roles/:role`, `POST /api/admin/roles/:role/retire` (`admin/permissions.ts`) |
| `feedback` | `POST /api/feedback`, `GET /api/feedback/mine`, `GET /api/feedback`, `PATCH /api/feedback/:id/status`. Who is emailed each report (`emails.ts`, `admin.settings.manage`): `GET /api/admin/feedback-recipients`, `POST /api/admin/feedback-recipients`, `…/:id/remove`, `…/test` |
| `notifications` | `GET /api/notifications` (the caller's own; polled, so it's a `background` route that doesn't keep the session alive), `POST /api/notifications/read` (`{ ids? }`, all without). Both PUBLIC_BY_DESIGN: any signed-in person, only their own |
| `plugins/auth.ts` | `GET /auth/google/login`, `GET /auth/google/callback`, `POST /auth/logout`, and in non-production with `ALLOW_DEV_LOGIN` only: `GET /auth/dev-login`, `GET /auth/dev-login/accounts` |
| `lib/storage.ts` | `PUT /api/local-storage/*` — registered only when there's no `DOCUMENTS_BUCKET` (development and tests); a signed query string is the gate |

Consents and referrals have no list endpoint of their own. Both are read
through `GET /api/participants/:id`, because neither is ever looked at
except in the context of one person's record.

## API libs

| File | What it is |
|---|---|
| `lib/caseload.ts` | `resolveScope`, `caseloadParticipantIds`, `formerCaseload`, `canSeeParticipant` — U5 scoping and R10's closed-record access |
| `lib/rules.ts` | The M6 no-contact ladder and M9 care plan clocks, derived in one place |
| `lib/follow-ups.ts` | `followUpSchedule`, `addMonths` — M12's schedule, derived from an episode's end date |
| `lib/storage.ts` | `StorageProvider`: `GcsStorageProvider` (signed V4 links, size range in the signature) or `LocalStorageProvider` (HMAC-signed stand-in); `opaqueKey`, `createStorageProvider` |
| `lib/rate-limit.ts` | `fixedWindowLimiter` — per-instance, in-memory request counts for the public partner routes. A speed bump only; the real cap is in the database |
| `lib/client-address.ts` | `trustCloudRun`, `clientAddress` — whose address the per-address limits count: the one Cloud Run saw, never one the visitor wrote in a header; an IPv6 /64 as one |
| `lib/client-lock.ts` | `lockClient` — holds a client's row for a transaction, for whatever checks then writes across their notes, housing log and billing |
| `lib/csv.ts` | `csvCell`, `toCsv` — RFC 4180 quoting plus the formula-injection guard. Any CSV export goes through this |
| `lib/settings.ts` | `getSetting`, `listSettings`, `updateSetting` — admin-changeable values, declared with defaults and bounds in `@nmbm/shared` (`APP_SETTINGS`) |
| `lib/notify.ts` | `notify`, `notifyAssigned` — tells people something happened; called by the service that did it, in its transaction |
| `lib/mail.ts` | `GmailMailer`, `createMailer` — sends as `MAIL_SENDER` through the Gmail API, keyless; null when it isn't set. Tests pass their own `mailer` to `buildServer` |
| `lib/draft-saves.ts` | `claimDraft`, `markPublished` — a builder's draft saved at the revision the page saw (row locked, so two saves at once can't both pass), published only at the revision checked; a run of one person's saves is one audit line (`DRAFT_SAVE_AUDIT_GAP_MS`) |

## API plugins

| File | What it is |
|---|---|
| `plugins/auth.ts` | Google OIDC (Workspace SSO) with `state`, session regeneration, idle timeout, `safeReturnTo`, sign-in audit, dev login |
| `plugins/authorize.ts` | `authorize(code)`, `authorizeAny([...])`, `CAN_READ_PARTICIPANTS`, `getPermissions` |
| `plugins/session-store.ts` | `PostgresSessionStore` — sessions shared across instances, keyed by a hash of the id; saved only while still current, so a slow request can't bring back a session that was signed out |
| `plugins/web-app.ts` | Serves the web build (with the app's routes falling back to `index.html`) and sets the security headers |
| `plugins/audit.ts` | `writeAudit(db, entry)` — append-only |
| `plugins/errors.ts` | `AppError` plus `badRequest`/`notFound`/`conflict`/`forbidden`/`unprocessable`, and `registerErrorHandler` |

`authorizeAny` exists because `participants.read.all` does not imply
`participants.read.own`. A route that accepts either takes
`CAN_READ_PARTICIPANTS` rather than naming one — getting this wrong
locked the Clinical Director out of the caseload entirely.

## Web pages

`packages/web/src/pages/`, routed in `App.tsx`. Everything below the
first is behind the session check.

| Path | Page | What it's for |
|---|---|---|
| `/f/:token` | `self-serve-page.tsx` | A participant's own form: passcode, then one form. Routed before the session check in `App.tsx` and uses its own fetch, never `lib/api.ts` |
| `/refer/:token` | `partner-referral-page.tsx` | A partner agency's referral form. Routed before the session check, like `/f/`, with its own fetch; clears itself once sent |
| `/kiosk` | `kiosk-page.tsx` | The assessment kiosk a tablet sits on: code, one form, thank you, back to the code screen. Locks itself when left (`kiosk_idle_minutes`). Routed before the session check, own fetch, like `/f/:token`; a worker handing over their own device arrives with the code in the fragment |
| `/login` | `login-page.tsx` | Google sign-in, the reason for any refusal (`?error=` codes from `SIGN_IN_ERRORS` in `@nmbm/shared`), and the dev sign-in panel when the server offers it |
| — | `holding-pages.tsx` | Shown instead of the app: signed in with no role yet, or the server can't be reached |
| `/` | `dashboard-page.tsx` | What needs attention: health plan referrals with no first outreach yet (logged from the card), care plan clocks, the no-contact ladder, upcoming appointments for the week from today and past ones with no outcome, notes awaiting review, referrals with no outcome. Cards in a row-aligned grid (`.ds-today`), most urgent first, five rows each until "View all", an empty card kept in place; "Need attention" jumps to the first card with work in it (never Upcoming Appointments, which is what's coming, not what's owed) |
| `/participants` | `participants-page.tsx` | Caseload list, scoped server-side, with each client's last contact this stay, case manager (and secondary) and current tags, a filter for the last two (`?worker=`, matching either; `?tag=`), offered from the clients shown, and sorting by any column but tags (`?sort=contact`, `-contact` the other way; `sortRows` in `@nmbm/shared`); a Closed tab (everything, with the last case manager, for intake and supervisors) or Recently closed (a worker's own former clients, with the date access ends) |
| `/participants/new` | `intake-page.tsx` | Admission — record, episode and assignment (and an optional secondary case manager) in one act, with optional contact, address, insurance and emergency contact; below them the intake form in use (`components/intake-form-fields.tsx`), its files uploaded after the admission is accepted |
| `/participants/:id` | `participant-detail-page.tsx` | The record, in tabs (`?tab=` care-plan, housing, appointments, transportation, financial, forms, referrals, case; Overview by default): flags, details (edit with `participants.update`), notes with their date of service, filtered by outcome, service and author (`?contact=&service=&author=`, `components/history-filters.tsx`), care plan, housing, consents, forms and assessments, documents, referrals, episode history and the client's tags (Case tab, `components/client-tags.tsx`; current ones as chips under the name); on a closed record, readmission |
| `/assessments/:id` | `assessment-page.tsx` | Filling in a form (saves as you go, sections and follow-ups appear as earlier answers are given, documents upload as they're chosen), or reading and printing a completed one, its files opening from it |
| `/participants/:id/intake` | `record-intake-page.tsx` | Finishing the open stay's intake: one opened at readmission, one the participant didn't finish (their answers and version come with it), or a stay without one |
| `/intakes/:id` | `intake-view-page.tsx` | One filled-in intake against its own version: answers, consents with the words agreed to, files and whether they arrived; print |
| `/participants/:id/export` | `record-export-page.tsx` | Choose a purpose, then the whole record laid out for print / PDF, plus a data download |
| `/referrals-in` | `incoming-referrals-page.tsx` | Intake's queue of people referred to NMBM: to deal with (a plan's referral nobody has tried to reach yet first, soonest deadline at the top, with the time left), referrer still to be told, all |
| `/referrals-in/:id` | `incoming-referral-page.tsx` | One referral: first outreach (the 72-hour question, its answer, attempts logged; `components/first-outreach.tsx`, shared with the record and Today), notes, matching records, admit / readmit / add to current stay / close, referrer told |
| `/notes/:id` | `note-page.tsx` | One note on its own page: a clinical note section by section, a plain one in full, its particulars beside it, print; its author changes any part of it here, whatever its review says, and what it said before is under Earlier versions. The record's contact history is a row per note that opens it |
| `/participants/:id/notes/new` | `new-note-page.tsx` | Writing any note (always from a template: text, built, or SOAP, DAP, GIRP), one centered column; reached from "Add a note" on the record's contact history. `?template=&date=&service=&goal=` start it from those; `?draft=` carries on an unfinished one, and is added once the note is first autosaved. Saved, it returns to the record's overview with what was saved and the new note marked |
| `/notes/review` | `note-review-page.tsx` | The U6 queue: each case manager with notes awaiting approval, how many, and the oldest (closed cases last) |
| `/notes/review/:caseManagerId` | `note-review-page.tsx` (`CaseManagerNotesPage`) | One case manager's notes (`none` for closed cases), a row each; a row opens the note in a dialog to approve or return (the reason box appears on Return), and the dialog moves on to the next note after each decision |
| `/care-plans/review` | `care-plan-review-page.tsx` | The same, for care plans |
| `/programs` | `programs-page.tsx` | Programs and their cohorts; for `programs.manage`, new program and add a cohort |
| `/housing` | `housing-page.tsx` | In tabs (`?tab=`): the interim housing bed board (by default), Placements (list and CSV), Utilization (monthly and quarterly, with month notes), Rooms and beds (setup, outages); then Community Supports — housing across the caseload: authorizations awaiting a decision or ending soon, deposits to approve or pay, authorized clients with no situation recorded, recent move-ins; the service-log CSV for `housing.export` |
| `/follow-ups` | `follow-ups-page.tsx` | M12: QA's call queue, and who asked to come back (intake sees only the latter) |
| `/cohorts/:id` | `cohort-page.tsx` | The M14 grid — sessions across, people down — and the take-attendance panel; flags anyone whose NMBM services have ended. For `programs.manage` (`components/cohort-setup.tsx`): start / complete / cancel / reopen, add class dates, enroll by search, withdraw with a reason |
| `/enrollments/:id/participation` | `participation-record-page.tsx` | The printable proof a probation officer receives |
| `/compliance` | `compliance-page.tsx` | Compliance (QA monitoring). Findings: a tile per kind of finding (clicking one filters), a row per case manager with their counts, and the clients with findings, filterable by case manager and finding, each linking to the right tab of the record. First outreach (`?tab=outreach`, `components/outreach-compliance.tsx`): the monthly count and the late or missed ones. Compliance report (`?tab=report`, `components/compliance-report.tsx`): eight areas, an area's questions with gaps (`&area=`), a question's clients and what each is missing (`&q=`), filtered by case manager, health plan, tag and ECM |
| `/compliance/report`, `/participants/:id/compliance` | `compliance-report-page.tsx` | The report on paper, all 37 questions in order: every client in the filter (names only when asked for), or one client |
| `/admin/users` | `admin/users-page.tsx`, `admin/staff-invites.tsx`, `admin/staff-extras.tsx` | Staff added before their first sign-in, with their roles (add, edit, remove); accounts, roles, deactivation, last sign-in and a flag on anyone active who hasn't signed in for 60 days (the access review); each person's extra permissions (with reason and last day, locked until "Edit extras", read back and confirmed before saving; ended and removed ones kept) |
| `/admin/audit` | `admin/audit-page.tsx` | The audit log, newest first: the latest 100 (500 on "Show older entries"), searchable by person, action and detail; an entry the server marks `redacted` (about a client, for a reader who can't see every client) shows as hidden |
| `/admin/permissions` | `admin/permissions-page.tsx` | What each role can do, one role at a time or compared, locked until Edit (ticks are a draft, read back and confirmed before anything is sent, gains before removals, stopping at the first refusal); search, area and changes-only filters; new, renamed and retired custom roles. Gold dot = differs from the default. People in a role who hold extra permissions are named on it and on each permission row, and every current extra is listed at the bottom, soonest to end first |
| `/admin/settings` | `admin/settings-page.tsx`, `admin/config-panels.tsx` | Where the rest of the system is configured, in tabs (`?tab=`): Limits (the numeric settings, each locked until Edit and confirmed before saving), Note services (each with its subcategories, folded away until opened, and which count as housing work), Note templates, Care plan goals (the categories), Client tags, Diagnosis codes (the ICD-10 codes billing offers), Referrals (partners and services), Consent forms, Housing lists (exit outcomes with what each counts as, agreements, referral sources, target populations), Feedback emails (`admin/feedback-emails-panel.tsx`: who is emailed each report, and a test), Compliance report (`admin/compliance-setup-panel.tsx`: which forms, questions and referral services the report reads), and System lists (the lists rules depend on, read-only, with why) |
| `/billing` | `billing-page.tsx` | Health plan billing: Invoices (`billing.invoice`; a period and contract, a live preview of what's ready and what's waiting, download, mark paid, rejected or voided) and Setup (`billing.configure`; the organization's billing profile, contracts with their invoice payer and unit rate, staff NPIs, Community Supports rates by contract and code, DHCS's codes read-only, ECM and Community Supports apart). An invoice is raised for ECM or Community Supports. Enrollments sit on the record's Case tab, billing a note on the note page (`components/billing/billing-section.tsx`), and Community Supports billing beside each housing service and paid deposit, with each authorization's contract, in the Housing section (`components/billing/cs-billing.tsx`) |
| `/reports` | `reports-page.tsx` | The report builder: subject, columns or counts, dates, filters; run, print, download, save and share |
| `/feedback` | `feedback-page.tsx` | Report an issue |
| `/admin/forms` | `admin/forms-page.tsx` | NMBM's forms: which exist, which version is live |
| `/admin/forms/:id` | `admin/form-builder-page.tsx` | Build a draft — sections, questions, document uploads and information, each with a show-if rule — with a live preview, what still stops it being published, publish; past versions read-only |
| `/admin/intake` | `admin/intake-forms-page.tsx` | The intake forms (also Settings → Intake): which version is live, which is the default |
| `/admin/note-templates/new` | `admin/new-note-template-page.tsx` | Adding a note template, opened by "Add a template" on Settings → Note templates: built from questions (blank or from a clinical form's fields, then on to its questions) or starting text (then back to the list), with its service, outcome and who it's offered to |
| `/admin/note-templates/:id` | `admin/note-template-builder-page.tsx` | A built note template's questions: sections, questions (the forms' kinds and a time of day) with help, an example in the box and a starting answer, guidance, required-when-shown, a show-if rule on the outcome or an earlier answer; live preview with the outcome to try; publish; edit a published version as a new draft |
| `/admin/intake/:id` | `admin/intake-builder-page.tsx` | Build a draft: sections, questions, uploads, consents and information, each with a show-if rule; live preview with a health plan and age to try; publish; default; retire |
| `/admin/feedback` | `admin/feedback-admin-page.tsx` | The triage queue, with whether each report's email went out |
| `/admin/partner-links` | `admin/partner-links-page.tsx` | Make a partner's referral link (shown once), replace or revoke it; how many referrals each has sent |

The look is the NMBM Design System: tokens, typefaces and component
classes in `packages/web/src/design/`, generated from
`packages/web/design-system/tokens.json`; how to use them is in
`docs/BRANDING.md`.

Shared components in `packages/web/src/components/`: `app-shell.tsx`
(the side navigation, which hides what the signed-in user cannot reach,
collapses to icons and is a drawer on a phone; `nav-icons.tsx` draws its
icons), `tabs.tsx` (the record's tabs), `show-more.tsx` (latest ten of a
long list, and a button for the rest), `page-header.tsx` (every staff
page's title, buttons and intro), `data-table.tsx` (every table of data,
its column widths declared; the rule is in `docs/BRANDING.md`), `dates.tsx`
(every date on screen: `DateText`, `Timestamp`, `formatDay`), `sign-out-button.tsx`, `brand-mark.tsx`, `flags.tsx` (the attention badges derived in
`lib/rules.ts`), and the five sections the participant record composes
— `care-plan-section.tsx` (with `care-plan-goals.tsx`: the goals, their category tags, close, reopen and void), `consents-section.tsx`,
`assessments-section.tsx`, `documents-section.tsx`, `referrals-section.tsx`.
`form-fields.tsx` draws a form being filled in, for staff, the link, the
kiosk and the builder's preview alike (`useFormFiles` holds its uploads);
`upload-field.tsx` and `info-text.tsx` are one upload item and one
information item, on forms and intakes. `item-editor.tsx` is the card the
form and intake builders share for editing an item, and `builder-bar.tsx` is the bar at the foot of all
three builders (add, publish, saved or not).
`clinical-note.tsx` is the SOAP, DAP and GIRP form and the note read
back in section order (note page, review dialog, export). `note-form.tsx`
is the form for a new note and for changing one, autosaved as it's
written; `unfinished-notes.tsx` lists those not saved yet, on Today and
on the record.
`breadcrumbs.tsx` is the trail above a page that sits under another
(a record, a note, a form being filled, export, intake, a referral, a
cohort and its participation records, a case manager's review queue, a
form or note template being built or added); top-level pages have none. `app-shell.tsx`'s `UNDER`
keeps the nav lit for pages outside their area's address (a note under
Clients, a cohort under Programs).
`housing-section.tsx` is the record's Housing section (situation,
authorizations, work log with the notes waiting for an authorization,
home, deposits; "Log housing work" opens the new-note page with
`?work=housing`) and `money()`, the one place a
money string is formatted for display. `appointments-section.tsx`,
`transportation-section.tsx` and `financial-assistance-section.tsx` are
a tab each, built from `record-log.tsx` (the panel, row forms, void form
and day-and-time the three share); a receipt goes through
`lib/documents.ts`, the upload the Documents section uses too.
`document-viewer.tsx` opens a document in a dialog, from Documents, a
receipt or a form's files: PDFs through `lib/pdf.ts` (PDF.js, loaded only
then; its fonts and decoders are put in the build by `vite.config.ts`),
photos as they are.
`care-plan-coverage.tsx` is the care plan's areas and who it was shared with,
`contact-details.tsx` a note's time, method and what it covered, and
`support-people.tsx` the people a client wants involved, on the Case tab.
`client-details.tsx` is the details boxes, shared by intake and the
record's Details section. `question-field.tsx` renders one question, the same way for the
staff page, the builder's preview and the participant's link.
`participant-link.tsx` shows a new link and passcode once, and a
link's state with its replace and withdraw actions; `kiosk-handover.tsx`
does the same for a kiosk code. `participant-form.tsx` is the form as a
participant sees it, with its autosave, shared by the link and the kiosk.

`lib/draft-autosave.ts` is the autosave of the three builders (forms,
intake forms, note templates) and of the note form: a save after each pause in typing, only ever to
a draft, with the revision it was made from; other tabs' saves picked
up when this one has nothing unsaved and a choice offered when it has;
`components/autosave-status.tsx` says where it's got to, beside Publish.
The server half is the API's `lib/draft-saves.ts`, and
`modules/notes/drafts.ts` for notes.

`lib/tab-title.ts` names the browser tab on pages about one client, by
client ID and never by name: titles stay in the browser's history.

`lib/use-me.ts` tells signed out, session expired and server
unreachable apart; `lib/api.ts` handles a session ending mid-page;
`lib/labels.ts` holds display labels shared across pages.
`components/participant-search.tsx` is the search used on the Clients
page and the intake form; `components/follow-up-call-form.tsx` records a
call from the queue or the record. Today lists "Returned notes"
for anyone who writes notes, and the record's contact history
says which returned notes are theirs to revise, on the note's page.

`lib/use-notifications.ts` asks for the signed-in person's notifications
every 15 seconds while the page is on screen; `components/notifications.tsx`
is the bell, its panel and the pop-up for a new one, all placed by
`app-shell.tsx`.

Hiding a nav link is a convenience, never the control. Every page here
is behind a server-side permission check on the endpoints it calls.

## Database

`packages/db/src/schema/*.ts`, one file per domain area, mirroring the
module layout. `enums.ts` wraps `as const` arrays from `@nmbm/shared` in
`pgEnum`, so an enum is declared once and used in both places — same
convention as the WSL system this was adapted from.

76 tables and one view:

| File | Tables |
|---|---|
| `users.ts` | `users`, `roles`, `permissions`, `user_roles`, `role_permissions`, `role_permission_overrides`, `audit_log` |
| `participants.ts` | `participants`, `assignments`, `secondary_assignments`, `participant_tags` (client tags; current derived from the days, removed never deleted) |
| `episodes.ts` | `episodes` |
| `notes.ts` | `notes`, `note_revisions` (each version an edit replaced, whole), `note_drafts` (a note while it's being written; its author's only) |
| `care-plans.ts` | `care_plans` (`first_approved_at` outlives the approval; `coverage`), `care_plan_shares`, `care_plan_goals` (closed with an outcome or voided, never deleted; past target date derived) |
| `consents.ts` | `consents` |
| `compliance.ts` | `support_people`, `compliance_sources` (which forms, questions and services the report reads; taken off, never deleted). No results: those are derived |
| `referrals.ts` | `referrals` |
| `programs.ts` | `programs`, `program_cohorts`, `cohort_sessions`, `cohort_enrollments`, `session_attendance` |
| `funding.ts` | `funding_sources` (a row is a health plan contract: payer, invoice payer name and ID, unit rate, retired not deleted), `services` (still a placeholder) |
| `billing.ts` | `billing_profile` (one row), `ecm_hcpcs_codes` (DHCS's HCPCS coding guidance in full: ECM codes a note is coded as, and every Community Supports code for reference), `ecm_enrollments` (one covering any day), `ecm_encounters` (one live per note; charge checked in the database; voided, never deleted), `ecm_invoices` (the file kept with the invoice; `program` since 0043), `cs_rates` (a contract's rate per Community Supports code, one live), `cs_billing_lines` (a housing service or paid deposit billed, one live per piece of work) |
| `feedback.ts` | `feedback_items` (with whether its email went), `feedback_recipients` (removed, never deleted) |
| `notifications.ts` | `notifications` — pointers only: who, what kind, which record. One row per person, kind and thing |
| `settings.ts` | `app_settings` — one row per setting somebody has changed |
| `follow-ups.ts` | `follow_up_calls` — one row per call attempt; the schedule isn't stored |
| `assessments.ts` | `assessment_forms` (`clinical` since 0045), `assessment_form_versions`, `assessment_questions` (every item of a form, by `kind` since 0050; the name is from when they were all questions), `assessments`, `assessment_links` (hashes only), `assessment_kiosk_sessions` (hashes only; state derived from its timestamps), `kiosk_code_misses` (wrong codes by address, for the guessing limit) — answers are a jsonb map keyed by each question's stable id |
| `incoming-referrals.ts` | `incoming_referrals` (`received_at` null before 0053: not checked for outreach), `referral_outreach` (each attempt to reach the person, with when it was made and when it was typed; voided, never deleted), `incoming_referral_notes`, `partner_referral_links` (hashes only; a link's state is derived from `revoked_at` and `expires_on`) |
| `documents.ts` | `documents` — uploaded files; the bytes are in Cloud Storage under an opaque key. One uploaded on a form names the form and the item (`assessment_id`, `assessment_item_id`, both or neither) |
| `client-assistance.ts` | `appointments`, `rides` (optionally for one of the client's appointments), `financial_assistance` (optionally with a receipt from `documents`) — each on a stay; outcome and void all-or-nothing; voided, never deleted |
| `housing.ts` | `cs_authorizations`, `housing_statuses`, `housing_services`, `tenancies`, `housing_deposits` — every one voided, never deleted |
| `interim-housing.ts` | `housing_sites`, `housing_rooms`, `housing_beds`, `housing_bed_outages`, `housing_stays` (placements), `housing_stay_reviews`, `housing_stay_follow_ups`, `housing_month_notes` — occupancy and due dates are derived, never stored |
| `reports.ts` | `saved_reports` — the question (subject, columns, filters), never the answer; retired, never deleted |
| `sessions.ts` | `sessions` — sign-in sessions, keyed by a hash of the session id |
| `views.ts` | `v_no_contact_counts` (rebuilt per episode in 0006), declared to Drizzle with `.existing()` |

Migrations are hand-written SQL in `packages/db/src/migrations/`, listed
in order in `meta/_journal.json`:

| Migration | Adds |
|---|---|
| `0000_init` | Users, roles, permissions, participants, episodes, notes, funding placeholders |
| `0001_add_feedback` | `feedback_items` |
| `0002_case_management_rules` | Care plans, assignments, audit log, `v_no_contact_counts` |
| `0003_note_review` | The U6 review columns on notes and care plans |
| `0004_referrals_and_consents` | `consents`, `referrals` |
| `0005_programs_and_attendance` | The five program and attendance tables |
| `0006_episode_scoped_caseload` | One open episode per participant; repair of assignments left open on closed episodes; `v_no_contact_counts` rebuilt per episode |
| `0007_app_settings` | `app_settings` |
| `0008_follow_up_calls` | `follow_up_calls`, one settling result per milestone, search indexes on participants |
| `0009_sessions` | `sessions` |
| `0010_documents` | `documents`, `document_status` enum |
| `0011_assessments` | The four form and assessment tables; one draft per form |
| `0012_assessment_links` | `assessment_links`, one live link per assessment; `audit_log.actor_user_id` nullable for things a participant did |
| `0013_incoming_referrals` | The two referral-in tables; checks that admitted has a record and closed has a reason |
| `0014_cohort_status_canceled` | Renames the cohort status `cancelled` to `canceled` (North American spelling) |
| `0015_configurable_programs_and_permissions` | Program completion rules (default classes, late/excused count) and `role_permission_overrides` |
| `0016_custom_roles` | `roles.builtin`, `active`, `description`, `created_by_id`, `created_at`; active role names unique ignoring capitals |
| `0017_care_plan_per_stay_and_clinical_review` | Unique care plan per episode (fails, deliberately, on a database that already has two); `notes.clinical_review`, backfilled for interns' notes |
| `0019_housing_community_supports` | The five housing tables and their enums; checks for what an approved authorization must carry, money only on deposits, one current tenancy, a deposit never approved by who asked or voided once paid |
| `0022_interim_housing` | The eight bed-board tables; one open placement per bed and per person, one live review or call per milestone, an exit outcome exactly when there's an exit date; the housing list keys and `config_list_items.exit_counts` |
| `0023_housing_bed_types` | `housing_bed_type` enum; `housing_beds.bed_type` (existing beds interim), and `housing_stays.bed_type` kept as placed, nullable for rows the previous release writes during a deploy |
| `0025_partner_referral_links` | `partner_referral_links`; on `incoming_referrals`, the link, an address, a plan named in words, the needs ticked (as they read) and written, when consent was confirmed (required for a link referral), and `recorded_by_id` nullable (a referral needs a recorder or a link); `partner_referral_needs` as a list key |
| `0026_assessment_kiosk` | `assessment_kiosk_sessions` (one open per form, unused codes unique) and `kiosk_code_misses` |
| `0028_secondary_case_manager` | `secondary_assignments`: an optional second case manager, one open per client |
| `0029_care_plan_goals` | `care_plan_goals` and its outcome enum (closing and voiding each all-or-nothing); `notes.goal_id`, optional; `care_plan_goal_categories` as a list key. Its journal `when` follows 0028 (secondary case manager) |
| `0030_clinical_note_forms` | `note_templates.form` (SOAP, DAP, GIRP; a form template has no text); on `notes`, `template_id`, `clinical_form` and `clinical_content` (jsonb), a form only with content and a template, and only for a contact made. Its journal `when` follows 0029 |
| `0031_note_author_clinical` | `notes.author_clinical`: written by clinical staff or not, fixed when written; null before |
| `0034_client_tags` | `participant_tags` (days in order, removal all-or-nothing, one open-ended period per client and tag); `client_tags` as a list key. Its journal `when` follows 0033 (intake hand-off, PR 30), which merges first |
| `0035_client_ids` | `participants.client_number` from `participants_client_number_seq` (unique, and a trigger refuses any change), existing clients numbered in order of `created_at`; `client_id` generated from it (`NMBM-0001`, four digits at least); `external_id` (optional, not unique, searched by lower-case prefix). Its journal `when` follows 0034 |
| `0036_prior_authorization_number` | `participants.prior_authorization_number` (optional, 100 characters). Its journal `when` follows 0035 |
| `0037_health_plan_billing` | `billing_profile`, `ecm_hcpcs_codes` (seeded with DHCS's nine codes), `ecm_enrollments`, `ecm_encounters`, `ecm_invoices` and their enums; `users.npi`; on `funding_sources`, the invoice payer, unit rate, `active`, who added it and when; `ecm_encounters_same_client` trigger (a line's client is its note's). Its journal `when` follows 0036 |
| `0038_dhcs_hcpcs_codes` | On `ecm_hcpcs_codes`, `program` (ECM or Community Supports), DHCS's `service` name, `unit` and `billing_note`; `event_type` only on ECM codes; one live row per code and modifiers; DHCS's 42 Community Supports codes (guidance v1.3, January 2026). Its journal `when` follows 0037 |
| `0039_diagnosis_codes_list` | `diagnosis_codes` as a list key; such an item's label must be an ICD-10 code in capitals. Its journal `when` follows 0038 |
| `0040_note_template_builder` | Built note templates: `note_templates.built`, `description`, and who a template is offered to (`role_ids`, `tag_ids`, `clinical_staff_only`, `goal_required`) on every kind; `note_template_versions` (one draft each) and `note_template_items`; on `notes`, `template_version_id` and `template_answers`, both or neither, only from a template, never with a clinical form. Its journal `when` follows 0039 |
| `0041_user_permission_grants` | Extra permissions for one person on top of their roles: grant-only, with a reason and an optional last day; removal stamped, never deleted |
| `0042_builder_autosave` | `revision`, `saved_at`, `saved_by_id` on `assessment_form_versions`, `intake_form_versions` and `note_template_versions`: a save or publish naming a revision somebody else has saved past is refused (`draft_changed`), and a published version answers `not_a_draft`. Its journal `when` follows 0041 |
| `0043_community_supports_billing` | `cs_authorizations.contract_id`; `ecm_invoices.program` (default `ecm`); `cs_rates`; `cs_billing_lines` (exactly one of a housing service or deposit, charge checked, voided never deleted); triggers holding a line to its work's client and authorization, a paid deposit, a Community Supports code, and each program's lines to its own invoices. Its journal `when` follows 0042 (builder autosave, PR #47) |
| `0044_sign_in_lookup` | A partial index on `audit_log (actor_user_id, created_at)` for `auth.signed_in` lines, so the staff page's last sign-in stays quick as the log grows. Index only, no data change |
| `0045_clinical_forms` | `assessment_forms.clinical` (default false): only clinical staff read or work on what's filled in on a clinical form. Additive; every existing form starts unmarked |
| `0047_client_assistance` | `appointments`, `rides`, `financial_assistance` and their enums; checks that an outcome or a void is whole, a time is a time of day, a price isn't negative and assistance is more than zero. New tables only. Its journal `when` follows 0046 |
| `0048_notifications` | `notifications`, `feedback_recipients`; `feedback_items.emailed_at` and `email_error`. Additive. Its journal `when` follows 0047 |
| `0049_note_service_subcategories` | `config_list_items.parent_id`: a note service's subcategories, one level deep and on that list only (check and trigger); a name is unique among its siblings instead of across the list. Additive; every existing service stays one of its own. Its journal `when` follows 0048 |
| `0050_form_items` | Forms' section, document upload and information items: `assessment_questions.kind` (existing rows are questions) and a `type` that only a question has; `documents.assessment_id` and `assessment_item_id`; a form's file may have no staff uploader. Additive. Its journal `when` follows 0049 |
| `0051_note_revisions` | `note_revisions`: what a note said before each of its author's changes, with where it stood in review. A new table only. Its journal `when` follows 0050 |
| `0052_note_drafts` | `note_drafts`: a note, or changes to one, saved as it's typed; ended by the note it became or by being discarded, never both; one open per note being changed. A new table only. Its journal `when` follows 0051 |
| `0053_referral_outreach` | On `incoming_referrals`: the time received, priority, the plan's referral and assignment dates, and why outreach was late (all nullable); `referral_outreach` |
| `0054_compliance_report` | What the health plans' audit looks for that a record had no place for: on `notes` and `note_revisions`, `contact_details`; on `care_plans`, `first_approved_at` (backfilled from the audit log) and `coverage`; `care_plan_shares`, `support_people`, `compliance_sources`; on `ecm_enrollments`, the population and when the plan was told; on `incoming_referrals`, `plan_feed`; on `participants`, primary care. Additive. Its journal `when` follows 0053 |
| `0055_housing_work_notes` | Housing work as a note: `contact_result` gains `on_behalf`; which note services count (`config_list_items.housing_services`, `housing_activity`); `notes.work_minutes`, `work_method` and `housing_off_*`, the first two on `note_revisions` too; `housing_services.note_id`, one live entry a note, with deferred triggers that the two agree. Its journal `when` follows 0054 |
| `0018_service_date_and_contact_details` | `notes.service_date` (backfilled from `created_at` in Pacific time); `v_no_contact_counts` ordered by it; participant contact, address, CIN (unique), plan member ID, emergency contact |

## Seeds

`packages/db/src/seed/`.

- `reference.ts` is **required**. It writes the roles, permissions and
  grants that `authorize()` reads, and without it every authenticated
  route returns 403 — which presents as a broken login rather than as
  missing data. Each of the nine built-in roles gets the defaults in
  `DEFAULT_ROLE_PERMISSIONS` with NMBM's own choices
  (`role_permission_overrides`, made on the Permissions page) laid over
  them, so a deploy never undoes a choice. It also revokes grants that
  are neither, so removing a default from the code actually takes
  it away instead of leaving it granted forever. Roles NMBM added
  themselves are left exactly as they are.
- `synthetic.ts` is invented demo data: staff at `@nmbm.example.org`,
  twelve participants whose fixtures each exercise one rule (Irene
  Walsh is the disenrolled one, for R10; Price, Liu and Moreno show
  M12's overdue, due and asked-to-come-back states), and a
  running Anger Management cohort with six weekly sessions and three
  deliberately different attendance histories, an invented "Example
  needs assessment" with two follow-up rules, and three referrals in
  (new, being chased, closed with the referrer still to be told), and
  housing: Andre in a shelter with navigation work logged and a deposits
  authorization awaiting a decision, Dana moved in with a paid deposit
  and a furniture request waiting, Brenda's authorization about to run
  out. Bea Ward is the billing coordinator who approves deposits.
  The bed board has Example House (three rooms, six beds, bed 3A out
  for a mattress): Curtis placed with his 90-day review coming up,
  Frank on hold, Hector (Luis's client, so a taken bed Tasha can't
  name), Evelyn left for her family with her 30-day call due, and
  Jamal's finished stay with all three calls made. The four housing
  lists are filled in, exit outcomes with what each counts as.
  Nothing in it is real.
- `packages/api/src/synthetic/` is the synthetic data migrations: more
  demo data in numbered steps (`steps/`), applied once each on dev and
  staging, recorded in `synthetic_data.applied`; `guard.ts` keeps them
  out of production (`docs/DEPLOY.md`, "Synthetic data"). They live in
  the api package so a step can write through the pages' own services.
  `0001_every_area` adds 24 clients (NMBM-0013 to NMBM-0036 on a fresh
  database) through the default intake form, two of them handed off to
  the kiosk (Caleb) and a link (Yolanda); notes across each stay, some
  entered days late, SOAP/DAP/GIRP from Jordan Reyes and Renee Alvarez,
  one returned; care plans and goals; Kofi Osei (CHW) and Mei Tanaka;
  staff invites waiting, accepted and withdrawn; two demo ECM contracts
  with enrollments, billing on each note, one void, and invoices for
  the last two months (the older paid); assessments with staff and on
  the kiosk; Example Commons with six placements, reviews and month
  notes; three in the Anger Management cohort; referrals in, one
  through the partner link; four saved reports and four support
  tickets. `0006_compliance_report` adds an example ECM assessment and
  fills in most of what the compliance report reads, so every area it
  checks has something met and something missing.
  `0007_housing_work_notes` marks three subcategories of Housing
  navigation as housing work, with notes on the log (one billed) and
  notes waiting on a request.

## Deployment

`Dockerfile`, `cloudbuild.yaml` and `deploy/setup-gcp.sh` at the root;
`deploy/staging.sh` turns staging's database and trigger on and off;
`packages/db/src/release.ts` is the release job (migrate, then roles and
grants) and `packages/db/src/grant-role.ts` bootstraps the first
administrator. `packages/db/src/client.ts` is where the Cloud SQL socket
is handled. How it all fits: `docs/DEPLOY.md`.
