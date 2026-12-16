# NMBM Case Management System

Case management for NMBM. Holds participant PHI once R1 (HIPAA status) is
resolved either way — treat it as PHI now, don't wait for the answer.
npm workspaces monorepo, Fastify + Drizzle + Postgres, React SPA, one
Cloud Run service serving both. Adapted from the WSL case management
system's architecture; see `docs/ARCHITECTURE.md` for what carries over
and what's specific to NMBM.

## Read this much, then stop

| Doing | Read |
|---|---|
| Anything | this file |
| Where code lives, route by route and page by page | `docs/agent/map.md` |
| Running or writing tests | `docs/agent/testing.md` |
| Changing domain behavior | `docs/agent/invariants.md` |
| What's built vs. stubbed, and why it's shaped this way | `docs/ARCHITECTURE.md` |
| What NMBM hasn't answered yet | `docs/DISCOVERY_FOLLOWUP.md` |
| Touching colors, fonts, or the logo | `docs/BRANDING.md` |
| Reviewing user-submitted tickets/feedback | `docs/SUPPORT.md` |
| Google sign-in, OAuth clients, redirect URIs | `docs/GOOGLE_SETUP.md` |
| Deploying, rolling back, restoring, the first administrator | `docs/DEPLOY.md` |
| Form show-if rules, publish checks, answer validation | `packages/shared/src/assessments.ts` |
| The no-contact ladder or care plan clocks | `packages/api/src/lib/rules.ts` |

## Commands

```bash
npm run build                 # shared, db, api, web (dist is what others import)
npm run typecheck             # all workspaces
TEST_DATABASE_URL=... npm test  # any Postgres server; each run makes and drops its own database
npm run dev:api               # :8080
npm run dev:web               # :5173, proxies /api to :8080

DATABASE_URL=... npm run -w @nmbm/db migrate
DATABASE_URL=... npm run -w @nmbm/db seed:reference   # roles, permissions, grants — required
DATABASE_URL=... npm run -w @nmbm/db seed:synthetic   # invented staff and participants for demos
DATABASE_URL=... npm run -w @nmbm/api synthetic:migrate  # more demo data, in numbered steps; dev/staging only
DATABASE_URL=... npm run -w @nmbm/db release          # migrate + seed:reference, what every deploy runs
```

Reference data is not optional: `authorize()` reads its grants from the
database, so before `seed:reference` runs every authenticated route
returns 403 — which presents as a broken login, not as missing data.
`DEFAULT_ROLE_PERMISSIONS` is only the starting grid: NMBM change it on
the Permissions page, and the seed keeps their changes.

Tests run through the real server against a real Postgres, on every
push in CI. What they cover, and what they don't, is in
`docs/agent/testing.md`.

Without `DOCUMENTS_BUCKET`, uploads go to local disk through signed
`/api/local-storage/*` links, so documents work in development with no
Google Cloud project. In production the server refuses to start without
the bucket.

For local sign-in without Google, set `ALLOW_DEV_LOGIN=true`: the login
page then lists the seeded staff by role, one click each. The route
behind it (`/auth/dev-login?email=…`) is never registered when
`NODE_ENV=production`.

## Hard rules

1. **Nothing is deleted.** Void, retire, revoke, disenroll. NMBM confirmed
   this directly (discovery M30: "I like the voiding of it to be able to
   get the information").
2. **Authorization is opt-in and enforced server-side.** Every route
   carries an `authorize()` preHandler or is listed in `PUBLIC_BY_DESIGN`
   (`packages/api/test/routes-authorized.test.ts`) with a reason. That
   test reads the source and fails on a route that has neither.
3. **After editing `packages/shared` or `packages/db`, rebuild them.**
   Both are consumed from `dist`.
4. **Never edit an applied migration.** Add a new one and update
   `packages/db/src/migrations/meta/_journal.json`.
5. **Money is a string end to end.** `numeric` columns, string in the
   API, string in the schema. Applies the moment billing (M22) or
   stipends (M18/M19) are built.
6. **A front-line worker sees their own caseload only**, server-side, not
   just hidden in the UI (discovery U5).
7. **Billing is built for one channel only: invoices to a health plan
   in DHCS's standard invoice layout** (`modules/billing`), for ECM
   (ported from WSL at Cameron's request, December 2026) and the three
   housing Community Supports (`community-supports.ts`, December 2026).
   DHCS requires plans to accept that layout from ECM and Community
   Supports providers. Don't build the other channels' own formats
   (Kaiser ILS's, FCHN/Exym, Medicare, Medi-Cal direct) until M23 lands.
   Their file layouts and rejection handling are unanswered in discovery
   and are the single biggest scope driver in the whole document — see
   `docs/DISCOVERY_FOLLOWUP.md`.
8. **Prove a test works by breaking the code.** Revert the fix, confirm
   the new test fails for the right reason, restore. Every test in the
   suite has been through this (the table is in `docs/agent/testing.md`),
   and the first pass found a rule no test was guarding.
9. **Derive state that can drift; store only decisions a person made.**
   Consent expiry, the no-contact run and program completion are
   computed at read time. A stored status that nothing keeps honest goes
   on asserting something false until somebody notices — and the thing
   it asserts is usually about a real person. See
   `docs/agent/invariants.md`.
10. **Every CSV goes through `lib/csv.ts`.** Export text can come from a
   participant, and a cell starting `=` runs as a formula on the machine
   of whoever opens the file.

## Working agreements

- North American English everywhere: screens, messages, code, comments,
  docs and stored values (program, enrollment, canceled, -ize). NMBM is
  in California. The applied migrations keep their original spelling,
  because they're never edited.
- Branch: commit and push to **`dev`**. Never push to `main`: the
  repository owner merges `dev` into it by pull request. Once the Cloud
  Build triggers exist, **a push to `dev` deploys staging and a push to
  `main` deploys production** — tests, migration and all, each in its
  own Google Cloud project. `docs/DEPLOY.md`.
- A migration runs before the code that needs it goes live, so for the
  length of a deploy the old version runs against the new schema. Add
  columns and tables; rename or drop only in a later deploy, once
  nothing uses the old one.
- Check a rule over HTTP as more than one role before building the page
  for it. Two of the worst bugs in this repo so far — an authorization
  hook that let handlers run before the check resolved, and a Clinical
  Director locked out of the whole caseload — were invisible from a
  single signed-in session, and one of them was masked by tests passing
  on the 401 path.
- In a raw `sql` subquery, write outer columns qualified by hand
  (`"episodes"."id"`). Drizzle renders `${episodes.id}` as a bare `"id"`
  when a query reads one table, and inside a subquery that silently
  binds to the subquery's own table — no error, just the wrong answer.
- This system is not the WSL system. Don't copy WSL business rules
  (billing categories, program names, permission grid) by default —
  check them against NMBM's own discovery answers first. Architecture
  patterns carry over; domain content doesn't.
