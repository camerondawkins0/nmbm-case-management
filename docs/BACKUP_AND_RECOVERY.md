# Backup and recovery

What is backed up, for how long, and how to get it back. The settings
are made by `deploy/setup-gcp.sh` when each Google Cloud project is set
up; `docs/DEPLOY.md` covers the rest of the deployment.

## What holds client information

| Where | What | How it's protected |
|---|---|---|
| Cloud SQL (`nmbm-db`, database `nmbm`) | Every record, note, plan, consent, report definition, setting and the audit log | Automatic backups and point-in-time recovery (below) |
| Cloud Storage (`<project>-nmbm-documents`) | Uploaded scans and photos | Seven-year retention policy: nothing can be deleted or overwritten early. The policy isn't locked, so a project administrator could shorten it (`docs/KNOWN_ISSUES.md`) |
| Secret Manager | The database password, the session secret, the Google sign-in secret | Every version is kept until it is destroyed on purpose |
| The GitHub repository | The application's code, migrations and these documents | GitHub's own copies; every change is in its history |

Nothing else holds client information. The app keeps no files on its
servers: Cloud Run instances are replaced on every deploy.

## Database backups (production)

- **Daily backups**, taken at 10:00 UTC (2 to 3 AM in Los Angeles), kept
  for **30 days**.
- **Point-in-time recovery** for the last **7 days**: the database can be
  brought back to any minute in that window, not just to last night.
- **Deletion protection**: removing the instance takes a deliberate
  second step.
- Backups are encrypted at rest by Google. Unless a location is set,
  Cloud SQL keeps them in the multi-region nearest the instance (the
  United States), apart from the instance itself.

Staging keeps 7 daily backups and has no point-in-time recovery; its data
is invented and can be rebuilt from the seed.

Check them: Google Cloud console > SQL > `nmbm-db` > Backups. The list
should show one successful backup for each of the last 30 days.

## Restoring the database

Always restore to a **new** instance first, check it, and only then
decide what to do. Overwriting the live instance throws away everything
entered since the backup, and can't be undone.

**To a moment in the last 7 days:**

```bash
gcloud sql instances clone nmbm-db nmbm-db-restore \
  --project=nmbm-cms-1226-gardena \
  --point-in-time='2026-01-01T15:30:00Z'   # UTC
```

**From a daily backup:**

```bash
gcloud sql backups list --instance=nmbm-db --project=nmbm-cms-1226-gardena
gcloud sql instances create nmbm-db-restore --project=nmbm-cms-1226-gardena \
  --database-version=POSTGRES_16 --edition=enterprise --tier=db-custom-1-3840 \
  --region=us-west2 --ssl-mode=ENCRYPTED_ONLY
gcloud sql backups restore <BACKUP_ID> --restore-instance=nmbm-db-restore \
  --backup-instance=nmbm-db --project=nmbm-cms-1226-gardena
```

Then, depending on what went wrong:

- **A few records were damaged.** Compare the restored copy with the
  live one and put the right values back through the app, so each
  correction is audited. Ask the developer for help with anything the app
  can't change.
- **The whole database is unusable.** Point the app at the restored
  instance: update `_SQL_INSTANCE` on the Cloud Build trigger and the
  host in `nmbm-database-url`, and redeploy. Keep the old instance until
  everyone is sure.

Delete the restored instance once it's no longer needed; it costs as
much as the live one while it runs.

## Documents

The bucket's retention policy means an uploaded file can't be deleted or
replaced for seven years, so there is nothing to restore: a file voided
in the app is still in the bucket, and the app keeps its record. The
seven-year period is a placeholder until NMBM confirm their retention
period (`docs/DEPLOY.md`, "The documents bucket").

A copy of the bucket can be taken at any time (`docs/DATA_EXPORT.md`).

## The application

Every release is a container image in Artifact Registry and a Cloud Run
revision. Going back to the previous release takes one command
(`docs/DEPLOY.md`, "When something goes wrong") and doesn't touch the
data. The code itself is in the GitHub repository; any past version can
be rebuilt from it.

## Testing recovery

A backup that has never been restored is a hope, not a plan. Once a
quarter, and after any change to the database setup:

1. Clone production to `nmbm-db-restore-test` at a recent point in time.
2. Connect to it and check that the latest records are there (for
   example, count `notes` written yesterday).
3. Delete the test instance.
4. Note the date and the result in NMBM's records.

## What isn't covered

- Cloud Logging keeps request and audit logs for 30 days by default. To
  keep them longer, set a longer retention on the log bucket or add a
  sink (`docs/INCIDENT_RESPONSE.md`).
- Backups live in NMBM's Google Cloud organization. A copy outside Google
  (for example, a monthly export kept somewhere else NMBM controls) is
  NMBM's call; `docs/DATA_EXPORT.md` says how to make one.
