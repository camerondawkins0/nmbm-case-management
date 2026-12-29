import type { Db } from "@nmbm/db";
import { episodes, noteDrafts, noteTemplates, participants } from "@nmbm/db";
import { and, desc, eq, exists, isNotNull, isNull, or } from "drizzle-orm";
import type { NoteDraftContent, NoteDraftStatus } from "@nmbm/shared";
import { draftChanged, notADraft } from "../../lib/draft-saves.js";
import { AppError, conflict, notFound } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import * as repository from "./repository.js";

/* ------------------------------------------------------------------ *
 * Notes while they're being written (migration 0052), saved as their
 * author types so a closed tab, a crash or the idle sign-out doesn't
 * lose them.
 *
 * A draft is its author's alone: every read here is by author, and no
 * supervisor, report or export reads the table. It isn't part of the
 * record, so it moves no clock and counts toward nothing until it's saved
 * as a note, when recordNote and editNote end it in the same transaction.
 *
 * Like the builders' drafts, a save names the revision it was made from,
 * so two tabs on one note can't quietly save over each other.
 * ------------------------------------------------------------------ */

type Draft = typeof noteDrafts.$inferSelect;

const stillOpen = and(isNull(noteDrafts.submittedAt), isNull(noteDrafts.discardedAt));
const statusOf = (d: Draft): NoteDraftStatus => (d.submittedAt ? "submitted" : d.discardedAt ? "discarded" : "draft");

function present(d: Draft) {
  return {
    id: d.id,
    participantId: d.participantId,
    noteId: d.noteId,
    status: statusOf(d),
    revision: d.revision,
    savedAt: d.savedAt,
    // Always its author's own; the page's autosave shares its shape with
    // the builders', where it can be somebody else's.
    savedByName: null,
    submittedNoteId: d.submittedNoteId,
    content: d.content,
  };
}

// The page is still open under one sign-in and the browser is now in
// another: filing it would put the first person's words in the second
// person's name.
const someoneElses = () =>
  new AppError(409, "not_your_draft", "Someone else started this note, so it can't be saved under your sign-in. Ask them to sign in and finish it.");

const ended = (d: Draft) =>
  notADraft(d.submittedAt ? "This has already been saved to the note" : "This draft was discarded");

async function lockById(tx: Db, id: string) {
  const [row] = await tx.select().from(noteDrafts).where(eq(noteDrafts.id, id)).for("update");
  return row;
}

async function openEditDraft(db: Db, noteId: string, authorId: string, { lock = false } = {}) {
  const query = db
    .select()
    .from(noteDrafts)
    .where(and(eq(noteDrafts.noteId, noteId), eq(noteDrafts.authorId, authorId), stillOpen));
  const [row] = await (lock ? query.for("update") : query);
  return row;
}

async function saveOver(tx: Db, draft: Draft, content: NoteDraftContent, sentRevision: number) {
  if (statusOf(draft) !== "draft") throw ended(draft);
  if (draft.revision !== sentRevision) throw draftChanged();
  const [row] = await tx
    .update(noteDrafts)
    .set({ content, revision: draft.revision + 1, savedAt: new Date() })
    .where(eq(noteDrafts.id, draft.id))
    .returning();
  return present(row!);
}

async function start(tx: Db, values: { id: string; authorId: string; participantId: string; noteId: string | null; content: NoteDraftContent }) {
  // Two first saves at once: one makes the row, the other is a clash.
  const [row] = await tx.insert(noteDrafts).values(values).onConflictDoNothing().returning();
  if (!row) throw draftChanged();
  // One line when it's started, not one a save; and nothing typed in it.
  await writeAudit(tx, { actorUserId: values.authorId, action: "note.draft_started", entityType: "note_draft", entityId: row.id });
  return present(row);
}

export async function saveNew(
  db: Db,
  id: string,
  authorId: string,
  sent: { participantId: string; content: NoteDraftContent; revision: number },
) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const draft = await lockById(tx, id);
    if (draft) {
      if (draft.authorId !== authorId) throw someoneElses();
      if (draft.noteId || draft.participantId !== sent.participantId) throw notFound("Draft not found");
      return saveOver(tx, draft, sent.content, sent.revision);
    }
    if (sent.revision !== 0) throw notFound("Draft not found");
    if (!(await repository.openEpisodeFor(tx, sent.participantId))) {
      throw conflict("This participant has no open episode, so a note can't be started");
    }
    return start(tx, { id, authorId, participantId: sent.participantId, noteId: null, content: sent.content });
  });
}

export async function saveEdit(
  db: Db,
  note: { id: string; authorId: string; participantId: string },
  authorId: string,
  sent: { content: NoteDraftContent; revision: number },
  newId: string,
) {
  if (note.authorId !== authorId) throw conflict("Only the author can edit this note");
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const draft = await openEditDraft(tx, note.id, authorId, { lock: true });
    if (draft) return saveOver(tx, draft, sent.content, sent.revision);
    // This page has saved before, so its draft has since ended.
    if (sent.revision !== 0) throw notADraft("These changes were already saved or discarded");
    return start(tx, { id: newId, authorId, participantId: note.participantId, noteId: note.id, content: sent.content });
  });
}

// Its author's, whatever became of it: a page reopened on a draft since
// saved as a note says so. Anybody else's is a draft that doesn't exist.
export async function getDraft(db: Db, id: string, authorId: string) {
  const [row] = await db.select().from(noteDrafts).where(and(eq(noteDrafts.id, id), eq(noteDrafts.authorId, authorId)));
  if (!row) throw notFound("Draft not found");
  return present(row);
}

export async function getEditDraft(db: Db, noteId: string, authorId: string) {
  const row = await openEditDraft(db, noteId, authorId);
  return row ? present(row) : null;
}

export async function discard(db: Db, id: string, authorId: string) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const draft = await lockById(tx, id);
    if (!draft || draft.authorId !== authorId) throw notFound("Draft not found");
    if (draft.submittedAt) throw ended(draft);
    // Kept, like everything else (M30); no page offers it again.
    if (!draft.discardedAt) {
      await tx.update(noteDrafts).set({ discardedAt: new Date() }).where(eq(noteDrafts.id, id));
      await writeAudit(tx, { actorUserId: authorId, action: "note.draft_discarded", entityType: "note_draft", entityId: id });
    }
    return { ok: true };
  });
}

// The draft a new note is being filed from, held until the note is in.
// None is fine: a short note can be saved before its first autosave. One
// that already became a note is the same note sent twice.
export async function claimForNote(tx: Db, draftId: string, authorId: string, participantId: string) {
  const draft = await lockById(tx, draftId);
  if (!draft) return null;
  if (draft.authorId !== authorId) throw someoneElses();
  if (draft.noteId || draft.participantId !== participantId) throw notFound("Draft not found");
  if (draft.submittedAt) {
    throw new AppError(409, "draft_submitted", "This note was already saved. Open the client's record to see it.");
  }
  // Discarded in another tab, then saved from this one: the save is the
  // later word, and the draft stays discarded.
  return draft.discardedAt ? null : draft.id;
}

export async function endWithNote(tx: Db, draftId: string, noteId: string) {
  await tx.update(noteDrafts).set({ submittedAt: new Date(), submittedNoteId: noteId }).where(eq(noteDrafts.id, draftId));
}

// Saving changes to a note ends whatever was autosaved of them.
export async function endEditDraft(tx: Db, noteId: string, authorId: string) {
  await tx
    .update(noteDrafts)
    .set({ submittedAt: new Date(), submittedNoteId: noteId })
    .where(and(eq(noteDrafts.noteId, noteId), eq(noteDrafts.authorId, authorId), stillOpen));
}

// Enough of what was typed to tell two unfinished notes apart.
const EXCERPT = 200;
function excerpt(c: NoteDraftContent) {
  const typed = [c.body, ...Object.values(c.clinical.sections)].map((t) => t.trim()).find(Boolean) ?? "";
  return typed.length > EXCERPT ? `${typed.slice(0, EXCERPT)}…` : typed;
}

// The author's unfinished notes, on clients they can still write on. One
// for a client since handed on stays in the table, and comes back if the
// client does. A new note needs an open stay to go on.
export async function listOpen(db: Db, authorId: string, writable: Set<string> | "all", participantId?: string) {
  const rows = await db
    .select({ draft: noteDrafts, firstName: participants.firstName, lastName: participants.lastName })
    .from(noteDrafts)
    .innerJoin(participants, eq(participants.id, noteDrafts.participantId))
    .where(
      and(
        eq(noteDrafts.authorId, authorId),
        stillOpen,
        participantId ? eq(noteDrafts.participantId, participantId) : undefined,
        or(
          isNotNull(noteDrafts.noteId),
          exists(
            db
              .select({ id: episodes.id })
              .from(episodes)
              .where(and(eq(episodes.participantId, participants.id), eq(episodes.status, "open"))),
          ),
        ),
      ),
    )
    .orderBy(desc(noteDrafts.savedAt));
  const names = new Map((await db.select({ id: noteTemplates.id, name: noteTemplates.name }).from(noteTemplates)).map((t) => [t.id, t.name]));
  return rows
    .filter((r) => writable === "all" || writable.has(r.draft.participantId))
    .map(({ draft, firstName, lastName }) => ({
      id: draft.id,
      noteId: draft.noteId,
      participantId: draft.participantId,
      firstName,
      lastName,
      savedAt: draft.savedAt,
      serviceDate: draft.content.serviceDate,
      contactResult: draft.content.contactResult,
      templateName: names.get(draft.content.templateId) ?? null,
      excerpt: excerpt(draft.content),
    }));
}
