import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Where data is shown, its columns are a fixed width and set from the left;
// only a form someone is filling in may size its columns to what is in them
// (Cameron, 2026-12-21). And a page's title, its buttons and the line under
// it are in the same place on every page.
//
// Both hold because there is one component for each. A page that writes its
// own <table> or its own title looks right on the day, with that day's rows
// in it, and drifts from the others after: that is how the app came to have
// three styles of table and thirty-odd headers. So this reads the source,
// as routes-authorized does, and a new one fails until it uses the
// component or is named here with the reason it doesn't.
const webSrc = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "src");

const OWN_TABLE = new Map<string, string>([
  ["components/data-table.tsx", "the component itself"],
  ["components/question-field.tsx", "a grid question: somebody is filling it in"],
  ["pages/admin/permissions-page.tsx", "the grid of roles and permissions: ticked and unticked, so a form"],
]);

const OWN_TITLE = new Map<string, string>([
  ["components/page-header.tsx", "the component itself"],
  ["pages/record-export-page.tsx", "the title of the printed document; the page's own is a PageHeader"],
  ["pages/login-page.tsx", "nobody is signed in: one card on an empty page"],
  ["pages/kiosk-page.tsx", "the participant's screen, with none of the staff app around it"],
  ["pages/self-serve-page.tsx", "the participant's own link, with none of the staff app around it"],
  ["pages/partner-referral-page.tsx", "the partner's public form, with none of the staff app around it"],
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return entry.endsWith(".tsx") ? [full] : [];
  });
}

const files = sourceFiles(webSrc).map((full) => ({
  name: relative(webSrc, full).split("\\").join("/"),
  text: readFileSync(full, "utf8"),
}));
const using = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.name);

describe("the web app's layout rules", () => {
  it("shows every table of data through DataTable, which fixes its columns", () => {
    expect(using(/<table[\s>]/).filter((name) => !OWN_TABLE.has(name))).toEqual([]);
  });

  it("titles every staff page through PageHeader", () => {
    expect(using(/\bds-display\b/).filter((name) => !OWN_TITLE.has(name))).toEqual([]);
  });

  it("names no exception that has stopped being one", () => {
    const tables = using(/<table[\s>]/);
    const titles = using(/\bds-display\b/);
    expect([...OWN_TABLE.keys()].filter((name) => !tables.includes(name))).toEqual([]);
    expect([...OWN_TITLE.keys()].filter((name) => !titles.includes(name))).toEqual([]);
  });
});
