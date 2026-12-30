import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api.js";
import type { UnfinishedNote } from "../lib/types.js";
import { DateText, Timestamp } from "./dates.js";
import { draftHref } from "./note-form.js";

// Notes the signed-in person started and hasn't saved: on Today for all
// their clients, and on a client's record above the contact history. Shown
// as unfinished every time, never as part of that history, because nobody
// else can see them and they count toward nothing.

// Changes to a submitted note carry on from the note's own page.
export const unfinishedHref = (note: UnfinishedNote) =>
  note.noteId ? `/notes/${note.noteId}` : draftHref(note.participantId, note.id);

// Which one it is: what it's for, and how it starts.
export function UnfinishedNoteText({ note }: { note: UnfinishedNote }) {
  return (
    <>
      <p className="mt-1 text-xs text-ds-secondary">
        {note.noteId ? "Changes to a saved note" : "New note"}
        {note.templateName && ` · ${note.templateName}`}
        {note.serviceDate && (
          <>
            {" "}
            · <DateText value={note.serviceDate} />
          </>
        )}
        {note.contactResult === "no_contact" && " · could not reach"}
        {note.contactResult === "on_behalf" && " · on their behalf"}
      </p>
      {note.excerpt && <p className="mt-1 line-clamp-2 text-xs text-ds-muted">{note.excerpt}</p>}
    </>
  );
}

export function UnfinishedNotes({ participantId }: { participantId: string }) {
  const [notes, setNotes] = useState<UnfinishedNote[]>([]);
  useEffect(() => {
    let live = true;
    api<UnfinishedNote[]>(`/api/note-drafts?participantId=${participantId}`)
      .then((n) => live && setNotes(n))
      // The history below matters more than this list failing to load.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [participantId]);
  if (notes.length === 0) return null;
  return (
    <section aria-label="Unfinished notes" className="nmbm-alert nmbm-alert--warn mt-2">
      <div className="nmbm-alert__body">
        <p className="font-medium">
          {notes.length === 1 ? "You have an unfinished note" : `You have ${notes.length} unfinished notes`}. Only you can see{" "}
          {notes.length === 1 ? "it" : "them"}.
        </p>
        <ul className="mt-1 flex flex-col gap-2">
          {notes.map((note) => (
            <li key={note.id}>
              <Link to={unfinishedHref(note)} className="ds-link text-sm">
                Continue writing
              </Link>{" "}
              <span className="text-xs">
                last typed <Timestamp at={note.savedAt} withTime />
              </span>
              <UnfinishedNoteText note={note} />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
