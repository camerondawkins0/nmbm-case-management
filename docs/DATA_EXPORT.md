# Data export, migration and handover

How NMBM get their data out of this system: one client's record, a
report, or everything, in formats other software can read. The
development agreement requires NMBM to own the data and to be able to
export and migrate it, and requires everything to be handed over at the
end of the engagement. This page covers all three.

Every export below holds client information. Keep it in NMBM's Google
Cloud project or NMBM's Google Drive, never on a personal device or
account, and delete working copies when they're done with.

## One client's record

For a client's own request, a legal request, a transfer of care or an
audit. On the client's record, **Export the full record** (needs
`records.export`).
It asks for the reason, which is logged as a disclosure, and gives the
complete record as one document to print, save as PDF, or download as
data (JSON).

## Reports

The report builder (Reports) covers clients, stays, contacts, care
plans, referrals out and in, consents, follow-ups, forms, programs and
attendance, Community Supports housing work and the interim housing
bed board. Any report can be downloaded as CSV (needs `reports.export`;
names need `reports.identified`). Each download is logged. A report only
ever covers the clients the person running it can see.

Billing invoices (Billing page) download in the DHCS layout the health
plans take.

## Everything: the database

The whole database, in a form any Postgres server can load. Run by
someone with access to the production Google Cloud project.

**1. A bucket to export to** (once). Use a bucket inside the project,
private, in the same region:

```bash
gcloud storage buckets create gs://nmbm-cms-1226-gardena-exports \
  --project=nmbm-cms-1226-gardena --location=us-west2 \
  --uniform-bucket-level-access --public-access-prevention
# Let Cloud SQL write to it:
SA=$(gcloud sql instances describe nmbm-db --project=nmbm-cms-1226-gardena \
  --format='value(serviceAccountEmailAddress)')
gcloud storage buckets add-iam-policy-binding gs://nmbm-cms-1226-gardena-exports \
  --member="serviceAccount:$SA" --role=roles/storage.objectAdmin
```

**2. A full SQL export** (tables, data, indexes, the lot):

```bash
gcloud sql export sql nmbm-db \
  gs://nmbm-cms-1226-gardena-exports/nmbm-$(date +%Y-%m-%d).sql.gz \
  --database=nmbm --project=nmbm-cms-1226-gardena --offload
```

`--offload` runs it on a temporary copy so staff using the app don't
notice. To load it into another Postgres 16 server:
`gunzip -c nmbm-<date>.sql.gz | psql <connection>`.

**3. Single tables as CSV**, for a spreadsheet or another system:

```bash
gcloud sql export csv nmbm-db \
  gs://nmbm-cms-1226-gardena-exports/participants-$(date +%Y-%m-%d).csv \
  --database=nmbm --project=nmbm-cms-1226-gardena --offload \
  --query='select * from participants'
```

Cloud SQL's CSV export has no header row; the column names are in
`packages/db/src/schema/`. A query can join tables and name columns.

## Everything: the documents

The uploaded scans and photos, under the names the app gave them:

```bash
gcloud storage cp -r gs://nmbm-cms-1226-gardena-nmbm-documents \
  gs://nmbm-cms-1226-gardena-exports/documents-$(date +%Y-%m-%d)/
```

A file's name is `documents/<uuid>`; which client it belongs to, what it
is and who uploaded it are in the `documents` table, so export that table
alongside.

## Migrating to another system

1. Export the database (SQL) and the documents, as above.
2. Use the `packages/db/src/schema/` files as the data dictionary: each
   table and column is defined there with comments saying what it means.
   `docs/ARCHITECTURE.md` explains the main ideas (an episode is one
   enrollment; a consent's expiry is worked out from the enrollment date;
   nothing is deleted, only voided or ended).
3. Map tables to the new system's import format. Clients and their
   case managers (`participants`, `assignments`), enrollments
   (`episodes`), notes (`notes`), care plans and goals (`care_plans`,
   `care_plan_goals`), consents (`consents`), referrals (`referrals`,
   `incoming_referrals`), forms and answers (`assessments`,
   `assessment_*`), intakes (`intakes`), documents (`documents`), housing
   (`housing_*`, `tenancies`) and billing (`ecm_*`, `cs_*`) are the core.
4. Keep the export until the new system has been checked against it.

Some values are worked out by the app when they're shown rather than
stored (whether a consent is still in date, how many contacts in a row
were missed, whether a care plan is overdue). The rules are in
`packages/api/src/lib/rules.ts` and `docs/agent/invariants.md`; a new
system will need its own way of working them out.

## Handover at the end of the engagement

What NMBM hold, or receive, so the system can be run without the
developer. The agreement lists these as deliverables.

| Item | Where it is | Who should own it |
|---|---|---|
| Source code and its full history | GitHub repository | NMBM's own GitHub organization (see `docs/KNOWN_ISSUES.md`) |
| Google Cloud projects (app, database, documents, secrets, builds) | `nmbm-cms-1226-gardena` (production), `nmbm-dev-cms` (staging), inside NMBM's Google Cloud organization | NMBM, with at least two NMBM people as Owner |
| Google sign-in client | Google Cloud > APIs & Services > Credentials, in the production project | NMBM |
| Domain and Workspace | NMBM's Google Workspace | NMBM |
| App administrator accounts | Staff page; System Administrator role | At least two NMBM staff |
| Documentation | `docs/` in the repository, plus the staff training guides | NMBM |
| Configuration | `cloudbuild.yaml`, `deploy/`, the Cloud Build triggers' settings, Secret Manager | NMBM |

At handover:

1. Confirm two NMBM people hold Owner on both Google Cloud projects and
   the System Administrator role in the app.
2. Transfer the GitHub repository to NMBM's organization (repository
   Settings > Transfer ownership), and reconnect the Cloud Build triggers
   to it.
3. Hand over any document not in the repository (training guides,
   slides) as files NMBM keep.
4. Remove the developer's access and rotate the secrets
   (`docs/SECURITY.md`, "When the developer's engagement ends").
5. The developer returns or destroys any NMBM data they hold, and
   confirms it in writing.
