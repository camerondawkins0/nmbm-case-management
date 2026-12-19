import { z } from "zod";
import {
  GRID_MAX_SUBQUESTIONS,
  QUESTION_TYPES,
  YES_NO_OPTIONS,
  answerProblem,
  answerText,
  answerValueSchema,
  choiceSetupProblems,
  gridRuleProblem,
  isAnswered,
  requiredAnswered,
  questionOptionSchema,
  ruleHolds,
  showIfSchema,
  draftRevisionSchema,
  type AnswerValue,
  type Answers,
  type QuestionOption,
  type QuestionType,
} from "./assessments.js";
import { CONSENT_TYPES, PAYERS, PAYER_LABELS, type ConsentType } from "./enums.js";
import { DOCUMENT_CONTENT_TYPES, DOCUMENT_MAX_BYTES } from "./documents.js";

/* ------------------------------------------------------------------ *
 * The intake form (Cameron, 2026-12-08: NMBM asked to skip sections or
 * reveal questions depending on a participant's answers at intake).
 *
 * Its own module, beside the forms on a record rather than one of them:
 * intake happens before there is a record, it collects ID and the
 * informed consents, and admitting from it opens the episode. It uses
 * the forms' show-if engine, so a rule means the same thing in both.
 *
 * An intake form is a list of items in order. A section heading starts
 * a section and, with a rule on it, skips the whole section. A question
 * is any of the forms' question types. A document asks for an upload
 * (a driver's license, an ID card) that lands in the record's documents.
 * A consent is informed-consent text the participant agrees to or
 * declines; agreeing records a consent form on the record. Information
 * is text read out or shown, with nothing to answer.
 *
 * The fixed admission fields (name, date of birth, enrollment date,
 * health plan, case manager) stay where they are, above the form: the
 * duplicate check, the episode and the caseload are built on them.
 * ------------------------------------------------------------------ */

export const INTAKE_ITEM_KINDS = ["section", "question", "document", "consent", "info"] as const;
export type IntakeItemKind = (typeof INTAKE_ITEM_KINDS)[number];

// A consent's answer. Stored like a choice so a rule can follow it ("if
// they decline the release, ask who we may contact instead").
export const CONSENT_ANSWER_OPTIONS: QuestionOption[] = [
  { value: "agreed", label: "Agrees" },
  { value: "declined", label: "Declines" },
];

// More than one file for one item: the front and back of a card, or a
// few pages of a letter.
export const INTAKE_MAX_FILES_PER_ITEM = 5;

// What a consent asks for beside agreeing (Cameron, 2026-12-09: "both
// types of signatures"). "either" lets the participant choose: some
// would rather type their name than draw with a finger on glass.
export const INTAKE_SIGNATURE_OPTIONS = ["none", "typed", "drawn", "either"] as const;
export type IntakeSignatureOption = (typeof INTAKE_SIGNATURE_OPTIONS)[number];
export const INTAKE_SIGNATURE_LABELS: Record<IntakeSignatureOption, string> = {
  none: "No signature",
  typed: "Typed name",
  drawn: "Drawn signature",
  either: "Typed or drawn, their choice",
};
export const INTAKE_SIGNATURE_KINDS = ["typed", "drawn"] as const;
export type IntakeSignatureKind = (typeof INTAKE_SIGNATURE_KINDS)[number];

// A drawn signature is a PNG from the signature pad, sent as a data URL.
// A pad a few hundred pixels wide makes a few kilobytes; the cap leaves
// room for a large tablet at double density without letting a request
// carry a photo in place of a signature.
export const INTAKE_SIGNATURE_MAX_CHARS = 200_000;
export const PNG_DATA_URL_PREFIX = "data:image/png;base64,";

export function signatureAllows(option: IntakeSignatureOption | null | undefined, kind: IntakeSignatureKind) {
  return option === "either" || option === kind;
}

/* ------------------------------------------------------------------ *
 * Admission fields a rule can follow.
 *
 * They aren't answers on the form, but the obvious rules need them: a
 * guardian's consent only under 18, a Medi-Cal section only for Medi-Cal
 * members. Each has a fixed id that a show-if condition names exactly as
 * it names a question, and counts as asked before the form's first item.
 * ------------------------------------------------------------------ */

export const INTAKE_CORE_FIELDS = {
  payer: "00000000-0000-4000-8000-00000000a001",
  age: "00000000-0000-4000-8000-00000000a002",
} as const;

export type IntakeCoreValues = { payer?: string | null; age?: number | null };

export const INTAKE_CORE_FIELD_INFO: {
  id: string;
  label: string;
  // Shaped like a question, so the builder and the publish checks can
  // treat a rule on it like a rule on any other.
  type: QuestionType;
  options: QuestionOption[];
}[] = [
  {
    id: INTAKE_CORE_FIELDS.payer,
    label: "Health plan",
    type: "single_choice",
    options: PAYERS.map((p) => ({ value: p, label: PAYER_LABELS[p] })),
  },
  { id: INTAKE_CORE_FIELDS.age, label: "Age at enrollment", type: "number", options: [] },
];

const CORE_IDS = new Set<string>(Object.values(INTAKE_CORE_FIELDS));

// Whole years on a day, from YYYY-MM-DD strings. Compared as text so no
// time zone can move a birthday.
export function ageOn(dateOfBirth: string, day: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const years = Number(day.slice(0, 4)) - Number(dateOfBirth.slice(0, 4));
  return day.slice(5) < dateOfBirth.slice(5) ? years - 1 : years;
}

function coreAnswers(core: IntakeCoreValues): Answers {
  const live: Answers = {};
  if (core.payer) live[INTAKE_CORE_FIELDS.payer] = core.payer;
  if (typeof core.age === "number" && Number.isFinite(core.age)) live[INTAKE_CORE_FIELDS.age] = core.age;
  return live;
}

/* ------------------------------------------------------------------ *
 * Items.
 * ------------------------------------------------------------------ */

export const intakeItemSchema = z.object({
  stableId: z.string().uuid(),
  kind: z.enum(INTAKE_ITEM_KINDS),
  // Questions only.
  questionType: z.enum(QUESTION_TYPES).nullish(),
  // The section heading, the question, the document asked for, the
  // consent's name, or the information's heading.
  title: z.string().trim().min(1).max(300),
  // Help under a question or a document; the whole text of a consent or
  // of information. Consent text is long: a release can run to pages.
  body: z.string().trim().max(20000).nullish(),
  required: z.boolean().default(false),
  options: z.array(questionOptionSchema).max(50).default([]),
  // A grid question's own questions (migration 0046).
  subquestions: z.array(questionOptionSchema).max(GRID_MAX_SUBQUESTIONS).optional(),
  showIf: showIfSchema.nullish(),
  // Consents only: which kind of consent agreeing records.
  consentType: z.enum(CONSENT_TYPES).nullish(),
  // Consents only: the signature agreeing takes.
  signature: z.enum(INTAKE_SIGNATURE_OPTIONS).default("none"),
});
export type IntakeItemInput = z.infer<typeof intakeItemSchema>;
export type IntakeItem = IntakeItemInput & { sortOrder: number };

export const saveIntakeItemsSchema = z.object({ items: z.array(intakeItemSchema).max(300), revision: draftRevisionSchema });

export const createIntakeFormSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullish(),
  // Start from NMBM's example rather than a blank page.
  fromExample: z.boolean().optional(),
});

export const intakeFormActiveSchema = z.object({ active: z.boolean() });

// What a rule can follow: an earlier question or consent, never an
// upload (a file isn't an answer) or a heading.
type ItemShape = Pick<IntakeItemInput, "kind" | "questionType" | "options"> & { subquestions?: QuestionOption[] };

function answerShape(item: ItemShape):
  | { type: QuestionType; options: QuestionOption[]; subquestions: QuestionOption[] }
  | null {
  if (item.kind === "consent") return { type: "single_choice", options: CONSENT_ANSWER_OPTIONS, subquestions: [] };
  if (item.kind === "question" && item.questionType) {
    return {
      type: item.questionType,
      options: item.questionType === "yes_no" ? YES_NO_OPTIONS : item.options,
      subquestions: item.subquestions ?? [],
    };
  }
  return null;
}

export function isAnswerable(item: Pick<IntakeItemInput, "kind">) {
  return item.kind === "question" || item.kind === "consent";
}

// Which items show, given the answers and the admission fields. One
// pass in order, as for the forms: a rule only looks back, so a hidden
// item's answer can't keep anything after it showing. A section heading
// with a rule hides everything up to the next heading, whatever their
// own rules say.
export function visibleIntakeItems(
  items: Pick<IntakeItem, "stableId" | "sortOrder" | "kind" | "showIf">[],
  answers: Answers,
  core: IntakeCoreValues,
): Set<string> {
  const ordered = [...items].sort((a, b) => a.sortOrder - b.sortOrder);
  const visible = new Set<string>();
  const live = coreAnswers(core);
  let sectionShown = true;
  for (const item of ordered) {
    if (item.kind === "section") {
      sectionShown = ruleHolds(item.showIf, live);
      if (sectionShown) visible.add(item.stableId);
      continue;
    }
    if (!sectionShown || !ruleHolds(item.showIf, live)) continue;
    visible.add(item.stableId);
    if (isAnswerable(item) && item.stableId in answers) live[item.stableId] = answers[item.stableId];
  }
  return visible;
}

/* ------------------------------------------------------------------ *
 * Publishing.
 * ------------------------------------------------------------------ */

export type IntakePublishProblem = { stableId: string | null; message: string };

export function intakePublishProblems(items: IntakeItem[]): IntakePublishProblem[] {
  const problems: IntakePublishProblem[] = [];
  const ordered = [...items].sort((a, b) => a.sortOrder - b.sortOrder);
  if (!ordered.some((i) => i.kind !== "section" && i.kind !== "info")) {
    problems.push({ stableId: null, message: "An intake form needs at least one question, document or consent" });
  }
  const earlier = new Map<string, { type: QuestionType; options: QuestionOption[] }>(
    INTAKE_CORE_FIELD_INFO.map((f) => [f.id, { type: f.type, options: f.options }]),
  );

  for (const item of ordered) {
    const label = `"${item.title.slice(0, 60)}"`;
    const add = (message: string) => problems.push({ stableId: item.stableId, message: `${label} ${message}` });

    if (item.kind === "question") {
      if (!item.questionType) add("needs a kind of answer");
      else choiceSetupProblems({ type: item.questionType, options: item.options, subquestions: item.subquestions }).forEach(add);
    }
    if (item.kind === "consent") {
      // The point of an informed consent is the words agreed to.
      if (!item.body?.trim()) add("needs the consent's text");
      if (!item.consentType) add("needs a kind of consent");
    }
    if (item.kind === "info" && !item.body?.trim()) add("needs some text");
    if (item.kind !== "consent" && item.signature && item.signature !== "none") add("can't ask for a signature: only a consent can");

    for (const c of item.showIf?.conditions ?? []) {
      const target = earlier.get(c.questionId);
      if (c.questionId === item.stableId) add("can't depend on its own answer");
      else if (!target) add("depends on something that isn't a question or consent before it");
      else if (gridRuleProblem(target.type, c.op)) add(gridRuleProblem(target.type, c.op)!);
      else if ((c.op === "gt" || c.op === "lt") && target.type !== "number") {
        add("compares a number with an answer that isn't one");
      } else if (c.value !== undefined && target.type !== "number" && target.options.length > 0) {
        // The usual way a rule breaks: an option it names was removed
        // from the earlier question, and the follow-up never shows again.
        const known = new Set(target.options.map((o) => o.value));
        const named = (Array.isArray(c.value) ? c.value : [c.value]).map(String);
        if (named.some((v) => !known.has(v))) add("depends on an option the earlier question no longer has");
      }
    }
    const shape = answerShape(item);
    if (shape) earlier.set(item.stableId, shape);
  }
  return problems;
}

/* ------------------------------------------------------------------ *
 * Filling one in.
 * ------------------------------------------------------------------ */

export const intakeDocumentSchema = z.object({
  itemId: z.string().uuid(),
  filename: z.string().trim().min(1).max(200),
  contentType: z.enum(DOCUMENT_CONTENT_TYPES, {
    errorMap: () => ({ message: "Upload a PDF or a photo (JPEG, PNG, HEIC or WebP)" }),
  }),
  sizeBytes: z.number().int().positive().max(DOCUMENT_MAX_BYTES, { message: "Files can be up to 10 MB" }),
});
export type IntakeDocument = z.infer<typeof intakeDocumentSchema>;

export const intakeSignatureSchema = z
  .object({
    itemId: z.string().uuid(),
    kind: z.enum(INTAKE_SIGNATURE_KINDS),
    typedName: z.string().trim().min(1, "Type the full name to sign").max(200).optional(),
    image: z
      .string()
      .max(INTAKE_SIGNATURE_MAX_CHARS, "That signature is too large")
      .startsWith(PNG_DATA_URL_PREFIX, "A drawn signature is a PNG image")
      .optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    if (s.kind === "typed" && (!s.typedName || s.image !== undefined)) issue("A typed signature is a name and nothing else");
    if (s.kind === "drawn" && (!s.image || s.typedName !== undefined)) issue("A drawn signature is an image and nothing else");
  });
export type IntakeSignature = z.infer<typeof intakeSignatureSchema>;

// What the intake page sends beside the admission fields. The files
// themselves go straight to storage afterward, on links the admission
// hands back, as every other upload does.
export const intakeFormSubmissionSchema = z.object({
  versionId: z.string().uuid(),
  answers: z.record(z.string().uuid(), answerValueSchema),
  documents: z.array(intakeDocumentSchema).max(60).default([]),
  signatures: z.array(intakeSignatureSchema).max(30).default([]),
});
export type IntakeFormSubmission = z.infer<typeof intakeFormSubmissionSchema>;

/* ------------------------------------------------------------------ *
 * Handing the intake to the participant (Cameron, 2026-12-09: "make
 * the intake also doable via the kiosk or a link").
 * ------------------------------------------------------------------ */

// Who fills it in. At admission "staff" means the form sent with the
// admission; at readmission, staff finishing it on the record next.
export const INTAKE_FILLERS = ["staff", "kiosk", "link"] as const;
export type IntakeFiller = (typeof INTAKE_FILLERS)[number];

export const intakeHandoffSchema = z.object({
  formId: z.string().uuid(),
  to: z.enum(["kiosk", "link"]),
});
export type IntakeHandoff = z.infer<typeof intakeHandoffSchema>;

export const readmissionIntakeSchema = z.object({
  formId: z.string().uuid(),
  to: z.enum(INTAKE_FILLERS),
});
export type ReadmissionIntake = z.infer<typeof readmissionIntakeSchema>;

// What the participant's own screen sends when they finish: the answers
// are already saved as they went, so only the files and signatures.
export const participantIntakeSubmitSchema = z.object({
  documents: z.array(intakeDocumentSchema).max(60).default([]),
  signatures: z.array(intakeSignatureSchema).max(30).default([]),
});

// The participant's screen gets the form with every rule on the health
// plan or age already decided, so neither value crosses to whoever holds
// the tablet or the link. Exact, not approximate: a condition that
// settles a rule settles it ("all" with one false, "any" with one
// true), the rest are dropped, and an item whose rule comes out false
// is left out with, for a section, everything under it. A left-out
// item's answer is never given, which is what hiding it would mean.
export function foldCoreRules<T extends Pick<IntakeItem, "stableId" | "sortOrder" | "kind" | "showIf">>(
  items: T[],
  core: IntakeCoreValues,
): T[] {
  const live = coreAnswers(core);
  const out: T[] = [];
  let sectionDropped = false;
  for (const item of [...items].sort((a, b) => a.sortOrder - b.sortOrder)) {
    if (item.kind === "section") sectionDropped = false;
    else if (sectionDropped) continue;
    const rule = showIfSchema.safeParse(item.showIf);
    if (!item.showIf || !rule.success) {
      out.push(item);
      continue;
    }
    const onCore = rule.data.conditions.filter((c) => CORE_IDS.has(c.questionId));
    const rest = rule.data.conditions.filter((c) => !CORE_IDS.has(c.questionId));
    const results = onCore.map((c) => ruleHolds({ mode: "all", conditions: [c] }, live));
    let keep: boolean;
    let showIf: unknown;
    if (rule.data.mode === "all") {
      keep = results.every(Boolean);
      showIf = rest.length > 0 ? { mode: "all", conditions: rest } : null;
    } else if (results.some(Boolean)) {
      keep = true;
      showIf = null;
    } else {
      keep = rest.length > 0;
      showIf = keep ? { mode: "any", conditions: rest } : null;
    }
    if (!keep) {
      if (item.kind === "section") sectionDropped = true;
      continue;
    }
    out.push({ ...item, showIf });
  }
  return out;
}

// Every reason a filled-in intake can't be accepted, all at once, and
// the answers to keep: only those to items that show. Shared, so the
// page can say what's missing before sending and the server decides the
// same way.
export function intakeSubmissionProblems(
  items: IntakeItem[],
  submission: Pick<IntakeFormSubmission, "answers" | "documents"> & { signatures?: IntakeSignature[] },
  core: IntakeCoreValues,
): { problems: string[]; answers: Answers; signatures: IntakeSignature[] } {
  const problems: string[] = [];
  const byId = new Map(items.map((i) => [i.stableId, i]));
  const visible = visibleIntakeItems(items, submission.answers, core);
  const kept: Answers = {};

  for (const [id, value] of Object.entries(submission.answers)) {
    const item = byId.get(id);
    if (!item || !isAnswerable(item)) {
      problems.push("An answer was sent for something this intake form doesn't ask");
      continue;
    }
    if (!visible.has(id) || !isAnswered(value)) continue;
    const shape = answerShape(item)!;
    const why = answerProblem(shape, value);
    if (why) problems.push(`"${item.title.slice(0, 60)}" ${why}`);
    else kept[id] = value;
  }

  const files = new Map<string, number>();
  for (const d of submission.documents) {
    const item = byId.get(d.itemId);
    if (!item || item.kind !== "document") problems.push("A file was sent for something that isn't an upload on this form");
    else if (!visible.has(d.itemId)) problems.push(`"${item.title.slice(0, 60)}" isn't asked for with these answers`);
    else files.set(d.itemId, (files.get(d.itemId) ?? 0) + 1);
  }

  // A signature goes with agreeing. One given for a consent that was
  // declined, hidden or asks for none isn't kept: it would put a
  // signature beside something the participant didn't sign.
  const signed = new Map<string, IntakeSignature>();
  for (const sig of submission.signatures ?? []) {
    if (signed.has(sig.itemId)) problems.push("Two signatures were sent for one consent");
    else signed.set(sig.itemId, sig);
  }
  const keptSignatures: IntakeSignature[] = [];

  for (const item of [...items].sort((a, b) => a.sortOrder - b.sortOrder)) {
    if (!visible.has(item.stableId)) continue;
    const name = `"${item.title.slice(0, 60)}"`;
    if (item.kind === "question" && item.required && !requiredAnswered({ type: item.questionType, subquestions: item.subquestions }, kept[item.stableId])) {
      problems.push(isAnswered(kept[item.stableId]) ? `${name} needs every row answered` : `${name} is required`);
    }
    // A consent left unanswered is neither a yes nor a no, and the record
    // has to say which.
    if (item.kind === "consent") {
      const given = kept[item.stableId];
      if (given === undefined) problems.push(`${name} needs an answer: agrees or declines`);
      else if (item.required && given !== "agreed") problems.push(`${name} has to be agreed to for admission`);
      const option = item.signature ?? "none";
      if (given === "agreed" && option !== "none") {
        const sig = signed.get(item.stableId);
        if (!sig) problems.push(`${name} needs a signature`);
        else if (!signatureAllows(option, sig.kind)) {
          problems.push(`${name} needs a ${option === "typed" ? "typed" : "drawn"} signature`);
        } else keptSignatures.push(sig);
      }
    }
    if (item.kind === "document") {
      const n = files.get(item.stableId) ?? 0;
      if (item.required && n === 0) problems.push(`${name} needs a file`);
      if (n > INTAKE_MAX_FILES_PER_ITEM) problems.push(`${name} takes up to ${INTAKE_MAX_FILES_PER_ITEM} files`);
    }
  }
  return { problems, answers: kept, signatures: keptSignatures };
}

// An answer in words, for the record and the print view.
export function intakeAnswerText(item: ItemShape, value: AnswerValue | undefined): string | null {
  if (value === undefined) return null;
  const shape = answerShape(item);
  if (!shape) return null;
  return answerText(shape, value);
}

// One answer against its item, for saving as the participant goes.
export function intakeAnswerProblem(
  item: ItemShape,
  value: AnswerValue,
): string | null {
  const shape = answerShape(item);
  return shape ? answerProblem(shape, value) : "isn't something to answer";
}

export function isIntakeCoreField(id: string) {
  return CORE_IDS.has(id);
}

export type { ConsentType };
