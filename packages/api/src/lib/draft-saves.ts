import type { Db } from "@nmbm/db";
import { assessmentFormVersions, intakeFormVersions, noteTemplateVersions } from "@nmbm/db";
import { and, eq } from "drizzle-orm";
import { AppError, notFound } from "../plugins/errors.js";

/* ------------------------------------------------------------------ *
 * Saving a builder's draft: the forms, the intake forms and the note
 * templates (migration 0042). The builders save as the administrator
 * types, so a save is no longer a decision somebody made; it happens
 * every few seconds, from every tab that has the draft open.
 *
 * Two things follow. A save has to know it's not overwriting a save it
 * never saw — that's the revision. And the audit log can't take a line
 * per keystroke pause, so a run of saves by one person counts once.
 * ------------------------------------------------------------------ */

// A run of one person's saves with no gap longer than this is one
// sitting at the builder, and one line in the audit log. Somebody else
// saving in between starts a new line whatever the gap: who changed a
// draft is the point of the line.
export const DRAFT_SAVE_AUDIT_GAP_MS = 30 * 60 * 1000;

// The three version tables have the same columns this needs. Drizzle
// can't type a query over a union of tables, so it's named as one of
// them; every column used here exists on all three.
type VersionTable = typeof assessmentFormVersions | typeof intakeFormVersions | typeof noteTemplateVersions;
const asOne = (t: VersionTable) => t as typeof assessmentFormVersions;

// The builders tell this apart from other refusals: it's the one where
// the page offers to load the other copy or keep its own.
export const draftChanged = () =>
  new AppError(409, "draft_changed", "This draft was saved somewhere else after you opened it, so your changes weren't saved over it");

// Saving or publishing a version that's already published. Its own code
// so a builder that was open when another tab published can say so,
// rather than showing a generic refusal.
export const notADraft = (message: string) => new AppError(409, "not_a_draft", message);

export type ClaimedDraft = { versionNumber: number; revision: number; audit: boolean };

// Takes the draft for one save: locks its row for the rest of the
// transaction, checks it's still a draft and still at the revision the
// caller saw, and moves it on by one. Two saves at once queue on the
// lock, and the second finds the revision moved and is refused.
export async function claimDraft(
  tx: Db,
  table: VersionTable,
  versionId: string,
  actorId: string,
  sentRevision: number | undefined,
  words: { notFound: string; published: string },
): Promise<ClaimedDraft> {
  const t = asOne(table);
  const [row] = await tx
    .select({ status: t.status, versionNumber: t.versionNumber, revision: t.revision, savedAt: t.savedAt, savedById: t.savedById })
    .from(t)
    .where(eq(t.id, versionId))
    .for("update");
  if (!row) throw notFound(words.notFound);
  if (row.status !== "draft") throw notADraft(words.published);
  // No revision sent: a page from before autosave, which saved over
  // whatever was there. It still can, until it's reloaded.
  if (sentRevision !== undefined && sentRevision !== row.revision) throw draftChanged();

  const now = new Date();
  const [saved] = await tx
    .update(t)
    .set({ revision: row.revision + 1, savedAt: now, savedById: actorId })
    .where(eq(t.id, versionId))
    .returning({ revision: t.revision });
  const sameSitting =
    row.savedById === actorId && row.savedAt !== null && now.getTime() - row.savedAt.getTime() <= DRAFT_SAVE_AUDIT_GAP_MS;
  return { versionNumber: row.versionNumber, revision: saved.revision, audit: !sameSitting };
}

// Publishing: what's published must be the draft the publisher was
// looking at. A save that lands between their last look and the click
// would otherwise go live unseen.
export function checkPublishRevision(version: { revision: number }, sentRevision: number | undefined) {
  if (sentRevision !== undefined && sentRevision !== version.revision) throw draftChanged();
}

// The publish itself, pinned to the revision the checks were run on: a
// save in between means the checks looked at something else.
export async function markPublished(tx: Db, table: VersionTable, versionId: string, revision: number, actorId: string) {
  const t = asOne(table);
  const [published] = await tx
    .update(t)
    .set({ status: "published", publishedAt: new Date(), publishedById: actorId })
    .where(and(eq(t.id, versionId), eq(t.status, "draft"), eq(t.revision, revision)))
    .returning();
  if (published) return published;
  const [now] = await tx.select({ status: t.status }).from(t).where(eq(t.id, versionId));
  if (now?.status === "published") throw notADraft("This version was published a moment ago");
  throw draftChanged();
}
