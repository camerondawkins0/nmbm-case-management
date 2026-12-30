# Invariants

Rules that come from NMBM's own discovery answers, not from convention.
Breaking one of these isn't a style issue — it's building the wrong thing.

## Void, not delete (M30)

Every domain table that represents something a user can "remove" gets a
status/void pattern instead of a `DELETE`. Matches WSL's hard rule, and
NMBM confirmed it directly: "I like the voiding of it to be able to get
the information."

## Caseload is server-side scoped (U5)

"Own assignments" means the `repository.ts` query filters by the caller's
assignments — never a client-side filter on a full list. A front-line CHW
who can, in principle, fetch another worker's participant by guessing an
ID is a bug here, not an edge case.

**A permission says what you may do, never whose records.** Every route
that takes an id — in the path, the query or the body — finds the
participant that id belongs to and checks the caller against it, after
the permission check. The three checks, in `lib/caseload.ts`:

- `canSeeParticipant` — reading: read.all, the current caseload,
  intake's read.closed on closed records, the former worker's window.
- `canWriteParticipant` (via `assertCanWrite`) — every write to a
  record: read.all or the current caseload only. The window and
  read.closed are read-only. The two writes made on closed records,
  readmission and follow-up calls, check sight instead and say so.
- `visibleParticipantIds` + `keepVisible` — lists that span records:
  the note and care plan review queues, the dashboard's approvals, the
  follow-up queue, come-back requests, class rosters. A reviewer only
  sees, and can only approve, what's on records they can see.

A class roster is whole for people who run classes (`programs.manage`
or `attendance.record` — marking attendance needs every name in the
room) and shows anyone else only their own clients.

The record says `canWrite`, so the page hides buttons that would be
refused; the server checks again regardless.

**Out of reach answers exactly as missing.** A record that isn't the
caller's gets the same 404, with the same words, as an id that names
nothing — never a 403 — so no request can be used to learn that a
record exists on someone else's caseload. `assertCanSee` and
`assertCanWrite` take the noun the request's id names ("Consent",
"Note", "Care plan"…) so the refusal matches that thing's own "not
found". A 403 means only that the caller lacks the permission for the
route at all, or (U6) the record is visible but the note is in the
other review chain.

**Changes come from this app's own pages.** A POST, PUT, PATCH or DELETE
carrying an Origin that isn't this site is refused
(`plugins/same-origin.ts`), on top of the SameSite=Lax session cookie.
Reads aren't affected, so a link from elsewhere still opens the app.
`test/direct-access.test.ts` sends each of these requests the way
curl would.

## Sign-off chains are real gates, not just visibility (U6)

- Clinical Director reviews/approves care plans for CHWs.
- CHW supervisor or Program Manager approves CHW notes, or returns them
  for revision.
- Clinical Director reviews notes and treatment plans for APCC/ACSW
  interns.

"Return for revision" is a state, not a delete-and-redo — the note or
plan stays, gets a status, and the original author can see why it bounced.

## No-contact counting is payer-conditional (M6)

Three consecutive failed contact attempts → prompt the CHW to prepare
exit documentation; two more non-contacts after that before disenrollment
is allowed. For Molina clients specifically, the 3rd attempt also
requires sending a specific disenrollment-warning letter. This is not a
generic "3 strikes" rule — the Molina branch is a distinct, required
step, not an optional notification.

Both halves are a gate on the close action, not a banner next to it:
`closeEpisode` refuses and says how many attempts are still needed, or
that the letter has to be recorded first. The gate binds **only the
`no_contact` closure reason** — somebody who completes the program,
moves away or asks to leave exits without any of this, and blocking
those would be inventing a rule NMBM never asked for.

## Care plan has two independent clocks (M9)

1. A 30-day completion countdown starting at enrollment.
2. A recurring review nudge every 2 weeks while the plan is still open.

These don't collapse into one clock — a plan can be late on the
completion deadline and still be due for its next 2-week review, and the
UI has to be able to say both at once.

## Consents expire a year after enrollment, not after signing (M16)

NMBM's words were "our consents can expire at a year after the client is
enrolled" — the anchor is the episode's start date, not the signature.
The two differ for anything signed mid-episode, and the earlier scaffold
had this wrong. `recordConsent` computes the expiry from the open
episode and stores which episode it counted from, so the working can be
shown. Still marked "are we in agreement" in discovery.

Whether a consent has expired is **derived at read time** from that
date, never read off the stored status column. A row saying "active"
next to a date in the past is precisely the bug that lets an expired
authorization release someone's information, and nothing here runs a job
to keep a stored status honest. `status` only carries a decision a
person made: revoked.

## A referral needs a signed release, and that one blocks (M15/M17)

M15 asked whether a signature "unlocks something else, like a referral".
It does, and unlike other consent gates this one refuses rather than
warns: sending a participant's information to an outside agency without
a current release isn't NMBM's preference to weigh, because there is
nothing authorizing the disclosure. The refusal distinguishes *no
release on file*, *expired* and *revoked*, because those lead to
different next actions.

The open half of M16 — whether a missing form should stop other work in
general — stays open. This rule doesn't settle it and shouldn't be read
as having settled it.

Revoking a release stops new referrals but leaves existing ones pointing
at it. What was authorized at the time is a fact about the past, and the
referral records which consent authorized it.

## Disenrollment archives immediately, but never hides the record (R10)

When an episode closes, the participant drops out of the active caseload
*right away* — not on a nightly job, not eventually. NMBM's framing: they
want "active" to stay accurate without checking by hand. The record
itself stays fully retrievable, for a returning participant or a
contractor/grantor request.

How that's held, and what must not be undone:

- **Active means an open episode**, decided in the query
  (`participants/repository.ts`), never by the page hiding rows. The
  dashboard and caseload counts follow from it.
- **Closing ends the assignment in the same transaction.** An assignment
  is responsibility for an active case, so nobody holds a closed one —
  which is also what keeps U9's "reassign before deactivating" check
  from being blocked by people who have already left. Ended, not
  deleted: who held the case stays answerable.
- **The M6 run belongs to an episode.** `v_no_contact_counts` (0006)
  counts notes within the open episode only, and a note can only be
  filed against the open episode. Counted per person, somebody
  disenrolled for no contact would come back already at three strikes.
- **One open episode per participant**, enforced by a partial unique
  index rather than by every writer remembering to check.
- **Closed records are a separate question**, answered three ways
  (`lib/caseload.ts`):
  - `participants.read.all` sees everything, closed included.
  - `participants.read.closed` (intake) sees every *closed* record and
    no active one — enough to find a returning participant and readmit
    them, without sight of every caseload.
  - The **last** assigned worker keeps read-only sight of a closed case
    for `former_worker_access_days` — at most 90 days, which is also
    the default; the Settings page can shorten it, never extend it.
    Changes are audited. Only the last: someone who handed the case on
    before it closed gets nothing. Readmission ends it, because the
    case is active again and belongs to whoever holds it now.
  The same rules decide both the Closed list and the by-id lookup, so a
  record can't be listed and then refuse to open, or the reverse.
- **Readmission, not a second intake.** `POST /api/episodes` opens a new
  episode linked to the last one, with a named worker, in one
  transaction — the same one act as intake. Reassignment on a closed
  record is refused: readmission is the way back.

Disenrollment does not withdraw anyone from a program cohort. NMBM:
disenrollment "means they are no longer receiving or participating in
services with the provider" — a court-ordered class may carry on
regardless. The roster flags them with the date services ended and
leaves the enrollment and its attendance alone.

Retention is separately confirmed at 7 years (R6, California state
requirement) — that governs when a closed record eventually leaves
storage, not when it leaves the active view.

## Work is reviewed by someone other than its author (U6)

Both halves of the sign-off chain now exist — care plans and notes —
and they behave the same way on purpose:

- Submitting and approving are different permissions. A CHW holding
  `care_plans.write` or `notes.write` cannot sign off their own work.
- Returning requires a reason, and the reason is shown to the author on
  the record they're fixing. A bounce with no explanation just costs
  them another round trip.
- **A note stays its author's to change after it's submitted**, every
  part of it: outcome, day, service, goal, template and what it says
  (Cameron, 2026-12-22, after a note logged as reached couldn't be made
  not reached). Nobody else changes it, and not once the client is out
  of the author's reach. What it said before each change is kept whole in
  `note_revisions`, approval included, and shown on the note's page.
- **Changing an approved note sends it back for review**, because the
  approval was of what it said then; an author who signs off their own
  chain signs the change too. Saving with nothing changed leaves the
  approval alone.
- **A reviewer decides on the version they read.** The queue gives each
  note's `revision` (how many times it's been changed) and the decision
  sends it back; one about an earlier version is refused.
- "Returned" is a state, never a deletion. The row keeps its id, its
  author and its history.
- **Two chains, routed by permission.** A note whose author holds
  `notes.reviewed_clinically` (interns, by default) goes to clinical
  review and only a `notes.approve.clinical` holder (the Clinical
  Director) can approve or return it; any other note needs
  `notes.approve`. Each reviewer's queue lists only what they can sign.
  Which chain a note is in is fixed when it's written
  (`notes.clinical_review`), so changing the author's roles later doesn't
  move notes already queued.
- `notes.reviewed_clinically` is a restriction, not access
  (`RESTRICTION_PERMISSIONS`): not holding it doesn't stop a staff
  manager giving a role that has it.
- A note written by someone who could sign off its own chain is approved
  on creation rather than queued. There is nobody above them, so
  queueing it would park it forever. Whether NMBM wants that is flagged
  in `docs/DISCOVERY_FOLLOWUP.md`.

## A note's template is offered, and a built note keeps its version

- **Every note is written from a template.** The plain note with none was
  retired (Cameron, 2026-12-22), in `recordNote` as well as on the form.
  Notes written before keep having none, and are edited as text or moved
  to a template; no note goes back to none. So a role with no template
  offered can't write notes, and one with only clinical forms can't log
  a missed contact: Settings → Note templates names those roles
  (`templateGaps`).
- A note names a template only if that template is offered to its author
  on that record when it's written: not retired, the author holding one
  of its roles (if it names any), clinical staff if it's for them, and
  the client carrying one of its client tags today (if it names any).
  The note form's list and `recordNote` decide this the same way
  (`offeredFilter`); hiding a template on the form is not the rule.
- A built template is offered only once a version is published, and a
  note is written on the latest published one. The note keeps that
  version (`notes.template_version_id`) and its answers for good: a
  note is edited against its own version, never a newer one, unless its
  author moves it to another template, when it's written as a new note
  from that one would be.
  A published version never changes; changing a template is a new draft.
- A built note's `body` is written by the server from its answers, as a
  clinical note's is from its content. Nothing else writes it, so the
  review queue, the export and the reports read it whole.
- The outcome (reached or not) is something a rule can follow, so one
  template can log a missed attempt without its session questions.

## A note being written is a draft, not a note

- A note, and changes to a submitted one, are saved as they're typed
  (`note_drafts`, migration 0052; Cameron, 2026-12-26), so a closed tab,
  a crash or the idle sign-out doesn't lose them.
- **A draft is its author's alone.** Every read is by author; no
  supervisor, administrator, report, export or notification reads the
  table. It's on no record and counts toward nothing: not the no-contact
  run, not review, not billing. Don't add a reader without asking NMBM:
  staff write in it knowing nobody else can see it.
- **Saving the note ends the draft in the same transaction**
  (`claimForNote`, `endEditDraft`). A draft that already became a note is
  refused, so a note sent twice is filed once.
- Never filed under another sign-in: a page left open by one person and
  submitted after another signs in is refused (`not_your_draft`).
- Two tabs on one draft follow the builders' rule: a save names the
  revision it was made from.
- A discarded draft is kept with `discarded_at` and offered nowhere.
- A save follows typing, so it moves the idle clock. The reads an open
  page makes on a timer are `background` and don't.

## One care plan per stay, on the client's own stay (M9)

The record, the caseload list and both M9 clocks read "the" plan of an
episode. A plan can only be added to the participant's open episode, and
a unique index on `care_plans.episode_id` refuses a second (two arriving
at once included). Before this, a second plan saved, never showed, and
listed the client twice. A readmission's new episode takes its own plan.

## Goals under a care plan

The plan's own text is the overall picture of what the client needs
(the column is still called `goals`, from before goals were rows). Each
goal is one thing being worked on, tagged with a category from Settings.

- Writing a goal is writing the plan: `care_plans.write`, the client on
  the caller's caseload, the plan on the current stay, and not while the
  plan is with the Clinical Director.
- Changing an approved plan takes the approval off (Cameron, 2026-12-07):
  adding, editing or voiding a goal, or changing the plan's text, puts it
  back to draft with the approval cleared and an audit line saying what
  changed. Draft rather than straight into the queue, so the worker can
  make several changes and submit once. Closing or reopening a goal is
  progress, not a change, and leaves it approved; so does a save that
  changes nothing. A returned plan stays returned.
- A goal is closed with an outcome (met, partly met, not met, no longer
  needed), reopened if that was wrong, or voided with a reason if it was
  added by mistake. Never deleted: notes point at it. Past its target
  date is derived, never stored.
- A note's goal is optional, always. It must be a goal on the note's own
  stay's plan (another client's answers as one that doesn't exist), not
  closed or voided; a note being edited may keep the goal it
  already names.
- The category is asked for on the form once NMBM lists categories, and
  optional to the API, like a note's service. A retired category stays on
  the goals that have it.

## A case goes only to somebody who can work it (M4/U5)

Admission, readmission and reassignment refuse a worker who can't both
write notes and see clients (`notes.write` plus `participants.read.own`
or `.all`, through an active role — `assertCaseloadWorker`). Otherwise
a case lands on the system administrator or QA, and its no-contact
ladder and care plan clocks run on nobody's screen. The picker offers
the same people (`/api/participants/assignable-workers`);
`?for=facilitator` is everyone active, because running a class isn't
holding a caseload.

## A secondary case manager shares the work, not the responsibility

Optional, one at a time, set on the record or at intake by whoever holds
`participants.assign`, and kept in `secondary_assignments` (migration
0028), never as a second row in `assignments` — every reader of that
table means "the case manager" and expects one open row.

- **On their caseload for seeing and writing.** `caseloadParticipantIds`
  takes them in, so every caseload check (record, writes, review queues,
  dashboard, reports) does too.
- **Same bar as the case manager.** `assertCaseloadWorker`, an open
  episode, and never the case manager themselves. Handing the case to
  the secondary ends the secondary row in the same transaction.
- **Not the case manager.** The client's no-contact and care plan flags
  show on both people's Today, since both work the case, but the review
  queue's "case manager", the report's "Assigned to" and the
  former-worker window (R10) stay the case manager's. Closing ends the
  secondary row too, and gives them no window afterward.
- **Found under either name on the Clients page.** Its case manager filter
  matches the secondary too, so choosing somebody shows what their own
  list shows them.
- Ended, never deleted, with who ended it. Deactivation (U9) is refused
  while somebody is anyone's secondary, naming the clients.

## A note's date is when the contact happened (M6)

- `notes.service_date` is the day of the contact; `created_at` is when it
  was written up. Default today, **in Pacific time** (`todayInOrg`) —
  the server runs on UTC, and a 6pm note is still that day's.
- Never in the future (Pacific "today"), and that is the only limit:
  any earlier day is accepted, before the stay began too, because NMBM
  went live with clients part way through their work and admitted them
  the day they were entered (Cameron, 2026-12-09). The form says so when
  a date is before the stay, to catch a slip of the year, but doesn't
  refuse it. Housing work written as a note follows this too; only the
  old form's entries, from before notes, had a stay floor of their own.
- Correctable by the note's author at any time, never to the future.
- The audit log holds when a note was really entered: `note.created`
  (detail: the date of service chosen) at creation, and `note.revised`
  says what a moved date or a changed outcome was before, and which other
  parts changed (never what they said).
- M6's run (`v_no_contact_counts`, migration 0018) is in order of
  service date, then when written: a missed call logged late doesn't
  count if a contact came after it, and a late-logged earlier contact
  doesn't reset later misses.

## Lists the forms offer are NMBM's; lists rules read are not

- Note services, note templates, referral services, partner agencies and
  consent forms are kept by the administrator (Settings), in
  `config_list_items` and `note_templates` (migration 0020). Which lists
  exist is declared in `CONFIG_LISTS` (`@nmbm/shared`) and checked by the
  database too.
- **Retired, never deleted.** A retired item comes off the forms and keeps
  naming what it named. Notes point at their service by id, so a rename
  reads everywhere; the audit trail keeps the old name. New notes and
  templates take only an active note service, of that list.
- **A note service can have subcategories**, one level deep (`parent_id`,
  migration 0049; no other list can). A note or template points at the
  one chosen, the subcategory or the service, never at both, so they
  can't disagree: the service is read through the subcategory
  (`serviceNameSql`, and `service` in the contacts report). The form
  requires a subcategory where a service has them; the API, as for the
  service itself, doesn't, and a note left at the service has a blank
  subcategory in reports. Every note from before the breakdown does.
- Retiring a service takes its subcategories off the forms without
  retiring them, so they come back with it. Moving a service under
  another moves its notes in every report, past ones too, as a rename
  would; the audit trail says where it was.
- Two active items in a list (or under one service) can't share a name,
  in any case. A consent
  form must say which kind of consent it is; nothing else may.
- A note's service is optional to the API and required by the form once
  services are listed, so an organization with none still takes notes.
  Referral partner and service and a consent's form name stay text: the
  form fills them from the lists, with "Other…" for anything unlisted.
- Lists that drive a rule stay in code: payers, closure reasons, kinds of
  consent, referral sources, follow-up outcomes, and the housing
  Community Supports lists. Settings shows them read-only, with why.
- The interim housing lists (agreements, referral sources, target
  populations, exit outcomes) are NMBM's. An exit outcome carries what
  it counts as in the figures, set alongside it, so the rule reads the
  flag and NMBM keep the words. A change to the flags is audited with
  before and after.

## Every date is Long Beach's day

- NMBM works in Pacific time; the server runs on UTC. From 4pm (5pm in
  summer) UTC is already tomorrow, so any "today" taken from the server's
  clock is a day ahead every evening.
- "Today" is `todayInOrg()`. An instant becomes a day with
  `todayInOrg(instant)`. Day arithmetic is `addDays(day, n)` from
  `@nmbm/shared` (UTC math on day strings, so daylight saving can't shift
  it). Never `toISOString().slice(0, 10)` on a timestamp, and never
  local-time `setDate()` on a date.
- This covers closing a case, consent status and the signed-date check,
  the care plan clocks and next review, the follow-up schedule and queue,
  a former case manager's access end, housing, and the demo seed. The web
  writes dates through `components/dates.tsx`, which does the same.
- `test/org-day.test.ts` holds the clock at 02:30 UTC (a Long Beach
  evening) and checks each of these; tests count days with `isoDaysAgo`,
  which is Long Beach's.

## Every consequential action leaves a trail (M30)

`writeAudit` is called by the service that performs the action, inside
the same transaction where there is one. There is no write endpoint for
the log and no way to edit it through the app — `/api/admin/audit` is
read-only. Adding a new action that changes participant data, staff
access or case ownership means adding an audit line with it.

## Nobody is deactivated out from under a caseload (U9)

Deactivating a user is refused while they hold open assignments, and
the refusal names the participants so the supervisor knows what to
reassign. The account is never deleted — past notes keep their author.

## Attendance is evidence, not a tally (M14)

NMBM's answer named the audience: "The PO's or whomever, will need
proof the person participated in the class." That makes three things
non-negotiable:

- Every mark records who made it and when, and the participation record
  shows those names. A count nobody can trace is worth nothing to a
  probation officer.
- "Excused" is a separate status from "absent", because the reader
  cares which it was.
- Withdrawing somebody from a cohort never removes their marks. The
  classes they did attend still happened.

Re-marking a session corrects the existing row rather than adding a
second one — a person cannot be both present and absent for one class.
Marks are refused for anyone not on that cohort's roster, which would
otherwise put a class in someone's record they were never enrolled in.

A cohort's status is a decision a person makes, so it's stored:
planned → running or canceled; running → completed or canceled;
completed → running (reopened, for a class closed too early). Canceled
is final — run it again as a new cohort, so the rosters stay apart. The
server holds the table (`COHORT_STATUS_CHANGES` in `@nmbm/shared`), the
change is conditional on the status it was read as, and it's audited.
A completed or canceled cohort takes no new people and no new class
dates; attendance can still be corrected after the fact.

What completing a program takes is NMBM's to set, per program:
present always counts, absent never does, and whether late and excused
count are switches (`late_counts` on, `excused_counts` off to start;
`countedStatuses` in `@nmbm/shared` is the one place that decides).
The program's default number of classes is copied to each new cohort,
which can change its own. Changing a rule recounts every enrollment
in the program, past ones included, so the change is audited with
before and after, and the participation record states the rule in words.
A retired program keeps its cohorts and records and takes no new cohorts.

A completion threshold is optional because NMBM may leave it blank. Where it exists, the record reports four states rather than
a pass/fail: a person with perfect attendance in week 7 of 12 has not
failed anything, and must not be described to a court as though they
had.

## Intake is one act, not three screens (M3/M4)

Admission writes the participant, the episode that starts the M9 clock,
and the named worker in a single transaction. A participant can never
exist in the half-state of being enrolled with nobody responsible for
them, because that state is what a person falls through. The same
transaction is where the care plan due date is computed, so the clock
starts from the episode NMBM actually recorded rather than from whenever
someone next opened the record.

Intake also takes contact details, address, Medi-Cal CIN, plan member ID
and an emergency contact, all optional while M3 is unanswered. Phones are
stored as ten digits; the CIN is checked as eight digits and a letter.
A Medi-Cal CIN is unique across records (partial unique index): the same
CIN is the same person or a typo, so unlike a name match it can't be
confirmed past. Details are changed afterward with
`participants.update`, and the audit line names the fields changed,
never their values.

## State a person could be wrong about is derived, not stored

Three things are computed at read time rather than kept in a column:
whether a consent has expired, how long the current run of failed
contacts is, and where somebody stands against a program's completion
threshold. All three share a failure mode — a stored value drifts
silently, and nothing here runs a job to keep it honest, so the row
would go on asserting something false until a person noticed. An
expired release that still reads "active" is how information leaves the
building without authorization.

Stored status columns carry only decisions a person made: revoked,
returned, closed, withdrawn. Those don't drift, because nothing but a
human action changes them.

## Authorization is a permission code, never a role name

Route code checks `authorize("notes.approve")`, never "is this user a
Program Manager". Roles are a bundle of codes in
`packages/shared/src/permissions.ts`, and NMBM's role list is explicitly
still unconfirmed (U1/U3). When it changes, the grid changes and no
route does. Two consequences worth keeping:

- `participants.read.all` does not imply `participants.read.own`. A
  route that accepts either uses `authorizeAny(CAN_READ_PARTICIPANTS)`.
- Hiding a nav link or a button is a convenience for the person using
  the app, never the control. The check that matters is on the endpoint.


**NMBM own the grid.** `DEFAULT_ROLE_PERMISSIONS` is the starting point;
the Permissions page (`admin.roles.manage`) changes it.

- A change takes effect on the next request (permissions are read per
  request) and is audited.
- It's stored as a difference from the default in
  `role_permission_overrides`. Setting a box back to its default removes
  the difference, so later changes to the defaults reach that role again.
- The release job applies defaults *with* the differences, so a deploy
  never undoes NMBM's choice, and a permission new to the code still
  reaches the roles it's meant for.
- A change is refused if it would leave no *active* person holding
  `admin.roles.manage` or `admin.users.manage` (`LOCKOUT_PERMISSIONS`):
  nobody could undo it from the app.
- Only the nine built-in roles are managed this way.

**NMBM add roles of their own** (`roles.builtin = false`).

- A custom role holds exactly what it was given; it has no default, so
  no stored differences, and the release job never touches it.
- Its code is generated (`custom_<slug>_<hex>`), never typed, so it
  can't take a built-in role's code or one the code adds later.
- Names are unique among active roles, ignoring capitals.
- Built-in roles can't be renamed or retired: they're named in NMBM's
  discovery answers and in these docs.
- A role is **retired**, not deleted, and only once nobody holds it, so
  retiring is never a way to take access from people. A retired role
  grants nothing (`getPermissions` joins on `roles.active`), counts for
  nothing in the lockout check, and can't be given or changed.

**Guardrails on who can do what** (`admin/permissions.ts`).

- The lockout check runs inside the transaction of *every* change that
  could remove the last holder — a grid change, taking a role from
  someone, deactivating someone — and counts active people holding an
  active role. It's by permission, not by role name, because any role
  can now carry the administrative permissions.
- **No giving access you don't have.** Giving someone a role, or
  reactivating someone, is refused if the role carries a permission the
  actor lacks (`assertActorHoldsRole`). Without it, `admin.users.manage`
  would be a route to every permission. Holders of `admin.roles.manage`
  are exempt: they could add the permission to their own role anyway,
  in the open on the Permissions page.
- Only permissions the code defines can be granted. A row in
  `permissions` the code doesn't know is refused: nothing would check it.
- The page's warnings (`permissionWarnings`, e.g. "Write notes" with no
  way to see a client) are advice, not rules: the server already
  refuses each action on its own terms.

**Extra permissions for one person** (`user_permission_grants`,
`admin/extras.ts`, migration 0041; Cameron, 2026-12-15).

- **Grant-only.** An extra adds a permission on top of a person's roles.
  Nothing takes one away from what a role gives: a person quietly
  exempt from their role is access nobody can read off a screen.
- **Counted everywhere a permission is.** `getPermissions` is roles plus
  extras that apply today; `holdsAnySql` (in `plugins/authorize.ts`) is
  the same rule for questions about many people (who can hold a
  caseload, the lockout count). Nothing else should join
  `role_permissions` to `user_roles` to answer "can they": it would
  miss extras.
- **Whether one applies is derived.** `expires_on` is the last day it
  applies, in NMBM's day (`todayInOrg`); removal stamps who, when and an
  optional why. No "expired" column: the day passing is enough.
- **A reason every time**, kept on the row and in the audit line, with
  who gave it. Giving it again (a new last day or reason) closes the
  standing row ("Given again") in the same transaction; one standing row
  per person and permission, held by a partial unique index.
- **Who gives them:** `admin.users.manage`, never to themselves, never
  to a deactivated account, never a permission their roles already give,
  and only what the giver holds (same rule and exemptions as giving a
  role). Reactivating someone checks their current extras too.
- **Lockout counts only extras with no end date.** One that runs out
  next week would satisfy the guard today and leave nobody then, with no
  change made that day for the guard to refuse. Removing an extra runs
  the guard like any other change.
- **Side effects follow the permission.** `notes.clinical_staff` as an
  extra marks the notes written while it applies, exactly as through a
  role; the mark is fixed on the note when written, so it survives the
  extra ending. `notes.reviewed_clinically` routes notes the same way.
  The Staff page says so when either is chosen
  (`EXTRA_PERMISSION_EFFECTS`).
- **Visible beside the role.** The Staff page lists each person's
  extras (current, ended, removed); the Permissions page names who in a
  role holds extras, notes them on each permission row, and lists every
  current extra, soonest to end first, as the review list.
## Follow-up calls are derived from the closure, and settle once (M12)

- **Nothing about the schedule is stored.** Due dates come from the
  episode's end date, every time they're asked for
  (`lib/follow-ups.ts`). Only the calls are rows. A stored "due" column
  would disagree with a corrected end date and nobody would notice.
- **Every attempt is a row.** "Tried three times, no answer" is on the
  record, not collapsed into the eventual result.
- **A milestone is settled once** — by a reached, declined or
  wrong-number call. An unanswered call leaves it owed. The database
  enforces one settling result per milestone, because a second
  "reached" would double-count in any report built on this.
- **Readmission stops the old schedule.** Only a participant's latest,
  closed episode is followed up; once they're back in services there's
  nobody to call. The new episode gets its own schedule when it ends.
- **"Wants services again" is a list, not a task to check off.** It's derived
  — anyone reached who asked to come back and hasn't been readmitted
  since — so readmitting them is what clears it.
- A missed milestone drops out of the queue when the next one falls due
  (the last one at 15 months). That rule is ours, not NMBM's, and is
  flagged in `docs/DISCOVERY_FOLLOWUP.md`.

## A returning participant is found, not re-created (R10)

- Search returns only records the searcher could open, under the same
  three rules as the record itself. It must never be a way to learn
  that someone is on another worker's caseload.
- Intake refuses a new record with the same date of birth and the same
  first *or* last name — loose on purpose, so a changed last name doesn't
  slip through. The refusal doesn't say whose record matched, since the
  person at the desk may not be allowed to open it. They can override it
  by confirming it's a different person, and the override is written to
  the audit log.

## A client ID is the database's, and permanent

- Every record gets a client ID when it's made: `NMBM-` and the next
  number from a Postgres sequence, at least four digits (`NMBM-0001`,
  then `NMBM-10000` after `NMBM-9999`). The sequence means two
  admissions at the same moment can't draw the same number; the unique
  index refuses it if anything else ever tried. A number drawn by a
  rolled-back admission is skipped, never handed out again — a gap is
  harmless, a reused number would point at two people.
- Nothing in the app writes it, and a trigger refuses any change, so an ID
  on a printed form or another agency's file always leads back to the
  same person. `client_id` (the text) is generated by the database from
  `client_number`, so the two can't disagree.
- Clients already in production when migration 0035 ran were numbered in
  the order their records were made, from `NMBM-0001`.
- The External ID is typed by staff: optional, trimmed, not unique (two
  agencies can use the same number), changed like any other detail and
  audited by name only. In reports it's identifying (it leads to the
  person in another agency's system); the client ID isn't, like the older
  client reference.
- Search finds a client by either ID, under the same rule as any search:
  only records the searcher could open.

## Sign-in says why it refused, and never trusts the browser's word (M27)

- The Google round trip carries a one-use `state` token bound to the
  session. Without it, anyone could complete sign-in in a victim's
  browser with the attacker's own authorization code, and the victim
  would enter participant notes into the attacker's account.
- The domain is checked on the verified token, not trusted from the
  `hd` hint, and there is no default domain: unset means refuse.
- A fresh session id is issued at sign-in, so an id planted beforehand
  never becomes an authenticated one.
- `returnTo` is re-checked on the server as a same-origin path. The
  login page passes it; it is not trusted from there.
- Every refusal has its own code in `SIGN_IN_ERRORS` and its own words
  on the login page, because each has a different next step for the
  person at the screen. A deactivated account is refused with its own
  message — it still exists, so Google will vouch for it.
- Sessions end after an idle period (default 60 minutes,
  `SESSION_IDLE_MINUTES`) and after a hard ceiling. A session that ends
  mid-page sends a *load* back through sign-in, but never a *save*:
  navigating away there would discard a note the worker just typed.
- Sign-in, sign-out, refusals and first-time provisioning are audited.
- An existing account is found by its address without regard to case,
  as Google treats it.
- Sessions live in Postgres, so every instance shares them and a deploy
  signs nobody out. The table is keyed by a SHA-256 of the session id,
  never the id — whoever can read the database still can't become a
  signed-in user. Anonymous requests never write a row. A session is
  saved only if it's still there and still the one the request read
  (`compareAndSet`), so a request still running at sign-out can't undo it.
- **A visitor's address is the one Cloud Run saw** (`lib/client-address.ts`),
  the last entry of X-Forwarded-For. Everything before it is written by
  the visitor, and counting by that let anyone past the per-address limits
  on partner links and kiosk codes. Never read `x-forwarded-for` directly.
- **A failed query's values stay out of the error** (`db/query-errors.ts`).
  Drizzle's own wrapper puts them in the message, and errors are logged.

## A document is on the record only once it's in storage (M15/M30)

Uploading is three steps, and the record changes only on the last:

1. `POST /api/participants/:id/documents` writes a `pending` row and
   returns a signed link, good for 15 minutes, that only accepts the
   declared type at up to 10 MB. The file goes from the browser to
   Cloud Storage directly; it never passes through the app.
2. The browser `PUT`s the file to that link.
3. `POST /api/documents/:id/confirm` asks storage whether the object is
   there, and only then marks the row `uploaded`. It doesn't take the
   browser's word for it, and only the person who started the upload can
   confirm it.

Rules that hold throughout:

- **Pending rows are invisible.** A link that was never used leaves a
  pending row nobody sees, never an entry that opens to nothing.
- **Storage keys are opaque** (`documents/<uuid>`). No name, no
  participant id: a bucket listing, a log line or a leaked link says
  nothing about whose paperwork it is.
- **Only scans and photos.** PDF, JPEG, PNG, HEIC, WebP. Not office
  files, which carry macros, and not HTML or SVG, which a browser runs.
- **A file is read through the app, never by a storage link.**
  `GET /api/documents/:id/file` checks access and sends the bytes, and
  `document-viewer.tsx` shows them. A signed link to read would open at an
  address naming the bucket, the project and the service account, sit in
  the browser's history, and work for anyone it was sent to.
- **Opening is audited.** Every file sent writes
  `document.viewed`, not only uploads and voids — looking at someone's
  ID is the access event that matters.
- **Voided is kept but not openable.** Void usually means "filed against
  the wrong person"; keeping it openable would leave one client's
  paperwork viewable from another's record. The object stays in the
  bucket under a retention policy, and the runtime service account has
  no delete permission, so the app couldn't remove it if it tried.
- **A consent scan belongs to the same person.** `consentId` must be a
  consent on that participant's record, or the request is refused.
- Every document route applies `canSeeParticipant`, and out of scope
  answers 404, not 403.

## A published form never changes; an answer is read against its own version (M11/M13)

NMBM's forms (the registration form, the needs assessment) are built in
the app, not in code. No scoring: M11 says no licensed instruments.

- **Published is frozen.** `PUT .../questions` and `publish` refuse
  anything but a draft. Editing a form starts a new draft copied from
  the live version, and there is one draft per form at a time (partial
  unique index). The live version is the highest published one —
  derived, never flagged.
- **Every assessment points at the version it was filled in on**, so a
  later edit never puts new wording next to an old answer.
- **Stable ids carry across versions.** Answers and show-if rules key on
  a question's `stable_id`, and options on their `value`, so rewording
  either doesn't orphan anything. A question can't change kind of answer
  (text to number, say) across versions — publish refuses; add a new one.
- **A form is a list of items** (migration 0050): questions, section
  headings, document uploads and information. A heading runs to the next
  heading. A rule on a heading skips everything under it, and its
  questions then count as unanswered for later rules. Only questions take
  answers, and an item can't change kind across versions.
- **Older versions name a section on each question** (`section`) instead
  of having headings. They are read as they were published and never
  rewritten; a new draft copied from one turns the names into headings.
- **Show-if rules only look backward**, and must name options the
  earlier question still has. Checked at publish, not on save, because
  drafts are written out of order. The evaluator (`visibleQuestionIds` in
  `@nmbm/shared`) is the only answer to "which questions apply", used by
  the API and every screen.
- **An unanswered question satisfies no condition**, not even "is not
  Yes". Somebody who skipped a gate hasn't answered it.
- **Required means required when shown.** A hidden follow-up never
  blocks completion.
- **Completing keeps only what was asked and answered.** Answers to
  questions that ended up hidden are kept while the form is open (so
  Yes → No → Yes doesn't lose the explanation) and dropped on completion.
- **Completed is final.** A correction is a void, with a reason, and a
  new assessment. Voided ones stay readable.
- Started only on an open episode, filed against it, and saved or
  completed only while that episode is open. Scoped like the record;
  out of scope is 404. Start, complete and void are audited.
- Saves send only the changed questions and merge in SQL, so two people
  on one form don't overwrite each other.

### Files on a form

- **A form's file is an ordinary document on the record**, tied to the
  form and the item it answers. The form page and the record's Documents
  show the same row; there is no second copy.
- It uploads when it's chosen, and counts once the server has seen it
  arrive. Up to five an item. A required upload item blocks completion
  only when it's shown, like a question.
- **Removing one voids it.** After the form is completed its files are
  final from the form; one can still be voided from Documents, with a
  reason, like any other.
- **A file on an item that ends up hidden stays on the record's
  Documents.** Answers to hidden questions are dropped on completion;
  files never are, because nothing is deleted. The finished form doesn't
  show it.
- Whoever may answer the form may add its files, and nobody else: staff on
  their own forms, the participant on theirs. The documents route refuses
  to confirm a form's file.

## A clinical form's answers are clinical staff's only

Cameron, 2026-12-18. A form can be marked clinical
(`assessment_forms.clinical`, migration 0045). Clinical staff means
`notes.clinical_staff`, the same permission that opens the clinical note
forms (Clinical Director and interns by default; it can be an extra).

- **On the form, not a version, read at request time.** Marking a form
  covers everything already filled in on every version of it.
- **Only clinical staff read, start, answer, complete, void, send by link
  or kiosk, or replace a link or code** on a clinical form. Everyone else
  is refused with a 403 (`assertClinicalAllowed` in the assessments
  service). The caseload check runs first, so for somebody off the case
  it stays a 404, the same as an id that doesn't exist.
- **Others still see that it was done.** On the record's list a clinical
  form shows its name, status and dates with `restricted: true`, and no
  void reason, link or kiosk (a void's reason can say as much as an
  answer). The whole-record export lists it the same way, with no
  answers, and says so in `omitted`. Reports never carried answers.
- **Any builder marks; only a clinical builder unmarks.** Unmarking opens
  every answer already given, so a builder who isn't clinical staff
  could otherwise unmark, read, and mark again. Both are audited.
- **Its files count as its answers.** For anyone else a file on a clinical
  form is listed on the record's Documents without its name or title, and
  can't be opened, voided or attached as a receipt. The export leaves the
  name out and says so.
- The participant's own side (kiosk, link) is unaffected: it's their
  answers.
- `notes.clinical_staff` stays in `RESTRICTION_PERMISSIONS` although it
  now opens things, so the System Administrator, who isn't clinical, can
  still give the Clinical Director and intern roles.
- Intake forms have no clinical mark yet.

## The intake form is NMBM's, versioned, and lands with the admission

Cameron, 2026-12-08: NMBM asked to skip sections or reveal questions
depending on a participant's answers at intake. The intake form is its
own module (`modules/intake-forms`, `@nmbm/shared` `intake-forms.ts`),
built under Settings → Intake or `/admin/intake` by `intake.manage`.

- **The fixed admission fields stay fixed.** Name, birthday, enrollment
  date, health plan and case manager are the page's own fields, because
  the duplicate check, the episode and the caseload are built on them.
  The intake form is everything else, below them. With no form published
  the page is what it was and admission needs no intake.
- **Versioned exactly like the record's forms**: published is frozen,
  one draft at a time, the live version is the highest published one,
  stable ids carry across versions, and an item can't change kind across
  versions. Every intake points at its version, so the consent text
  somebody agreed to is always readable word for word.
- **Items are sections, questions, document uploads, consents and
  information.** A section's rule skips everything up to the next
  section. Rules use the forms' engine (`ruleHolds`), look only
  backward, and can follow an earlier question, an earlier consent's
  answer, or two admission fields with fixed ids: the health plan and
  the age on the enrollment date (`INTAKE_CORE_FIELDS`).
- **One check, shared.** `intakeSubmissionProblems` is what the page
  shows before sending and what the server refuses on, all problems at
  once. Answers to hidden items are dropped; files for hidden uploads
  are refused; every shown consent needs an answer, and a required one
  must be agreed to.
- **Admission and intake are one transaction.** The participant, the
  episode, the intake row, a consent per consent agreed to, and a
  pending document per file land together or not at all
  (`admitParticipant`'s `during`). A version published mid-intake is a
  409 `intake_version_changed`; the page reloads and keeps the answers
  that carry over.
- **An agreed consent is an ordinary consent.** Same table, same expiry
  a year from enrollment (M16), with `intake_id` and `intake_item_id`
  pointing back at the words. Declining records no consent; the intake
  keeps the answer.
- **Files go to the record's documents**, described by the item that
  asked for them. Only the person who filled in the intake can confirm
  its uploads, through `/api/intakes/:id/documents/:documentId/confirm`,
  because the admitter usually can't write the record they just put on
  somebody else's caseload.
- **One intake per stay** (unique on `episode_id`). A stay admitted
  without one can have it completed on the record by whoever can write
  it (`participants.write` or `assessments.write`).

### Always required, signed, and doable by the participant (migration 0033)

Cameron, 2026-12-09: "An intake is always necessary, add option for both
types of signatures, and make the intake also doable via the kiosk or a
link."

- **Every new stay comes with its intake** whenever an intake form is in
  use (`intakeRequired`: an active form with a published version).
  Admission sends `intakeForm` (filled in now) or `intakeHandoff`
  (`kiosk` or `link`), never both; readmission (`POST /api/episodes`)
  sends `intake: { formId, to: staff | kiosk | link }`. Otherwise 422
  `intake_required`. Before NMBM publish their first form, admission
  works as it did.
- **An intake can be under way.** `completed_at` null is under way,
  derived, never a status. One handed off or opened at readmission is
  written in the same transaction as the stay, pinned to the form's
  version then: whoever finishes it answers that wording, even after a
  newer version or a retirement. `recorded_by_id` is who finished it,
  null for the participant; `started_by_id` who opened it; `mode`
  `staff` or `self`.
- **The kiosk and the link open an intake as they open a form**: the
  same tables (`assessment_id` or `intake_id`, exactly one,
  `kiosk_one_target` / `links_one_target`), the same code space, lockout
  and cookies. A session is read through its own target column only.
- **Nothing about the person crosses to the participant's screen.**
  `foldCoreRules` settles every rule on the health plan or age on the
  server: conditions that decide a rule decide it, the rest are dropped,
  and an item (with, for a section, everything under it) whose rule
  comes out false is left out. The folded form shows exactly what the
  full one would; the test checks that for every case.
- **The participant finishes in two steps.** `intake/submit` checks the
  saved answers, files and signatures as staff's would be, then files
  it with no staff member named (consents and documents included) and
  hands back upload links; `intake/finish` checks each file in storage
  and spends the code or link. Only a session whose intake was just
  submitted can finish. A file that never arrives stays pending, and
  the intake view says so.
- **Staff can finish one with them instead** (`POST
  /api/participants/:id/intakes` on the open stay): the participant's
  saved answers come with it, and their code or link stops working in
  the same transaction. Finishing is conditional on still being under
  way, so a race files it once.
- **Signatures go with agreeing.** A consent's `signature` is `none`,
  `typed`, `drawn` or `either` (consents only, checked in the database).
  An agreed consent that asks for one needs it, of a kind it allows; a
  signature for a declined or hidden consent isn't kept. A drawn one is
  a PNG data URL, capped in size and checked for PNG bytes, stored in
  `intake_signatures.image`; a typed one is the full name. Both show on
  the intake view.

## A participant's link opens one form and says nothing else (M13)

The case manager makes a link and a 6-digit passcode on the record and
passes them on themselves — the app sends nothing, so no SMS or email
provider is involved. They're meant to travel separately, so a forwarded
email alone doesn't open the form.

- **Only hashes are stored.** The link's secret (256 bits) and the
  passcode exist in plain form only in the response that creates them.
  Lost passcode means a new link.
- **Five wrong passcodes lock the link**, counted in SQL so parallel
  guesses can't share a low count. Locked stays locked.
- **The passcode earns a cookie** scoped to `/api/self-serve/<token>`
  (HttpOnly, SameSite=Strict), checked against a hash on the link, and
  it lapses after 30 idle minutes. One browser at a time.
- **Every way a link stops working looks the same to the holder** (404,
  "ask your case manager"): expired (`self_serve_link_days`, 1–30,
  default 7), withdrawn, replaced, locked, submitted, the form voided or
  completed, or the enrollment closed. The record says which.
- **The participant sees the form and nothing else** — no name, no ids,
  no case manager. `participantView` returns the form's name, its items,
  the answers so far and the files added on this form (name and size
  only, never a link to open one).
- **Same rules as staff** for answers and completion: the participant
  path calls the same `saveAnswers` and `complete`.
- **Each side keeps to its own form.** Staff can't edit or complete a
  `self` assessment (they can void it); the link can't touch any other.
  The participant's words stay theirs.
- **Submitting completes it** with `completed_by_id` null, and spends
  the link. Audit rows for what the participant did have a null actor
  and show as "Participant (own link)"; naming the staff member who
  issued the link would say they did it.
- Making, replacing and withdrawing a link are caseload-scoped and
  audited.

## The kiosk shows one form to whoever holds the tablet, and nothing else (M13)

A worker starts a form on the record as "The participant, on the
kiosk" and gets a six-character code. A tablet sits on `/kiosk`; the
participant (or the worker) types the code there. The form is an
ordinary `self` assessment — everything above about the participant's
words staying theirs applies unchanged.

- **The tablet never holds a staff session.** `POST /api/kiosk/start`
  ends any staff session in that browser before it looks at the code,
  right or wrong, and audits it. "Hand this device over" on the record
  relies on this: it replaces the page with `/kiosk#code=…` (the
  fragment never reaches the server) and the kiosk signs the worker out.
  The staff app reloads any page restored from the back-forward cache,
  so the back button finds the sign-in page, not the record.
- **Only hashes are stored**, of the code and of the cookie it earns.
  The code is shown to the worker once; a lost one means a new one.
- **A code works once**, until `kiosk_code_minutes` (5–120, default 30).
  Two tablets typing it at once get one session: the update is
  conditional on `started_at is null`.
- **Every refused code looks the same** at the tablet (mistyped, used,
  replaced, expired, form voided or completed, enrollment closed). The
  record says which.
- **Guessing is held back** by counting misses in `kiosk_code_misses`:
  10 per address or 100 overall in 15 minutes refuses every code, right
  ones too, until the window passes. Overall can lock the kiosk for
  everyone for a while; the worker can still fill the form in with the
  client, which beats a guessed code landing on someone's record.
- **The cookie** (`nmbm_kiosk`, path `/api/kiosk`, HttpOnly,
  SameSite=Strict) names one session on one form. No kiosk route takes
  an id, and no staff route reads the cookie.
- **It locks when left**: `kiosk_idle_minutes` (2–30, default 10)
  without a touch, on the screen and on the server. Answers are kept;
  carrying on takes a new code, which ends the old session.
- **Ending**: submitting spends it; the participant can stop from the
  tablet (null audit actor); the worker can end it from the record; a
  new code ends the last. The state on the record (waiting, code
  expired, in use, timed out, ended, submitted) is derived from the
  timestamps, never stored.
- A form started from a link can go on the kiosk, and one started on
  the kiosk can get a link. A form staff are filling in can't.

## A referral in ends admitted or closed, and the referrer hears (M17, R5)

- **The queue is `incoming_referrals.manage`'s** (intake, Clinical
  Director, Program Manager). It holds names of people who aren't
  participants yet. Once admitted, "referred by" shows on the record to
  anyone who can open it.
- **new → contacting → admitted | closed.** A note marks it in hand.
  Closed needs a reason; "entered in error" is how a mistake goes away.
  Nothing is deleted. DB checks: admitted has a participant and episode,
  closed has a reason.
- **Admitting settles it in the same transaction.** Intake
  (`POST /api/participants/intake`) and readmission (`POST /api/episodes`)
  take `incomingReferralId`. If the referral was already dealt with, the
  whole admission rolls back. Readmission is the path for a returning
  client, because once the record is active again intake can't see it
  to link afterward. `link` is only for somebody already active, and
  needs sight of their record.
- **Using a referral to admit needs the queue permission too**, on both
  routes. No default role admits without it, but grants are NMBM's to
  change.
- **The referrer is owed the outcome** once a referral is admitted or
  closed, unless it was a self-referral or closed as duplicate / entered
  in error. "Referrer told" is recorded once, with who.
- Recorded, closed, admitted and outcome-reported are audited.

## A plan's referral is reached out to within 72 hours, and the app works out whether

NMBM asked for it in December 2026, from the health plans' ECM audit.
Cameron's reading: 72 hours from when the referral came in.

- **The clock** (`outreachDueAt`, `packages/shared/src/outreach.ts`) runs
  from `received_at`, nights, weekends and holidays included. An urgent
  referral is due at 72 hours or the end of the second business day after
  it came in (ILS's rule for priority 1), whichever is first. Holidays
  count as business days, which only makes a deadline earlier.
- **Only health plan referrals with a time** (`isTracked`). `received_at`
  is null on everything from before migration 0053 and can't be added
  afterward: a guessed time would be marked against somebody. Closed as
  duplicate or entered in error isn't counted either.
- **Any attempt stops the clock, reached or not.** Whether the person was
  actually reached is a separate answer.
- **Nobody records "yes, in time".** On time, late, missed and still due
  are derived from the first attempt that isn't void (`outreachState`).
  An attempt goes by when it was made; one typed in on a later day says so
  beside it.
- **A contact note on the stay counts too** (`noteContactAt`), so a case
  manager isn't asked for the same call twice. Notes carry a day, not a
  time. Written the same day, it counts from when it was written; written
  up later, from the end of its day, so it's on time only when the whole
  day was inside the deadline. One from before the referral never counts.
  A note that gives its time counts from exactly then.
- **Late needs a reason**, asked with the first attempt, or on its own when
  a note was the first contact.
- **"Couldn't reach them" needs an attempt logged** before a tracked
  referral closes that way.
- **Who logs one**: the queue (`incoming_referrals.manage`) on any, and a
  worker with `notes.write` on their own client's record. A worker voids
  only their own.
- **On the compliance page** a client is a finding while outreach is missed,
  or late with no reason. Late with a reason is history: it stays in the
  monthly count (on time ÷ on time + late + missed, by the month it came
  in, rounded down). That count covers people who aren't clients yet for
  anyone who sees every client, but only the queue's holders see names.

## Exporting a whole record is a disclosure (HIPAA right of access)

- **`records.export`** — Clinical Director and QA to start. Separate from
  reading: a worker who can open a record can't export it.
- **A purpose is required** (participant request, legal request,
  transfer of care, funder audit, other — "other" needs words) and goes
  in the audit line with the export, as `record.exported`. Written
  before the export is returned.
- **Scoped like the record**: out of scope is 404, the export permission
  never widens what can be seen.
- **Everything on the record, in words**: episodes, case managers,
  referrals in and out, notes (every status), care plans, consents,
  programs with attendance, assessments with answers as option labels
  against the version's wording, follow-up calls, the documents list.
  `omitted` says what isn't there (document files, the audit log, and
  clinical forms' answers when the exporter isn't clinical staff). Notes
  still being written aren't on the record, so they aren't in it.
- Nothing is stored: the export exists in the response and whatever the
  person prints or saves. It's a POST so a browser never prefetches or
  replays it.
- When 42 CFR Part 2 is built, substance-use records will need
  segmenting out of this unless the consent covers the disclosure.

## Exports neutralize spreadsheet formulas

Every CSV goes through `lib/csv.ts`. A cell starting `=`, `+`, `-`, `@`,
tab or carriage return gets a leading apostrophe, because a spreadsheet
runs it as a formula when the file is opened — on the staff member's
machine, from text a participant may have typed. Plain numbers (`-5`,
`+1.5`) are left alone; they're data, not formulas. Headers are guarded
too.

## Housing Community Supports run on authorizations (M24)

NMBM deliver housing Community Supports through the Independent Living
Systems network: the plan authorizes, NMBM deliver and log, the log is
reported and later billed. So:

- **Work goes only against an authorization that covers it**: this
  client's, this stay's, approved, a time service (Navigation or Tenancy
  and Sustaining), and the date inside its period — up to the day it was
  ended, if it was ended early. Work past the authorized units is still logged (it happened)
  but flagged, so more is asked for before billing.
- **An authorization's state is derived** (`authorizationState`): upcoming,
  active, ending soon (within `cs_authorization_warning_days`, a setting),
  expired, ended. Nothing stored says "active" on a date it isn't.
- **Deposits are money under a Housing Deposits authorization**, asked
  for by whoever works the case, decided by somebody else (the database
  refuses self-approval), then recorded paid. A request can't take the
  authorization past its amount: counted in SQL as numerics, with the
  authorization row locked so two requests at once can't both fit. A
  paid deposit is never voided.
- **One current home.** A move-in also records the housing situation it
  means; a second current tenancy is refused until the move-out is
  recorded.
- Every housing table is voided, never deleted, and the whole-record
  export includes all of it, voids included.
- **Housing work is written as a note** (NMBM, through Cameron,
  2026-12-30; `housing/work-notes.ts`). Settings says which note services
  count as it (`config_list_items.housing_services`, `housing_activity`),
  and a note for one says how many minutes and how. The note is the
  record: the log entry carries no text of its own and follows the note's
  day, minutes and method (a deferred trigger checks the two agree).
  - *Waiting is derived*: a note with minutes, a service that counts, no
    live entry, and not taken off. Approving an authorization logs every
    waiting note it covers, whoever wrote it and however long before, in
    the approval's own transaction. Ending or voiding one sends its
    unbilled notes to another that covers them, or back to waiting.
  - Two authorizations covering the day: the author is asked. Where nobody
    is there to ask, the one that runs out first takes it.
  - Taking one off the log needs a reason, is remembered on the note, and
    is not undone by the next approval; "put back" undoes it.
  - A setting changed today doesn't rewrite work already logged. A note
    from before minutes were asked for isn't housing work until its author
    adds them.
  - Once a service counts, the old form (`POST …/housing-services`) is
    refused, or work could reach an invoice with no note to approve.
- **Work on their behalf** (a landlord, an agency; `contact_result`
  `on_behalf`) is neither reached nor missed: the missed-contact run and
  the last contact pass over it, as do the 72-hour first outreach check
  and the compliance report, and it's never ECM. Only housing work can
  be it.
- **How housing work was done is said once**, in `notes.work_method`. A
  contact's own optional method isn't asked or kept beside it, and the
  compliance report reads whichever the note has.
- Whatever moves work between notes, authorizations and billing takes
  the client's row first (`lib/client-lock.ts`), so an approval and a
  note saved at the same moment can't miss each other.
- The service-log CSV carries what was done and for how long, not the
  free-text note (minimum necessary); it covers only clients the
  exporter can see and is audited with its dates and row count.

## Appointments, rides and financial assistance are logs, not workflows

Three tabs on the record (asked for by NMBM's staff, December 2026).
They say what was arranged and what was given. None approves, books or
pays anything.

- **Where one stands is derived from its day.** Only the outcome is
  stored, with who said so. An appointment or ride whose day has passed
  with none reads "Outcome not recorded", never "Scheduled".
- **Today lists the week's appointments and the past ones owed an
  outcome.** Seven days counting today, their first and last day in the
  heading, and every past appointment with no outcome however old, for
  clients on the reader's caseload (everyone's for a supervisor) whose
  stay is open. A ride still to come is said on its appointment's line;
  one with no appointment is on the record's Transportation tab only.
  Only people who record appointments get the lists.
- **Something can be canceled ahead of its day, but not kept, missed or
  completed before it.**
- **Financial assistance is money already given**, so never a future
  date and never zero. Community Supports deposits keep their own
  approval and billing on the Housing tab; this tab says what they come
  to and doesn't add them in, so nothing is counted twice.
- **The ride total is rides that are over.** The price on one still to
  come is an estimate.
- **A ride's appointment and a payment's receipt are the same client's.**
  Anyone else's is refused in the words used for one that doesn't exist.
- **Entry needs an open stay; anyone who can see the client can read.**
  Each tab has its own write permission.
- **An edit's old and new dates and amounts go in the audit log; typed
  text is only named.** Addresses, clinics and payees say a lot about a
  person, and the log is read by people who may not see that client.

## Interim housing: who is in which bed, derived from placements

The bed board, ported from the WSL system and kept beside the Community
Supports work (Cameron chose this; they are different things: a bed NMBM
runs, versus housing a plan pays for elsewhere). The rules:

- **Occupancy is never stored.** A bed is taken when an unvoided
  placement covers today (entry on or before, exit after or open). The
  exit day is free, so one person can leave and the next arrive the same
  day. A bed out of service is a dated outage, so a month's bed count is
  worked out, with a hand-set override in the month note for a month
  that can't be rebuilt.
- **No two placements overlap on a bed, and nobody has two at once.**
  Checked against every unvoided placement (terminated ones too) with the
  bed row locked, and backed by partial unique indexes on open
  placements, so two staff placing at once can't both win. A clash
  message never names who is in the bed: the person placing may not be
  allowed to know.
- **A placement is a client with an open enrollment**, placed by someone
  who could write to their record. The board shows a client off the
  viewer's caseload as a taken bed with no name (`hidden`), and lists
  and the CSV leave them out and say how many (`notShown`). An id the
  viewer can't see answers exactly as one that doesn't exist.
- **Rent is what the resident agreed to.** A new placement takes the
  room's rate unless one is given (an explicit empty stays empty); a
  later change to the room's rate leaves current residents alone.
  Changes to a resident's rent are audited with both amounts.
- **Reviews (90 and 180 days after entry) and calls (30, 60 and 90 days
  after exit) are derived from the dates**, so correcting an entry date
  moves every due date. What was done is a row, one live one per
  milestone. A review that never fell due before the exit drops off;
  one done, or due while they were there, stays.
- **An exit outcome is NMBM's** (Settings, Housing lists), and what it
  counts as in the quarterly figures (positive housing, employment,
  institution, family reunification) is a flag on the outcome, never a
  match on its name: the spreadsheet WSL replaced compared against the
  words "Permanent Housing", so renaming the option zeroed the figure.
  Until an administrator adds outcomes, an exit can't be recorded.
- **Every bed is emergency, transitional or interim** (Cameron's three,
  fixed in `HOUSING_BED_TYPES`). A room sets all its beds in use at once;
  a bed can differ. A placement keeps the type of bed it was made in, so
  reclassifying a bed never moves a finished stay to another kind;
  whoever is in the bed now follows the change, and a move takes the new
  bed's type. A row the release before 0023 wrote has none and reads
  through its bed. The figures for one type count those beds as they're
  set now and the stays placed as that type, and leave out the month
  note's hand-set bed count, which is the whole house's.
- A house, room or bed is retired, not deleted, and not while someone
  is in it. Placements, outages, reviews and calls are voided with a
  reason.
- The placements CSV goes through `lib/csv.ts`, leaves out the notes,
  covers only clients the exporter can see, and is audited with its
  dates and row count.

## A report is a question over what the runner can see (R7/R8/M25)

The report builder (`lib/reporting.ts`) reports over a fixed catalog of
subjects and columns. Nothing in a request becomes SQL except as a bound
value: subjects and columns are keys looked up in the catalog, output
columns are aliased `c0…`, and the query runs in a read-only
transaction. So:

- **Rows are the runner's caseload** (U5), by `visibleParticipantIds`,
  in the query. A saved or shared report runs as whoever runs it, so a
  director's shared report run by a case manager is that case manager's
  clients. An empty caseload is an empty report.
- **Names are their own permission.** Columns that identify somebody —
  name, date of birth, CIN, contact details, authorization and payment
  numbers, and anything typed about them — need `identified: true` on the
  request *and* `reports.identified`, as columns, filters or counts
  alike. A report with names is audited even on screen; a download
  always is. The audit line names the columns and filters used, never a
  filter's value.
- **Same derivations as the screens** (rule 9): consent status from its
  dates, open days to today, the current housing situation as the latest
  unvoided one. Voided records are left out.
- **The bed board reports as the board derives it**: nights from entry to
  exit or today (the exit day isn't a night), exit outcomes by their
  flags never their names, reviews and follow-up calls as a derived
  schedule joined to the ones somebody did (a review falling due after
  they left is "Left before due", not overdue), and behind
  `housing.beds.view` like the board itself.
- **Counts say how many clients**, not just how many rows, because "how
  many people" is the figure a funder means.
- **A download never silently stops.** Past 50,000 rows it's refused with
  how to narrow it; on screen the first 500 show and say so.
- **Saved reports are the question, not the answer**, owner-edited,
  shareable with `reports.share`, retired rather than deleted, and
  re-validated against the catalog every time they run.

## A client tag says what a client is served under, and for when

Cameron (2026-12-10): tag clients with the contract or funded program
they're under — not the classes on the Programs page, which are cohorts
people attend. The tags are a Settings list (`client_tags`); a row in
`participant_tags` puts one on one client.

- **Current is derived.** A tag has optional start and end days, both
  inclusive, and whether it is current, upcoming or ended is worked out
  from them and today (`clientTagState` in `@nmbm/shared`, the same in
  SQL for the list's chips and reports). Nothing is stored, so a
  contract ends on its end date without anyone touching it.
- **One period at a time per tag.** Two live periods of the same tag on
  one client can't overlap, or a report would count the client twice.
  The service checks under a row lock on the client; the database holds
  the part it can without an extension, one open-ended period per tag.
- **Removed, never deleted.** Removing stamps who and when; the row
  stays. For a contract that ended, an end date is the better answer:
  then the record and reports still say the client was under it.
- **Its own permission**, `participants.tag`, separate from updating
  details. Writes need the client to be the caller's (`assertCanWrite`),
  and another worker's tag answers as a missing one. Retired tags stay
  on the clients who have them and can still be dated, but go on no one
  new.

## Health plan billing: a line per approved contact note (ECM)

Ported from WSL's ECM billing (DHCS invoice layout), the one channel
built; the rest wait on M23.

- **A line hangs off a contact note.** One live line per note (a partial
  unique index on live rows, so a voided line can be followed by its
  correction). The day, the staff type (the note's `author_clinical`),
  the client, the contract and the HCPCS code are derived from the note
  and the enrollment, never sent. A no-contact note can only be billed
  as outreach, and its outcome is the note's result.
- **Billing follows its note's edits** (`followNoteEdit`, in the edit's
  own transaction and under the invoice lock). On an invoice, the note's
  day and outcome are held until that billing is voided; the rest can
  change. Before that, outreach takes the new outcome, and any other
  billing on a note changed to a missed contact is voided, saying why.
- **One enrollment covers any day**, across every contract, so the
  contract a line bills is never a guess. Ending an enrollment is
  refused while billed lines fall after the end.
- **The charge is units times the rate, in cents**, rounded half up, the
  rate a string from the contract unless the line sets its own. The
  database checks `charge_amount = round(unit_count * unit_cost, 2)`.
- **An invoice takes approved notes only**, in its period and contract,
  not on another live invoice, under `FOR UPDATE` and an advisory lock so
  two people can't take the same line. Its file (DHCS columns, through
  `lib/csv.ts`) is stored with it, so a download is the file that was
  sent. Voiding an invoice is final and frees its lines; paid and
  rejected are statuses a person records.
- **A line's state is derived**: voided, invoiced, not covered, awaiting
  note approval, ready. Nothing stores "ready".
- **The code table is DHCS's guidance, in full.** ECM codes are what a
  note is coded as; the Community Supports codes are there for reference
  and are never a note's code (they have no kind, staff type or
  delivery, which the database checks). One live row per code and
  modifiers. A DHCS update is a new migration that retires rows
  (`active = false`) and adds new ones, never an edit.
- **The billing form offers, the server decides.** The billing code
  dropdown lists the ECM codes that fit the note (its writer's staff type,
  outreach only for no contact), but what's saved is worked out again on
  the server from the kind and delivery. Diagnosis codes are picked from
  NMBM's Settings list and the built-in social needs codes
  (`SDOH_DIAGNOSIS_CODES`), primary first; any code of ICD-10's shape can
  still be typed, because no list holds all of ICD-10.
- **Invoicing needs every client visible** (`participants.read.all`),
  because an invoice is everyone's lines for a contract.

## Community Supports billing: a line per piece of housing work

Built December 2026 at Cameron's request, on the same invoices and
DHCS layout as ECM. Only the three housing services NMBM authorize
(`CS_SERVICE_DHCS_NAMES`); the other Community Supports wait until NMBM
say they provide them.

- **A line hangs off the work**: a logged housing service, or a deposit
  once it's paid (the trigger checks paid). One live line per piece of
  work. Its day, client and rendering staff member are the work's;
  billed work can't be voided until its billing is.
- **Work written as a note waits for the note's approval**, as ECM does
  (Cameron, 2026-12-30): `awaiting_note`, counted in the invoice preview,
  taken by no invoice. Which work to bill is still chosen by hand.
- **Its billing follows the note** (`followWork`). On an invoice, the day,
  minutes and authorization can't change. Before that the line is counted
  again, or voided, saying why, if it no longer bills.
- **One contact is billed once**: a note is ECM or Community Supports,
  never both, whichever was first.
- **The contract is the authorization's**, chosen on the authorization
  (`billing.enroll`) and read at invoice time, so un-invoiced lines
  follow a change. A line under an authorization with no contract is
  `no_contract` and no invoice takes it; the preview counts them.
- **Codes are DHCS's for the authorization's service**, never another
  service's. Housing outreach (T1016) isn't offered: DHCS bill it only
  before services start, and work here is logged under a started
  authorization.
- **Units are the server's.** 15-minute codes use the 8-minute rule
  (a unit per full 15 minutes, one more for 8 or more left over; under
  8 bills nothing), deliberately unlike the authorization's units-used
  count, which rounds every visit up so it never under-counts what's
  left. Per diem bills once a day and per month once a month, per client
  and code, checked under a lock on the client. A deposit is one unit of
  the amount paid (H0044 U2).
- **The rate** is the contract's live `cs_rates` row for the code unless
  a cost is given; a new rate retires the old. Lines keep their cost.
- **At least one diagnosis code**, as DHCS's invoice requires.
- **The invoice file** is ECM's columns plus DHCS's optional
  Authorization Number (the plan's number on the authorization). An
  invoice is one program's, and triggers keep each program's lines off
  the other's invoices.

## Some details have their own view permission

The External ID (`participants.external_id.view`) and the prior
authorization number (`participants.prior_auth.view`) are left out of
everything for someone without the permission: the record, both lists,
search (which then doesn't match on them), the whole-record export,
reports (the column isn't offered) and CSVs (blanked, so the columns
still line up). Sending one without the permission is a 403, never a
silent drop. `RESTRICTED_DETAIL_FIELDS` in `@nmbm/shared` is the list.

## Money is a string end to end

`numeric` Postgres columns, string in Zod schemas, string across the API
boundary. Applies to stipends (M18/M19) and to billing (unit rates, charges, invoice totals).
A float turns a currency amount into something like 450.09999999999997.

## Staff can be added before they sign in, with their roles chosen

- An administrator (`admin.users.manage`) adds an address and roles on
  the Staff page; the first sign-in from that address makes the account
  with those roles in the same transaction, and marks the invite used.
  It is not a way in: Google sign-in on the Workspace domain still is,
  and nothing is sent to the person.
- Only addresses on `GOOGLE_WORKSPACE_DOMAIN` are taken, since no other
  can sign in; with no domain set, none are. Addresses are stored
  lower-case and matched that way. One waiting invite per address, and
  none for an address that already has an account (give that one roles
  on its row).
- An invite is held to the same giving rule as a grant: no role with a
  permission the person adding it doesn't hold (`assertActorHoldsRole`),
  including roles added by editing someone else's invite.
- Waiting invites are not accounts: they don't count toward the lockout
  guard, aren't offered for caseloads, and don't stop a role retiring.
  A role retired after the invite was made is shown struck through and
  not given.
- Nothing is deleted: a removed invite is withdrawn, with who and when.
  The trail has the invite's creation, each change, its withdrawal or
  use, and each role given at first sign-in under the administrator who
  chose it.

## Partner links are the one way in without signing in

A partner agency sends a referral through a link NMBM's administrator
gives them (`/refer/:token`). It is the only place someone who isn't
signed in can put a person's details into the system, so it gives
nothing back: the link answers with the partner's name, a submission
with a receipt and a short reference, and a refusal names the fields at
fault but never quotes what was sent. A dead link answers the same
whether it was revoked, expired or never existed. Each link takes a
capped number of referrals an hour (`partner_referral_hourly_limit`),
counted in the database under a lock on the link; the per-address limit
in memory is a speed bump, not the control. Nothing is accepted unless the
partner confirms the person agreed to be referred and to their details
being shared (Cameron, 2026-12-03); the database refuses a link referral
without that time. The needs ticked are kept as the list read then, so a
later rename doesn't change what was asked for. What arrives is an ordinary
referral in intake's queue, with no recorder and the link it came
through. Whether a link works is derived from `revoked_at` and
`expires_on`, never stored.

## A clinical note is its sections; its text is written from them

SOAP, DAP and GIRP (`clinical-notes.ts` in `@nmbm/shared`) are the
clinicians' Word templates as structured forms. The forms are fixed in
code: what a section is called and what it holds is clinical practice, and
every note is checked against its form. The administrator decides which
are offered, by keeping a note template with that form (Settings → Note
templates, "Clinical note forms": Offer makes or restores one, Stop
offering retires it). A template's form is fixed when it's made.

- A note is clinical only when its template has a form, and only an
  offered template takes new notes. The note keeps `template_id`,
  `clinical_form` and `clinical_content`; it is edited in its
  own form even after the template is retired.
- `clinical_content` is the record. `body` is the same note as text,
  rewritten from the content by `noteContent()` in the notes service on
  every write, so the review queue, the export and anything else reading
  `body` read a clinical note whole. Text sent with a clinical note is
  ignored; sections sent with a plain one are refused.
- Every section of the form is required, the risk assessment ("Danger
  to") must be answered, with None alone, and the session ends after it
  starts. A clinical note records a session that happened, so it is never
  a missed contact — checked by the database too.
- The client's name and date of birth are read from the record and the
  session date is the date of service: none is copied into the note.
- Same access as every other note (`notes.write`, the caseload rule, the
  sign-off chains): Cameron decided (2026-12-07) anyone may use them.
  Instead every note says whether clinical or non-clinical staff wrote it:
  `notes.author_clinical`, from the author's "Clinical staff" permission
  (`notes.clinical_staff`; Clinical Director and interns by default),
  fixed when written like `clinical_review`, so a later role change
  doesn't rewrite it. Null on notes from before it was recorded, shown as
  nothing rather than a guess. The permission grants nothing, so it is a
  restriction for the giving rule.

## Compliance is derived, scoped and never stored (contract: QA and compliance monitoring)

- **`compliance.view`** — Clinical Director, Program Manager and QA to
  start. A front-line worker's own lists already show their clients'
  clocks; this page is for the people watching everyone's.
- **Scoped like everything else**: it starts from
  `listVisibleParticipants`, so a holder with a caseload-only read sees
  only their caseload, and the per-case-manager counts cover only those
  clients. Holding `compliance.view` never widens what can be seen.
- **Derived at read time** from the same rules the dashboard and the
  record use (`lib/rules.ts` for care plans and the no-contact ladder,
  `listAwaitingOutcome` for referrals, `onOpenStays` for first outreach), plus two of its own in
  `@nmbm/shared`'s `compliance.ts`: a consent on file whose newest of
  its kind has run out, or runs out within `CONSENT_EXPIRY_WARNING_DAYS`
  (30), each kind on its own and revoked ones left out. A client with no
  consent of some kind isn't a finding: which forms every client must
  sign is still open (M15), and Cameron chose (December 2026) not to put
  a flag on every client that nothing has yet made a rule; a note `pending_review` for `NOTE_REVIEW_LATE_DAYS` (7) Pacific
  days or more. Nothing is written, so a fix on the record clears the
  finding at once.
- Case managers with no findings still get a row, so a clean caseload
  is visible as clean rather than missing.

## The compliance report reads the record; nobody fills it in

NMBM asked for it in December 2026, from the 37 questions the health plans
audit an ECM provider on. Cameron: it "doesn't need to be a questionnaire",
it checks those questions against each client's fields and contents.

- **No result is entered or stored.** `modules/compliance/checks.ts` works
  each out from facts, with no database in it; `report.ts` gathers the
  facts. A gap closes when the record is fixed, and nowhere else.
- **The question's words are ours.** The plans' audit tool is confidential.
  Its numbers are used, so the two can be laid side by side; don't copy
  its wording into the code, the screens or the docs.
- **Five answers.** Met, partly met (2 and 1 points, and only the questions
  marked `partial`), not met, N/A and not checked yet. The last two are
  left out of a score, and a score rounds down.
- **Nothing is a gap before it's late.** Missing but still inside its time
  is N/A, "Due by" a date. Done late stays not met: an audit asks when.
- **Clocks run from the ECM enrollment**, or from the stay's first day for
  somebody outside ECM. The care plan is judged at the plans' 60 days here;
  NMBM's own 30-day prompt (M9) is unchanged.
- **Every active client is in it.** What depends on ECM is N/A for someone
  not enrolled in it.
- **Free text isn't read.** What a note says can't be judged by the app, so
  each fact has a field: what the contact covered, the plan's areas.
- **NMBM say which of their forms answer which question** (Settings,
  Compliance report). Until they do, those questions are not checked,
  rather than failed. A question hidden by its form's own rules wasn't
  asked, so it isn't missing.
- **Questions 7 to 11 and 30 to 33 aren't checked.** They need hospital
  stays and releases on the record, which nobody has agreed to build.
- **Scope**: the report starts from `listVisibleParticipants`, like the
  findings. One client's is for whoever can open the record, since the case
  manager closes most gaps. The spreadsheet needs `reports.export` too, and
  names clients by ID only.

## A care plan's marks and sharing leave its approval alone

- Changing the plan's words or goals takes the Clinical Director's approval
  off. Marking which areas it covers, or recording who it was shared with,
  doesn't: neither changes what was approved. If a mark did, every plan
  approved before there were marks would need approving again.
- **`first_approved_at` is set once** and outlives the approval. "Approved
  within 60 days" stays true after the plan is changed and reviewed again.

## A support person isn't an emergency contact

- An emergency contact is who to call. A support person is somebody the
  client wants involved, and NMBM may only talk to them under a release, so
  each can name one of the client's own releases of information, still
  standing when it's chosen. Whether it still does is derived.
- "Nobody" is recorded as its own answer, because it isn't the same as
  nobody having asked. Adding a person takes it back.

## The access review reads sign-ins from the audit log

- `GET /api/admin/users` returns `lastSignedInAt`, the newest
  `auth.signed_in` line for that person, or null if they never signed
  in. Nothing new is stored; the audit line already exists for every
  sign-in.
- The staff page flags an active account with no sign-in for
  `STALE_ACCOUNT_DAYS` (60) days. It only flags: deactivating stays a
  person's decision, and is still refused while the worker holds open
  assignments.

## A notification points at a record and never keeps what it says

- A row is who, what kind and which record. The words are written when
  the list is read, and only for what still stands: a note somebody else
  has since approved, a client since handed on and a permission since
  taken away all drop out with nothing to clean up. Never store a
  client's name, or any text, in `notifications`.
- `notify()` tells everyone holding the permission, whether or not they
  can see the client; `stillStands()` decides on each read. A new kind
  needs a case in both of `modules/notifications/service.ts`'s switches,
  the shared list and the database's CHECK.
- Never the person who did it, never a deactivated account.
- One row per person, kind and record: the same thing again brings it
  back unread. The history is the audit log's.
- The poll is a `background` route, as is anything a page asks for on a
  timer (the builders' and the note form's look for other tabs' saves).
  It must never move the idle clock or save the session, or an open tab
  would keep a shared computer signed in until the 10-hour limit, and
  could bring back a session just ended.

## A report outlives its email (M31)

- The report is saved first. A mail failure is recorded on it
  (`email_error`) and shown in the queue; it never refuses the report or
  shows the submitter an error.
- It's sent before the response, not after: Cloud Run stops the processor
  once a response has gone.
- Recipients are in `GOOGLE_WORKSPACE_DOMAIN` only. A report is free text
  about people's work and can name a client; mail outside the Workspace
  isn't under NMBM's BAA.
