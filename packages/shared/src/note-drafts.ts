import { z } from "zod";
import { answerValueSchema } from "./assessments.js";
import { CONTACT_RESULTS } from "./enums.js";

/* ------------------------------------------------------------------ *
 * A note while it's being written, saved as its author types (migration
 * 0052). It holds the form as it stands, finished or not: a blank date,
 * a clinical section with nothing in it yet, the text typed before the
 * template was changed. So this checks shape and size only. What a note
 * has to say is checked when it's saved as one.
 * ------------------------------------------------------------------ */

const id = z.string().max(64);
const text = z.string().max(50_000);
const picks = z.array(z.string().max(100)).max(50);

export const noteDraftContentSchema = z.object({
  templateId: id,
  contactResult: z.enum(CONTACT_RESULTS),
  serviceDate: z.string().max(10),
  serviceId: id,
  goalId: id,
  body: text,
  // The clinical form's fields as typed (SOAP, DAP, GIRP).
  clinical: z.object({
    sessionType: z.string().max(100),
    startTime: z.string().max(10),
    endTime: z.string().max(10),
    diagnosis: text,
    dangerTo: picks,
    progress: z.string().max(100),
    response: picks,
    changes: text,
    mentalStatus: z.record(z.string().max(100), picks),
    sections: z.record(z.string().max(100), text),
  }),
  // A built template's answers, by question.
  answers: z.record(z.string().max(64), answerValueSchema),
  // The contact itself, as typed. Not in drafts from before there was any.
  contact: z
    .object({
      time: z.string().max(10),
      method: z.string().max(20),
      activities: picks,
      attendees: text,
    })
    .optional(),
  // Housing work's own boxes. Optional: drafts from before them have none.
  workMinutes: z.string().max(10).optional(),
  workMethod: z.string().max(20).optional(),
  authorizationId: id.optional(),
});
export type NoteDraftContent = z.infer<typeof noteDraftContentSchema>;

// `revision` is the one the page last saved or loaded: 0 before the first
// save. A save from an older one is refused, as in the builders.
const revision = z.number().int().min(0);
export const noteDraftSaveSchema = z.object({ participantId: z.string().uuid(), content: noteDraftContentSchema, revision });
export const noteEditDraftSaveSchema = z.object({ content: noteDraftContentSchema, revision });

export const NOTE_DRAFT_STATUSES = ["draft", "submitted", "discarded"] as const;
export type NoteDraftStatus = (typeof NOTE_DRAFT_STATUSES)[number];
