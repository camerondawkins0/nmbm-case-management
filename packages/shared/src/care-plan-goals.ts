import { z } from "zod";

// The care plan is the overall picture of what a client needs; goals are
// the specific things being worked on under it, each tagged with one of
// NMBM's goal categories (Settings) so the plan reads at a glance. A
// contact note can say which goal it was for, optionally.

// How a goal ended. A person decides this when they close it; whether a
// goal is past its target date is derived, never stored.
export const GOAL_OUTCOMES = ["met", "partly_met", "not_met", "no_longer_needed"] as const;
export type GoalOutcome = (typeof GOAL_OUTCOMES)[number];
export const GOAL_OUTCOME_LABELS: Record<GoalOutcome, string> = {
  met: "Met",
  partly_met: "Partly met",
  not_met: "Not met",
  no_longer_needed: "No longer needed",
};

const title = z.string().trim().min(1, "Say what the goal is").max(200, "Keep the goal under 200 characters");
const detail = z.string().trim().max(2000, "Keep the steps under 2,000 characters").nullish();
// Optional, like a note's service: the form asks for one once NMBM has
// listed categories, and an organization with none can still add goals.
const categoryId = z.string().uuid().nullish();
const targetDate = z.string().date().nullish();

export const goalCreateSchema = z.object({ title, detail, categoryId, targetDate });
export type GoalCreate = z.infer<typeof goalCreateSchema>;

export const goalUpdateSchema = z
  .object({ title: title.optional(), detail, categoryId, targetDate })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");
export type GoalUpdate = z.infer<typeof goalUpdateSchema>;

export const goalCloseSchema = z.object({
  outcome: z.enum(GOAL_OUTCOMES),
  note: z.string().trim().max(2000, "Keep the note under 2,000 characters").nullish(),
});
export type GoalClose = z.infer<typeof goalCloseSchema>;

// Voiding is for a goal added by mistake, so it says why; nothing is deleted.
export const goalVoidSchema = z.object({
  reason: z.string().trim().min(1, "Say why the goal is being voided").max(500, "Keep the reason under 500 characters"),
});
export type GoalVoid = z.infer<typeof goalVoidSchema>;
