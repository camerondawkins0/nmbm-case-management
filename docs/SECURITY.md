# Security configuration

What protects client information in this system, where each control
lives, and what NMBM's administrator has to do to keep it working. The
development agreement asks for "security configuration documentation";
this is it. `docs/CONTRACT_COVERAGE.md` maps each security item in the
agreement to the section below that covers it.

Some controls are in the code and can't be switched off from the app.
Others depend on settings in NMBM's Google Workspace or Google Cloud
accounts, and those are only as good as the settings: they are marked
**Admin setting** below.

## Who can sign in

- **Google sign-in only.** Staff sign in with their NMBM Google
  Workspace account. The app has no passwords of its own, so there are
  none to store, reset or leak (`packages/api/src/plugins/auth.ts`).
- **NMBM's domain only.** The server checks the `hd` (hosted domain)
  claim in Google's signed answer against `GOOGLE_WORKSPACE_DOMAIN` and
  refuses anything else. A personal Gmail account can't get in, even with
  a valid Google sign-in.
- **Unique accounts.** One account per person, named by their email.
  Nothing in the app is shared, and every action in the audit log names
  the person who did it.
- **Multi-factor authentication. Admin setting.** Because sign-in is
  Google's, two-step verification is set in Google Workspace, not in the
  app. To meet the agreement's MFA requirement, NMBM's Workspace
  super-admin turns on **2-Step Verification enforcement** for everyone
  who uses the app: Google Admin console > Security > Authentication >
  2-step verification > Allow users to turn on 2-Step Verification, and
  Enforcement **On**, with a new-user enrollment period of a week or less.
  Security keys or the Google prompt are stronger than text-message codes;
  "Only security key" is the strongest choice where staff can manage it.
  Check it under Reporting > User reports > Security: every staff member
  should show 2SV enrolled.
- **Password management. Admin setting.** Passwords are Google's.
  Workspace sets their length and strength (Security > Authentication >
  Password management). A minimum of 12 characters with strength
  enforced is a sound choice.

## Sessions

- **Automatic timeout.** A session ends after 60 minutes with no
  activity (`SESSION_IDLE_MINUTES`, default in
  `packages/shared/src/auth.ts`) and after 10 hours whatever happens
  (`SESSION_MAX_HOURS`). The next request after either goes to the
  sign-in page.
- **The notifications check doesn't count as activity.** An open page
  asks for new notifications every 15 seconds. That route is marked
  `background` (`plugins/auth.ts`): it neither extends the session nor
  writes it, so an unattended computer is still signed out on time. The
  form, intake and note template builders, and a note being written, look
  for other tabs' saves every 30 seconds; those reads are marked the same
  way.
- **Writing a note does count.** A note is saved as it's typed, and each
  save is activity, so nobody is signed out partway through one. A note
  page left open with nobody typing is still signed out on time. What was
  typed is kept as a draft on the server, never in the browser, and only
  its author can open it.
- **Fresh session id at sign-in**, so an id planted in a browser
  beforehand never becomes a signed-in one.
- **Cookie.** `HttpOnly`, `SameSite=Lax`, and `Secure` in production.
  Sessions live in the database (`sessions` table), so they survive
  restarts and can all be ended at once by rotating
  `nmbm-session-secret` in Secret Manager.
- **Changes from other sites are refused** (`plugins/same-origin.ts`).

## What each person can do

- **Role-based permissions.** Every API route checks a permission code
  before it runs (`plugins/authorize.ts`), read from the database on every
  request, so a change takes effect at once. A test fails the build if a
  route is added without a check (`test/routes-authorized.test.ts`).
- **Least privilege.** Front-line staff see only their own caseload; the
  server enforces it in the query, not the page (`lib/caseload.ts`). A
  record out of someone's reach answers exactly as a record that doesn't
  exist. External IDs and prior authorization numbers are hidden from
  anyone without the permission for each. Names in reports, report
  downloads and whole-record exports are separate permissions, and each
  is logged.
- **NMBM decide the grid.** The Permissions page changes which role
  holds what, and the Staff page gives one person an extra permission,
  with a reason and an end date. A change that would leave nobody able to
  administer the system is refused.

## Starting, changing and ending access

The agreement asks for "administrative access termination procedures".
These are they.

**Someone joins.** Their Workspace account is created by NMBM's Google
admin. On the Staff page, add their address with the roles their job
needs; the roles apply the first time they sign in. Give the narrowest
role that does the job, and an extra permission (with an end date) rather
than a broader role when they need one more thing.

**Someone changes jobs.** Change their roles on the Staff page the same
day. Hand their clients to another worker first: a role that can't see a
caseload can't work it.

**Someone leaves.** On or before their last day:

1. Reassign their open clients (the client's record > Case tab >
   Reassign to…).
   The app refuses to deactivate somebody who still holds open
   assignments, so nobody's clients are left with no worker.
2. Staff page > their card > **Deactivate**. Their very next request is
   refused, even mid-session; nothing they wrote is deleted, and their
   name stays on it.
3. In Google Workspace, suspend or delete their account. That also ends
   their Gmail and Drive access to anything NMBM shared with them.
4. If they held Google Cloud access (Owner, Editor, or anything in IAM),
   remove it: Google Cloud console > IAM & Admin > IAM, in both projects.
5. If they were the person who held a role nobody else holds (the only
   System Administrator, for example), give it to someone else first. The
   app refuses a change that leaves nobody able to administer it.

**Review access every quarter.** The Staff page shows when each person
last signed in, and marks an active account nobody has used for 60 days.
Deactivate any account whose owner no longer needs it, and check each
person's roles and extra permissions still match their job. Then check the
Google Cloud IAM page for each project for people who no longer need it.

**When the developer's engagement ends.** NMBM remove the developer's
app account (Staff page), Workspace account, Google Cloud IAM access and
GitHub access to the repository, and rotate the three secrets in Secret
Manager (`nmbm-session-secret`, `nmbm-database-url` with a new database
password, `nmbm-google-client-secret`). `docs/DATA_EXPORT.md` covers what
is handed over.

## Audit logs

- Every change, every sign-in and sign-out, every document opened, every
  whole-record export, every report with names in it and every download
  writes a line to `audit_log` inside the same database transaction as
  the action, so an action can't happen without its line
  (`plugins/audit.ts`). Lines are never edited or deleted.
- The Audit log page (Admin > Audit log) reads it. Viewing it needs
  `admin.settings.manage`.
- Audit lines name fields, not their values: what changed on a record,
  not what the phone number became.
- **Admin setting.** Google Cloud keeps its own audit logs of who did
  what in the projects (Cloud Logging > Logs Explorer, `cloudaudit`).
  Admin Activity logs are always on. Turn on Data Access logs for Cloud
  SQL and Cloud Storage (IAM & Admin > Audit Logs) for a record of
  console and command-line access to the data itself.

## Encryption

- **In transit.** The app is served only over HTTPS (Cloud Run ends TLS;
  the app sends `Strict-Transport-Security`). The database connection
  goes through the Cloud SQL socket, which is encrypted, and the instance
  is created with `--ssl-mode=ENCRYPTED_ONLY`. Uploads and downloads go
  straight between the browser and Cloud Storage over HTTPS.
- **At rest.** Google Cloud encrypts Cloud SQL data and backups, Cloud
  Storage objects and Secret Manager secrets at rest by default (AES-256,
  Google-managed keys). No setting is needed. Customer-managed keys (CMEK)
  are possible but not set up; they add key management NMBM would own,
  and aren't needed for HIPAA.
- **Browser.** The app sends a strict Content Security Policy, and no
  client information is kept in the browser beyond the page being viewed.

## Documents and files

- Uploaded documents go to a private bucket with public access
  prevention, straight from the browser on a signed link that lasts 15
  minutes. A file is read only through the app, which checks on every
  request that the person can see that record, and audits each opening.
  It opens inside the app, so no link to storage reaches the browser to
  be copied or left in its history.
- The bucket has a seven-year retention policy in production, so nothing
  can be deleted or overwritten early. See `docs/DEPLOY.md`.
- Every CSV the app produces goes through `lib/csv.ts`, which stops a
  spreadsheet running text a client typed as a formula.

## Email and notifications

- **Feedback emails stay in NMBM's Workspace.** They're sent through
  Gmail from an nmbm.org address, and only nmbm.org addresses can be put
  on the list, because a report can name a client. Changing the list needs
  `admin.settings.manage` and is audited. **Admin setting:** nothing in the
  app stops a recipient's own mailbox from forwarding elsewhere;
  Workspace can turn off automatic forwarding (Apps > Google Workspace >
  Gmail > End User Access).
- **Sending is one narrow grant, with one limit to know about. Admin
  setting.** A super admin allows the app's service account the
  `gmail.send` scope. It can't read mail, and there's no key to leak, but
  Google can't limit it to one mailbox: whoever controlled that account
  could send as anyone at nmbm.org. Give it no other scope. Setup and how
  to turn it off are in `docs/DEPLOY.md`, "Feedback emails".
- **Notifications hold no client details.** A row says who it's for and
  points at a record. The name is read each time the list is, and only
  if that person can still see the client.

## Secrets

Kept in Google Secret Manager, never in the repository, the build
trigger or the image: `nmbm-database-url`, `nmbm-session-secret`,
`nmbm-google-client-secret`. Only the app's own service account can read
them. Rotate one by adding a new version and redeploying.

## Development and deployment

- **Synthetic data only outside production.** Staging is loaded with
  invented staff and clients, and the loaders refuse a database that
  holds real records or a project that isn't staging
  (`docs/DEPLOY.md`, "Synthetic data"). No real client information is
  used to build or test the app.
- **Every change is tested before it deploys.** GitHub runs the build,
  type checks and the full test suite on every push and pull request;
  Cloud Build runs them again and won't deploy if they fail. Changes
  reach production only by a pull request from `dev` to `main`.
- **Vulnerability checks.** GitHub CI runs `npm audit` on the packages
  the app ships with, and fails on a high or critical one. Findings are
  listed in `docs/KNOWN_ISSUES.md` until they're fixed.
- **Nothing runs as root.** The production image runs as a non-root user.

## No client data on personal devices or accounts

Client information lives only in NMBM's Google Cloud projects and NMBM's
Workspace. It isn't copied to personal devices, personal cloud storage or
outside services. Exports (whole records, report downloads) are
permissions of their own, logged, and given only to roles that need
them. Staff should save any export only to NMBM's Google Drive, not to a
personal computer or account.

If a security problem is found, follow `docs/INCIDENT_RESPONSE.md`.
