# Third-party software, services and licenses

Everything this system is built on that NMBM or the developer didn't
write: the libraries in the code, the fonts, and the outside services it
runs on. The development agreement asks for this inventory, and for any
third-party component to be disclosed. Checked against
`package-lock.json` on 2026-12-26; regenerate the counts after any
dependency change (commands at the end).

## Licenses in short

Every library the app ships with is under a permissive open-source
license (MIT, ISC, Apache-2.0, BSD, BlueOak-1.0.0 or Unlicense). None is
"copyleft" (GPL, AGPL), so none places conditions on NMBM's own code, and
none costs anything. The fonts are under the SIL Open Font License, which
allows using and bundling them freely. No paid software license is
needed to run the app.

Of the 374 packages in the lockfile, 147 are listed as production
dependencies: 118 MIT, 10 Apache-2.0, 7 ISC, 6 BlueOak-1.0.0, 5 BSD and 1
Unlicense, plus the app's own four packages. The other 227 are build and
test tools that never reach production. Twelve of the MIT ones are an
optional part of PDF.js for servers (`@napi-rs/canvas`), which the app
doesn't use and the production image doesn't install.

## Libraries the code uses directly

Runtime (shipped with the app):

| Library | Version | License | What it does |
|---|---|---|---|
| fastify, fastify-plugin | 5.12.10, 6.0.1 | MIT | The web server |
| @fastify/cookie | 11.1.6 | MIT | Reads and sets the session cookie |
| @fastify/session | 11.2.2 | MIT | Sessions |
| @fastify/static | 11.0.0 | MIT | Serves the web app's files |
| google-auth-library | 11.4.1 | Apache-2.0 | Checks Google's sign-in answer |
| @google-cloud/storage | 9.1.0 | Apache-2.0 | Signed links for document uploads; reading documents |
| drizzle-orm | 0.45.4 | Apache-2.0 | Database queries |
| postgres | 3.4.11 | Unlicense | The Postgres driver |
| zod | 4.6.7 | MIT | Checks every request's input |
| react, react-dom | 18.3.1 | MIT | The web app |
| react-router-dom | 7.18.8 | MIT | Pages and links in the web app |
| pdfjs-dist | 6.5.438 | Apache-2.0 | Shows PDFs inside the app |

Build and test only:

| Tool | Version | License |
|---|---|---|
| typescript | 5.9.3 | Apache-2.0 |
| vite, @vitejs/plugin-react | 8.4.6, 6.4.0 | MIT |
| tailwindcss, postcss, autoprefixer | 3.4.19, 8.5.35, 10.7.1 | MIT |
| vitest | 5.1.2 | MIT |
| drizzle-kit | 0.31.11 | MIT |
| tsx | 4.23.16 | MIT |
| @types/node, @types/react, @types/react-dom | | MIT |

PDF.js comes with files under their own licenses, and the ones the app
ships are permissive too: the Foxit fonts and the JBIG2 decoder (BSD, from
PDFium), the OpenJPEG decoder (BSD) and Adobe's character maps (BSD). It
also comes with Liberation Sans, which is GPL; the build leaves that out
(`packages/web/vite.config.ts`).

Known security advisories against any of these are listed in
`docs/KNOWN_ISSUES.md`.

## Fonts

Bundled with the app in `packages/web/public/fonts/`, served by the app
itself (no request to Google Fonts or anyone else):

| Font | License |
|---|---|
| Public Sans | SIL Open Font License 1.1 |
| Source Serif 4 | SIL Open Font License 1.1 |
| IBM Plex Mono | SIL Open Font License 1.1 |

## Container image

The app runs in a container built from `node:24-bookworm-slim` (Node.js,
MIT; Debian 12, a mix of open-source licenses). Rebuilt on every deploy.
Node 24 gets security fixes until April 2028; move to a newer one before
then.

## Outside services

These hold or touch client information, so each is under a Business
Associate Agreement with NMBM, or holds no client information.

| Service | Used for | Client information? | Agreement | Paid by |
|---|---|---|---|---|
| Google Cloud: Cloud Run, Cloud SQL, Cloud Storage, Secret Manager, Cloud Logging, Cloud Build, Artifact Registry | Running the app, the database, documents, secrets, logs, builds | Yes | Google Cloud BAA, accepted by NMBM (December 2026) | NMBM's Google Cloud billing account |
| Google Workspace | Staff sign-in (and 2-Step Verification); feedback emails, once set up | Staff identities, and what staff write in a feedback report, which can name a client | Google Workspace BAA, signed by NMBM | NMBM |
| GitHub | The source code, its history, automated tests | No. Tests use invented data only | GitHub's terms; no BAA needed while no client information is stored there | Free plan |

The app sends nothing to any other service: no analytics, no error
tracking service, no email or text-message service, no AI service. Adding
any outside service that would receive client information needs NMBM's
written approval first, and a BAA where it would hold PHI.

## Tools used to write the code

The code was written with help from an AI coding assistant. The
assistant worked on the source code and invented test data only, never
on NMBM's live data or Google Cloud projects. Whether NMBM approve its use
under the agreement's confidentiality and third-party clauses is listed
for decision in `docs/KNOWN_ISSUES.md`.

## Keeping this current

```bash
# Direct dependencies and their versions
npm ls --depth=0 --workspaces
# Licenses of everything that ships (production only)
node -e "const l=require('./package-lock.json').packages;const c={};for(const[k,v]of Object.entries(l)){if(!k.includes('node_modules/')||v.dev||v.link)continue;c[v.license]=(c[v.license]||0)+1}console.log(c)"
# Known advisories against what ships
npm audit --omit=dev
```
