# Branding and the design system

The app's look comes from the **NMBM Design System**, kept as a Design
System artifact on claude.ai (the `project/` files: `tokens.json`,
`bundle.css`, the type and component guidelines, the logo files). This
repository carries a copy of the parts the app needs. When the design
system changes, re-copy them; nothing here is the source of truth for a
color or a size.

## Where it lives in code

| What | File | Edited by hand? |
|---|---|---|
| Tokens, copied from the design system | `packages/web/design-system/tokens.json` | No: re-copy it |
| The tokens as CSS variables, per theme | `packages/web/src/design/tokens.css` | No: `node packages/web/scripts/tokens-to-css.mjs` regenerates it |
| Typefaces (`@font-face`) | `packages/web/src/design/fonts.css`, files in `public/fonts/` | Rarely |
| Component classes (`.nmbm-btn`, `.nmbm-card`, …) and the app's additions (`.ds-*`) | `packages/web/src/design/components.css` | Only below the "app additions" line; above it is the design system's `bundle.css` verbatim |
| The order Tailwind and the design system load in | `packages/web/src/theme.css` | Rarely: see "Load order" |
| Tailwind's names for the tokens | `packages/web/tailwind.config.js` | When a token is added |
| Theme choice (light, dark, high contrast) | `packages/web/src/lib/theme.ts`, the picker in the name menu in `components/app-shell.tsx` | |
| How dates are written | `packages/web/src/components/dates.tsx` | |
| The logo | `components/brand-mark.tsx`, files in `public/branding/` | |

## Using it

Reach for a design-system class before a Tailwind utility. Tailwind
stays for layout (`flex`, `grid`, `gap-*`, `mt-*`, `sm:` breakpoints);
anything that carries the look comes from the system.

| Need | Use |
|---|---|
| Page title, the page's buttons, the line under it | `<PageHeader title intro actions>` in `components/page-header.tsx` (`ds-display` only on pages outside the staff app) |
| Section title | `ds-section-heading`, whatever level of heading it is, naming what the section holds rather than a sentence about it; a part within a card takes `nmbm-label` |
| Field label, small heading | `ds-field` (a `<label>` around its control), `nmbm-label` |
| Text box, select, text area | `nmbm-control` (selects and text areas pick up their treatment from the element) |
| The one main action on a view | `nmbm-btn nmbm-btn--primary` (gold). **One per view.** |
| Other actions | `nmbm-btn--dark`, `--secondary`, `--quiet`, `--danger`, plus `--sm` or `--md` |
| A panel | `nmbm-card nmbm-card--dense` |
| A table of data | `<DataTable columns={…}>` in `components/data-table.tsx`, widths from `COL` |
| A row with a status, a date or a button beside it | `ds-cols` (`--wide` for long statuses) |
| A record's particulars | `ds-facts`; answers read down a column, `ds-answers` |
| A small action in a line of text | `ds-text-btn` |
| A list of rows | `ds-list`; a lone row `ds-row`; an inline form inside a card `ds-inset` |
| A builder's add-and-publish bar | `<BuilderBar>` in `components/builder-bar.tsx` (`ds-builderbar`) |
| A message | `nmbm-alert nmbm-alert--alert`, `--warn`, `--ok` or `--info` |
| A status | `<Pill tone=…>` in `components/flags.tsx`, which renders `nmbm-pill` |
| A participant's name | `ds-person` (serif) |
| A date | `<DateText value="2026-11-18" />` or `<Timestamp at={iso} />` from `components/dates.tsx`; never the bare value |
| A number or ID set apart | `ds-num` (mono) |

Colors in Tailwind come from the theme, never fixed values:
`text-ds-ink`, `text-ds-secondary`, `text-ds-muted`, `border-ds-border`,
`border-ds-control`, `bg-ds-raised`, `bg-ds-subtle`, `text-ds-accent`,
and `state-alert`, `state-warn`, `state-ok` plus `-bg` for each. They
are defined as `rgb(var(--token-rgb) / <alpha-value>)`, so an opacity
modifier still follows the theme. `nmbm-ink`, `nmbm-paper` and
`nmbm-gold` are kept as aliases of the same variables. A hex value in a
class name will be wrong in dark or high-contrast mode, so the only ones
left are on Google's sign-in button (`.ds-google`), whose colors Google's
branding terms fix.

The design system's own rules that matter most here:

- One gold primary button per view.
- Nothing smaller than 12px.
- Text color comes from a theme token. `ink/50` (#808080) fails contrast
  and is not for text.
- The logo is used as supplied: not redrawn, recolored or set in type
  beside itself. The mark already carries "NMBM" and the line beneath it.

## Columns and alignment

Cameron's rule (2026-12-21): columns may vary in width where someone is
**entering** data; where data is **displayed**, columns are a fixed width
and the justification is uniform.

- Displayed data is a `DataTable` or rows of `ds-cols`. Both declare their
  column widths, so a column starts at the same place whoever is on the
  list, whichever filter is on, and from one tab to the next. Everything is
  set from the left: headings, numbers, money and statuses included. Don't
  push a status or a date to the right edge with `justify-between`; that
  starts it wherever the words happen to end. (A section's own heading and
  its button still sit at either end of their line.)
- Pick a width from `COL` by the kind of value, so a date is as wide in
  every table. Leave one column without a width to take what's left.
- Where the columns don't fit, a `DataTable` turns each row into a card
  naming its values, measured on the panel rather than the window. Turn
  that off (`stack={false}`) for a grid of figures or marks.
- Forms may size their columns to what's in them, a grid question and the
  permissions grid included.
- A page that is one document or one form (a note being written, an
  assessment, an intake, an export) is `ds-centered`.

`packages/api/test/web-layout.test.ts` fails on a `<table>` or a
`ds-display` title written outside the shared components, unless it is
named there with a reason.

## Section titles

A section title names what the section holds; it isn't a sentence about it
(Cameron, 2026-12-26). "Expiring Authorizations", not "Ending within 30
days — ask for a renewal". A limit or an instruction goes on a muted line
under the title. Each main word is capitalized ("Clients with Findings");
page titles, tabs, buttons and field labels capitalize the first word only.
A title that comes from a label, such as a settings list, goes through
`sectionTitle()` in `lib/labels.ts`. Titles NMBM write themselves (form
sections, programs) are shown as written.

## Dates

Every date on screen goes through `components/dates.tsx`, which writes it
one way, `2026-11-18` (the design system's own sample), in IBM Plex Mono.
`DateText` is for a value that is already a day (a date of service, a lease
end); `Timestamp` is for an instant (when a note was written) and shows the
Long Beach day it fell on, with `withTime` for audit lines. For a date
inside a string, such as a `title`, use `formatDay()`.

Two things this replaced, both wrong in the evening: `toLocaleDateString()`
used the browser's zone and its own format (`9/25/2026`), and
`iso.slice(0, 10)` took the UTC day, so anything after 4pm (5pm in summer)
read as tomorrow. A form's default "today" is `todayInOrg()` for the same
reason. The one exception is a participant's link expiry, written
"Wed, Nov 25" because it is read out to them.

## Navigation

Navigation runs down the left side (`components/app-shell.tsx`). It is the
window's height and sticky, and its links scroll inside it on a short
window, so Sign out stays in view. "Collapse" folds it to a rail of icons
(`components/nav-icons.tsx`), and the choice is kept per browser like the
theme. Below 768px it is a drawer opened from a bar at the top. Review
queues and admin pages are labeled groups. The person's name opens a
panel with the theme picker. Sign out is never inside a panel.

"Find a client" sits above the links, and in the phone's top bar. It opens
a dialog (`components/find-client.tsx`) with the search and the last five
clients opened. The browser keeps only their record ids, per staff account
(`lib/recent-clients.ts`); names come from the server each time.

The design system's AppShell is a top bar, so the sidebar reuses its parts
(logo, product name, nav link and active colors, name and roles) laid out
in a column. The panel is built from the system's tokens, because the
system doesn't define a dropdown yet.

## The client record

The record has tabs (`components/tabs.tsx`): Overview, Care plan, Housing,
Forms & documents, Referrals & programs, and Case. The open tab is in the
URL (`?tab=housing`), so a link can open the record on the tab its work is
on, as the Housing queue and the dashboard's care-plan rows do. Every tab
stays mounted, so a half-written note survives switching tabs. Inside a
tab, sections sit in two columns when the record is at least 860px wide.
That is measured on the record itself (a container query), not the
window, because the sidebar takes a different share when collapsed.
Long lists (contacts, housing work) show the latest 10 with a button for
the rest (`components/show-more.tsx`).

"Add a note" is in the record's header, above the tabs, so it is there on
every tab. A note put down unsaved goes back to the page it was started
from (the tab, or Today); a saved one goes to the record's overview.

Phone numbers, email addresses and street addresses are links
(`components/contact-links.tsx`). "Get directions" opens Google Maps with
the street address only, and only when pressed: no name, no unit or shelter
line, and no referrer.

## Themes

`data-theme` on `<html>` picks light, dark or high contrast.
`lib/theme.ts` reads the person's choice from `localStorage` before the
first render, so there is no flash of the wrong theme, and it falls back
to light when storage is unavailable. The choice is per browser, not
per account. Print always uses the light colors, and the logo is forced
to the black version on paper.

## Load order

Tailwind's preflight resets `button` and `input`, so it must load
*before* the component classes, and Tailwind's utilities *after* them
so `mt-4` still wins over a component's margin. That is why `theme.css`
imports `tailwind-base.css`, then `components.css`, then
`tailwind-utilities.css`, instead of putting the three `@tailwind`
lines together.

## Typefaces

Public Sans (interface), Source Serif 4 (people's names, page titles,
their own words) and IBM Plex Mono (IDs, dates, figures) are served from
`public/fonts/`, not a font CDN, so a participant's record page makes no
request to a third party. All three are under the SIL Open Font License.

## The logo

`public/branding/` holds the black-on-white and gold-on-black marks at
96, 256 and 640 pixels, downscaled from the design system's logo files.
`BrandMark` serves the black one in light and high contrast and the gold
one in dark. The 96px black mark is the favicon. The printable
participation record goes to a probation officer or a court, so print it
after any change to the logo.

## Motion

`packages/web/src/design/motion.css` holds every animation and transition
the app adds, with its timing tokens (`--motion-1..3`, `--ease-out`,
`--ease-pop`). Pages rise in block by block as they mount, the side rail
folds by animating its grid column, the lit page and the open tab are one
marker each that glides (`components/sliding-indicator.tsx`), and buttons
press. A page waiting on data shows `<PageLoading />`, not "Loading…".
Under "reduce motion" all of it stops and nothing stays hidden. Entrances
use fill-mode `backwards` only, so no transform is left on a page block
afterwards to trap a fixed or sticky child.
