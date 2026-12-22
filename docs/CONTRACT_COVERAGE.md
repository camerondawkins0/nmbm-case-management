# Contract coverage

How this system and its documentation meet the Application Development
and Independent Contractor Agreement between NMBM and the developer
(effective August 28, 2026). One row per requirement, in the agreement's
order: whether it's covered, and where to see it. Checked 2026-12-17.

**Covered** means built and tested, or written down. **Controls in place**
means the system has the safeguards the law expects; whether NMBM comply
is NMBM's own determination, with their compliance lead and counsel.
**Partly** means
what's missing is named. **NMBM** means it's a step for NMBM or a
decision only NMBM can make, listed in `docs/KNOWN_ISSUES.md`.

## Scope of work

| Requirement | Status | Where |
|---|---|---|
| Planning, design and architecture | Covered | `docs/ARCHITECTURE.md`, `docs/DISCOVERY_FOLLOWUP.md` |
| A centralized case management platform | Covered | One web app for every role, one database; `docs/ARCHITECTURE.md`, "What is built" |
| Intake, enrollment and demographics | Covered | Intake and readmission, NMBM's own intake form builder, kiosk and participant links; `/participants/new`, `modules/participants/`, `modules/intake-forms/` |
| Referral and authorization tracking | Covered | Referrals in (`/referrals-in`, partner links), referrals out with outcomes, Community Supports authorizations; `modules/incoming-referrals/`, `modules/referrals/`, `modules/housing/` |
| Assessments and individualized care plans | Covered | Form builder with versioning; care plans with goals, approval and the 30-day and review clocks; `modules/assessments/`, `modules/care-plans/` |
| Case notes and service documentation | Covered | Notes with review and return, SOAP/DAP/GIRP and NMBM-built templates; `modules/notes/`, `modules/config/` |
| ECM documentation and tracking | Covered | ECM enrollments, encounters per approved note, invoices in the DHCS layout; `modules/billing/` |
| Community Supports documentation and tracking | Covered | Housing authorizations, services, tenancies, deposits, units and invoices; `modules/housing/`, `modules/billing/community-supports.ts` |
| CHW service documentation | Covered | Community Health Worker role with its own caseload; note templates can be offered to it by role; `packages/shared/src/permissions.ts` |
| Behavioral health documentation | Partly | Clinical notes (SOAP/DAP/GIRP), clinical staff marking and clinical review are built. 42 CFR Part 2 handling for substance-use records is not (R5) |
| Staff assignments and caseload management | Covered | Primary and secondary case managers, reassignment, caseload-scoped access; `lib/caseload.ts` |
| Service utilization and unit tracking | Partly | Billed units (ECM, Community Supports), housing bed utilization, program attendance, reports. Time spent on unbilled contacts isn't recorded; `docs/KNOWN_ISSUES.md` |
| Document upload and secure storage | Covered | Private bucket, signed upload links, read only through the app, every opening audited, voided not deleted; `modules/documents/` |
| Administrative dashboards and reporting | Covered | Today dashboard, report builder with saved and shared reports and CSV; `/`, `/reports` |
| Quality assurance and compliance monitoring | Covered (added Dec 2026) | Compliance page: overdue care plans and reviews, missed contact, consents that ran out or are running out, notes waiting on review, referrals with no outcome, per client and per case manager; follow-up calls queue; note and care plan approval; `/compliance`, `modules/compliance/` |
| Role-based permissions | Covered | Permission codes per role, editable by NMBM, extras with reasons and end dates; `/admin/permissions` |
| Testing, troubleshooting and implementation | Covered | Over 800 automated tests on every push, in-app issue reports; `docs/agent/testing.md`, `docs/SUPPORT.md`. Web pages are tested by hand only |
| Staff training and administrator onboarding | Partly | Training agenda, user reference and slides exist as Claude Docs and a PowerPoint outside this repository; NMBM should get their own copies |
| Technical documentation and maintenance instructions | Covered | `docs/ARCHITECTURE.md`, `docs/DEPLOY.md`, `docs/agent/`, `CLAUDE.md` |

## Developer responsibilities

| Requirement | Status | Where |
|---|---|---|
| Professional standards, testing before release | Covered | CI on every push; review by pull request; `CLAUDE.md` rules |
| Safeguards for confidential and client information | Covered | `docs/SECURITY.md` |
| Written approval before using third-party tools or services | NMBM | Inventory in `docs/THIRD_PARTY.md`; NMBM's approval still to be given |
| NMBM given admin access, technical docs and source code | Partly | Docs and source are here. The repository is under the developer's GitHub account and needs transferring; `docs/DATA_EXPORT.md`, "Handover at the end of the engagement" |
| Disclose vulnerabilities, limitations and risks | Covered | `docs/KNOWN_ISSUES.md`; advisory check in CI |

## Ownership

| Requirement | Status | Where |
|---|---|---|
| NMBM own code, repositories, hosting, databases, admin accounts, backups, documentation | Partly | Hosting, databases and backups are in NMBM's Google Cloud organization and billing. The code repository needs moving to an NMBM GitHub organization |
| Accounts created under NMBM's name and domain | Partly | Google Cloud and Workspace: yes. GitHub: as above |
| Pre-existing work and third-party components disclosed | Covered | Adapted from the WSL system's architecture (`docs/ARCHITECTURE.md`); libraries and licenses in `docs/THIRD_PARTY.md` |
| Data export and migration capability | Covered | `docs/DATA_EXPORT.md`; whole-record export in the app |

## Compliance and security

| Requirement | Status | Where |
|---|---|---|
| HIPAA, HITECH, CMIA, Medi-Cal/CalAIM handling | Controls in place | Built to covered-entity standard: BAA-covered services only, encryption, audit, least privilege; `docs/SECURITY.md`, `docs/ARCHITECTURE.md` |
| 42 CFR Part 2 | Not yet | Needs its own consent and re-disclosure rules before SUD referrals (R5) |
| Synthetic data only in development and testing | Covered | `seed:synthetic`; tests use invented data; `docs/SECURITY.md` |
| BAA in place before any PHI | Partly | Google Cloud and Workspace BAAs accepted. Whether one is needed with the developer (R4) is NMBM's decision |
| Encryption at rest and in transit | Covered | Cloud SQL and Storage encrypted by Google; TLS only, HSTS, encrypted-only database connections |
| Unique user IDs | Covered | One Google Workspace account per person; no shared logins |
| Multi-factor authentication | NMBM | Enforced in Google Workspace's admin console, not the app; `docs/SECURITY.md` |
| Role-based access and least privilege | Covered | Permissions per role, caseload scoping server-side |
| Session timeouts | Covered | 60 minutes idle, 10 hours at most |
| Password management | Covered | The app holds no passwords; Google's policy applies |
| Audit logs | Covered | Append-only, written with each action; Audit page |
| Backup and disaster recovery | Covered | `docs/BACKUP_AND_RECOVERY.md` (first restore rehearsal still to do) |
| Vulnerability remediation | Partly | Advisory check added to CI; current findings listed with fixes in `docs/KNOWN_ISSUES.md`, upgrades still to do |
| Secure development practices | Covered | `CLAUDE.md` hard rules, review by pull request, non-root container, secrets in Secret Manager |
| Secure data export and retention | Covered | Exports audited as disclosures; 7-year retention; `docs/DATA_EXPORT.md` |
| Access termination procedures | Covered (added Dec 2026) | Join, change and leave steps and quarterly review in `docs/SECURITY.md`; last sign-in and 60-day flag on the staff page |
| Incident notice within 24 hours, cooperation, evidence kept | Covered | `docs/INCIDENT_RESPONSE.md` |

## Deliverables

| Deliverable | Where |
|---|---|
| The application | This repository; deployed to NMBM's Google Cloud |
| Source code | This repository |
| Database and configuration documentation | `docs/agent/map.md` (tables, migrations), `docs/DEPLOY.md` (configuration) |
| Administrator credentials and access | Held in NMBM's Google Workspace and Cloud; nothing is held only by the developer once GitHub is transferred |
| Architecture documentation | `docs/ARCHITECTURE.md` |
| User and administrator instructions | User reference and training materials (outside the repository; copies to NMBM), `docs/SUPPORT.md`, `docs/GOOGLE_SETUP.md` |
| Installation and deployment | `docs/DEPLOY.md`, `docs/GOOGLE_SETUP.md` |
| Backup and recovery | `docs/BACKUP_AND_RECOVERY.md` |
| Data export and migration | `docs/DATA_EXPORT.md` |
| Third-party software and licensing inventory | `docs/THIRD_PARTY.md` |
| Security configuration | `docs/SECURITY.md` |
| Training support | Training agenda and slides (outside the repository) |
| Known limitations | `docs/KNOWN_ISSUES.md` |

## Termination and transfer

On termination the developer hands over the deliverables, source,
documentation, credentials and configuration, and returns or destroys
NMBM's data. The steps are in `docs/DATA_EXPORT.md`, "Handover at the
end of the engagement".
