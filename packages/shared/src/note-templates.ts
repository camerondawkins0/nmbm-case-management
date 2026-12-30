import { z } from "zod";
import {
  GRID_MAX_SUBQUESTIONS,
  QUESTION_TYPES,
  YES_NO_OPTIONS,
  answerProblem,
  choiceSetupProblems,
  gridAnswerText,
  gridAnswerSchema,
  gridRuleProblem,
  isAnswered,
  isGridAnswer,
  isGridType,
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
import type { ContactResult } from "./enums.js";
import {
  CLIENT_PROGRESS_OPTIONS,
  CLINICAL_NOTE_FORM_DEFS,
  DANGER_TO_OPTIONS,
  MENTAL_STATUS,
  MENTAL_STATUS_AREAS,
  SESSION_TYPE_OPTIONS,
  TREATMENT_RESPONSE_OPTIONS,
  formatClockTime,
  type ClinicalNoteForm,
} from "./clinical-notes.js";

/* ------------------------------------------------------------------ *
 * Built note templates (Cameron, 2026-12-15: "more robust note template
 * creation ... more granular capabilities").
 *
 * Before this a template was a block of starting text, or one of the
 * three clinical forms fixed in code. A built template is a list of
 * fields NMBM lay out themselves in Settings, with the intake form's
 * shape on purpose: sections, questions of the forms' kinds (and a
 * time), information, required-when-shown, and the forms' show-if rules
 * — so a rule means the same thing on a form, an intake and a note.
 *
 * It is versioned like them too. A note keeps the version it was written
 * on, so changing a template never changes what an old note asked, and
 * its answers are read against the questions they answered.
 *
 * The note's text (`notes.body`) is written from the answers by the
 * server each time it's saved, as for a clinical note, so the review
 * queue, the export and the reports read a built note whole without
 * knowing about templates.
 * ------------------------------------------------------------------ */

export const NOTE_TEMPLATE_ITEM_KINDS = ["section", "question", "info"] as const;
export type NoteTemplateItemKind = (typeof NOTE_TEMPLATE_ITEM_KINDS)[number];

// The forms' kinds of answer, and a time of day: session start and end
// are the commonest thing a note template asks that a form never did.
export const NOTE_FIELD_TYPES = [...QUESTION_TYPES, "time"] as const;
export type NoteFieldType = (typeof NOTE_FIELD_TYPES)[number];

export const NOTE_FIELD_TYPE_LABELS: Record<NoteFieldType, string> = {
  short_text: "Short text",
  long_text: "Paragraph",
  single_choice: "One choice",
  multi_choice: "Several choices",
  yes_no: "Yes / no",
  date: "Date",
  number: "Number",
  dropdown: "Dropdown",
  rating_scale: "Rating scale",
  rating_grid: "Rating scale grid",
  checkbox_grid: "Checkbox grid",
  time: "Time of day",
};

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

// A note's answers. Text runs longer than a form's: a clinical
// narrative takes up to 10,000 characters, and a built template is
// often a copy of one.
export const NOTE_ANSWER_MAX_CHARS = 10_000;
export const noteAnswerValueSchema = z.union([
  z.string().max(NOTE_ANSWER_MAX_CHARS, `Keep each answer under ${NOTE_ANSWER_MAX_CHARS.toLocaleString("en-US")} characters`),
  z.array(z.string().max(100)).max(50),
  z.number().finite(),
  gridAnswerSchema,
]);
export const noteAnswersSchema = z.record(z.string().uuid(), noteAnswerValueSchema);

/* ------------------------------------------------------------------ *
 * What a rule can follow beside the template's own answers: whether the
 * worker reached the client. A section of session details is asked only
 * when they did, and a template can still log a missed attempt. Named by
 * a fixed id, as the intake's health plan and age are.
 * ------------------------------------------------------------------ */

export const NOTE_CORE_FIELDS = {
  outcome: "00000000-0000-4000-8000-00000000b001",
} as const;

export const NOTE_CORE_FIELD_INFO: { id: string; label: string; type: QuestionType; options: QuestionOption[] }[] = [
  {
    id: NOTE_CORE_FIELDS.outcome,
    label: "Outcome of the contact",
    type: "single_choice",
    options: [
      { value: "contacted", label: "Reached them" },
      { value: "no_contact", label: "Could not reach" },
      { value: "on_behalf", label: "Worked on their behalf" },
    ],
  },
];

export type NoteCoreValues = { contactResult?: ContactResult | null };

function coreAnswers(core: NoteCoreValues): Answers {
  return core.contactResult ? { [NOTE_CORE_FIELDS.outcome]: core.contactResult } : {};
}

/* ------------------------------------------------------------------ *
 * Items.
 * ------------------------------------------------------------------ */

export const noteTemplateItemSchema = z.object({
  stableId: z.string().uuid(),
  kind: z.enum(NOTE_TEMPLATE_ITEM_KINDS),
  // Questions only.
  questionType: z.enum(NOTE_FIELD_TYPES).nullish(),
  // The section heading, the question, or the information's heading.
  title: z.string().trim().min(1).max(300),
  // Help under a question; the whole text of information.
  body: z.string().trim().max(5000).nullish(),
  // Grey text inside an empty text box: an example of what goes there.
  // Shown, never saved — an example left in a note would read as
  // something the client said.
  placeholder: z.string().trim().max(500).nullish(),
  required: z.boolean().default(false),
  options: z.array(questionOptionSchema).max(50).default([]),
  // A grid question's own questions (migration 0046).
  subquestions: z.array(questionOptionSchema).max(GRID_MAX_SUBQUESTIONS).optional(),
  showIf: showIfSchema.nullish(),
  // What a question starts with on a new note, which the worker can
  // change: "Phone" for a contact method, a usual duration.
  defaultValue: noteAnswerValueSchema.nullish(),
});
export type NoteTemplateItemInput = z.infer<typeof noteTemplateItemSchema>;
export type NoteTemplateItem = NoteTemplateItemInput & { sortOrder: number };

export const saveNoteTemplateItemsSchema = z.object({ items: z.array(noteTemplateItemSchema).max(200), revision: draftRevisionSchema });

type ItemShape = Pick<NoteTemplateItemInput, "kind" | "questionType" | "options"> & { subquestions?: QuestionOption[] };

function answerShape(item: ItemShape): {
  type: NoteFieldType;
  options: QuestionOption[];
  subquestions: QuestionOption[];
} | null {
  if (item.kind !== "question" || !item.questionType) return null;
  return {
    type: item.questionType,
    options: item.questionType === "yes_no" ? YES_NO_OPTIONS : item.options,
    subquestions: item.subquestions ?? [],
  };
}

// One answer against its question, or why it doesn't fit.
export function noteAnswerProblem(
  item: ItemShape,
  value: AnswerValue,
): string | null {
  const shape = answerShape(item);
  if (!shape) return "isn't something to answer";
  if (shape.type === "time") return typeof value === "string" && TIME_PATTERN.test(value) ? null : "expects a time of day";
  if (typeof value === "string" && value.length > NOTE_ANSWER_MAX_CHARS) return "is too long";
  return answerProblem({ type: shape.type, options: shape.options, subquestions: shape.subquestions }, value);
}

// Which items show, given the answers and the outcome. One pass in
// order, as on the intake: a rule only looks back, and a section heading
// with a rule hides everything up to the next heading.
export function visibleNoteTemplateItems(
  items: Pick<NoteTemplateItem, "stableId" | "sortOrder" | "kind" | "showIf">[],
  answers: Answers,
  core: NoteCoreValues,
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
    if (item.kind === "question" && item.stableId in answers) live[item.stableId] = answers[item.stableId];
  }
  return visible;
}

/* ------------------------------------------------------------------ *
 * Publishing.
 * ------------------------------------------------------------------ */

export type NoteTemplatePublishProblem = { stableId: string | null; message: string };

export function noteTemplatePublishProblems(items: NoteTemplateItem[]): NoteTemplatePublishProblem[] {
  const problems: NoteTemplatePublishProblem[] = [];
  const ordered = [...items].sort((a, b) => a.sortOrder - b.sortOrder);
  if (!ordered.some((i) => i.kind === "question")) {
    problems.push({ stableId: null, message: "A note template needs at least one question" });
  }
  const earlier = new Map<string, { type: NoteFieldType; options: QuestionOption[] }>(
    NOTE_CORE_FIELD_INFO.map((f) => [f.id, { type: f.type, options: f.options }]),
  );
  for (const item of ordered) {
    const add = (message: string) => problems.push({ stableId: item.stableId, message: `"${item.title.slice(0, 60)}" ${message}` });
    if (item.kind === "question") {
      if (!item.questionType) add("needs a kind of answer");
      else choiceSetupProblems({ type: item.questionType, options: item.options, subquestions: item.subquestions }).forEach(add);
      // A grid's starting answer would be a row of ticks nobody gave.
      if (isGridType(item.questionType) && item.defaultValue !== null && item.defaultValue !== undefined) {
        add("can't have a starting answer: a grid starts blank");
      } else if (item.questionType && item.defaultValue !== null && item.defaultValue !== undefined && isAnswered(item.defaultValue)) {
        const why = noteAnswerProblem(item, item.defaultValue);
        if (why) add(`has a starting answer that ${why.replace(/^expects/, "doesn't fit: it expects")}`);
      }
    }
    if (item.kind === "info" && !item.body?.trim()) add("needs some text");

    for (const c of item.showIf?.conditions ?? []) {
      const target = earlier.get(c.questionId);
      if (c.questionId === item.stableId) add("can't depend on its own answer");
      else if (!target) add("depends on something that isn't a question before it");
      else if (gridRuleProblem(target.type, c.op)) add(gridRuleProblem(target.type, c.op)!);
      else if ((c.op === "gt" || c.op === "lt") && target.type !== "number") add("compares a number with an answer that isn't one");
      else if (c.value !== undefined && target.type !== "number" && target.options.length > 0) {
        // The usual way a rule breaks: an option it names was taken off
        // the earlier question, and what follows never shows again.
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
 * Writing a note from one.
 * ------------------------------------------------------------------ */

// Every reason the answers can't be saved, all at once, and the answers
// to keep: only those to questions that show. Shared, so the page can
// say what's missing before sending and the server decides the same way.
export function noteAnswerProblems(
  items: NoteTemplateItem[],
  answers: Answers,
  core: NoteCoreValues,
): { problems: string[]; answers: Answers } {
  const problems: string[] = [];
  const byId = new Map(items.map((i) => [i.stableId, i]));
  const visible = visibleNoteTemplateItems(items, answers, core);
  const kept: Answers = {};
  // Answered, but wrongly: said once, not also as missing.
  const wrong = new Set<string>();
  for (const [id, value] of Object.entries(answers)) {
    const item = byId.get(id);
    if (!item || item.kind !== "question") {
      problems.push("An answer was sent for something this template doesn't ask");
      continue;
    }
    if (!visible.has(id) || !isAnswered(value)) continue;
    const why = noteAnswerProblem(item, value);
    if (why) {
      problems.push(`"${item.title.slice(0, 60)}" ${why}`);
      wrong.add(id);
    } else kept[id] = typeof value === "string" ? value.trim() : value;
  }
  for (const item of [...items].sort((a, b) => a.sortOrder - b.sortOrder)) {
    const id = item.stableId;
    if (item.kind === "question" && item.required && visible.has(id) && !wrong.has(id)) {
      if (!(id in kept)) problems.push(`"${item.title.slice(0, 60)}" is required`);
      else if (!requiredAnswered({ type: item.questionType, subquestions: item.subquestions }, kept[id])) {
        problems.push(`"${item.title.slice(0, 60)}" needs every row answered`);
      }
    }
  }
  return { problems, answers: kept };
}

// What a new note starts with: each question's starting answer.
export function noteTemplateDefaults(items: NoteTemplateItem[]): Answers {
  const out: Answers = {};
  for (const item of items) {
    if (item.kind === "question" && item.defaultValue !== null && item.defaultValue !== undefined && isAnswered(item.defaultValue)) {
      out[item.stableId] = item.defaultValue;
    }
  }
  return out;
}

// An answer in words: option labels rather than stored values, a time
// as "2:30 PM".
export function noteAnswerText(item: ItemShape, value: AnswerValue | undefined): string | null {
  if (value === undefined) return null;
  const shape = answerShape(item);
  if (!shape) return null;
  if (isGridAnswer(value)) return gridAnswerText(shape, value);
  const label = (v: string) => shape.options.find((o) => o.value === v)?.label ?? v;
  if (Array.isArray(value)) return value.map(label).join(", ");
  if (shape.type === "time" && typeof value === "string" && TIME_PATTERN.test(value)) return formatClockTime(value);
  if (shape.options.length > 0) return label(String(value));
  return String(value);
}

// The note as sections of label and answer, in order, leaving out what
// wasn't answered and sections with nothing in them. The note page and
// the text below both read a note through this, so they can't disagree.
export function noteTemplateSections(
  items: NoteTemplateItem[],
  answers: Answers,
  core: NoteCoreValues,
): { heading: string | null; lines: { label: string; value: string; long: boolean }[] }[] {
  const visible = visibleNoteTemplateItems(items, answers, core);
  const groups: { heading: string | null; lines: { label: string; value: string; long: boolean }[] }[] = [];
  for (const item of [...items].sort((a, b) => a.sortOrder - b.sortOrder)) {
    if (!visible.has(item.stableId)) continue;
    if (item.kind === "section") {
      groups.push({ heading: item.title, lines: [] });
      continue;
    }
    const value = noteAnswerText(item, answers[item.stableId]);
    if (value === null || value === "") continue;
    if (groups.length === 0) groups.push({ heading: null, lines: [] });
    groups[groups.length - 1].lines.push({ label: item.title, value, long: item.questionType === "long_text" || isGridType(item.questionType) });
  }
  return groups.filter((g) => g.lines.length > 0);
}

// The whole note as plain text: stored as its body.
export function renderTemplateNote(name: string, items: NoteTemplateItem[], answers: Answers, core: NoteCoreValues) {
  const parts = [name];
  for (const group of noteTemplateSections(items, answers, core)) {
    const lines = group.lines.map((l) => (l.long ? `${l.label}\n${l.value}` : `${l.label}: ${l.value}`));
    parts.push([...(group.heading ? [group.heading] : []), ...lines].join("\n"));
  }
  return parts.join("\n\n");
}

/* ------------------------------------------------------------------ *
 * Starting a built template from another one.
 * ------------------------------------------------------------------ */

const uuid = () => globalThis.crypto.randomUUID();

const choice = (title: string, type: "single_choice" | "multi_choice", options: readonly { value: string; label: string }[], extra: Partial<NoteTemplateItemInput> = {}): NoteTemplateItemInput => ({
  stableId: uuid(),
  kind: "question",
  questionType: type,
  title,
  required: false,
  options: options.map((o) => ({ value: o.value, label: o.label })),
  ...extra,
});

// SOAP, DAP or GIRP as built items, for an organization that wants the
// form with its own changes. The fixed forms stay as they are; this is a
// copy. One thing the copy can't keep is the form's own check that
// "None" stands alone in the risk assessment and the session ends after
// it starts — said in the help text instead.
export function clinicalFormAsItems(form: ClinicalNoteForm): NoteTemplateItemInput[] {
  const def = CLINICAL_NOTE_FORM_DEFS[form];
  const q = (title: string, questionType: NoteFieldType, extra: Partial<NoteTemplateItemInput> = {}): NoteTemplateItemInput => ({
    stableId: uuid(),
    kind: "question",
    questionType,
    title,
    required: false,
    options: [],
    ...extra,
  });
  const section = (title: string): NoteTemplateItemInput => ({ stableId: uuid(), kind: "section", title, required: false, options: [] });
  const mental = [
    section("Mental status"),
    ...MENTAL_STATUS_AREAS.map((area) => choice(MENTAL_STATUS[area].label, "multi_choice", MENTAL_STATUS[area].options)),
  ];
  const items: NoteTemplateItemInput[] = [
    section("Session"),
    choice("Session type", "single_choice", SESSION_TYPE_OPTIONS, { required: true }),
    q("Start time", "time", { required: true }),
    q("End time", "time", { required: true, body: "After the start time." }),
    q("Diagnosis", "short_text"),
    choice("Danger to", "multi_choice", DANGER_TO_OPTIONS, { required: true, body: "Tick None if there is no danger, and nothing else beside it." }),
    choice("Status", "single_choice", CLIENT_PROGRESS_OPTIONS),
    choice("Response to treatment", "multi_choice", TREATMENT_RESPONSE_OPTIONS),
    q("Notable changes since last session", "long_text"),
  ];
  if (def.mentalStatusIn === "header") items.push(...mental);
  for (const s of def.sections) {
    if (def.mentalStatusIn === s.key) items.push(...mental);
    items.push(section(`${s.label} (${s.letter})`));
    items.push(q(s.label, "long_text", { required: true, body: s.help, placeholder: s.example }));
  }
  return items;
}

// GIRP for case managers (NMBM staff feedback, 2026-12-15: "only the
// diagnosis and the safety risk assessment before the GIRP note"): the
// clinical form's opening page cut to those two, then its four sections.
export function caseManagementGirpItems(): NoteTemplateItemInput[] {
  const full = clinicalFormAsItems("girp");
  const keep = new Set(["Diagnosis", "Danger to"]);
  const opening = full.filter((i) => i.kind === "question" && keep.has(i.title));
  const firstGirpSection = full.findIndex((i) => i.kind === "section" && i.title.startsWith("Goal"));
  return [
    { stableId: uuid(), kind: "section", title: "Diagnosis and safety", required: false, options: [] },
    ...opening,
    ...full.slice(firstGirpSection),
  ];
}

// What a new built template can start from, beside a blank page.
export const NOTE_TEMPLATE_STARTS = ["soap", "dap", "girp", "girp_cm"] as const;
export type NoteTemplateStart = (typeof NOTE_TEMPLATE_STARTS)[number];
export const NOTE_TEMPLATE_START_LABELS: Record<NoteTemplateStart, string> = {
  soap: "A copy of the SOAP form's fields",
  dap: "A copy of the DAP form's fields",
  girp: "A copy of the GIRP form's fields",
  girp_cm: "GIRP for case managers: diagnosis and risk assessment, then G, I, R and P",
};
export function startingItems(start: NoteTemplateStart): NoteTemplateItemInput[] {
  return start === "girp_cm" ? caseManagementGirpItems() : clinicalFormAsItems(start);
}

// A text template as built items: its text becomes the starting answer
// of one paragraph question, so nothing it said is lost.
export function textTemplateAsItems(body: string): NoteTemplateItemInput[] {
  return [
    {
      stableId: uuid(),
      kind: "question",
      questionType: "long_text",
      title: "Note",
      required: true,
      options: [],
      ...(body.trim() ? { defaultValue: body.trim().slice(0, NOTE_ANSWER_MAX_CHARS) } : {}),
    },
  ];
}

/* ------------------------------------------------------------------ *
 * Who a template is offered to, on every kind of template.
 * ------------------------------------------------------------------ */

export const noteTemplateAvailabilitySchema = z.object({
  // Offered only to people holding one of these roles. Empty: anyone
  // who writes notes.
  roleIds: z.array(z.string().uuid()).max(50),
  // Offered only on records with one of these client tags today. Empty:
  // every record.
  tagIds: z.array(z.string().uuid()).max(100),
  // Offered only to clinical staff (notes.clinical_staff).
  clinicalStaffOnly: z.boolean(),
  // A note from it has to name a care plan goal.
  goalRequired: z.boolean(),
});
export type NoteTemplateAvailability = z.infer<typeof noteTemplateAvailabilitySchema>;

export const NOTE_TEMPLATE_KINDS = ["text", "clinical", "built"] as const;
export type NoteTemplateKind = (typeof NOTE_TEMPLATE_KINDS)[number];

export const duplicateNoteTemplateSchema = z.object({
  name: z.string().trim().min(1, "Give the template a name").max(80, "Keep the name under 80 characters"),
});

// Starting a built template from one of the clinical forms, without
// offering the form itself first.
export const builtFromFormSchema = z.object({ form: z.enum(["soap", "dap", "girp"]) });

