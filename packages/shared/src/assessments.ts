import { z } from "zod";
import { DOCUMENT_CONTENT_TYPES, DOCUMENT_MAX_BYTES } from "./documents.js";

// M11: NMBM use no licensed instruments ("we will use paper copies"), so
// this is a form engine for their own forms — the registration form and
// the comprehensive needs assessment — not a scored-questionnaire engine.
// WSL's scales, scoring rules and packages are left out until somebody
// asks for a score.

export const QUESTION_TYPES = [
  "short_text",
  "long_text",
  "single_choice",
  "multi_choice",
  "yes_no",
  "date",
  "number",
  // Migration 0046. Appended, as Postgres adds enum values at the end.
  "dropdown",
  "rating_scale",
  "rating_grid",
  "checkbox_grid",
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

// Answered with one of the question's options (several, for multiple
// choice). A dropdown and a rating scale are one choice laid out
// differently: stored, checked and followed by rules exactly as one.
export const CHOICE_TYPES: ReadonlySet<string> = new Set<QuestionType>([
  "single_choice",
  "multi_choice",
  "dropdown",
  "rating_scale",
]);

// The ones answered with exactly one of the options.
export const SINGLE_CHOICE_TYPES: ReadonlySet<string> = new Set<QuestionType>([
  "single_choice",
  "dropdown",
  "rating_scale",
]);

// A grid asks several questions at once (its `subquestions`), each
// answered from the same options: a rating scale grid takes one option
// per question, laid out with the questions down the left and the
// scale across the top; a checkbox grid takes any number, laid out with
// the questions across the top and the choices down the left. The
// answer is an object keyed by subquestion value. Which way round it
// is drawn is only layout: the stored shape is the same for both.
export const GRID_TYPES: ReadonlySet<string> = new Set<QuestionType>(["rating_grid", "checkbox_grid"]);

export function isGridType(type: string | null | undefined): boolean {
  return !!type && GRID_TYPES.has(type);
}

// What a form is made of (migration 0050; Cameron, 2026-12-22: "there
// are no section, doc upload, or info/guidance selections"). The intake
// form's kinds less consents, which record a consent on the stay the
// intake opens and so belong to it. A section heading starts a section
// and, with a rule on it, skips the whole section; a document asks for
// an upload; information is text to read, with nothing to answer.
export const FORM_ITEM_KINDS = ["question", "section", "document", "info"] as const;
export type FormItemKind = (typeof FORM_ITEM_KINDS)[number];

// More than one file for one item: the front and back of a card, or a
// few pages of a letter. The same for intake forms.
export const MAX_FILES_PER_ITEM = 5;

export const FORM_VERSION_STATUSES = ["draft", "published"] as const;
export type FormVersionStatus = (typeof FORM_VERSION_STATUSES)[number];

export const ASSESSMENT_STATUSES = ["in_progress", "completed", "voided"] as const;
export type AssessmentStatus = (typeof ASSESSMENT_STATUSES)[number];

// How the answers got into the system. NMBM do all three today (M13):
// a worker asking the questions, a paper copy typed up afterward, and
// the participant filling it in on a tablet or from a link. Reports
// need to tell a self-report from a transcription.
export const ASSESSMENT_MODES = ["with_staff", "from_paper", "self"] as const;
export type AssessmentMode = (typeof ASSESSMENT_MODES)[number];

/* ------------------------------------------------------------------ *
 * Show-if rules, ported from WSL's branching engine.
 *
 * A condition hangs off the question that might be hidden ("show this
 * if Q4 is Yes"), not off the answer that causes a jump. The staff page
 * shows the whole form, a paper transcription is the whole form, and a
 * tablet shows one question at a time; hiding means the same thing on
 * all three, a jump only makes sense on the last.
 *
 * Conditions name a question by its stable id, which carries over when
 * a published form is edited into a new version — so a rule written on
 * version 1 still points at the same question on version 3.
 * ------------------------------------------------------------------ */

export const SHOW_IF_OPERATORS = ["eq", "ne", "in", "not_in", "gt", "lt", "answered", "not_answered"] as const;
export type ShowIfOperator = (typeof SHOW_IF_OPERATORS)[number];

const VALUELESS: ReadonlySet<ShowIfOperator> = new Set(["answered", "not_answered"]);
const LIST_VALUED: ReadonlySet<ShowIfOperator> = new Set(["in", "not_in"]);

const conditionValue = z.union([z.string().max(200), z.number()]);

export const showIfConditionSchema = z
  .object({
    questionId: z.string().uuid(),
    op: z.enum(SHOW_IF_OPERATORS),
    value: z.union([conditionValue, z.array(conditionValue).min(1).max(50)]).optional(),
  })
  .strict()
  .superRefine((c, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    if (VALUELESS.has(c.op)) {
      if (c.value !== undefined) issue(`${c.op} takes no value`);
      return;
    }
    if (c.value === undefined) issue(`${c.op} needs a value`);
    else if (LIST_VALUED.has(c.op) !== Array.isArray(c.value)) {
      issue(LIST_VALUED.has(c.op) ? `${c.op} takes a list of values` : `${c.op} takes a single value`);
    }
  });
export type ShowIfCondition = z.infer<typeof showIfConditionSchema>;

// "all" by default: shown-when-it-shouldn't-be asks somebody a question
// that doesn't apply to them; hidden-when-it-shouldn't-be is a gap a
// worker notices.
export const showIfSchema = z
  .object({
    mode: z.enum(["all", "any"]).default("all"),
    conditions: z.array(showIfConditionSchema).min(1).max(10),
  })
  .strict();
export type ShowIf = z.infer<typeof showIfSchema>;

// A grid's answer: for each of its questions answered, the option
// chosen (rating scale grid) or the options ticked (checkbox grid).
export const GRID_MAX_SUBQUESTIONS = 50;
export const gridAnswerSchema = z
  .record(z.string().max(100), z.union([z.string().max(100), z.array(z.string().max(100)).max(50)]))
  .refine((v) => Object.keys(v).length <= GRID_MAX_SUBQUESTIONS, { message: "A grid has too many rows" });
export type GridAnswer = z.infer<typeof gridAnswerSchema>;

// What an answer can be: text (also dates, and the chosen option's value
// for single choice and yes/no), a list of option values for multiple
// choice, a number, or a grid's answers by row.
export const answerValueSchema = z.union([
  z.string().max(5000),
  z.array(z.string().max(100)).max(50),
  z.number().finite(),
  gridAnswerSchema,
]);
export type AnswerValue = z.infer<typeof answerValueSchema>;
export type Answers = Record<string, AnswerValue>;

export function isGridAnswer(value: unknown): value is GridAnswer {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function gridEntryAnswered(v: string | string[] | undefined) {
  return typeof v === "string" ? v !== "" : Array.isArray(v) && v.length > 0;
}

// `kind` is left out by lists that hold only questions.
export type BranchQuestion = { stableId: string; sortOrder: number; showIf?: unknown; kind?: string };

// What takes an answer, and so what a rule can follow: never a heading,
// a piece of text or an upload (a file isn't an answer).
const ANSWERED_KINDS: ReadonlySet<string> = new Set(["question", "consent"]);

export function parseShowIf(raw: unknown): ShowIf | null {
  if (raw === null || raw === undefined) return null;
  const parsed = showIfSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function isAnswered(value: AnswerValue | undefined): value is AnswerValue {
  if (value === undefined) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.length > 0;
  // A grid with any row answered has been answered; whether every row
  // has is requiredAnswered's question.
  if (isGridAnswer(value)) return Object.values(value).some(gridEntryAnswered);
  return true;
}

// What "required" asks of an answer. For a grid, every one of its
// questions: a rating grid with one row left blank hasn't been filled in.
export function requiredAnswered(
  q: { type: string | null | undefined; subquestions?: QuestionOption[] },
  value: AnswerValue | undefined,
): boolean {
  if (!isAnswered(value)) return false;
  if (!isGridType(q.type)) return true;
  if (!isGridAnswer(value)) return false;
  return (q.subquestions ?? []).every((s) => gridEntryAnswered(value[s.value]));
}

function conditionHolds(c: ShowIfCondition, answer: AnswerValue | undefined): boolean {
  const has = isAnswered(answer);
  if (c.op === "answered") return has;
  if (c.op === "not_answered") return !has;
  // An unanswered question satisfies nothing — not even "is not Yes".
  // Somebody who skipped "do you have children?" hasn't said No.
  if (!has) return false;
  // A grid's answer is many answers. Publishing lets a rule ask only
  // whether one was given, so nothing past here applies to it.
  if (isGridAnswer(answer)) return false;

  const matches = (target: string | number) =>
    Array.isArray(answer) ? answer.includes(String(target)) : String(answer) === String(target);

  switch (c.op) {
    case "eq":
      return matches(c.value as string | number);
    case "ne":
      return !matches(c.value as string | number);
    case "in":
      return (c.value as (string | number)[]).some(matches);
    case "not_in":
      return !(c.value as (string | number)[]).some(matches);
    case "gt":
    case "lt": {
      const n = typeof answer === "number" ? answer : Number(answer);
      const target = Number(c.value);
      if (Array.isArray(answer) || Number.isNaN(n) || Number.isNaN(target)) return false;
      return c.op === "gt" ? n > target : n < target;
    }
  }
}

// Whether a rule lets its question show, given the answers visible so
// far. No rule always shows. Exported for the intake module, which
// walks its own items (sections, consents, uploads) with the same rules.
export function ruleHolds(raw: unknown, live: Answers): boolean {
  const rule = parseShowIf(raw);
  if (rule === null) return true;
  return rule.mode === "any"
    ? rule.conditions.some((c) => conditionHolds(c, live[c.questionId]))
    : rule.conditions.every((c) => conditionHolds(c, live[c.questionId]));
}

// Which items show, given the answers. One pass in order is enough
// because a condition may only look back, which publishing enforces. It
// also makes cascades fall out: a hidden question's answer is ignored, so
// anything hanging off it hides too — changing an earlier answer can't
// leave a follow-up showing on the strength of an answer to a question
// nobody can now see.
//
// A section heading with a rule hides everything up to the next heading,
// whatever their own rules say. `given` is what a rule can follow that
// isn't on the form itself (the intake's admission fields).
export function visibleQuestionIds(items: BranchQuestion[], answers: Answers, given: Answers = {}): Set<string> {
  const ordered = [...items].sort((a, b) => a.sortOrder - b.sortOrder);
  const visible = new Set<string>();
  const live: Answers = { ...given };
  let sectionShown = true;
  for (const item of ordered) {
    const kind = item.kind ?? "question";
    if (kind === "section") sectionShown = true;
    const shown: boolean = sectionShown && ruleHolds(item.showIf, live);
    if (kind === "section") sectionShown = shown;
    if (!shown) continue;
    visible.add(item.stableId);
    if (ANSWERED_KINDS.has(kind) && item.stableId in answers) live[item.stableId] = answers[item.stableId];
  }
  return visible;
}

/* ------------------------------------------------------------------ *
 * Building a form.
 * ------------------------------------------------------------------ */

// An option keeps its value when its label is reworded, so answers and
// rules that name it survive the edit. The builder makes the value.
export const questionOptionSchema = z.object({
  value: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(200),
});
export type QuestionOption = z.infer<typeof questionOptionSchema>;

export const YES_NO_OPTIONS: QuestionOption[] = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
];

const HELP_TEXT_MAX = 1000;
export const formQuestionSchema = z.object({
  stableId: z.string().uuid(),
  // Left out by a builder page loaded before migration 0050, which
  // only knows questions.
  kind: z.enum(FORM_ITEM_KINDS).optional(),
  // Questions only.
  type: z.enum(QUESTION_TYPES).nullish(),
  // The question, the section's heading, the document asked for, or the
  // information's heading.
  prompt: z.string().trim().min(1).max(1000),
  // Help under a question or a document; the whole text of information.
  helpText: z.string().trim().max(20000).nullish(),
  // How a question named its section before section headings were items
  // of their own (migration 0050). Published versions written that way
  // still read this way; the builder turns it into headings
  // (withSectionHeadings) and no longer writes it.
  section: z.string().trim().max(200).nullish(),
  required: z.boolean().default(false),
  options: z.array(questionOptionSchema).max(50).default([]),
  // A grid's own questions (migration 0046); empty for anything else.
  subquestions: z.array(questionOptionSchema).max(GRID_MAX_SUBQUESTIONS).optional(),
  showIf: showIfSchema.nullish(),
}).superRefine((q, ctx) => {
  const kind = q.kind ?? "question";
  if (kind === "question" && !q.type) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["type"], message: "A question needs a kind of answer" });
  }
  if (kind !== "info" && (q.helpText?.length ?? 0) > HELP_TEXT_MAX) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["helpText"], message: `Help text can be up to ${HELP_TEXT_MAX} characters` });
  }
});
export type FormQuestionInput = z.infer<typeof formQuestionSchema>;

// Narrows a form's items to its questions, the only ones with a kind of
// answer.
export function isQuestionItem<T extends { kind?: string | null; type?: QuestionType | null }>(
  item: T,
): item is T & { type: QuestionType } {
  return (item.kind ?? "question") === "question" && !!item.type;
}

type SectionedItem = { kind?: string | null; prompt: string; section?: string | null };

// A form's items under their headings, whichever way it was written:
// section items, or (before migration 0050) a section named on each
// question. Every screen and the export group with this one.
export function formSections<T extends SectionedItem>(items: T[]): { heading: string | null; items: T[] }[] {
  const groups: { heading: string | null; items: T[] }[] = [];
  let headed = false;
  for (const item of items) {
    if (item.kind === "section") {
      groups.push({ heading: item.prompt, items: [] });
      headed = true;
      continue;
    }
    const last = groups[groups.length - 1];
    const heading = headed ? last.heading : (item.section ?? null);
    if (last && last.heading === heading) last.items.push(item);
    else groups.push({ heading, items: [item] });
  }
  return groups.filter((g) => g.items.length > 0);
}

// What a question goes under when the one before it had a section and it
// had none: a heading runs until the next one, so leaving it out would
// file the question under somebody else's.
const UNNAMED_SECTION = "More questions";

// Sections named on questions, turned into headings the builder can
// move, rename and put a rule on. Only for a draft: a published version
// is left as it was written.
export function withSectionHeadings<T extends SectionedItem>(items: T[], heading: (title: string) => T): T[] {
  if (!items.some((i) => i.section)) return items;
  const out: T[] = [];
  // The heading the last item fell under, and whether it came from a
  // question's own section rather than a heading already there.
  let current: string | null = null;
  let named = false;
  for (const item of items) {
    if (item.kind === "section") {
      current = item.prompt;
      named = false;
    } else if (item.section && item.section !== current) {
      current = item.section;
      named = true;
      out.push(heading(current));
    } else if (!item.section && named) {
      current = UNNAMED_SECTION;
      named = false;
      out.push(heading(current));
    }
    out.push({ ...item, section: null });
  }
  return out;
}

// The revision of a draft a builder last saw (migration 0042). Sent with
// a save or a publish, it makes the server refuse rather than overwrite
// or publish a draft somebody else saved since — two tabs, or two
// people. Optional, so a page loaded before the deploy that added it
// still saves the way it always did.
export const draftRevisionSchema = z.number().int().min(0).optional();
export const publishDraftSchema = z.object({ revision: draftRevisionSchema }).default({});

export const saveQuestionsSchema = z.object({
  questions: z.array(formQuestionSchema).max(300),
  revision: draftRevisionSchema,
});

export const createFormSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullish(),
  // Only clinical staff read, fill in, send or void what's filled in on
  // a clinical form (migration 0045).
  clinical: z.boolean().optional(),
});

export const setFormClinicalSchema = z.object({ clinical: z.boolean() });

export const startAssessmentSchema = z.object({
  formId: z.string().uuid(),
  // "self" is started from the participant's own link, never here.
  mode: z.enum(["with_staff", "from_paper"]),
});

export const saveAnswersSchema = z.object({
  // null clears an answer.
  answers: z.record(z.string().uuid(), answerValueSchema.nullable()),
});

// A file for one of the form's document items. It goes to storage as
// soon as it's chosen, like an answer: a form can be left half done and
// come back to, and a file held in the browser wouldn't survive that.
export const formFileSchema = z.object({
  itemId: z.string().uuid(),
  filename: z.string().trim().min(1).max(200),
  contentType: z.enum(DOCUMENT_CONTENT_TYPES, {
    errorMap: () => ({ message: "Upload a PDF or a photo (JPEG, PNG, HEIC or WebP)" }),
  }),
  sizeBytes: z.number().int().positive().max(DOCUMENT_MAX_BYTES, { message: "Files can be up to 10 MB" }),
});
export type FormFileInput = z.infer<typeof formFileSchema>;

export const voidAssessmentSchema = z.object({ reason: z.string().trim().min(1).max(500) });

export type PublishProblem = { stableId: string | null; message: string };

// What a question's options have to be before it can go live, whichever
// builder it's in. Said without the question's name, which each builder
// puts in front its own way.
export function choiceSetupProblems(q: {
  type: string | null | undefined;
  options: QuestionOption[];
  subquestions?: QuestionOption[];
}): string[] {
  const out: string[] = [];
  const grid = isGridType(q.type);
  if (!grid && !CHOICE_TYPES.has(q.type ?? "")) return out;
  const unique = (list: QuestionOption[]) => new Set(list.map((o) => o.value)).size === list.length;
  if (q.options.length < 2) out.push(grid ? "needs at least two choices" : "needs at least two options");
  if (!unique(q.options)) out.push("has two options with the same value");
  if (q.options.some((o) => !o.label.trim())) out.push("has an option with no words");
  if (grid) {
    const subs = q.subquestions ?? [];
    if (subs.length === 0) out.push("needs at least one question in the grid");
    if (!unique(subs)) out.push("has two grid questions with the same value");
    if (subs.some((o) => !o.label.trim())) out.push("has a grid question with no words");
  }
  return out;
}

// A rule can follow a grid only as a whole: answered or not. "Is
// Agree" can't say which of its rows it means.
export function gridRuleProblem(targetType: string | null | undefined, op: ShowIfOperator): string | null {
  if (!isGridType(targetType) || op === "answered" || op === "not_answered") return null;
  return "can only check whether a grid was answered, not what it says";
}

// What has to hold before a version goes live. Checked at publish, not
// on every save: a draft gets written out of order, and refusing a
// follow-up before the question it hangs off exists would make the
// builder unusable.
export function publishProblems(questions: (FormQuestionInput & { sortOrder: number })[]): PublishProblem[] {
  const problems: PublishProblem[] = [];
  if (!questions.some((q) => isQuestionItem(q) || q.kind === "document")) {
    problems.push({ stableId: null, message: "A form needs at least one question or document" });
  }
  const ordered = [...questions].sort((a, b) => a.sortOrder - b.sortOrder);
  const earlier = new Map<string, FormQuestionInput & { type: QuestionType }>();

  for (const q of ordered) {
    const label = `"${q.prompt.slice(0, 60)}"`;
    if (q.kind === "info" && !q.helpText?.trim()) problems.push({ stableId: q.stableId, message: `${label} needs some text` });
    for (const message of isQuestionItem(q) ? choiceSetupProblems(q) : []) problems.push({ stableId: q.stableId, message: `${label} ${message}` });
    for (const c of q.showIf?.conditions ?? []) {
      const target = earlier.get(c.questionId);
      if (c.questionId === q.stableId) {
        problems.push({ stableId: q.stableId, message: `${label} can't depend on its own answer` });
      } else if (target && gridRuleProblem(target.type, c.op)) {
        problems.push({ stableId: q.stableId, message: `${label} ${gridRuleProblem(target.type, c.op)}` });
      } else if (!target) {
        // A forward reference is a cycle or a question with no answer
        // yet; either way the form would behave differently depending on
        // the order somebody filled it in.
        problems.push({
          stableId: q.stableId,
          message: `${label} depends on a question that doesn't come before it`,
        });
      } else if ((c.op === "gt" || c.op === "lt") && target.type !== "number") {
        problems.push({ stableId: q.stableId, message: `${label} compares a number with an answer that isn't one` });
      } else if (c.value !== undefined && (CHOICE_TYPES.has(target.type) || target.type === "yes_no")) {
        // The usual way a rule breaks: an option it names was removed
        // from the earlier question, and the follow-up silently never
        // shows again.
        const known = new Set(
          (target.type === "yes_no" ? YES_NO_OPTIONS : target.options).map((o) => o.value),
        );
        const named = (Array.isArray(c.value) ? c.value : [c.value]).map(String);
        if (named.some((v) => !known.has(v))) {
          problems.push({
            stableId: q.stableId,
            message: `${label} depends on an option the earlier question no longer has`,
          });
        }
      }
    }
    if (isQuestionItem(q)) earlier.set(q.stableId, q);
  }
  return problems;
}

// Checks one answer against its question. Returns why it doesn't fit,
// or null.
export function answerProblem(
  q: { type: QuestionType; options: QuestionOption[]; subquestions?: QuestionOption[] },
  value: AnswerValue,
): string | null {
  const values = new Set((q.type === "yes_no" ? YES_NO_OPTIONS : q.options).map((o) => o.value));
  switch (q.type) {
    case "rating_grid":
    case "checkbox_grid": {
      if (!isGridAnswer(value)) return "expects an answer for each row";
      const rows = new Set((q.subquestions ?? []).map((s) => s.value));
      for (const [row, picked] of Object.entries(value)) {
        if (!rows.has(row)) return "answers a row the grid doesn't have";
        if (q.type === "rating_grid") {
          if (typeof picked !== "string" || !values.has(picked)) return "has a row answered with something that isn't one of the choices";
        } else if (
          !Array.isArray(picked) ||
          picked.length === 0 ||
          !picked.every((v) => values.has(v)) ||
          new Set(picked).size !== picked.length
        ) {
          return "has a column ticked with something that isn't one of the choices";
        }
      }
      return null;
    }
    case "short_text":
    case "long_text":
      return typeof value === "string" ? null : "expects text";
    case "date":
      return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
        ? null
        : "expects a date";
    case "number":
      return typeof value === "number" ? null : "expects a number";
    case "yes_no":
    case "single_choice":
    case "dropdown":
    case "rating_scale":
      return typeof value === "string" && values.has(value) ? null : "isn't one of the options";
    case "multi_choice":
      return Array.isArray(value) && value.every((v) => values.has(v)) && new Set(value).size === value.length
        ? null
        : "isn't a list of the options";
  }
}

/* ------------------------------------------------------------------ *
 * The participant's own link (M13).
 *
 * The case manager hands over a link and a passcode themselves — in
 * person, by phone, from their own Workspace email — so nothing here
 * sends a message. The two are meant to travel separately: a forwarded
 * email alone doesn't open the form.
 * ------------------------------------------------------------------ */

export const SELF_SERVE_PASSCODE_LENGTH = 6;
// Wrong passcodes before the link locks. The link itself is a 256-bit
// secret, so this guards a link that has gone astray, not guessing.
export const SELF_SERVE_MAX_ATTEMPTS = 5;
// Idle time before a participant's open form needs the passcode again —
// a shared tablet, or a phone left on a table.
export const SELF_SERVE_IDLE_MINUTES = 30;

export const sendToParticipantSchema = z.object({ formId: z.string().uuid() });
export const unlockSchema = z.object({
  passcode: z.string().trim().regex(/^\d{6}$/, { message: "The passcode is six digits" }),
});

/* ------------------------------------------------------------------ *
 * The kiosk (M13: NMBM "fills it on tablets").
 *
 * The participant sits with a tablet and fills in one form. The worker
 * starts it from the record, which gives a short code; the tablet sits
 * on /kiosk and takes the code. The tablet never holds a staff session,
 * and entering a code signs out any that's there.
 * ------------------------------------------------------------------ */

// No 0/O, 1/I/L, 2/Z, 5/S, 8/B: read aloud or off a phone screen in a
// lobby, none of them can be taken for another.
export const KIOSK_CODE_ALPHABET = "ACDEFGHJKMNPQRTUVWXY34679";
export const KIOSK_CODE_LENGTH = 6;
// Codes are short so a person can type them, so guessing is held back
// by counting misses: per address, and across all of them so a spread
// of addresses gains nothing. A miss can be no more than a typo, so the
// per-address allowance is generous.
export const KIOSK_MAX_MISSES_PER_ADDRESS = 10;
export const KIOSK_MAX_MISSES_OVERALL = 100;
export const KIOSK_LOCKOUT_MINUTES = 15;

// What's typed is tidied before it's checked: spaces, a dash and lower
// case are how people copy a code, not a different code.
export function normalizeKioskCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]/g, "");
}

export const kioskStartSchema = z.object({
  code: z
    .string()
    .max(20)
    .transform(normalizeKioskCode)
    .pipe(z.string().length(KIOSK_CODE_LENGTH, { message: `The code is ${KIOSK_CODE_LENGTH} letters and numbers` })),
});

// Where a kiosk session stands, derived from its timestamps every time
// it's read (CLAUDE.md rule 9) — a code expiring or a tablet going idle
// is the clock's doing, so nothing has to remember to record it.
export const KIOSK_STATES = ["waiting", "code_expired", "in_use", "timed_out", "ended", "submitted"] as const;
export type KioskState = (typeof KIOSK_STATES)[number];

// An answer as words: option labels rather than their stored values.
// Shared so the screen, the print view and the record export can't
// describe the same answer differently.
export function answerText(
  q: { type: QuestionType; options: QuestionOption[]; subquestions?: QuestionOption[] },
  value: AnswerValue | undefined,
): string | null {
  if (value === undefined) return null;
  if (isGridAnswer(value)) return gridAnswerText(q, value);
  const options = q.type === "yes_no" ? YES_NO_OPTIONS : q.options;
  const label = (v: string) => options.find((o) => o.value === v)?.label ?? v;
  if (Array.isArray(value)) return value.map(label).join(", ");
  if (q.type === "yes_no" || SINGLE_CHOICE_TYPES.has(q.type)) return label(String(value));
  return String(value);
}

// A grid in words, one row to a line, in the grid's own order:
// "Sleep: Agree". Rows left blank are left out. Lines rather than one
// run-on string, because a ten-row grid read as a sentence is
// unreadable; every place that shows an answer keeps its line breaks.
export function gridAnswerText(
  q: { options: QuestionOption[]; subquestions?: QuestionOption[] },
  value: GridAnswer,
): string {
  const label = (v: string) => q.options.find((o) => o.value === v)?.label ?? v;
  const lines: string[] = [];
  for (const row of q.subquestions ?? []) {
    const picked = value[row.value];
    if (!gridEntryAnswered(picked)) continue;
    lines.push(`${row.label}: ${(Array.isArray(picked) ? picked : [picked!]).map(label).join(", ")}`);
  }
  return lines.join("\n");
}
