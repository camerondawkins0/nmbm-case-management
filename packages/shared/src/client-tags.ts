import { z } from "zod";

// A client tag says what a client is served under: a funding contract or
// a funded program ("CalAIM ECM", "Probation contract"). The tags
// themselves are a Settings list (CONFIG_LISTS.client_tags); this is a
// tag on one client. Not the classes on the Programs page, which are
// cohorts people attend.
//
// Contracts have terms, so a tag can carry the days it starts and ends,
// both optional. Whether it is current is worked out from those days and
// today, never stored (CLAUDE.md rule 9): a tag whose contract ended last
// month stops showing as current without anyone touching it.

export const CLIENT_TAG_STATES = ["current", "upcoming", "ended"] as const;
export type ClientTagState = (typeof CLIENT_TAG_STATES)[number];
export const CLIENT_TAG_STATE_LABELS: Record<ClientTagState, string> = {
  current: "Current",
  upcoming: "Upcoming",
  ended: "Ended",
};

// Both days count: a tag ending on the 31st is still current on the 31st.
// Dates are YYYY-MM-DD, so they compare as strings.
export function clientTagState(tag: { startsOn: string | null; endsOn: string | null }, today: string): ClientTagState {
  if (tag.startsOn && tag.startsOn > today) return "upcoming";
  if (tag.endsOn && tag.endsOn < today) return "ended";
  return "current";
}

// A blank date box arrives as "", which means "no date".
const blankToNull = (v: unknown) => (v === "" ? null : v);
const day = z.preprocess(blankToNull, z.string().date("Enter a date").nullish());

const inOrder = (v: { startsOn?: string | null; endsOn?: string | null }) => !v.startsOn || !v.endsOn || v.endsOn >= v.startsOn;
const ORDER_MESSAGE = { message: "The end date can't be before the start date", path: ["endsOn"] };

export const clientTagAddSchema = z
  .object({ tagId: z.string().uuid("Choose a tag"), startsOn: day, endsOn: day })
  .refine(inOrder, ORDER_MESSAGE);
export type ClientTagAdd = z.infer<typeof clientTagAddSchema>;

// Only the days change. A different tag is a different fact about the
// client: remove this one and add that.
export const clientTagUpdateSchema = z
  .object({ startsOn: day, endsOn: day })
  .refine((v) => v.startsOn !== undefined || v.endsOn !== undefined, "Nothing to change")
  .refine(inOrder, ORDER_MESSAGE);
export type ClientTagUpdate = z.infer<typeof clientTagUpdateSchema>;
