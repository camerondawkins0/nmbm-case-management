-- A note while it's being written, saved as its author types, so a closed
-- tab, a crash or the idle sign-out doesn't lose it. A draft is its
-- author's alone and isn't part of the record: nothing counts it, reviews
-- it, bills it or exports it until the author saves it as a note.
CREATE TABLE "note_drafts" (
  -- Chosen by the page when the note is opened, so the first save and
  -- every later one are the same request.
  "id" uuid PRIMARY KEY,
  "author_id" uuid NOT NULL REFERENCES "users"("id"),
  "participant_id" uuid NOT NULL REFERENCES "participants"("id"),
  -- The submitted note being changed; null for a new one.
  "note_id" uuid REFERENCES "notes"("id"),
  -- What the form held, finished or not (noteDraftContentSchema).
  "content" jsonb NOT NULL,
  "revision" integer NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "saved_at" timestamptz NOT NULL DEFAULT now(),
  -- How it ended: the note it became, or thrown away. Neither while it's
  -- still being written.
  "submitted_at" timestamptz,
  "submitted_note_id" uuid REFERENCES "notes"("id"),
  "discarded_at" timestamptz,
  CONSTRAINT "note_drafts_submitted" CHECK (("submitted_at" IS NULL) = ("submitted_note_id" IS NULL)),
  CONSTRAINT "note_drafts_one_end" CHECK ("submitted_at" IS NULL OR "discarded_at" IS NULL)
);
-- One set of unfinished changes to a note. A client can have several
-- unfinished new notes: two contacts in a day are two notes.
CREATE UNIQUE INDEX "note_drafts_one_open_edit" ON "note_drafts" ("note_id", "author_id")
  WHERE "note_id" IS NOT NULL AND "submitted_at" IS NULL AND "discarded_at" IS NULL;
CREATE INDEX "note_drafts_open" ON "note_drafts" ("author_id")
  WHERE "submitted_at" IS NULL AND "discarded_at" IS NULL;
