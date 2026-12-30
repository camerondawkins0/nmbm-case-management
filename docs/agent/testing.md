# Testing

1,182 tests in `packages/api/test/`, run by vitest against a real Postgres.
CI runs them on every push with a Postgres 16 service.

```bash
TEST_DATABASE_URL=postgres://user:pass@host:port/any_db npm test
```

Each run creates a fresh database on that server (`nmbm_test_<time>_<pid>`),
builds it with the real migrations and the real reference seed, and
drops it at the end. The database named in the URL is only used to issue
`CREATE DATABASE`; nothing is written to it. `DATABASE_URL` works too if
`TEST_DATABASE_URL` isn't set. Build `@nmbm/shared` and `@nmbm/db` first —
tests import them from `dist` like everything else.

## Why a real database

The rules that matter most live partly in SQL: caseload scoping is a
query, the no-contact run is a view, and one-open-episode-per-person is a
partial unique index. A mocked database would test the mock. So tests go
through `app.inject()` against the real server, signed in through the real
dev-login route, and assert on HTTP responses.

A query without an `orderBy` comes back in any order Postgres likes, and
usually the one you expect. A test that compares several rows, or takes
the last one, orders them first or it fails now and then in CI.

## Layout

| File | Covers |
|---|---|
| `org-day.test.ts` | With the clock held at a Long Beach evening (02:30 UTC): closing, consents, care plan clocks and review date, follow-up schedule and queue, former-worker access end and link expiry all use Long Beach's day |
| `rules.test.ts` | Pure functions, no database: the M6 ladder, M9 clocks, participation outcome, consent status, sign-in return path |
| `authorization.test.ts` | 401/403, read-all vs read-own, U5 caseload scoping, not-found for another worker's id |
| `no-contact.test.ts` | M6 close gate, Molina letter, the run resetting on contact, other exits unblocked |
| `consents-referrals.test.ts` | M16 expiry from enrollment; M17 release gate and its three refusal reasons |
| `disenrollment.test.ts` | R10: off the caseload on close, closed-record access (intake, last worker, window and its 90-day cap), the window read-only for every kind of write and saying so, readmission starting a fresh run |
| `attendance.test.ts` | M14 whole-roster marking, correction not duplication, off-roster refusal, recorder names, disenrolled people flagged not withdrawn |
| `config-lists.test.ts` | Who keeps the lists (administrator only) and who reads them (form-fillers, not a read-only role); new items at the bottom of an ordered list; one active name per list in any case; unknown lists; consent forms needing a kind and nothing else having one; a rename reaching every note and kept in the trail; reordering only as the whole active list; retiring off the form but kept on notes and refused on new ones; restoring unless the name was taken; a note's service optional, from note services only; the service in the review queue; templates in order with their service, current services only, still loading (marked) after their service retires, retiring and restoring |
| `service-subcategories.test.ts` | Subcategories under a note service (migration 0049): one level deep, under a current note service only, in the API and the database; a name unique under its service, free under another; their own order; an existing service moved under another and back, its notes with it, audited, refused when it has subcategories of its own; a retired service taking its subcategories off the form and off new notes and templates, and bringing back only those not retired themselves; counts taking in subcategories; read with the service on the record, the note's page, the review queue and templates; the contacts report by service (every subcategory in it) and by subcategory (blank when none) |
| `sign-off.test.ts` | U6 notes and care plans reviewed by someone other than the author; a returned note listed to its author only, revised back into the queue without the old reason, by its author only; interns' notes to clinical review only, each reviewer's queue only what they can sign, the chain fixed when written, self-approval per chain; one care plan per stay, races included, never on another client's stay |
| `note-edits.test.ts` | An author changing a submitted note (migration 0051): outcome (and the no-contact run with it), day, service, text and template; nobody else's; earlier versions kept whole; an approved one back in review, or still approved for an author who signs their own; nothing changed leaves the approval; a reviewer's decision on an outdated version refused; clinical and built notes changing outcome; a required goal kept. Every note needing a template, notes from before still editable, and the roles Settings says are missing one. Billing following an edit is in `billing.test.ts` |
| `note-drafts.test.ts` | Notes saved as they're typed (migration 0052): kept however unfinished and given back; several per client; on no record, queue or count; their author's alone, a read-all supervisor included; caseload and an open stay to start one; two tabs, a stale save and several first saves at once; ended by saving the note, which a second send can't file twice, and kept when the note is refused; never filed in another person's name or on another client; discarded but not deleted; changes to a submitted note the same way, one draft per note; one audit line with nothing typed in it; typing holding off the idle sign-out, and a page merely left open not |
| `caseload-workers.test.ts` | Cases only to people who can write notes and see clients, through admission, readmission and reassignment; retired roles don't count; facilitators are everyone active; a malformed id in the address is a 404 |
| `care-plan-goals.test.ts` | Goals under a care plan: categories from their own list only, retired ones kept but not given; the administrator's count without voided goals; caseload, permission and not-found parity on every goal write; locked while the plan is in review and on an ended stay; close, reopen and void, each refused when it makes no sense, audited, and checked by the database; a note's goal optional, only from its own stay's plan, never closed or voided, changed or kept on revision, still named after a void; in the record export; the goals report scoped, voided left out, past target derived; an approved plan back to draft when a goal is added, edited or voided or its text changes, but not on closing, reopening, a no-op save, or a returned plan |
| `clinical-notes.test.ts` | SOAP, DAP and GIRP: form templates with no text, never for a missed contact, text templates still needing text, on adding and editing and in the database, the administrator's only; a clinical note's form, template and content stored and its text written from them in section order (mental status inside Objective for SOAP, in the opening page otherwise), text sent ignored; every section required, none foreign, the risk assessment answered with None alone, the session ending after it starts, unknown choices refused, all problems said at once; never a missed contact; plain notes unchanged and sections refused on them; a retired form taking no new notes; a goal named; the caseload and permission rules; the database's checks; the clinical reviewer seeing the sections; each note marked as by clinical or non-clinical staff from the author's permission when written, kept through role changes and revision, in the review queue and the report; revision in the note's own form after its template retires; record export and the contacts report (form and template, never text); tidying and the text, with no database |
| `client-tags.test.ts` | Client tags (contracts and funded programs): the list kept by the administrator, read by whoever can tag, counted per client without removed ones; a tag on the record and the list's chips, audited by name; current, upcoming and ended derived from inclusive days, only current ones as chips; an end before the start refused sent together or alone; only the client tags list, never a retired tag, which stays and can still be dated; overlapping periods of one tag refused (open ends included) but separate terms and other tags taken; two adding at once; the database's open-ended and date-order checks; date changes audited, blanks clearing, nothing to change refused; removal kept with who, once, then addable again; `participants.tag` needed (an intern who updates details can't), caseload and not-found parity on every write, read-all tagging anyone; a closed record read-only for its former worker and its chips on the closed list; the "Tags now" report column and filter (today's only, scoped) and the Client tags subject (state derived, removed left out); in the whole-record export |
| `note-template-builder.test.ts` | Built note templates (migration 0040). The engine with no database: a section asked only for the outcome it's for and a follow-up only for its answer; every problem at once, an answer that doesn't fit said once and not also as missing, hidden answers dropped; a time of day checked and written as a clock reads; publish checks (no question, a lone option, a rule on nothing before it, a starting answer that doesn't fit); SOAP, DAP and GIRP copies, and the case manager's GIRP, publishable. Over HTTP: the administrator's only; no text of its own in the API and the database, never also a clinical form; not offered, and refused on a note, until a version is published; published frozen, a new draft keeping ids, one draft, a kind change refused; starting from a form's fields, or the case manager's GIRP (diagnosis and risk assessment, then G, I, R and P); copying text, form and built templates (new ids, rules following them, the copy's name unique). A note: version and answers stored, the text written from them, trimmed; required and wrong answers all at once, unknown questions and clinical sections refused, text ignored; a missed attempt without the reached-only section, still counted for M6; answers refused on a plain note; an old note revised on its own version after a new one is published; the database's pairing checks; the caseload rule. Who it's offered to: a role, clinical staff (text templates too), a client tag current today (an ended one not), each also refused on the note; the tag-filtered list only for a record the caller can see; a goal required; roles and tags checked as real and clearable |
| `note-page.test.ts` | One note for its own page: the same shape as the record's contact history, with who it's about and the current goals; another worker's note answered exactly as a missing one; a malformed id not found; read-all; a read permission needed, not only notes.write; a closed case's note still shown to its last worker, read-only |
| `client-details.test.ts` | Intake details tidied and stored, all optional, refused with a reason when malformed; a CIN unique even past "this is somebody else"; changed on the record by who can see the client, audited by field name only, no-op writes nothing; in the export |
| `housing.test.ts` | Authorization states and unit counting; who records authorizations; what an approval must carry (money for deposits, units for time); denials with a reason; the renewal flag following its setting; work only inside a covering, approved, same-stay time authorization, still logged over the units but flagged; ending early refused past logged work; voiding only when nothing's against it; situation history and its current row; move-in writing the situation, one home at a time; deposits within the authorized amount even when two arrive at once, decided by someone else, paid after approval, never voided once paid; the overview scoped; the CSV by permission, scoped, formula-safe, without notes, audited; housing in the whole-record export |
| `reports.test.ts` | Who can build, download, name and share; subjects behind their own permission (referrals received); a report holding only the runner's caseload, through joins too, empty for an empty caseload; identifying columns refused as columns, filters and counts unless names are asked for and held, and a look with names audited without filter values; counts with distinct clients; the date range; consent status derived; every column of every subject run as rows and counts; nothing outside the catalog, values checked against their column, filter text never a pattern; the CSV formula-safe, Yes/No, headed when empty, audited; saved reports run as the runner, shared but owner-edited, private a 404, sharing and names needing their permissions, retired not deleted; the bed board's stays, reviews and calls derived as the board does, behind `housing.beds.view` |
| `service-date.test.ts` | Today in Pacific time; any earlier day, before the stay too; never future, not even tomorrow; entry time and chosen date both in the audit log; corrected on revision, with the old date in the trail; M6 counted in order of service date, ties by when written |
| `roles.test.ts` | Custom roles: who can make them, copying, case-insensitive names, working on the next request, built-in roles neither renamed nor retired, retiring only when unheld, a retired role granting and counting for nothing, a deploy leaving them alone; nobody giving a role (or reactivating someone) with more than they have; lockout by permission whichever role carries it, through revoking, deactivating and the grid |
| `permission-extras.test.ts` | Extra permissions for one person: only `admin.users.manage`, never to yourself, only what the giver holds except a restriction; a reason, a real permission, a last day not past; refused when a role gives it already or the account is deactivated; working on the next request (a restricted field, a route, `/api/me`) and stopping when removed; ending after the last day with nothing changed; counting toward holding a caseload only while it applies; the clinical staff mark on notes written while it applies, kept after, and clinical-staff-only note templates offered only while it applies; given again closing the standing row; removed once, kept, both audited with who and why; the database's checks; on the Staff and Permissions pages; lockout counting only extras with no end date, and refusing removal of the last one; reactivation held to the giving rule |
| `permissions.test.ts` | Who can change the grid; a grant or removal working on the next request; back to default leaving no stored difference; NMBM's choices surviving the real release seed; the lockout guard, and deactivated people not counting toward it; unknown roles and permissions; audit |
| `program-setup.test.ts` | Who can set programs up; duplicate program names; dates in order; dates, roster and withdrawal keeping attendance; enrollment scoped to who the enroller can see; the cohort status table, closed cohorts refusing people and dates, reopening, canceled final, audit |
| `follow-up-schedule.test.ts` | M12 date arithmetic and milestone states, no database |
| `follow-ups.test.ts` | M12 queue, recording calls, one result per milestone, re-enrollment requests, the number to call on both lists, readmission stopping the schedule |
| `search.test.ts` | R10 search scoping, wildcard escaping, the clients opened last (in the order asked, scoped as a search is, five ids at most), intake's duplicate refusal and its audited override |
| `deployment.test.ts` | Sessions shared across instances and hashed at rest; the web build served with app routes and JSON 404s; security headers; a session from before @fastify/session 11 still signed in, a new id at sign-in, an ended session not brought back; production refusing a missing secret and dev sign-in; the Secure cookie behind a trusted proxy |
| `builder-autosave.test.ts` | Autosave in the three builders (forms, intake forms, note templates), each test run on all three: a draft starting at revision 0 and moving on one a save, with who and when; a save from a revision somebody else saved past refused and theirs kept, then kept-mine on purpose; exactly one of three saves from the same revision at once; a page from before autosave (no revision) still saving; publishing only the revision looked at; a published version refused as `not_a_draft`, apart from a clash; the next draft back at 0; one audit line a sitting, a new one for somebody else or after 30 minutes, nothing typed in it; only builders, a refused save changing nothing; a builder left open signed out after the idle limit while one being typed in isn't; malformed revisions and unknown drafts |
| `grid-questions.test.ts` | The new kinds of question (migration 0046) in all three builders. No database: a rating grid takes one scale point a row and a checkbox grid any number of choices a question, only rows and choices it has, never on another kind of question; answered with any row, required-met only with every row; read back a line a row in the grid's order; a dropdown and a rating scale checked, read and followed by rules as one choice; publishing needing a grid question and two choices, a rule only "answered or not" on a grid (and "is"/"is not" holding for nothing even unpublished), the same in intake and note templates, no starting answer for a grid. Over HTTP: a grid's questions kept through save, publish and the next draft and on nothing else (forms and intake); answers refused that don't fit; a required grid with a row blank holding completion; the record export a line a row; the participant's link getting the grid and saving into it; a built note refused with a row blank and its text a row a line; the database's list check and the note templates' widened kinds check |
| `assessments.test.ts` | The show-if evaluator and publish checks (no database), then over HTTP: who can build, published versions frozen, drafts keeping stable ids, one draft, type changes refused, current version on start, answer validation and clearing, required-when-shown, hidden answers dropped on completion, completed final, void, caseload scoping, retired forms, closed episodes |
| `clinical-forms.test.ts` | Clinical forms (migration 0045): marked when made and shown in the list; any builder marks, only a clinical builder unmarks, both audited once, nothing written for no change; clinical staff read the answers, others who see the record get a 403 and a row with name, status and dates only, no void reason, link or kiosk; marking covering what was filled in before; somebody off the case a 404 identical to a missing form; every way of starting one (with staff, kiosk, link) refused to a worker who isn't clinical staff, unmarked forms unaffected; link and kiosk replaced only by clinical staff; the whole-record export listing it without answers and saying so, and in full for a clinical exporter |
| `form-items.test.ts` | Sections, document uploads and information on a form (migration 0050). No database: a heading's rule skipping what's under it and nothing in it revealing anything later, grouping by headings and by an older version's named sections, those names turned into headings, publish checks. Over HTTP: every kind kept through save, publish and the next draft; an older published version left as written; kind changes refused, and a kind of answer on a non-question refused by the database; a file with staff landing on the record's documents, required only when shown, taken off until completion and voided rather than deleted, the limit, wrong item, wrong type, another form's file; the whole-record export; clinical forms' files listed without a name and closed to everyone else, a receipt included; the kiosk and the link adding files to their own form only, with no staff member named |
| `intake-forms.test.ts` | The intake engine (no database): a section's rule skipping everything in it, the age and health plan as rule targets, a consent's answer revealing a question, whole years from date strings; every problem with a filled-in intake at once, hidden answers dropped and hidden uploads refused; publish checks. Over HTTP: only `intake.manage` builds; published frozen, drafts keeping ids and the old consent text; kind changes refused; the example publishable; forms in use with one default and never a retired one; admitting with it records the intake, consents (a year from enrollment) and files in one act, the admitter finishing uploads on a record they can't open; declined consents record nothing; an incomplete intake admits nobody; a guardian only under 18; a version published mid-intake sent back to reload; retired and unpublished versions refused; uploads only by the intake's recorder; audit without answers; completed later on a record by its own case manager, once per stay, following the record's plan, never on a closed record; one per stay and the document link checked in the database |
| `intake-handoff.test.ts` | Always required, signatures, kiosk and link (migration 0033). The participant's form with health plan and age rules settled on the server, showing exactly what the full form would for every plan, age and answer; admission refused without an intake once a form is in use, or with both; readmission refused without one and opening it with the stay; one opened for staff finished on the record; signatures required, of the allowed kind, PNG bytes checked, kept and shown, none kept beside a declined consent, consents only; the kiosk: a code, a tablet that sees no plan or age, answers saved as they go, form and intake submits kept apart, finish only after submit, filed with no staff member named, files on the record from the participant; the worker finishing it instead on the pinned version, stopping the tablet; new codes and links only by the worker whose case it is; the link the same way, with a file that never arrived left pending; finishing once under a race; exactly one target per kiosk session or link, and a named uploader except on a participant's intake |
| `self-serve.test.ts` | The participant's link: nothing stored in plain, passcode before anything, cookie tied to its own link, lockout, the participant's answers filed as theirs with a null audit actor, idle timeout, expiry and closure, staff kept out of a participant's form, replace and withdraw, caseload scoping |
| `kiosk.test.ts` | The assessment kiosk: a code kept only as a hash, caseload- and permission-scoped; nothing without the code, then the form and nothing about the person; a code works once, even typed on two tablets at once; a staff session in the tablet's browser signed out, even on a wrong code; no staff route opened by the kiosk cookie; one tablet's cookie not another's; answers filed as the participant's and staff kept out; spent on submit; idle lock, and a new code carrying on with answers kept; expired, replaced, voided and closed-enrollment codes refused; stopping at the tablet with a null audit actor; guessing held back per address and overall; ending from the record; a link-started form onto the kiosk, never a staff one |
| `incoming-referrals.test.ts` | The queue's permission; notes and closing; admitting through intake and readmission settling the referral in the same transaction (and rolling back if it was already dealt with); the queue permission on both admit routes; linking only to a visible, open record; when the referrer is owed an outcome, and recorded once; audit |
| `partner-links.test.ts` | Partner referral links: only `partner_links.manage` makes them; the secret shown once and stored as a hash; revoked, expired and never-existed answered identically; replace kills the old link; a referral lands in intake's queue with no recorder, the partner as source and its address, plan or plan name; a receipt only; refusals naming fields without echoing values; the honeypot keeping nothing; another site's page and an oversized body refused; admitting from one; the hourly cap per link, held under a concurrent burst; the sender's position, phone and email taken separately and checked, refused without echoing; the per-address cap; audit with a null actor and nothing about the person; the needs offered from the Settings list (not retired, not another list's), kept as they read, with additional needs, one or the other required; nothing accepted without the consent confirmation, its time recorded, and the database refusing a link referral without it |
| `record-export.test.ts` | Who can export; purpose required; the audit line with the purpose; the whole record with answers in words; scoping through a role that can export but only sees its own caseload |
| `documents.test.ts` | Upload and confirm through the local storage stand-in, and the file opened from the app itself, signed in only; a file missing from storage said so and not audited as opened; confirm refused until the file arrives; opaque keys; views audited; consent scans same-person only; type and size refused; tampered links refused; other workers' documents 404; void keeps the row and stops it opening |
| `clients-list.test.ts` | The Clients page: the last contact date as the latest day somebody was reached this stay (not a failed attempt, not an earlier stay, not the last note written); sorting, with numbers in text by size, ties as they came, blanks last unless a blank means the least. Today's greeting by the clock in Long Beach |
| `contact-history.test.ts` | The contact history's filters: reached or not, author, service with its subcategories, together; only what's on the notes offered; the record saying which service a subcategory is under |
| `client-assistance.test.ts` | Appointments, transportation and financial assistance (migration 0047): where one stands derived from its day; each tab's own permission, read by anyone who can see the client and answered as missing to anyone else; nothing new on a closed stay; called off ahead of the day but not kept or missed before it; outcomes taken back; the ride total counting only rides that are over, and money adding up without floats; a ride only for the client's own live appointment, a receipt only from their own uploaded documents; dates and money in the trail old and new, typed text only named; one that repeats, added all or none, 12 at most, each its own from then on, a ride going to that week's appointment and a confirmation number on the first alone; the database's own checks; the whole-record export and the three report subjects |
| `today-schedule.test.ts` | Appointments on Today: a week counting today, soonest first, with the first and last day it covers, and past ones with no outcome, oldest first; gone once an outcome is recorded or it's voided, back when one is taken back; rides still to come on their appointment's line, no ride by itself; the reader's own caseload, a secondary's, everyone's for a supervisor; nobody whose stay has ended; only for people who record appointments |
| `client-ids.test.ts` | The client ID: NMBM- and four digits from intake, on the record and the list, up by one, never the same twice even at the same moment, not settable by a request, refused as a duplicate and as a change by the database, four digits a minimum not a maximum; existing clients numbered from NMBM-0001 in creation order by the real migration on a copy, and the next one carrying on; the External ID optional, trimmed, 100 characters, not unique, changed and cleared by who can edit, audited by name only, in the export; search by either ID however typed, one digit allowed, prefix only, scoped; reports: the client ID without names, the External ID only with them, the client ID first in every client subject |
| `restricted-details.test.ts` | The External ID and prior authorization number, each behind its own view permission: left out (not blanked) of the record, both lists, search and the whole-record export for someone without it, and their search not matching on it; refused on intake and on a details change, a 403 not a silent drop; the report columns missing from the catalog and refused when asked for; the External ID blanked in the housing service CSV; default grants keeping the External ID where it was; the prior authorization number at most 100 characters, audited by name |
| `outreach.test.ts` | First outreach within 72 hours: the deadline over a weekend, for an urgent referral and across a change of the clocks; on time to the minute; a weekend deadline being Friday's work; a note written up later. Over HTTP: the time asked of a plan's referral and nobody else's; an attempt by when it was made; why a late one was late; voiding; a corrected time moving the answer and audited; the queue's order; the case manager's own clients only; the compliance finding and what clears it; the monthly count, who is named in it and whose clients it covers |
| `compliance.test.ts` | The compliance page: only for `compliance.view` (QA, Program Manager, Clinical Director, never a CHW); a consent on file that ran out or runs out within 30 days, each kind on its own, only the newest of a kind, a revoked one not chased, and a client with no consent of a kind not listed; the record's own care plan and missed-contact rules; notes waiting 7 days for sign-off, not ones from this week; per case manager counts including a clean caseload; a caseload-only holder seeing only their own clients. The staff page's last sign-in, and nothing for someone who never signed in |
| `compliance-checks.test.ts` | What each of the compliance report's 37 questions decides, no database: a complete record meeting all it checks, then one thing changed at a time; what's N/A outside ECM; nothing late inside its time; a topic with no form chosen; scores, filters and the order of gaps |
| `compliance-report.test.ts` | The compliance report over HTTP: each fact on a real record reaching its question; answers on forms and intakes, hidden questions left out; what was voided forgotten; every client for a supervisor, their own for a caseload reader, one client's for the case manager, none once closed; the spreadsheet by client ID, both permissions, the filter; which forms answer what, administrator only, checked, kept when taken off |
| `care-record-fields.test.ts` | What an audit looks for that the record had no place for (migration 0054): what a contact was, what it needs, kept through edits; care plan areas and sharing leaving the approval alone, the first approval kept; support people and their releases; an enrollment's population and when the plan was told; how a plan sent a referral; a note's own time in the 72 hours; all of it in the whole-record export |
| `billing.test.ts` | Health plan billing: only `billing.*` permissions reach it, and the record's caseload rule; one enrollment covering any day across every contract (an ended one still covers its last day, and the refusal names the first free day), none on a retired contract, an end refused while billed lines follow it; a note billed once while live, only a contact note from a stay with a covering enrollment, its day, staff type, contract and code derived (outreach only from a no-contact note, its outcome from the note); the charge from units and rate in cents, rounded half up, checked in the database; edits until invoiced, voiding kept with a reason; invoices from approved notes in the period and contract only, never a line twice even at the same moment, numbered from 1000000000, needing a billing profile and the invoice payer, every client visible; the file's DHCS columns, through `lib/csv.ts`, audited on download; voided final and freeing its lines; the two report subjects behind `billing.view`; DHCS's code table in full (9 ECM and 42 Community Supports codes, each with its service and unit), none of the Community Supports ones something a note could be coded as, one live row per code, held by the database; the billing form offered only the ECM codes for the note's writer (outreach alone for a missed contact, nothing for a note without a staff type) and NMBM's diagnosis codes in order, capitals, without retired ones, a name refused where the code belongs, by the API and the database |
| `cs-billing.test.ts` | Community Supports billing (migration 0043): the 8-minute rule and billing periods with no database; an authorization's contract set only with `billing.enroll`, audited, never a retired contract; only DHCS's codes for the authorization's service (outreach not offered), another service's refused; units and charge from the minutes logged, the contract's rate or a cost given, too short refused; a diagnosis code required; one live line per piece of work and a per-diem code once a day, voiding freeing both; corrections before invoicing, keeping the cost unless the code changes; caseload parity (out of reach as missing) and `billing.encounters.void` to void; billed work not voidable until its billing is; a deposit billed only once paid, as one unit of the amount; Community Supports invoices taking only their contract's lines in the period, never on an ECM invoice, counting lines with no contract, filing DHCS's columns plus the authorization number, voiding freeing lines; rates by `billing.configure`, a new one retiring the old, Community Supports codes only; the database's triggers and charge check; audit |
| `client-address.test.ts` | The per-address limits behind Cloud Run: partner links and kiosk codes counted by the address Google saw, whatever the visitor writes in X-Forwarded-For; an IPv6 /64 as one visitor; how an address is written as a key |
| `query-errors.test.ts` | A query Postgres refuses failing with Postgres's own error, code and constraint readable, and never with the values sent, in a transaction or not |
| `validation-wording.test.ts` | What a refused form says when its schema gives no words of its own |
| `csv.test.ts` | The formula-injection guard and RFC 4180 quoting, no database |
| `interim-housing.test.ts` | Bed-night arithmetic and monthly and quarterly utilization (outages, overrides, the exit day free); rent from the room unless given, explicit empty kept, a room-rate change leaving residents alone, rent changes audited; no overlapping or backdated clash on a bed, the exit day free, one bed per person, outages and enrollment refusing a placement, list options from the right list and not retired; names hidden off the caseload, `notShown`, 404 parity, 403s by permission; moves keeping dates; exit outcomes required, terminated still counted; hold; void; reviews derived and moving with the entry date, recorded once; calls only after exit and housed-at-90 after a void; retiring refused while occupied; duplicate room and bed names; month-note override; exit counts in Settings; bed types set by room or bed (configure only), kept with a finished stay, followed by the current one and a move, split in the figures and in the CSV; the CSV scoped, formula-safe, without notes, audited; placements on the record |
| `direct-access.test.ts` | Requests sent straight to the API with another worker's ids: a case manager with the same permissions can't read or write any part of the record, and nothing changes; narrow roles holding a reviewer, reassign, close, withdraw, export or follow-up permission reach only their own records; class rosters whole only for people who run classes; another site's page can't make a change; malformed parameters are a 400 or 404; nothing without a session; for each of 79 id-taking requests (housing, client tags, files on a form, appointments, rides and financial assistance included), someone else's id and an id that doesn't exist get identical answers (status and body) |
| `routes-authorized.test.ts` | Reads `packages/api/src` and fails on any route with neither `authorize()` nor a `PUBLIC_BY_DESIGN` entry, and on entries that are no longer open; no database |
| `web-layout.test.ts` | Reads `packages/web/src` and fails on a table or a page title written outside the shared components, and on exceptions that are no longer one; no database |
| `staff-invites.test.ts` | Staff added before their first sign-in: only `admin.users.manage`; the roles given at the first sign-in and nothing given twice; the trail, grants under the admin who chose them; addresses lower-cased and matched in any case; the Workspace domain only, none without one; one waiting invite per address, none for an existing account; the giving rule on adding and editing; edits reaching the sign-in; a removed invite giving nothing; no edits once used; a role retired since not given; no invite still a role-less account, found again in any case |
| `secondary-case-manager.test.ts` | The optional second case manager: on their caseload to see and write, listed once; nothing once taken off or replaced, the row kept with who ended it; named at intake; never the case manager, never someone who can't hold a caseload, never on a closed record; `participants.assign` only; one open per client in the database; promoted rather than doubled when the case is handed to them; ended on close with no closed-record window; blocking deactivation, naming the client; audited; in the export. On the Clients list: both named, the filter finding a client by either, each person offered once and by name; a closed record naming its last case manager |
| `housing-work-notes.test.ts` | Housing work written as a note, over HTTP as several people: which authorizations cover a day; the setting; minutes and method; on their behalf reaching and missing nobody; logged, waiting, taken in by an approval, including one half done; two covering the day; the old form closing; edits, taking off and putting back; ending and voiding an authorization; billing waiting for the note's approval, following the note, held once invoiced, and never twice with ECM; first outreach and the compliance report passing over work on their behalf, and taking its method; the database's own checks |
| `synthetic-data.test.ts` | The synthetic data migrations, on a database of their own built as staging's is: refused (writing nothing) on a database with clients the demo seed didn't make, and on an empty one; on Google Cloud only in `nmbm-dev-cms`, and refused when the project can't be read; each step applied once and recorded; a step failing partway leaving nothing; `0001` filling every area since the demo seed, and applying on the barest database an older seed left (adding the staff, lists and clinical templates it needs); a CHW still seeing only their own caseload, the invoice file holding its lines, every saved report running for its owner; `0002` putting the housing authorizations under a contract with rates, billing their work and paid deposits, and invoicing before this month; `0007` leaving housing notes on the log, billed and waiting |
| `notifications.test.ts` | The bell: each event reaches the right people and nobody else (review chains, the author, both workers on a case, intake for a partner's referral), leaves the list when it's dealt with, the client moves on or the permission goes, comes back unread when it happens again; never the person who did it or a deactivated account; one person can't read or mark another's; the poll neither keeps a session open nor writes it |
| `feedback.test.ts` | Feedback emails: everything written reaches every address, a failure or no setup never loses the report and is said in the queue; NMBM's own addresses only, Settings' permission, removed not deleted; the test email. The message itself (no header from typed text, long subjects in any language) and the exchange with Google, against a stand-in |
| `sign-in.test.ts` | OAuth state, refusal reasons, session regeneration, idle timeout, form-post sign-out, audit |

`staffWith(db, [permissions])` in `test/support/fixtures.ts` makes a
role for the test — for rules no seeded role reaches (an exporter with
an ordinary caseload; an admitter without the referrals queue).

`test/support/fixtures.ts` builds people through the real services
(`admit()` goes through intake), with unique names, so tests don't depend
on each other or on the demo seed. Files run one at a time because a few
tests change the former-worker window setting; each restores it.

## Every test has been proved by breaking the code

Hard rule 8. Each rule below was broken on purpose, the suite run, and the
change reverted. A test that still passes against broken code is not a
test.

| Rule broken | Caught by |
|---|---|
| Something missing called a gap before its day has passed, on its day, or half done called partly met early (each separately) | compliance-checks: calls nothing late that's still inside its time |
| A question that depends on ECM asked of somebody not in it, or a topic no form answers scored (each separately) | compliance-checks: leaves what depends on ECM out; doesn't check a topic |
| Each question's own rule, broken one at a time: a date let pass, an area left out, a missed contact, a withdrawn referral or an old one counted, part taken for all (over forty changes) | compliance-checks: the test named for that question's number |
| Outreach periods of the wrong length, attempts after they were reached or enrolled counted, or only one method let pass (each separately) | compliance-checks: 5 |
| A partly met question worth full marks, a score rounded up, N/A scored, or a filter ignored (each separately) | compliance-checks: scores 2, 1 and 0; filters by; lists an area's questions |
| A voided attempt, goal or share still read, an unfinished form read, or an ended enrollment taken as current (each separately) | compliance-report: forgets what was voided; reads the forms chosen; goes by the enrollment open today |
| A question its form never showed counted as unanswered, on a form or by an intake's health plan rule (each separately) | compliance-report: doesn't take a question its form never asked; reads a question on the intake form too |
| A note's details, a ride, an appointment, primary care, a long-term referral or the reassessment setting not reaching its check (each separately) | compliance-report: meets every question it can; reads an appointment and a ride |
| Names in the spreadsheet, its filter ignored, or it given on one permission of the two (each separately) | compliance-report: by client ID and never by name; holds the filter; takes both permissions |
| One client's report without the caseload check | compliance-report: shows a case manager their own client's; direct-access: read its compliance report. The report's own query is scoped as well, so breaking that alone changes nothing |
| A form, question or service that isn't there taken for a topic, or what was taken off not marked (each separately) | compliance-report: from forms and services that exist; stops checking a topic |
| A case conference with nobody named, coaching with no time or method, or activities on a missed contact (each separately) | care-record-fields: asks who was at a case conference |
| An edit that leaves contact details out clearing them, or the earlier version not keeping them (each separately) | care-record-fields: stays through an edit |
| Marking one area clearing the others, a mark not coming off, or a share dated tomorrow or voided twice (each separately) | care-record-fields: marks one area; records who it was shared with |
| The first approval replaced by a later one, or lost when a plan from before 0054 changes (each separately) | care-record-fields: remembers when it was first approved; keeps an approval given before |
| Another client's release, another kind of form, or one that has run out put on a support person (each separately) | care-record-fields: takes only this client's own release |
| "Nobody" standing beside a person, or a removed person listed or changed (each separately) | care-record-fields: is somebody or nobody |
| The plan told tomorrow, or told an enrollment ended that hasn't (each separately) | care-record-fields: takes its population; can have them filled in later |
| A note's own time ignored in the 72 hours, or one timed before the referral counted (each separately) | care-record-fields: is answered at the time a note gives |
| The caseload check taken off any of the seven new ways to write to a record (each separately) | direct-access: the probe named for it |
| An urgent referral given the full 72 hours, or 72 hours by the wall clock when the clocks change (each separately) | outreach: the end of the second business day; 72 real hours |
| An attempt at the deadline late, a note written up later counted from when it was typed, or a Sunday deadline left for Sunday (each separately) | outreach: met by an attempt at the deadline; the end of its day; Friday's work |
| A late first attempt taken with no reason, one from before the referral taken, or a voided one still counted (each separately) | outreach: asks why; refuses an attempt before; forgets a voided attempt |
| The received time moved past an attempt already logged | outreach: moves with a corrected time |
| A partner link's referral with no time received, or its time open to change (each separately) | partner-links: starts a health plan's 72 hours |
| A note from before the referral counted as outreach | outreach: doesn't count a note from before |
| Couldn't reach them with nothing logged | outreach: needs an attempt logged before closing |
| An attempt logged on somebody else's client, or on another client's referral, or somebody else's attempt voided (each separately) | outreach: asks the case manager; won't log one referral's attempt; void their own attempt and nobody else's |
| The queue on Today for a worker who doesn't work it, or the queue out of deadline order (each separately) | outreach: shows whoever works the queue; the soonest deadline |
| A late one with a reason still a finding, a mistake counted, a person who isn't a client named to QA, or the count open to a caseload-only reader (each separately) | outreach: is a compliance finding; adds each referral once; names somebody; only the reader's own clients |
| A run's outcome, or its confirmation number, put on every week (each separately) | client-assistance: adds an appointment for each week; adds a ride for each week |
| Every ride of a run linked to the first week's appointment | client-assistance: adds a ride for each week to that week's appointment |
| A run of any length taken | client-assistance: refuses a run too long |
| The last contact date counting a failed attempt, or an earlier stay's contact (each separately) | clients-list: the latest day anyone reached them; starts again with a new stay |
| A client nobody has reached sorted as if they had been | clients-list: puts a blank last both ways, unless it stands for the least |
| The greeting by the server's clock | clients-list: goes by the clock in Long Beach |
| A service's filter leaving out its subcategories | contact-history: takes in a service's subcategories |
| A retired service's subcategories still offered, taken on a note, not marked on a template, or brought back ahead of it (each separately) | service-subcategories: takes a service's subcategories off the form with it |
| Subcategories ordered with the whole list | service-subcategories: ordered within its service |
| A subcategory under a subcategory, on another list, or a service with its own moved under another (the API and the trigger each separately) | service-subcategories: one level deep; won't move a service; by the database too |
| A service's counts leaving out its subcategories | service-subcategories: counts a service's notes and templates |
| A subcategory named without its service | service-subcategories: reads with its service; a retired one kept |
| The report's service being the subcategory, or its subcategory repeating the service | service-subcategories: counts by service with every subcategory in it |
| A name unique across the list again, or two of one name allowed among services | service-subcategories: the same name under another; two services of the same name |
| A move not audited | service-subcategories: moves an existing service under another |
| The person who did a thing told about it, or a deactivated account told | notifications: took the client on themselves; tells no deactivated account |
| A note, care plan, referral or report left on the list after it's dealt with (each separately) | notifications: stops once somebody has; returned and fixed; what was decided; until somebody picks it up. feedback: whoever works the queue |
| A client's name kept after the client moves on, or a permission's notifications kept after it goes | notifications: forgets the name; follows a permission taken away |
| The other chain's reviewers told, or a self-approved note told (each guarded twice, so caught with both guards broken) | notifications: only to the chain the note is in; nobody has to sign off |
| One person's list or marking read open to another | notifications: nobody else's to read or to mark |
| Admission, readmission, reassignment, the secondary case manager or a resubmitted note not told (each separately) | notifications: a client given to; comes back to them; returned and fixed |
| The poll counted as activity, or saving the session | notifications: doesn't keep an unattended session open; never writes the session |
| An address outside the domain, or one only ending like it, allowed on the feedback list | feedback: only NMBM's own addresses |
| A mail failure refusing the report, or its raw error shown | feedback: failing never loses the report |
| A removed address still emailed, or its removal not audited | feedback: stops at once when one is taken off |
| The list changeable with the queue's permission alone | feedback: the Settings permission's to change |
| Saving a report's status unchanged told as news | feedback: whoever works the queue |
| A typed line break starting a mail header, or a long subject split inside a character | feedback: can't have a header slipped in; a long subject in any language |
| Asking Google for more than sending, or a new token for every message | feedback: asks Google for one thing only |
| A grid counted as required-met with a row blank (forms, intake, notes, each separately) | grid-questions: required row by row; won't complete a required grid; note refused with a row blank |
| Grid answers not checked against the grid's rows and choices | grid-questions: a grid's answer; refuses ones that don't fit; the participant's link |
| A rule allowed to ask what a grid says, or the evaluator reading a grid as text | grid-questions: lets a rule follow a grid only as answered or not |
| A grid published without its questions; a grid's starting answer on a note template | grid-questions: needs a question in the grid; checked the same way in intake and notes |
| A grid's answer read back as raw values, or `isAnswered` not knowing a grid | grid-questions: reads back as a line a row; counts as answered with any row |
| A section's rule not skipping what's under it, or an answer inside a skipped section still revealing something | form-items: skips everything under a section; doesn't let an answer inside a skipped section |
| Rules or answers allowed on an item that isn't a question; "required" kept on a heading | form-items: says what a form still needs; keeps each kind in order |
| Questions with no named section filed under the heading before them when an older form is copied, or no headings made at all | form-items: turns sections named on questions into headings; gives the next draft headings |
| An item changing kind across versions | form-items: refuses an item that was another kind |
| A required upload not holding completion | form-items: holds completion for a required one |
| A file taken for an item that isn't an upload, for another form, past the limit under two uploads at once, or removed after completion | form-items: is refused where the form doesn't ask; belongs to its own form; can be taken off until the form is finished |
| A form's file confirmed through the record's documents | form-items: belongs to its own form |
| A clinical form's file named, opened, voided, added or used as a receipt by somebody who isn't clinical staff (each separately) | form-items: is clinical staff's only; covers the files already on a form. Voiding and receipts looked guarded at first because an earlier assertion failed for them; each was rerun until its own assertion caught it |
| A form's files missing from the whole-record export | form-items: reads back in the whole-record export |
| A grid's questions not stored, stored on a non-grid question, or left off the participant's link (forms, intake, note templates) | grid-questions: keeps a grid's questions; the participant's link; note template round trip |
| Intake storing options only for the two old choice kinds | grid-questions: drops them from a question that isn't a grid |
| A clinical form's answers readable by anyone who can see the record | clinical-forms: clinical staff read the answers; covers what was filled in before |
| The clinical mark taken off by a builder who isn't clinical staff | clinical-forms: undone only by a clinical builder |
| A clinical form started by link, kiosk or with staff by somebody who isn't clinical staff | clinical-forms: refuses every way of starting it |
| Answering, completing, voiding or replacing a link on a clinical form without the clinical check | clinical-forms: covers what was filled in before; link and kiosk |
| A clinical form's void reason or link shown on the record to somebody who isn't clinical staff | clinical-forms: hides a void's reason; link and kiosk |
| The whole-record export carrying a clinical form's answers for a non-clinical exporter | clinical-forms: in the whole-record export |
| The clinical check run before the caseload check (a 403 telling somebody off the case the form exists) | clinical-forms: answers someone off the case exactly as for a form that doesn't exist |
| The case manager's GIRP starting point giving the whole GIRP form | note-template-builder: starts a case manager's GIRP with only the diagnosis and the risk assessment |
| A built template's availability not checked when a note is written | note-template-builder: role, clinical staff and client tag tests |
| An unpublished built template taking notes | note-template-builder: isn't offered until a version is published |
| A template's required goal not checked | note-template-builder: requires a goal when the template says so |
| A published version's questions allowed to change kind | note-template-builder: a kind change is refused |
| An ended client tag still counting | note-template-builder: offers a tag-limited template only on records with that tag today |
| A returned note revised against the newest version, not its own | note-template-builder: keeps an old note on its version |
| The tag-filtered list given for a record the caller can't see | note-template-builder: won't say which tags a record it can't see has |
| Existing clients numbered by id, not creation order; the sequence not moved past them | client-ids: numbers existing clients in creation order |
| The client ID trigger letting a change through | client-ids: permanent |
| No unique index on the client number | client-ids: refused as a duplicate |
| `lpad` alone, cutting NMBM-10000 short | client-ids: four digits a minimum |
| The sequence stepping by 2 | client-ids: up by one |
| The client number made a detail a request can send | client-ids: isn't something a request can set |
| An unapproved, expired or other stay's authorization covering housing work | housing-work-notes: which authorizations cover a piece of work |
| Housing work minutes not required, or accepted on a service that doesn't count | housing-work-notes: takes minutes and how |
| Work on their behalf counted as the last contact, or billed as ECM | housing-work-notes: reaches nobody; is billed once |
| An approval not logging waiting notes; a note written without holding the client (went uncaught until a test held an approval half done) | housing-work-notes: waits with none; a note written during an approval |
| One of two covering authorizations picked without asking; the old form left open, or closed before any service counts | housing-work-notes: asks which; closes the old form |
| An edited note's entry not following it; an old note asked for minutes; a changed setting rewriting logged work, or picking nothing up | housing-work-notes: changing the note |
| A note taken off the log put back by an approval; off or on without the caseload check | housing-work-notes: taking work off the log |
| Ending or voiding an authorization leaving its notes on it, or moving billed ones | housing-work-notes: ending or voiding the authorization |
| Work invoiced before its note is approved; invoiced work edited; a line not counted again, or kept on too few minutes, another service's code or a day already billed; ECM and Community Supports both billing one note | housing-work-notes: billing it |
| Work on their behalf counted as first outreach or as an attempt; housing work's method kept twice, or not read by the compliance report | housing-work-notes: beside the plan's audit |
| The entry-matches-note trigger, one entry a note, one text an entry, or the note's checks on minutes and method (the first of these uncaught until the test used a note not on the log) | housing-work-notes: the database |
| The synthetic runner's demo-seed check removed | synthetic-data: refuses a database the demo seed didn't make |
| The compliance page reading every client, not the caller's caseload | compliance: shows somebody without read-all only their own clients |
| A consent's expiry ignored | compliance: lists a consent on file that ran out or runs out soon |
| A client with no consent listed as one that ran out | compliance: not a client with none; checks each kind on its own |
| The oldest consent of a kind used, not the newest | compliance: only the newest of a kind |
| Every kind of consent counted as one | compliance: checks each kind on its own |
| Revoked consents counted as lapsed | compliance: checks each kind on its own |
| Notes listed as late from their first day | compliance: not ones written this week |
| The project check removed, an unreadable project allowed, or a Cloud Run service not recognized | synthetic-data: only in the staging project |
| A step's applied record not checked | synthetic-data: setup fails, the second run colliding with the first's people |
| A step run outside a transaction | synthetic-data: nothing left behind from a failing step |
| Step 0001 not adding the clinical templates, the seed's staff, or the Settings lists it uses | synthetic-data: applies on a database an older demo seed built (the first staging deploy failed on the templates) |
| Search without the client ID, without the external ID, or matching it anywhere in the text | client-ids: however it's typed; start of the external ID; scoped |
| A one-digit search refused | client-ids: one-digit client ID |
| The External ID unique, over 100 characters, out of the details, or audited under another name | client-ids: same for two clients; past 100; changed and cleared; shown on the record |
| The client ID or External ID left off the list, the export or a CSV | client-ids: on the record and the list; the export; housing: service log; interim-housing: placements spreadsheet |
| The External ID not identifying in reports, or the client ID identifying | client-ids: in reports |
| A client subject still starting with the old client reference (client tags did, after the merge) | client-ids: the client ID first in every client subject |
| The report column cap left at 40, below the widest subject | reports: every column of every subject |
| A note dated in the future accepted | service-date: can't be in the future, not even tomorrow; corrected on revision, never to the future |
| A note dated before its stay refused again | service-date: any earlier day, before the stay began too |
| A note's creation not in the audit log | service-date: keeps when it was really entered |
| A revision moving the date without saying from what | service-date: corrected on revision |
| A section's rule ignored | intake-forms: section skipped, age and plan, complete one, hidden answers, admission, decline, version change, uploads |
| A required consent not required to be agreed | intake-forms: everything missing at once; admits nobody when incomplete |
| Answers to hidden intake items kept | intake-forms: keeps only answers to items that show |
| An intake consent's expiry from signing, not enrollment | intake-forms: records the intake, consents and files |
| Intake uploads confirmable by anyone who can reach the route | intake-forms: uploads only for the person who filled it in |
| An intake on a superseded version accepted | intake-forms: reload when a new version is published |
| Reading an intake, or completing one on a record, without the caseload check | intake-forms: completed by the case manager on their own client |
| A retired intake form left the default | intake-forms: one default, never a retired one |
| Admission or readmission without an intake once a form is in use | intake-handoff: refuses an admission / a readmission without one |
| A consent's signature not required, or the wrong kind accepted | intake-handoff: refuses an agreed consent without the signature it asks for |
| A drawn signature's bytes not checked as PNG | intake-handoff: refuses a drawn signature that isn't a PNG |
| A section the plan or age rules out left in the participant's form, or a core condition left on an item | intake-handoff: decided before the form is shown; the tablet sees nothing about the person; the link |
| A pending intake finished twice | intake-handoff: files it once, however two finishes race |
| Staff finishing an intake leaving the kiosk session open | intake-handoff: finished by the worker instead, which stops the tablet |
| Staff finishing an intake on a version other than the one it was opened on | intake-handoff: finished by the worker instead (newer version refused) |
| Finishing a participant's intake before it was submitted | intake-handoff: saves as the participant goes |
| A new kiosk code or link for an intake without the caseload check | intake-handoff: from the worker whose case it is |
| A participant's own uploads dropped from the record's documents | intake-handoff: files it with no staff member named |
| An intake item changing kind across versions | intake-forms: won't publish an item that changed kind |
| An edit dropping the outcome, keeping no earlier version, or open to someone other than the author | note-edits: reached to not reached; kept whole; isn't anybody else's |
| An approval surviving an edit, lost by an unchanged save, or lost by an author who signs their own | note-edits: sends an approved note back; nothing changed; stays approved |
| A decision taken on a version since changed | note-edits: refuses a decision about a version… |
| A retired service refused on the note that has it; a required goal taken off; a built note's answers not asked again for a new outcome | note-edits: keeps a service since retired; won't take the goal off; asks a built note's questions again |
| A stale autosave taken; a draft already filed or discarded saved into | note-drafts: refuses a save made from a copy…; files the note, and the draft says which it became |
| Somebody else's draft read, listed, saved into or filed (each on its own) | note-drafts: is its author's alone; doesn't file one person's draft in another's name |
| A draft filed on another client; a note sent twice filed twice; a draft left open beside its note, new or changed | note-drafts: doesn't file…; files it once; files the note…; ends when the changes are saved |
| A draft saved or listed off the caseload | note-drafts: starts only on a client of the writer's |
| An open builder's timed look for other saves counting as activity (each of the three) | builder-autosave: signs out a builder left open |
| The timed look for other tabs' saves counting as activity; saves not counting | note-drafts: still comes to a page left open; doesn't come while a note is being typed |
| A note with no template accepted; Settings missing a role with only clinical forms, or counting another role's template | note-edits: refuses a new note…; tells the administrator which roles |
| Outreach billing keeping the old outcome, a missed contact still billed, an invoiced note's day or outcome changed | billing: a note edited after it's billed |
| A note's page without the caseload check | note-page: another worker's caseload; closed case's last worker |
| A note's page behind notes.write instead of a client-read permission | note-page: needs a permission to read clients |
| A clinical section not required, or another form's section accepted | clinical-notes: missing or foreign section; revision with an empty section |
| Risk assessment optional, None allowed beside Self, a session ending before it starts | clinical-notes: missing or foreign section, risk assessment, end after start |
| Checkboxes kept in the order sent, unanswered fields kept, SOAP's mental status out of Objective | clinical-notes: section order; tidying (no database) |
| A form template with text, for a missed contact, or a text template with none (on adding or editing) | clinical-notes: refuses text on a form template… |
| A retired form still taking notes | clinical-notes: a retired form takes no new notes |
| A clinical note for a missed contact; sections accepted on a text note; a text note with no text | clinical-notes: session that happened; text note as it was |
| A clinical note's text taken from the request, or its form not from its template | clinical-notes: text sent ignored; section order and nine others |
| A revision not in the note's own form, or not storing its new content | clinical-notes: reviewer and revision |
| The form left off the record, the review queue or the contacts report | clinical-notes: record, goal, export; reviewer; contacts report |
| A note's clinical staff mark not from `notes.clinical_staff`, not stored or shown, recomputed on revision, or wrong in the report | clinical-notes: clinical or non-clinical staff (three tests) |
| The clinical staff mark counted as access when giving a role | roles: can give a role marked as clinical staff |
| Caseload ignores the secondary; close leaving the secondary open; handing the case to the secondary leaving them both; the secondary allowed to be the case manager (on the record or at intake), anyone who can't hold a caseload, or a closed record; the route on a read permission; ending without who ended it; no audit line; left out of the export; deactivation ignoring it | secondary-case-manager |
| The Clients list's case manager filter ignoring the secondary, or its names out of order; a closed record naming an earlier case manager | secondary-case-manager: the Clients list's case managers (three tests) |
| The secondary route without the record check | direct-access: narrow assigner, and someone else's id answering as a missing one |
| First sign-in ignores the invite's roles, or doesn't mark it used | staff-invites: roles at first sign-in, case, edits, retired role; can't edit once used |
| Account or invite matched case-sensitively, or the address not lower-cased | staff-invites: existing account in any case; walk-in found again; case match |
| Invite takes any domain, or works with no domain set | staff-invites: Workspace domain only; none without one |
| Invite skips the giving rule, on adding or editing | staff-invites: more than the adder has |
| A retired role or a withdrawn invite still given at sign-in | staff-invites: retired since; removed invite |
| Grants at first sign-in audited as the newcomer | staff-invites: the trail |
| Adding a tag without the lock on the client | client-tags: two people adding at once |
| A tag write without the caseload check, on adding or on a tag's own id | client-tags: own caseload; closed record |
| The list's chips ignoring a tag's end date; the report column ignoring its start | client-tags: current, upcoming and ended; in reports |
| Overlapping periods of one tag accepted | client-tags: overlapping periods |
| A tag from another list, or a retired one, accepted | client-tags: client tags list only |
| Removed tags still on the record | client-tags: removes a tag |
| Tagging on `participants.update` instead of `participants.tag` | client-tags: needs Tag clients |
| An end date alone allowed to cross the start | client-tags: end before the start |
| Report drops the caseload condition, or treats an empty caseload as everyone | reports: caseload scoping, counts, dates, CSV, saved run as runner; empty caseload |
| Report allows identifying columns without names, or names without the permission | reports: names refused; needs reports.identified; shared report re-checked |
| Report reads the consent's stored status | reports: consent status derived |
| Report counts rows as clients | reports: counts and saved run (added after this first went uncaught: every client had one row per group) |
| Bed-board subjects open without housing.beds.view; nights counting the exit day; a review after leaving called overdue; a voided review counted | reports: interim housing |
| Filter text used as an ILIKE pattern | reports: text not a pattern |
| Saved report editable by others, private one visible, share without permission | reports: saved reports |
| Referrals received open to anyone who reports | reports: referrals received only to the queue |
| Close no longer ends the assignment | disenrollment: deactivation, former-worker window, readmission |
| Active list stops filtering on open episode | disenrollment: read-all list (added after this first went uncaught) |
| No-contact view counts per person, not per episode | disenrollment: readmission starts a fresh run |
| Referral release gate skipped | all three refusal-reason tests |
| Consent expiry anchored to signing date | consent expiry from enrollment |
| M6 five-attempt gate / Molina letter gate removed | no-contact |
| Former-worker access not tied to the worker, or to any past worker rather than the last | disenrollment |
| A restricted detail blanked instead of left out; the External ID matched in search without its permission; a hidden field silently dropped on save | restricted-details: left out of the record; of search; can't be written |
| A restricted report column still in the catalog, or runnable | restricted-details: of reports |
| A second enrollment overlapping the first on another contract; billing a note with no covering enrollment | billing: enrollment never overlaps another; needs an enrollment covering the note's day |
| Two live lines on one note; a voided line blocking a correction | billing: once per note while it stands |
| A charge from floats; the database check removed | billing: money without floats; held by the database |
| Unapproved notes, other contracts or other months on an invoice; two invoices taking the same line | billing: takes only approved, covered, un-invoiced; only a contract's own clients; even raised twice at once |
| A voided invoice keeping its lines, or reopened | billing: voiding one frees its billing, and is final |
| DHCS's code table missing a row or a unit; a second live row for one code; a Community Supports code with an ECM kind, staff type or delivery; an ECM code without a kind | billing: DHCS's code table |
| The billing form offering the other staff type's codes, non-outreach codes on a missed contact, Community Supports codes, or codes for a note with no staff type | billing: the billing form's choices |
| Retired diagnosis codes offered; a diagnosis code's name not checked, by the API or the database | billing: NMBM's own diagnosis codes |
| Invoicing without every client visible | billing: for billing.invoice holders who see every client |
| The re-enrollment refusal back to "already enrolled" with no day named, for an ended enrollment still covering its last day | billing: enrollment never overlaps another (message names the day); after ending one today, refuses today by naming tomorrow |
| `read.closed` reaching active cases | disenrollment: intake gets nothing active |
| Notes on a closed episode; reassigning a closed record | disenrollment |
| Readmission not linked to the previous episode | disenrollment |
| Former-worker ceiling back to 365 | disenrollment: cap |
| `read.all` not accepted on caseload routes | authorization |
| Caseload scoping dropped | authorization |
| Participation outcome back to pass/fail | rules: perfect attendance part-way is in progress |
| Re-marking inserts a second row; off-roster marks accepted; roster flag never set | attendance |
| OAuth state unchecked; session not regenerated; idle timeout ignored; return path unsanitized; sign-out form parser removed | sign-in, rules |
| CHW note not queued; note returned without a reason | sign-off |
| Unanswered call settling a milestone; milestones never lapsing; no early window; unclamped month arithmetic | follow-up-schedule, follow-ups |
| Second result allowed; calls allowed before due; schedule continuing after readmission; re-enrollment request surviving readmission | follow-ups |
| Queue open to any reader; Today counts shown to everyone | follow-ups |
| Search returning everything; intake seeing active records; wildcards unescaped | search |
| Duplicate guard off, or ignoring first name; override not audited | search |
| Sessions back in memory; ids stored unhashed; expired rows honored; sign-out not deleting the row; anonymous sessions saved | deployment |
| Proxy never trusted; API 404s answered with the app; app routes not served; assets uncached; framing allowed; API responses cacheable; no HSTS | deployment |
| Production starting without a secret; dev sign-in in production | deployment (the second first went uncaught — see below) |
| A note's goal from another client or an earlier stay; a closed goal on a new note; a revision unable to keep its goal, or its goal change ignored; a note's goal not saved | care-plan-goals: notes for a goal |
| Goals writable during review, on an ended stay, off the caseload, once closed or voided; a category from any list, or retired; a closed record listing an old stay's goals | care-plan-goals: who can change goals, closing and voiding |
| Approval kept when a goal is added, edited or voided or the text changes; reset on a no-op save, on closing a goal, or on a plan that wasn't approved | care-plan-goals: changing an approved plan |
| Goals report counting voided goals, or calling a met goal past its target; the Settings count including voided goals | care-plan-goals: goals elsewhere, counts |
| Bed overlap checked against open placements only; the exit day counted as taken; voided placements still blocking a bed | interim-housing (the first went uncaught until a test placed into a stay that had already ended) |
| Placement not keeping its bed type; retyping a bed rewriting finished stays, or leaving the current one behind; a room's type reaching retired beds; a move keeping the old type; the type filter ignored for stays, or keeping the house's hand-set count; old rows not read through the bed | interim-housing |
| Board naming clients off the viewer's caseload; placement export not scoped; placing without the caseload check | interim-housing |
| An explicit empty rent replaced by the room's rate; reviews that never fell due before an exit still listed; voided placements listed; the exit day counted as a night | interim-housing |
| Confirm not checking storage; pending rows listed; views not audited, or audited before the file is found; a missing file sent as an empty one; voided file still opening; consent scan on another person; download not caseload-scoped | documents |
| Upload signature ignoring type; size not enforced; signature not checked; key carrying the participant id; any file type accepted | documents (the key mutation was first written as a no-op and redone) |
| An outcome taken before its day, or a kept appointment moved ahead; typed text put in the audit log; an edit that changes nothing audited; rides still to come, voided rides or voided assistance counted; this stay's total not split out; another client's appointment or document accepted, or a voided or unfinished one; an unchanged link checked again; 102.1 read as a change from 102.10; assistance dated ahead; entries on a closed stay; an intern logging money; reading or writing not scoped to the caseload; reports showing voided rows, calling a past appointment coming up, or offering payees without the name permission (the unchanged link and the 102.10 were missed at first and their tests strengthened) | client-assistance, and direct-access for the writes |
| Today's appointments with no end to the week, or a day too many; voided ones or ones with an outcome listed; today's counted as past; times ignored in the order; a past, voided or canceled ride on an appointment's line, or another appointment's; shown to people who don't record appointments; clients off the caseload, or whose stay has ended, included | today-schedule |
| Production falling back to local disk; CSP blocking uploads to Cloud Storage, or the viewer's photos | deployment |
| Published version editable; new draft with fresh stable ids; two drafts; type change, forward reference or stale option allowed at publish; start on the oldest version | assessments |
| Answers unchecked; unknown questions accepted; clearing ignored; required ignoring visibility; hidden answers kept; completion unaudited; start or read not caseload-scoped; retired form or closed episode startable | assessments |
| Hidden answers still driving a chain; unanswered satisfying "is not"; multiple choice compared as text; a CHW able to build forms | assessments |
| A completed assessment editable | assessments — only with both guards broken: the save also refuses at the `UPDATE`, so breaking the first alone changes nothing |
| Passcode unchecked; never locking; a locked, expired, voided or closed-enrollment link still opening; idle timeout ignored; token stored or looked up in plain; old link surviving a replacement; link not spent on submit | self-serve |
| Cookie not tied to its link | self-serve — missed at first: the test reused a cookie on a link nobody had unlocked, which refused for another reason. It now unlocks the second link first |
| A submitted link still opening | self-serve — only with both guards broken: the form is no longer in progress either |
| Staff able to edit a participant's form; the view leaking the participant; cookie Lax or site-wide; a lock blamed on staff; participant audit rows hidden from the admin; link routes not caseload-scoped | self-serve |
| Kiosk: staff session left alive on the tablet; code expiry or idle ignored; per-address or overall guessing limit gone; access not cleared on submit; cookie Lax or site-wide; the view leaking an id; start or end not caseload-scoped; a new code not ending the old; a staff-filled form put on the kiosk; staff editing the participant's answers; stopping blamed on staff | kiosk |
| A kiosk code working twice | kiosk — only with both guards broken: the lookup wants an unused code, and the update's `started_at is null` is the race guard for two tablets at once |
| Queue open to every worker; a note not marking it in hand; notes on or closing a dealt-with referral; intake or readmission not settling it; admitting from a dealt-with referral; either admit route ignoring the queue permission; linking unscoped or onto a closed record; outcome owed for a self-referral or entered-in-error; referred-by missing from the record; close unaudited | incoming-referrals |
| The clients opened last not checked against the caseload | search: anyone the caller can't open left out, one reassigned since included |
| The clients opened last in name order | search: back in the order asked for |
| The follow-up queue without phone numbers | follow-ups: the number to call on both lists |
| Outcome reported twice | incoming-referrals — only with both guards broken: "is an outcome owed" refuses first, the update's `outcome_reported_at is null` is the race guard |
| Workers able to export; "other" without words; export unaudited or audited without the purpose; answers as stored codes; export unscoped; notes left out | record-export |
| Outbound referral outcome not caseload-scoped | consents-referrals — a real gap found while building referrals in; fixed with this test |
| A save not checking its revision; the row not locked (three saves at once all passing); every save audited, or a sitting never ending; publish not checking its revision; a published draft answering a plain `conflict` | builder-autosave |
| Extras ignored by `getPermissions` (also caught by the clinical-staff template test) or by `holdsAnySql`; the last day ignored; extras with an end date counted toward lockout; removing an extra skipping the lockout guard; self-grants, past last days, extras a role already gives, extras to a deactivated account or beyond what the giver holds allowed; reactivation not checking extras; giving again not closing the standing row | permission-extras |
| Lockout guard removed; deactivated people counted; choices not remembered; back-to-default keeping a stale choice; grants or removals waiting for a deploy; unaudited; directors able to change permissions; the release seed ignoring NMBM's choices | permissions |
| Late always counting; excused never counting; the participation record ignoring the program's rule; cohorts ignoring the program default; retired programs taking cohorts; program changes unexplained in the audit; an edited cohort ending before it starts; renaming onto a taken name | program-setup |
| Any status change allowed; canceled reopenable; running → running; no reopening; dates on a closed cohort; a cohort ending before it starts; status change unaudited; enrollment unscoped; workers setting up programs; withdrawal losing its reason | program-setup |
| Retired service accepted on a note; another list's item accepted; retired items still offered; partial order accepted; consent form without a kind; restore clash unmapped; rename unaudited; a template's retired service hidden; template service unchecked; any worker changing lists; lists readable by everyone; service not saved on the note | config-lists |
| New items not added at the bottom | config-lists — missed at first: on a fresh database every item starts at position 0 and creation time put a new one last anyway. The test now reorders the list before adding |
| Returned list showing everyone's; revision keeping the old reason or not requeueing; anyone revising; approved notes revisable | sign-off |
| CSV guard removed; plain numbers guarded; carriage return unquoted; headers unguarded | csv |
| A route with no gate; a stale `PUBLIC_BY_DESIGN` entry; the bracket matcher stopping early | routes-authorized |
| Revoked or expired partner link still working; replace leaving the old one working; the token stored in plain; any signed-in user making links; a self-referral link; the hourly cap removed, or counted without locking the link (a burst slipped past); the per-address cap off; the honeypot ignored; Zod's own messages (which quote the value) passed through; the receipt echoing the person; the audit naming the link's maker; the body limit removed; consent not required; needs not required (in the schema, or in the route's early check); ticked needs unchecked against the list; retired or other lists' items offered or accepted; the consent time not stored | partner-links |

One mutation during the M12 work crashed the SQL rather than changing
its meaning, which proves nothing; it was redone as a clean change and
caught. A mutation only counts if the failure is the rule, not a syntax
error.

The deployment work found another kind of miss: the test for "no dev
sign-in in production" signed in as a user who didn't exist, so a
wrongly enabled route answered 404 "no such user" — identical to the
route being absent. It now uses a real account. A refusal test has to
be one the broken code would actually answer differently.

The first pass of this found one gap — removing the open-episode filter
went unnoticed, because closing also ends the assignment so a worker's
list was still right. A supervisor's list is where the filter is the only
guard, and there was no test of it.

## The route guard

`routes-authorized.test.ts` is a static scan, not a runtime check. It
finds `fastify.get(`/`post(`/… calls, matches brackets to get the whole
call, and looks for `authorize(` or `authorizeAny(` inside it. A new
route without one fails until it gets a preHandler or a
`PUBLIC_BY_DESIGN` entry with the reason it's open. The list can only
shrink in the sense that matters: an entry that becomes guarded fails
the stale-entry test until it's removed, so the list never claims a
door is open when it isn't.

## The layout guard

`web-layout.test.ts` is a static scan too, of the web app's source: a
`<table>` outside `components/data-table.tsx`, or a `ds-display` title
outside `components/page-header.tsx`, fails until it uses the component or
is named in the test with the reason it doesn't. The rules it keeps are in
`docs/BRANDING.md`, "Columns and alignment". It can't see how a page looks.

## What isn't covered

- **The web app.** No component or browser tests; the pages have been
  checked by driving them with Playwright by hand. One thing found that
  way: participant search left the previous results on screen while a
  new search ran, so an "Add to roster" button could act on the wrong
  person. Results now clear as soon as the text changes.
- **Real Cloud Storage.** Tests use the local stand-in. The signed-URL
  code for GCS is Google's library; the bucket's CORS, retention and
  the service account's lack of delete are set by `deploy/setup-gcp.sh`
  and checked by hand after the first deploy (DEPLOY.md).
- **The Google token exchange itself.** Tests stop at the redirect; nobody
  can reach Google from CI, and the verification is Google's library.
- **Migration 0006's repair of stale assignments.** Rehearsed by hand
  against a staged copy; not in the suite, because a fresh test database
  never has the stale state.
- **Real email.** The exchange with Google is tested against a stand-in.
  That a super admin's grant works is checked by hand with "Send a test
  email" in Settings (DEPLOY.md, "Feedback emails").
- **Smaller paths:** role grant/revoke and the last-administrator
  guard, referral outcome recording, the dashboard's referral chasing,
  care-plan editing and resubmission.

When adding a test: build what it needs with the fixtures, assert on the
response, then break the rule and watch it fail before trusting it.
