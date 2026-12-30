import { SERVICE_CONTACT_METHOD_LABELS } from "@nmbm/shared";
import type {
  AssessmentMode,
  EpisodeClosureReason,
  IncomingReferralCloseReason,
  IncomingReferralSource,
  Payer,
  QuestionType,
  RecordExportPurpose,
  ServiceContactMethod,
} from "@nmbm/shared";

// Shared so the close form, the closed list and the episode history
// can't describe the same exit three different ways.
export const CLOSURE_REASON_LABELS: Record<EpisodeClosureReason, string> = {
  completed: "Completed services",
  no_contact: "Unable to contact",
  participant_declined: "Declined services",
  moved: "Moved out of area",
  other: "Other",
};

// One list, shared with the server's exports.
export { PAYER_LABELS } from "@nmbm/shared";

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  short_text: "Short answer",
  long_text: "Paragraph",
  single_choice: "Pick one",
  multi_choice: "Pick any",
  yes_no: "Yes / no",
  date: "Date",
  number: "Number",
  dropdown: "Dropdown",
  rating_scale: "Rating scale",
  rating_grid: "Rating scale grid",
  checkbox_grid: "Checkbox grid",
};

// The order the builders offer them in: like with like, rather than the
// order they were added to the database.
export const QUESTION_TYPE_ORDER: QuestionType[] = [
  "short_text",
  "long_text",
  "single_choice",
  "dropdown",
  "multi_choice",
  "yes_no",
  "rating_scale",
  "rating_grid",
  "checkbox_grid",
  "date",
  "number",
];

export const ASSESSMENT_MODE_LABELS: Record<AssessmentMode, string> = {
  with_staff: "With staff",
  from_paper: "From a paper copy",
  self: "Filled in by the participant",
};

export const PAYER_OPTIONS: { value: Payer; label: string }[] = [
  { value: "medi_cal", label: "Medi-Cal" },
  { value: "medicare", label: "Medicare" },
  { value: "molina", label: "Molina" },
  { value: "kaiser", label: "Kaiser" },
  { value: "blue_shield", label: "Blue Shield" },
  { value: "la_health_net", label: "LA Health Net" },
  { value: "self_pay", label: "Self-pay" },
];

export const REFERRAL_SOURCE_LABELS: Record<IncomingReferralSource, string> = {
  health_plan: "Health plan",
  hospital: "Hospital",
  clinic: "Clinic",
  court_probation: "Court or probation",
  community_org: "Community organization",
  self: "Self-referral",
  other: "Other",
};

export const REFERRAL_CLOSE_LABELS: Record<IncomingReferralCloseReason, string> = {
  declined: "Declined services",
  unable_to_reach: "Couldn't reach them",
  not_eligible: "Not eligible",
  referred_elsewhere: "Referred elsewhere",
  duplicate: "Duplicate of another referral",
  entered_in_error: "Entered in error",
};

export const EXPORT_PURPOSE_LABELS: Record<RecordExportPurpose, string> = {
  participant_request: "The participant asked for their record",
  legal_request: "Court order, subpoena or other legal request",
  transfer_of_care: "Transfer of care to another provider",
  funder_audit: "Funder or contract audit",
  other: "Other",
};


// Section titles capitalize each main word; labels don't, and a few titles
// are a label (a settings list, a limit, a report's subject). Titled here
// rather than in the label, which is also written into messages and the
// audit log.
const MINOR_WORDS = new Set(["a", "an", "and", "by", "for", "from", "in", "of", "on", "or", "per", "the", "to", "with"]);
export const sectionTitle = (label: string) =>
  label
    .split(" ")
    .map((word, i) => (i > 0 && MINOR_WORDS.has(word) ? word : word.replace(/^(\(?)([a-z])/, (_, open, first) => open + first.toUpperCase())))
    .join(" ");

// How long housing work took and how it was done, for a note that is some.
export function workWords(n: { workMinutes: number | null; workMethod: ServiceContactMethod | null }) {
  if (n.workMinutes === null || n.workMethod === null) return null;
  // On their behalf is already said, as what came of the contact.
  return n.workMethod === "collateral" ? `${n.workMinutes} minutes` : `${n.workMinutes} minutes, ${SERVICE_CONTACT_METHOD_LABELS[n.workMethod].toLowerCase()}`;
}
