import { z } from "zod";

// SOAP, DAP and GIRP: the clinical session notes NMBM's clinicians wrote in
// Word ("CMS 2.0" templates, shared Oct 22, 2026), as structured forms. All
// three open with the same page — the session, a risk assessment, progress,
// what changed and the mental status checkboxes — and differ only in their
// narrative sections.
//
// The forms are fixed here, not built by the administrator: what a section
// is called and what it holds is clinical documentation practice, and the
// server checks every note against it. The administrator decides which of
// them staff are offered, through Settings → Note templates (a template
// with a clinical form).

export const CLINICAL_NOTE_FORMS = ["soap", "dap", "girp"] as const;
export type ClinicalNoteForm = (typeof CLINICAL_NOTE_FORMS)[number];

type Option<V extends string> = { readonly value: V; readonly label: string };
const options = <V extends string>(list: readonly (readonly [V, string])[]) =>
  list.map(([value, label]) => ({ value, label })) as readonly Option<V>[];
const values = <V extends string>(list: readonly (readonly [V, string])[]) =>
  list.map(([v]) => v) as unknown as readonly [V, ...V[]];

const SESSION_TYPE_LIST = [
  ["individual", "Individual"],
  ["couple", "Couple"],
  ["group", "Group"],
] as const;
export const SESSION_TYPES = values(SESSION_TYPE_LIST);
export const SESSION_TYPE_OPTIONS = options(SESSION_TYPE_LIST);

// "Danger to". None says somebody asked and the answer was no, which is
// not the same as nobody asking — so one of these is always ticked, and
// None can't sit beside anything else.
const DANGER_LIST = [
  ["none", "None"],
  ["self", "Self"],
  ["ideations", "Ideations"],
  ["plan", "Plan"],
  ["intent", "Intent"],
  ["attempt", "Attempt"],
] as const;
export const DANGER_TO = values(DANGER_LIST);
export const DANGER_TO_OPTIONS = options(DANGER_LIST);

const STATUS_LIST = [
  ["no_change", "No change"],
  ["improvement", "Improvement"],
  ["set_back", "Set back"],
  ["deteriorating", "Deteriorating"],
] as const;
export const CLIENT_PROGRESS = values(STATUS_LIST);
export const CLIENT_PROGRESS_OPTIONS = options(STATUS_LIST);

// More than one can be true of a session (engaged and cooperative), so
// these are checkboxes, as on the paper form.
const RESPONSE_LIST = [
  ["engaged", "Engaged"],
  ["uninterested", "Uninterested"],
  ["cooperative", "Cooperative"],
  ["combative", "Combative"],
] as const;
export const TREATMENT_RESPONSES = values(RESPONSE_LIST);
export const TREATMENT_RESPONSE_OPTIONS = options(RESPONSE_LIST);

// The mental status checkboxes, in the paper form's order.
export const MENTAL_STATUS = {
  appearance: { label: "Appearance", options: options([["appropriate", "Appropriate"], ["disheveled", "Disheveled"], ["unkempt", "Unkempt"], ["overly_groomed", "Overly groomed"]] as const) },
  judgment: { label: "Judgment", options: options([["intact", "Intact"], ["impaired", "Impaired"], ["questionable", "Questionable"]] as const) },
  insight: { label: "Insight", options: options([["good", "Good"], ["fair", "Fair"], ["poor", "Poor"]] as const) },
  speech: { label: "Speech", options: options([["normal", "Normal"], ["pressured", "Pressured"], ["slurred", "Slurred"], ["slow", "Slow"], ["tangential", "Tangential"]] as const) },
  mood: { label: "Mood", options: options([["stable", "Stable"], ["depressed", "Depressed"], ["anxious", "Anxious"], ["irritable", "Irritable"], ["euthymic", "Euthymic"], ["elevated", "Elevated"]] as const) },
  mental_state: {
    label: "Mental state",
    options: options([["within_normal_limits", "Within normal limits"], ["disassociation", "Disassociation"], ["delusions", "Delusions"], ["paranoid", "Paranoid"], ["hallucinations", "Hallucinations"]] as const),
  },
  thought_process: {
    label: "Thought process",
    options: options([["logical", "Logical"], ["irrelevant_detail", "Irrelevant detail"], ["disorganized", "Disorganized"], ["interrupted_thinking", "Interrupted thinking"], ["illogical_connections", "Illogical connections"]] as const),
  },
  behavior: {
    label: "Behavior",
    options: options([["appropriate", "Appropriate"], ["poor_eye_contact", "Poor eye contact"], ["distant_distracted", "Distant / distracted"], ["hostile", "Hostile"], ["agitated", "Agitated"]] as const),
  },
} as const;
export type MentalStatusArea = keyof typeof MENTAL_STATUS;
export const MENTAL_STATUS_AREAS = Object.keys(MENTAL_STATUS) as MentalStatusArea[];

export type ClinicalSection = {
  readonly key: string;
  readonly letter: string;
  readonly label: string;
  // What belongs in it, and the example from the clinician's template.
  // Shown as help and placeholder, never filled in: an example left in a
  // note would be read as something the client said.
  readonly help: string;
  readonly example: string;
};

export const CLINICAL_NOTE_FORM_DEFS: Record<
  ClinicalNoteForm,
  {
    readonly label: string;
    readonly name: string;
    // Where the mental status checkboxes sit. SOAP's paper form has them
    // in Objective, which is what they are; the others in the opening
    // page. Stored the same either way.
    readonly mentalStatusIn: "header" | string;
    readonly sections: readonly ClinicalSection[];
  }
> = {
  soap: {
    label: "SOAP",
    name: "SOAP note",
    mentalStatusIn: "objective",
    sections: [
      {
        key: "subjective",
        letter: "S",
        label: "Subjective",
        help: "The client's self-reported experiences, emotions or concerns.",
        example: "Client reports feeling on edge and having trouble sleeping. Denies suicidal ideation.",
      },
      {
        key: "objective",
        letter: "O",
        label: "Objective",
        help: "Your direct observations, mental status and measurable data.",
        example: "Well groomed, good eye contact, normal speech, anxious mood, logical thought process.",
      },
      {
        key: "assessment",
        letter: "A",
        label: "Assessment",
        help: "Your interpretation of the client's current functioning and progress, and any updates to diagnosis or treatment focus.",
        example: "Anxiety symptoms persist but client is using coping skills between sessions; progress toward sleep goal.",
      },
      {
        key: "plan",
        letter: "P",
        label: "Plan",
        help: "Next steps, interventions used, homework and goals for future sessions.",
        example: "Continue CBT for anxiety; practice sleep hygiene routine nightly; next session in one week.",
      },
    ],
  },
  dap: {
    label: "DAP",
    name: "DAP note",
    mentalStatusIn: "header",
    sections: [
      {
        key: "data",
        letter: "D",
        label: "Data",
        help: "What was said and done in the session: what the client reported and what you observed.",
        example: "Client reports feeling on edge and having trouble sleeping. Appeared anxious, with good eye contact and logical thought process.",
      },
      {
        key: "assessment",
        letter: "A",
        label: "Assessment",
        help: "Your interpretation of the client's functioning and progress.",
        example: "Anxiety symptoms persist but client is using coping skills between sessions.",
      },
      {
        key: "plan",
        letter: "P",
        label: "Plan",
        help: "Next steps, homework and the focus of the next session.",
        example: "Practice sleep hygiene routine nightly; next session will review sleep log.",
      },
    ],
  },
  girp: {
    label: "GIRP",
    name: "GIRP note",
    mentalStatusIn: "header",
    sections: [
      {
        key: "goal",
        letter: "G",
        label: "Goal",
        help: "The client's therapy objectives for this session or for ongoing treatment.",
        example: "Reduce anxiety so client can sleep through the night at least five nights a week.",
      },
      {
        key: "intervention",
        letter: "I",
        label: "Intervention",
        help: "The specific interventions and techniques you used to address the goal.",
        example: "Taught progressive muscle relaxation; reviewed thought record from last week.",
      },
      {
        key: "response",
        letter: "R",
        label: "Response",
        help: "How the client responded to the interventions.",
        example: "Client engaged in the exercise and reported feeling calmer by the end of the session.",
      },
      {
        key: "plan",
        letter: "P",
        label: "Plan",
        help: "Next steps, homework and goals for future sessions.",
        example: "Practice relaxation nightly before bed; next session in one week.",
      },
    ],
  },
};

export const isClinicalNoteForm = (v: unknown): v is ClinicalNoteForm =>
  typeof v === "string" && (CLINICAL_NOTE_FORMS as readonly string[]).includes(v);

const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Give the time as hours and minutes");
const text = (max: number, what: string) => z.string().trim().max(max, `Keep ${what} under ${max.toLocaleString("en-US")} characters`);

const mentalStatusSchema = z
  .object(
    Object.fromEntries(
      MENTAL_STATUS_AREAS.map((area) => [
        area,
        z.array(z.enum(MENTAL_STATUS[area].options.map((o) => o.value) as unknown as [string, ...string[]])).optional(),
      ]),
    ) as Record<MentalStatusArea, z.ZodOptional<z.ZodArray<z.ZodEnum<[string, ...string[]]>>>>,
  )
  .strict();

// The content of a clinical note: the shared opening page and the form's
// narrative sections. The client's name and date of birth are not here —
// they are the record's, read from it — and neither is the session date,
// which is the note's date of service.
const clinicalContentShape = z
  .object({
    sessionType: z.enum(SESSION_TYPES, { errorMap: () => ({ message: "Say whether it was an individual, couple or group session" }) }),
    startTime: time,
    endTime: time,
    diagnosis: text(300, "the diagnosis").optional(),
    dangerTo: z
      .array(z.enum(DANGER_TO))
      .min(1, "Complete the risk assessment: tick None if there is no danger")
      .refine((v) => !(v.includes("none") && v.length > 1), "None can't be ticked with anything else")
      .refine((v) => new Set(v).size === v.length, "Tick each once"),
    progress: z.enum(CLIENT_PROGRESS).nullish(),
    response: z.array(z.enum(TREATMENT_RESPONSES)).optional(),
    changes: text(4000, "the changes since last session").optional(),
    mentalStatus: mentalStatusSchema.optional(),
    sections: z.record(z.string(), z.string()),
  })
  .strict()
  .refine((v) => v.endTime > v.startTime, { message: "The session has to end after it starts", path: ["endTime"] });

export type ClinicalNoteContent = z.infer<typeof clinicalContentShape>;

// Checked against one form: exactly its sections, each written. A SOAP
// note with no Assessment isn't a SOAP note.
export function clinicalContentSchema(form: ClinicalNoteForm) {
  const def = CLINICAL_NOTE_FORM_DEFS[form];
  return clinicalContentShape.superRefine((v, ctx) => {
    for (const key of Object.keys(v.sections)) {
      if (!def.sections.some((s) => s.key === key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["sections", key], message: `A ${def.label} note has no "${key}" section` });
      }
    }
    for (const s of def.sections) {
      const written = v.sections[s.key]?.trim() ?? "";
      if (!written) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["sections", s.key], message: `Write the ${s.label} section` });
      else if (written.length > 10000) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["sections", s.key], message: `Keep ${s.label} under 10,000 characters` });
    }
  });
}

// Tidied for storage: text trimmed, empty optional answers dropped,
// checkboxes in the form's order, the sections in the form's order.
export function parseClinicalContent(form: ClinicalNoteForm, raw: unknown): ClinicalNoteContent {
  const v = clinicalContentSchema(form).parse(raw);
  const def = CLINICAL_NOTE_FORM_DEFS[form];
  const inOrder = <T extends string>(picked: readonly T[] | undefined, order: readonly { value: T }[] | readonly T[]) => {
    const keys = order.map((o) => (typeof o === "string" ? o : o.value)) as T[];
    return keys.filter((k) => picked?.includes(k));
  };
  const mentalStatus: Partial<Record<MentalStatusArea, string[]>> = {};
  for (const area of MENTAL_STATUS_AREAS) {
    const picked = inOrder(v.mentalStatus?.[area] as string[] | undefined, MENTAL_STATUS[area].options);
    if (picked.length) mentalStatus[area] = picked;
  }
  return {
    sessionType: v.sessionType,
    startTime: v.startTime,
    endTime: v.endTime,
    ...(v.diagnosis ? { diagnosis: v.diagnosis } : {}),
    dangerTo: inOrder(v.dangerTo, DANGER_TO),
    ...(v.progress ? { progress: v.progress } : {}),
    ...(v.response?.length ? { response: inOrder(v.response, TREATMENT_RESPONSES) } : {}),
    ...(v.changes ? { changes: v.changes } : {}),
    ...(Object.keys(mentalStatus).length ? { mentalStatus } : {}),
    sections: Object.fromEntries(def.sections.map((s) => [s.key, v.sections[s.key].trim()])),
  };
}

const labelOf = (list: readonly { value: string; label: string }[], value: string) =>
  list.find((o) => o.value === value)?.label ?? value;

// "10:00" as "10:00 AM", the way the paper form reads.
export function formatClockTime(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

// The opening page as label/value lines, in the form's order, leaving out
// what wasn't answered. The screen, the review dialog and the printed
// record all read a note through this, so they can't disagree.
export function clinicalHeaderLines(content: ClinicalNoteContent): { label: string; value: string }[] {
  const lines: { label: string; value: string }[] = [
    {
      label: "Session",
      value: `${labelOf(SESSION_TYPE_OPTIONS, content.sessionType)}, ${formatClockTime(content.startTime)} to ${formatClockTime(content.endTime)}`,
    },
  ];
  if (content.diagnosis) lines.push({ label: "Diagnosis", value: content.diagnosis });
  lines.push({ label: "Danger to", value: content.dangerTo.map((d) => labelOf(DANGER_TO_OPTIONS, d)).join(", ") });
  if (content.progress) lines.push({ label: "Status", value: labelOf(CLIENT_PROGRESS_OPTIONS, content.progress) });
  if (content.response?.length) {
    lines.push({ label: "Response to treatment", value: content.response.map((r) => labelOf(TREATMENT_RESPONSE_OPTIONS, r)).join(", ") });
  }
  if (content.changes) lines.push({ label: "Notable changes since last session", value: content.changes });
  return lines;
}

export function mentalStatusLines(content: ClinicalNoteContent): { label: string; value: string }[] {
  return MENTAL_STATUS_AREAS.flatMap((area) => {
    const picked = content.mentalStatus?.[area];
    if (!picked?.length) return [];
    return [{ label: MENTAL_STATUS[area].label, value: picked.map((p) => labelOf(MENTAL_STATUS[area].options, p)).join(", ") }];
  });
}

// The whole note as plain text, in section order. Stored as the note's
// body when it's written or revised, so everything that reads a note's
// text — the review queue, the record export, the returned-notes list —
// reads a clinical one in full without knowing about forms. The content
// stays the record; the body is always rewritten from it, in the same
// statement, and nowhere else.
export function renderClinicalNote(form: ClinicalNoteForm, content: ClinicalNoteContent) {
  const def = CLINICAL_NOTE_FORM_DEFS[form];
  const line = (l: { label: string; value: string }) => `${l.label}: ${l.value}`;
  const mental = mentalStatusLines(content);
  const mentalBlock = mental.length ? ["Mental status", ...mental.map(line)].join("\n") : null;
  const parts = [def.name, clinicalHeaderLines(content).map(line).join("\n")];
  if (def.mentalStatusIn === "header" && mentalBlock) parts.push(mentalBlock);
  for (const s of def.sections) {
    const block = [`${s.label} (${s.letter})`];
    if (def.mentalStatusIn === s.key && mentalBlock) block.push(mentalBlock);
    block.push(content.sections[s.key]);
    parts.push(block.join("\n"));
  }
  return parts.join("\n\n");
}
