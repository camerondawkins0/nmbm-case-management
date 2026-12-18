# Security incident response

What to do when client information may have been seen, changed, lost or
reached by someone who shouldn't have it. The development agreement
requires the developer to tell NMBM **within 24 hours** of discovering
an actual or suspected security incident, data breach, unauthorized
access or vulnerability involving client information, and to cooperate,
preserve evidence and leave any outside notification to NMBM. This page
is how that happens.

It is not legal advice. Whether an incident is a reportable breach under
HIPAA, the HITECH Act, California law or a health plan contract is
NMBM's decision, made with their compliance lead and counsel.

## What counts

Report it if any of these happened, or might have:

- Someone opened a client record they had no reason to open, or someone
  outside NMBM got into the app.
- A sign-in, a laptop or a phone with access was lost, stolen or shared.
- An export, report download or document reached the wrong person or
  place (a personal email or drive, the wrong agency).
- Client information was found somewhere it shouldn't be: a log, a
  screenshot, a support ticket, a public link.
- A security weakness was found in the app or its setup, even with no
  sign anyone used it.
- Data was changed or deleted when it shouldn't have been, or can't be
  found.

When in doubt, report it. A suspected incident that turns out to be
nothing costs a short conversation.

## Who does what

| Who | What |
|---|---|
| Whoever notices (staff or developer) | Tells NMBM's Executive Director straight away, by phone or in person if it's urgent, and in writing the same day |
| Developer | Tells NMBM in writing within 24 hours of discovering it, even before all the facts are known; then helps contain and investigate |
| NMBM's Executive Director (or who they name) | Leads the response, decides who else needs to know, and makes any notice to clients, health plans, regulators or the public |
| NMBM's Google admin | Suspends accounts, removes Google Cloud access, rotates secrets when asked |

Nobody but NMBM notifies anyone outside NMBM: not clients, not health
plans, not the press, not regulators.

## The written notice

Within 24 hours, by email to NMBM's Executive Director, with as much of
this as is known (say what isn't known yet):

1. What happened, and when it was found.
2. When it started, if known.
3. What information may be involved: which records, roughly how many
   clients, and what kind (names, Medi-Cal CINs, notes, documents).
4. Who may have seen it, or how it got out.
5. What has been done to stop it.
6. What evidence has been kept.
7. What happens next, and who to call.

Don't put client names or other client information in the email itself.
Refer to records by the app's client ID instead.

## First steps

Stop it getting worse, without destroying evidence.

- **A staff account is involved.** Deactivate it on the Staff page (its
  next request is refused, even mid-session) and suspend it in Google
  Workspace. Don't delete either account: its history is evidence.
- **Everyone should be signed out.** Rotate `nmbm-session-secret` in
  Secret Manager and redeploy. Every session ends at once.
- **A secret may have leaked.** Add a new version of the secret in
  Secret Manager (for the database, also set a new password on the Cloud
  SQL user), redeploy, then disable the old version.
- **A bad release is the cause.** Send traffic back to the previous
  revision (`docs/DEPLOY.md`, "When something goes wrong").
- **Data was changed or deleted.** Don't restore over the live database.
  Clone it to a new instance at a time before the damage
  (`docs/BACKUP_AND_RECOVERY.md`) and compare.
- **A document went to the wrong place.** Ask the person who has it to
  delete it and confirm in writing. The copy in the app stays.

## Keep the evidence

Before anything is cleaned up:

- **The app's audit log.** Admin > Audit log shows who did what, and
  when, including every sign-in, document opened, record exported and
  report with names. Lines are never edited or deleted. For a full copy,
  export the `audit_log` table (`docs/DATA_EXPORT.md`).
- **Google Cloud logs.** Cloud Logging keeps request logs and Google's
  own audit logs for 30 days by default. To keep them longer, create a
  log bucket with a longer retention or a sink to Cloud Storage
  (Logging > Log Router) and route the relevant logs there straight
  away.
- **Google Workspace.** Admin console > Reporting > Audit and
  investigation > Login log events, for sign-ins to the staff member's
  Google account.
- **A database snapshot.** Take an on-demand backup (Cloud SQL > the
  instance > Backups > Create backup) so the state at the time is kept.
- Write down what was done, by whom and when, as it happens.

## Afterwards

- Find the cause and fix it. A code fix goes through the usual pull
  request and tests, with a test that fails without the fix.
- Record what happened and what changed in a short written review for
  NMBM, and add anything still open to `docs/KNOWN_ISSUES.md`.
- If a vulnerability is found that hasn't been used, it still gets a
  written notice within 24 hours, and a fix or a plan with a date.
