import { randomUUID } from "node:crypto";
import { INTAKE_CORE_FIELDS, type IntakeItemInput } from "@nmbm/shared";

// A starting point for "New intake form → start from the example": one
// of everything the builder can do, so an administrator can see each
// kind of item and rule working before writing NMBM's own. It's a draft
// until somebody publishes it, and the consent wording is placeholder
// text that says so — NMBM's approved consent language replaces it.
export function exampleIntakeItems(): IntakeItemInput[] {
  const id = () => randomUUID();
  const opt = (label: string) => ({ value: randomUUID().slice(0, 8), label });

  const language = { id: id(), other: opt("Another language") };
  const stayTonight = id();
  const ssCard = id();
  const release = id();

  const items: Omit<IntakeItemInput, "signature">[] = [
    { stableId: id(), kind: "section", title: "About you", required: false, options: [] },
    {
      stableId: id(),
      kind: "info",
      title: "Before you begin",
      body: "Let the participant know this takes about ten minutes, and that they can skip any question they'd rather not answer unless it's marked required.",
      required: false,
      options: [],
    },
    { stableId: id(), kind: "question", questionType: "short_text", title: "Name you'd like us to use", required: false, options: [] },
    {
      stableId: language.id,
      kind: "question",
      questionType: "single_choice",
      title: "Preferred language",
      required: true,
      options: [opt("English"), opt("Spanish"), language.other],
    },
    {
      stableId: id(),
      kind: "question",
      questionType: "short_text",
      title: "Which language?",
      required: true,
      options: [],
      showIf: { mode: "all", conditions: [{ questionId: language.id, op: "eq", value: language.other.value }] },
    },
    {
      stableId: stayTonight,
      kind: "question",
      questionType: "yes_no",
      title: "Do you have a safe place to stay tonight?",
      required: true,
      options: [],
    },

    // Skipped entirely for somebody who is housed.
    {
      stableId: id(),
      kind: "section",
      title: "Housing",
      required: false,
      options: [],
      showIf: { mode: "all", conditions: [{ questionId: stayTonight, op: "eq", value: "no" }] },
    },
    {
      stableId: id(),
      kind: "question",
      questionType: "single_choice",
      title: "Where did you sleep last night?",
      required: true,
      options: [opt("Outside"), opt("In a vehicle"), opt("Shelter"), opt("With friends or family"), opt("Somewhere else")],
    },
    {
      stableId: id(),
      kind: "question",
      questionType: "single_choice",
      title: "How long have you been without a place to stay?",
      required: false,
      options: [opt("Less than a month"), opt("1 to 12 months"), opt("More than a year")],
    },

    { stableId: id(), kind: "section", title: "Identification", required: false, options: [] },
    {
      stableId: id(),
      kind: "document",
      title: "Driver's license or state ID",
      body: "A photo of the front and back.",
      required: false,
      options: [],
    },
    {
      stableId: id(),
      kind: "document",
      title: "Medi-Cal card",
      required: false,
      options: [],
      showIf: { mode: "all", conditions: [{ questionId: INTAKE_CORE_FIELDS.payer, op: "eq", value: "medi_cal" }] },
    },
    { stableId: ssCard, kind: "question", questionType: "yes_no", title: "Do you have your Social Security card with you?", required: false, options: [] },
    {
      stableId: id(),
      kind: "document",
      title: "Social Security card",
      required: true,
      options: [],
      showIf: { mode: "all", conditions: [{ questionId: ssCard, op: "eq", value: "yes" }] },
    },

    // Only for somebody under 18 on the enrollment date.
    {
      stableId: id(),
      kind: "section",
      title: "Parent or guardian",
      required: false,
      options: [],
      showIf: { mode: "all", conditions: [{ questionId: INTAKE_CORE_FIELDS.age, op: "lt", value: 18 }] },
    },
    { stableId: id(), kind: "question", questionType: "short_text", title: "Parent or guardian's full name", required: true, options: [] },
    {
      stableId: id(),
      kind: "consent",
      consentType: "general_services",
      title: "Parent or guardian consent to services",
      body:
        "EXAMPLE WORDING — replace with NMBM's approved consent before publishing.\n\n" +
        "I am the parent or legal guardian of the participant named on this record. I consent to them receiving case management services from NMBM.\n\n" +
        "I understand I can withdraw this consent at any time by telling NMBM staff.",
      required: true,
      options: [],
    },

    { stableId: id(), kind: "section", title: "Consents", required: false, options: [] },
    {
      stableId: id(),
      kind: "consent",
      consentType: "general_services",
      title: "Consent to receive services",
      body:
        "EXAMPLE WORDING — replace with NMBM's approved consent before publishing.\n\n" +
        "I agree to receive case management services from NMBM. I understand that:\n" +
        "- Taking part is voluntary, and I can stop at any time.\n" +
        "- NMBM keeps a record of the services I receive, and keeps it private as the law requires.\n" +
        "- This consent lasts one year from my enrollment unless I withdraw it sooner.",
      required: true,
      options: [],
    },
    {
      stableId: release,
      kind: "consent",
      consentType: "release_of_information",
      title: "Authorization to release information",
      body:
        "EXAMPLE WORDING — replace with NMBM's approved release before publishing.\n\n" +
        "I authorize NMBM to share information about me with the agencies it refers me to, for the purpose of coordinating my care. I can withdraw this authorization in writing at any time; it doesn't undo sharing that has already happened.",
      required: false,
      options: [],
    },
    {
      stableId: id(),
      kind: "question",
      questionType: "long_text",
      title: "Is there anyone we may contact for you instead?",
      body: "Since the release wasn't signed, note who the participant is happy for us to speak with, if anyone.",
      required: false,
      options: [],
      showIf: { mode: "all", conditions: [{ questionId: release, op: "eq", value: "declined" }] },
    },
    {
      stableId: id(),
      kind: "consent",
      consentType: "photo_media",
      title: "Photo and media release",
      body:
        "EXAMPLE WORDING — replace with NMBM's approved release before publishing.\n\n" +
        "I agree that NMBM may use photos or video of me taken at its events in its newsletters and on its website. My name won't be used without asking me first.",
      required: false,
      options: [],
    },
  ];
  // Every example consent asks for a signature, typed or drawn as the
  // participant prefers: what most paper consents asked for.
  return items.map((item) => ({ ...item, signature: item.kind === "consent" ? "either" : "none" }));
}
