# Deploying

One Cloud Run service serves the API and the built web app. Cloud SQL
holds the data and the sign-in sessions; a Cloud Storage bucket holds
uploaded documents. A push to `dev` builds, tests, migrates and deploys
staging; a push to `main` does the same for production — once the
triggers below exist.

| File | What it does |
|---|---|
| `Dockerfile` | One image for both the service and the release job |
| `cloudbuild.yaml` | Test → build image → push → migrate and seed grants → deploy |
| `deploy/setup-gcp.sh` | One-time: registry, Cloud SQL, documents bucket, secrets, service accounts |
| `deploy/staging.sh` | Turns staging on for feature work and off the rest of the time |
| `packages/db/src/release.ts` | The release job: migrations, then roles and grants (defaults plus NMBM's own changes from the Permissions page, which a deploy never undoes) |
| `packages/db/src/grant-role.ts` | Gives the first administrator their role |

## What has and hasn't been verified

Verified in the build sandbox: the image builds and runs as a non-root
user; the release job migrates a fresh database over a unix socket
mounted the way Cloud Run mounts Cloud SQL, and is safe to re-run; the
app serves the web build with its security headers, sets the Secure
session cookie behind a proxy, keeps sessions across instances, and
shuts down cleanly on SIGTERM; every page runs under the Content Security
Policy without a violation; Cloud Build's test step passes against a
`postgres:16` container on a network named `cloudbuild`.

**Not verified, because there is no Google Cloud project yet:** anything
that talks to Google Cloud — `deploy/setup-gcp.sh`, the `gcloud` steps in
`cloudbuild.yaml`, IAM, the Cloud SQL socket mount itself, and signed
upload links against a real bucket (tests use a local stand-in). Expect the
first run to need small corrections.

## Before anything else

1. **The Google Cloud BAA.** Accepted by NMBM (confirmed December 2026).
   NMBM signed the Google *Workspace* BAA
   (R2/R3). That agreement covers Workspace services — Gmail, Drive and
   so on. It does not cover Google Cloud: Cloud Run, Cloud SQL, Cloud
   Storage, Secret Manager and Cloud Logging are under Google Cloud's own BAA, which
   NMBM accepted separately for its Cloud organization.
2. **R4** — whether a BAA is also needed with whoever builds and
   maintains this. See `docs/DISCOVERY_FOLLOWUP.md`.
3. **Two Google Cloud projects inside NMBM's organization**, with
   billing attached — staging and production, below. Not personal
   projects — `docs/GOOGLE_SETUP.md` explains why the OAuth client
   depends on it.

## Two environments

| | Staging | Production |
|---|---|---|
| Google Cloud project | `nmbm-dev-cms` | `nmbm-cms-1226-gardena` |
| Deploys on a push to | `dev` | `main` |
| Data | Invented only (`seed:synthetic`, then the synthetic data migrations) — never real clients | Real clients (PHI) |
| Database | Shared core (`db-g1-small`), daily backups | Dedicated 1 vCPU, 30 backups + point-in-time recovery, deletion protection |
| Documents bucket | No retention hold | 7-year retention |
| Instances | 0–1 | 0–3 |

Separate projects, not one project with two of everything, so that
access to staging never comes with access to client data, and so every
resource name is identical in both: the same `cloudbuild.yaml` and
`setup-gcp.sh` run in each, and only the project id differs. Region is
`us-west2` (Los Angeles) for both. Each project has its own OAuth client,
secrets and service accounts; nothing is shared between them.

Project ids are lowercase, so they are spelled as above even where the
console shows a display name such as "NMBM-CMS-1226-Gardena".

## First deployment

Do all of this once for **staging first**, then repeat it for
production. Staging is where a mistake in these steps costs nothing.
Below, `<project>` is `nmbm-dev-cms` for staging or
`nmbm-cms-1226-gardena` for production.

0. **Create the project.** Console → project picker → New project, under
   the `nmbm.org` organization. Set the **project ID** (click
   *Edit* under the name) to the id in the table above, then attach
   billing. Or, in Cloud Shell:

   ```bash
   gcloud projects create <project> --organization=<org-id>
   gcloud billing projects link <project> --billing-account=<billing-account-id>
   ```

1. **Provision.** In Cloud Shell, with this repository cloned:

   ```bash
   # staging
   PROJECT_ID=nmbm-dev-cms WORKSPACE_DOMAIN=nmbm.org ENVIRONMENT=staging ./deploy/setup-gcp.sh
   # production
   PROJECT_ID=nmbm-cms-1226-gardena WORKSPACE_DOMAIN=nmbm.org ./deploy/setup-gcp.sh
   ```

   It prints the values for step 3. The Cloud SQL instance takes several
   minutes the first time.

2. **Create the OAuth client** in the same project, as described in
   `docs/GOOGLE_SETUP.md` (Internal, Web application). Put the
   `http://localhost:8080/...` redirect URI on the staging client only.
   Then store its secret — type it at the prompt rather than putting it in
   a command line or a chat:

   ```bash
   read -rs SECRET && printf '%s' "$SECRET" | gcloud secrets versions add nmbm-google-client-secret --data-file=- --project=<project>; unset SECRET
   ```

3. **Connect the repository and create the trigger.** Console → Cloud
   Build → Triggers (region `us-west2`) → Connect repository → GitHub →
   `camerondawkins0/nmbm-case-management`, then Create trigger:

   | Field | Staging | Production |
   |---|---|---|
   | Name | `nmbm-staging` | `nmbm-production` |
   | Event | Push to a branch | Push to a branch |
   | Branch | `^dev$` | `^main$` |
   | Configuration | `cloudbuild.yaml` | `cloudbuild.yaml` |
   | Service account | `nmbm-build@nmbm-dev-cms.iam.gserviceaccount.com` | `nmbm-build@nmbm-cms-1226-gardena.iam.gserviceaccount.com` |

   Substitution variables, from step 1 and step 2:

   | Variable | Staging | Production |
   |---|---|---|
   | `_SQL_INSTANCE` | `nmbm-dev-cms:us-west2:nmbm-db` | `nmbm-cms-1226-gardena:us-west2:nmbm-db` |
   | `_RUNTIME_SA` | `nmbm-run@nmbm-dev-cms.iam.gserviceaccount.com` | `nmbm-run@nmbm-cms-1226-gardena.iam.gserviceaccount.com` |
   | `_DOCUMENTS_BUCKET` | `nmbm-dev-cms-nmbm-documents` | `nmbm-cms-1226-gardena-nmbm-documents` |
   | `_WORKSPACE_DOMAIN` | `nmbm.org` | `nmbm.org` |
   | `_GOOGLE_CLIENT_ID` | staging OAuth client id | production OAuth client id |
   | `_REDIRECT_URI` | `https://placeholder.invalid/auth/google/callback` until step 5 | same |
   | `_MAIL_SENDER` | leave unset | leave unset until "Feedback emails" below is done |
   | `_MAX_INSTANCES` | `1` | leave unset (3) |
   | `_SEED_SYNTHETIC` | `true` | **leave unset** |

   Check the `_SQL_INSTANCE` value against what step 1 printed; it is
   the instance's connection name.

   `_SEED_SYNTHETIC=true` makes every staging deploy run the demo seed
   (which does nothing once there are clients) and then any synthetic
   data migrations staging hasn't had yet; see "Synthetic data" below.

   The same trigger from the command line, if the console route is
   unavailable (staging shown; the repository must already be connected):

   ```bash
   gcloud builds triggers create github --project=nmbm-dev-cms \
     --name=nmbm-staging --region=us-west2 \
     --repo-owner=camerondawkins0 --repo-name=nmbm-case-management \
     --branch-pattern='^dev$' --build-config=cloudbuild.yaml \
     --service-account="projects/nmbm-dev-cms/serviceAccounts/nmbm-build@nmbm-dev-cms.iam.gserviceaccount.com" \
     --substitutions=_SQL_INSTANCE=nmbm-dev-cms:us-west2:nmbm-db,_RUNTIME_SA=nmbm-run@nmbm-dev-cms.iam.gserviceaccount.com,_WORKSPACE_DOMAIN=nmbm.org,_GOOGLE_CLIENT_ID=<client id>,_DOCUMENTS_BUCKET=nmbm-dev-cms-nmbm-documents,_REDIRECT_URI=https://placeholder.invalid/auth/google/callback,_MAX_INSTANCES=1,_SEED_SYNTHETIC=true
   ```

4. **First deploy.** (If an earlier build left the service answering
   every visitor with Google's bare "Forbidden" page, run
   `gcloud run services update nmbm-app --project=<project> --region=us-west2 --no-invoker-iam-check`
   once; builds from this version set it themselves.)
    Click *Run* on the trigger (or push to its branch).
   The service URL appears at the end of the build log.

5. **Fix the redirect URI.** Add `https://<service-url>/auth/google/callback`
   to that project's OAuth client, set `_REDIRECT_URI` on its trigger to
   the same value, and run the trigger again. `docs/GOOGLE_SETUP.md`
   explains why this is two passes, and how a custom domain avoids it.

6. **The first administrator.** Sign in once with your
   `nmbm.org` account — you will land on "waiting for
   access", which is correct. Then:

   ```bash
   gcloud run jobs execute nmbm-release --project=<project> --region=us-west2 --wait \
     --args=packages/db/dist/grant-role.js,<your-email>,system_administrator
   ```

   Reload the page. Every other role is then assigned on the Staff page
   by that administrator, and audited there. On staging, the invented
   participants are there to work with; the invented staff (at
   `example.org`) can't sign in, because sign-in only accepts
   `nmbm.org` accounts.

7. **Check document upload once.** Open any test record, upload a small
   PDF under Documents, and open it. If the upload fails in the browser
   with a CORS error, the bucket's CORS rule didn't apply — re-run that
   step of `setup-gcp.sh`. If confirming fails with "hasn't arrived",
   the runtime account is missing `storage.objectViewer`. If creating
   the link fails with `iam.serviceAccounts.signBlob`, it is missing
   Token Creator on itself — Cloud Run has no key file, so it signs links
   through the IAM API. On production, use a test record and a blank
   PDF: the 7-year retention means that file stays.

## Every deploy after that

Push to `dev` for staging; merge `dev` into `main` for production.
Cloud Build runs the tests against a throwaway Postgres,
builds the image, runs the release job (migrations, then roles and
grants), and only then moves traffic to the new version. If any step
fails, nothing after it runs and the running version is untouched.

Two consequences to work with:

- **The database changes before the code does.** For the length of a
  deploy, the *old* version runs against the *new* schema. A migration
  must work with both: add a column or a table, and don't rename or drop
  one in the same deploy that stops using it — do that in a later one.
- **`dev` is staging and `main` is production** once the triggers
  exist. Work is committed to `dev`, checked on staging, and merged into
  `main` by pull request when it's ready (`CLAUDE.md`). A migration
  reaches staging's database first, which is the rehearsal for
  production's.

## Turning staging on and off

Staging is only on while a new feature is being built and checked.
Small fixes are verified locally and go to `main` by pull request
without it. Off, staging keeps all its data; its database stops billing
by the hour and pushes to `dev` stop deploying it. GitHub's CI still
tests every push either way.

From Cloud Shell, in a clone of this repository:

```bash
./deploy/staging.sh off      # pause the trigger, stop the database
./deploy/staging.sh on       # start the database, resume the trigger, deploy the latest dev
./deploy/staging.sh status   # what's on and what's off
```

The script names `nmbm-dev-cms` in every command and never changes
gcloud's default project, so it can't reach production.

The same by hand, in the console with `nmbm-dev-cms` selected:

| | Off | On |
|---|---|---|
| 1 | Cloud Build → Triggers (region `us-west2`) → `nmbm-staging` → ⋮ → **Disable** | SQL → `nmbm-db` → **Start**, and wait for the green tick |
| 2 | SQL → `nmbm-db` → **Stop** | Cloud Build → Triggers → `nmbm-staging` → ⋮ → **Enable** |
| 3 | | On the same trigger, **Run** → branch `dev`, to deploy what was pushed while it was off |

Order matters: off pauses the trigger before the database stops, and on
starts the database before anything builds, because a build's release
step migrates the database and fails if it's stopped. A build that does
fail that way changes nothing; the running version stays.

While off, staging still costs a few dollars a month: the database's
disk, its backups and its IP address are billed when it's stopped. The
staging URL shows an error until it's turned on again. This is for
staging only: production's database is the system of record and stays
on.

## When something goes wrong

- **Bad code, fine data:** send traffic back to the previous revision.

  ```bash
  gcloud run revisions list --project=nmbm-cms-1226-gardena --service=nmbm-app --region=us-west2
  gcloud run services update-traffic nmbm-app --project=nmbm-cms-1226-gardena --region=us-west2 --to-revisions=<previous>=100
  ```

  Then fix forward on `main`. Staging is the same with
  `--project=nmbm-dev-cms`.
- **Bad data:** Cloud SQL keeps 30 daily backups and 7 days of
  point-in-time recovery. Restore to a *new* instance first and check it,
  rather than overwriting the live one:

  ```bash
  gcloud sql instances clone nmbm-db nmbm-db-restore --project=nmbm-cms-1226-gardena --point-in-time='2026-01-01T15:30:00Z'
  ```

- **Everyone signed out at once:** sessions live in the `sessions` table,
  so a restart or deploy doesn't do this. Rotating `nmbm-session-secret`
  does, by design.

## What the running service is configured with

| Setting | Value | Why |
|---|---|---|
| `NODE_ENV` | `production` | Turns off development sign-in; requires `SESSION_SECRET` |
| `TRUST_PROXY` | `true` | Cloud Run ends TLS and forwards HTTP; without this the Secure session cookie is never set and sign-in silently fails. It trusts one proxy, Cloud Run's own; a load balancer or CDN in front would be a second (`packages/api/src/lib/client-address.ts`) |
| `DATABASE_SOCKET_DIR` | `/cloudsql/<connection name>` | The Cloud SQL socket. The driver won't take it from the URL — see `packages/db/src/client.ts` |
| `DOCUMENTS_BUCKET` | `<project>-nmbm-documents` | Where uploads go. The server refuses to start in production without it, rather than writing client paperwork to the container's disk |
| `MAIL_SENDER` | An nmbm.org address, or empty | Who feedback emails come from. Empty means none are sent; reports are still saved, and the feedback queue says so |
| `DATABASE_URL`, `SESSION_SECRET`, `GOOGLE_OIDC_CLIENT_SECRET` | Secret Manager | Never in the repository or the trigger |
| Instances | 0–3, 512 MB | Scales to nothing overnight; ten staff never need more than one. The first request after a quiet spell takes a few seconds |

## Feedback emails

When somebody submits feedback, the app can email it to the addresses on
Settings → Feedback emails. Until the steps below are done nothing is
sent: reports are saved as always, and the queue marks each one whose
email didn't go.

Mail goes out through Gmail from an address in NMBM's own Workspace,
because a report can name a client and Workspace is under NMBM's BAA. For
the same reason only nmbm.org addresses can be put on the list. There is
no password or key to keep: the Cloud Run account signs its own request,
and Google accepts it because a Workspace super admin allowed that
account to send mail (domain-wide delegation).

Once per project; production is the one that matters.

1. **Choose the sender.** An existing nmbm.org mailbox, ideally one made
   for this (`notifications@nmbm.org`) and not a person's. It has to be a
   real user account with Gmail turned on, not a group. Each message also lands in its Sent folder, so whoever
   can open that mailbox can read every report.

2. **Turn on the Gmail API and get the client ID.** In Cloud Shell:

   ```bash
   gcloud services enable gmail.googleapis.com --project=<project>
   gcloud iam service-accounts describe nmbm-run@<project>.iam.gserviceaccount.com \
     --project=<project> --format='value(uniqueId)'
   ```

   The second command prints a long number. (`setup-gcp.sh` does both on
   a new project.)

3. **Allow it, as a Workspace super admin.** Admin console → Security →
   Access and data control → API controls → Manage domain-wide
   delegation → Add new. Client ID: the number from step 2. OAuth scope,
   exactly this one and no other:

   ```
   https://www.googleapis.com/auth/gmail.send
   ```

   Google says this can take up to 24 hours to work, though it's usually
   much sooner.

4. **Set the sender and deploy.** Cloud Build → Triggers → the project's
   trigger → Edit → add the substitution `_MAIL_SENDER` with the address
   from step 1, save, and run the trigger. On production that is a
   deploy, so do it outside working hours.

5. **Add the addresses and test.** In the app, Settings → Feedback
   emails: add who should receive reports, then **Send a test email**. If
   it fails, the message says which step is missing.

What the permission allows: this account can send mail as *any* nmbm.org
mailbox, because Google has no way to limit delegation to one. It can't
read mail. The app only ever sends as `MAIL_SENDER`. To turn it off, delete
the client ID under Manage domain-wide delegation; that takes effect
without a deploy.

## The documents bucket

Set up by `setup-gcp.sh`, and deliberately narrow:

- **Private.** Uniform bucket-level access and public access prevention.
  Files go in on 15-minute signed links and are read only through the
  app (`GET /api/documents/:id/file`), which checks the caller can see
  that record and audits each opening.
- **Nothing is deleted.** A seven-year retention policy, unlocked, so an
  object can't be removed or overwritten for seven years after upload.
  The runtime account has create and view, not delete. Seven years
  is a placeholder; confirm NMBM's retention period and change it with
  `gcloud storage buckets update --retention-period`. Don't lock the
  policy until it's confirmed — a locked policy can't be shortened.
- **CORS** allows `PUT` and `GET` from any origin (only the upload's `PUT`
  is used now), because the signed link is the credential, not the origin. Tighten `origin` to the
  service URL once there's a custom domain.
- **Keys say nothing.** Objects are `documents/<uuid>`; who a file
  belongs to is only in the database.

## Cost, roughly

Cloud SQL is almost all of it — production's dedicated 1 vCPU instance
is in the region of $50–60 a month, plus storage and backups, and
staging's shared-core one roughly $25 while it's running (only a few
dollars while it's off; see "Turning staging on and off"). Cloud Run at this
traffic, Artifact Registry, Secret Manager and a few gigabytes of scans in
Cloud Storage come to a few dollars.
Check Google's pricing calculator before quoting a figure to NMBM.

## Logs

Cloud Run request logs record paths such as `/api/participants/<id>`,
and error logs can include what a request contained. Treat Cloud Logging
as holding client information: it is covered by the Google Cloud BAA
once accepted, and access to it should be limited to the people who
administer the system.

Participant form links put their secret in the path (`/f/<token>`,
`/api/self-serve/<token>/…`), so it appears in request logs. That alone
doesn't open a form — the passcode is needed too, and only its hash is
stored — but it's another reason to keep log access narrow.

## Synthetic data

Staging gets invented data in two parts, both run by the release job
only when the trigger sets `_SEED_SYNTHETIC=true`:

1. `packages/db/dist/seed/synthetic.js`, the demo seed: staff at
   `@nmbm.example.org`, twelve clients, the lists. Only into an empty
   database.
2. `packages/api/dist/synthetic/run.js`, the synthetic data migrations
   (`packages/api/src/synthetic/steps/`): numbered steps, each applied
   once and recorded in `synthetic_data.applied`, so a feature built
   after staging was seeded gets demo data on the next deploy without
   wiping the database.

They are not schema migrations on purpose: those run in production too.
The runner refuses, before writing anything, when:

- it is on Google Cloud in any project but `nmbm-dev-cms`, or can't
  tell which project it's in;
- the database has clients but no demo seed (no `admin@nmbm.example.org`),
  which is what production looks like;
- the database is empty (run the demo seed first).

Each step is one transaction: it lands whole or not at all. A step adds
what it relies on that an older seed didn't make (staff, Settings lists,
the clinical note templates), because staging was seeded long before.
If one fails anyway, the build prints a warning and deploys regardless;
the cause is in the `nmbm-release` job's log in Cloud Run. Never edit
or rename a step that has shipped; add the next one, as with schema
migrations. To run them locally:

```bash
DATABASE_URL=... npm run -w @nmbm/db seed:synthetic
DATABASE_URL=... npm run -w @nmbm/api synthetic:migrate
```

If staging is switched off (`deploy/staging.sh off`), a push to `dev`
doesn't deploy it, so the steps wait for the next `on`.
