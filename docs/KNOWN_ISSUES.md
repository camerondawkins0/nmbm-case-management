# Known issues and limitations

What the system doesn't do yet, what is known to be wrong, and what
needs a decision. The development agreement asks for known limitations,
vulnerabilities and risks to be disclosed in writing; this is that list.
Checked 2026-12-17. Remove an item when it's fixed, and say how in the
pull request that fixes it.

## Needs a decision from NMBM

| Item | Why it matters | What's needed |
|---|---|---|
| **Where the code lives.** The repository is on the developer's personal GitHub account. | The agreement says NMBM owns the repositories, accounts and admin access, created under NMBM's name. | NMBM create a GitHub organization (free) and the repository is transferred into it, with two NMBM owners. The steps are in `docs/DATA_EXPORT.md`, "Handover at the end of the engagement". |
| **A BAA with the developer (R4).** | The agreement says no PHI goes to the developer before a BAA is signed. The developer has admin access to the Google Cloud projects that hold it. | NMBM decide, and if yes, sign one before the developer has access to live data. Until then the developer works only with invented data. |
| **Approval of outside tools.** GitHub holds the code; an AI coding assistant helped write it (on code and invented data only). | The agreement asks for NMBM's written approval of third-party tools, and limits use of NMBM's confidential information. | NMBM confirm in writing which tools are approved. See `docs/THIRD_PARTY.md`. |
| **The agreement's blanks.** The amount is $500. Payment terms, the completion date and every Exhibit A date and amount are empty, and the cover email gives a different date from the agreement's effective date. | The acceptance and warranty terms run from dates that aren't set. | NMBM and the developer fill in the rest before signing. Nothing in the app depends on it. |
| **Workspace 2-Step Verification.** | The agreement requires multi-factor sign-in. The app signs in only with Google, so the factor is Google's, set in the Workspace admin console, not in the app. | NMBM's Workspace admin turns on enforcement for the staff who use the system. `docs/SECURITY.md`, "Who can sign in". |
| **Billing beyond ECM and housing Community Supports (M22/M23).** | Other submission channels and rejection handling haven't been specified. | The file layouts and process from NMBM. `docs/ARCHITECTURE.md`, "What is not built". |
| **Fixed funder reports (R7/R8/M25).** | The FCHN KPI spec hasn't arrived. The report builder can cover most of it once it does. | The spec. |
| **42 CFR Part 2 (R5).** | Substance-use records need their own consent and re-disclosure rules before NMBM take SUD referrals. Not built. | Scoped as additional work; timing waits on LA County. |

## Security advisories in libraries

`npm audit --omit=dev` on 2026-12-17 reports 19 advisories in libraries
the app ships with: 2 critical, 7 high and 10 moderate. None has been seen exploited here, and several are in
features the app doesn't use, but they should be fixed. Fixing them means
upgrading those libraries, which changes what the project installs, so
it is done as its own pull request with the full test suite, not quietly.
The check now runs on every push (`ci.yml`, "audit"), reported but not
yet blocking.

| Severity | Library (version here) | Advisory, in short | Fix |
|---|---|---|---|
| Critical | cross-spawn (indirect) | Command and argument injection when spawning on Windows. The app runs on Linux, which limits it | Update the lockfile |
| Critical | proxy-addr (indirect) | IP spoofing through IPv4-mapped IPv6 addresses in a trusted subnet. Fix this one first: the per-address limits on partner links and the kiosk rely on the client's address | Update the lockfile |
| High | drizzle-orm 0.33.0 | SQL injection through identifiers (table or column names). The app never builds identifiers from user input, which limits it | 0.45.2 or later; check migrations still generate |
| High | fastify 4.29.1, find-my-way, fast-uri | Several request-parsing and denial-of-service issues | Fastify 5 (a breaking upgrade); every 4.x is affected |
| High | @fastify/static 7.0.4 | Path handling | 11.0.0 (breaking; needs Fastify 5) |
| High | react-router 6.30.6 | Open redirect | Latest 6.x or 7 |
| High | zod 3.25.76 | Memory exhaustion validating oversized constrained collections | Zod 4 (a breaking upgrade); every 3.x is affected |
| Moderate | @google-cloud/storage 7.22.0 and its gaxios, retry-request, teeny-request, uuid, fast-xml-parser | Mostly indirect | Latest 7.x |
| Moderate | glob, minimatch, semver (indirect) | ReDoS | Update the lockfile |

Run `npm audit --omit=dev` for the current list; it changes as advisories
are published.

## Limits of the app as built

- **The web app has no automated tests.** Over 800 API tests run against
  a real Postgres on every push; the pages are checked by hand in a
  browser. A broken page can reach staging unnoticed.
- **Time spent isn't recorded on contact notes.** Units are tracked where
  billing needs them (ECM encounters, housing Community Supports work in
  minutes), so utilization reports cover what's billed. Time on other
  contacts, such as CHW or behavioral health notes, isn't captured. If
  NMBM want utilization by time across all contacts, a "minutes" field on
  notes is a small addition.
- **Compliance thresholds are fixed in code.** The compliance page uses
  30 days for consents running out, 7 days for a note waiting on review
  and 60 days for an unused account. Moving them to Settings is a small
  change if NMBM want different numbers.
- **Nobody is told automatically.** The dashboard and compliance page
  show what's overdue, but the system sends no email or text. Staff have
  to open it.
- **The audit log can't be exported from the app.** It is searchable on
  the Audit page and complete in the database (`docs/DATA_EXPORT.md`
  covers a full export).
- **The documents bucket's 7-year retention is not locked.** It holds
  files for 7 years but can be shortened by an administrator. Locking
  is permanent, so it's NMBM's call (`docs/BACKUP_AND_RECOVERY.md`).
- **Restores haven't been rehearsed.** The procedure is written
  (`docs/BACKUP_AND_RECOVERY.md`); the first quarterly test is still to
  be done.
- **`docs/DEPLOY.md` predates the first deploy.** It says the Google
  Cloud steps were unverified because no project existed. The projects
  exist now; whoever ran the first deploy should record what changed.
- **The Audit link in the nav names a permission that doesn't exist**
  (`admin.audit.view`). Harmless: the page and its data need
  `admin.settings.manage`, so the link simply shows to administrators.
- **Exym migration (M27-M29)** waits on an export of the current system.

## Reporting a new one

Staff use "Report an issue" in the app (`docs/SUPPORT.md`). A security
problem goes straight to the developer and NMBM's administrator, and is
handled under `docs/INCIDENT_RESPONSE.md` if client information may be
involved.
