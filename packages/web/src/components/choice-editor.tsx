import { CHOICE_TYPES, isGridType, type QuestionOption } from "@nmbm/shared";

const inputClass = "nmbm-control";

// Option values are made here, once, and never shown. Rewording an
// option's label keeps its value, so answers and rules that name it
// survive the edit. A grid's questions get values the same way.
export const newChoiceValue = () => crypto.randomUUID().slice(0, 8);

const blank = (): QuestionOption => ({ value: newChoiceValue(), label: "" });
const labelled = (labels: string[]): QuestionOption[] => labels.map((label) => ({ value: newChoiceValue(), label }));

// Scales people reach for, so a five-point agreement scale is one click
// rather than five boxes typed in.
const SCALE_PRESETS: { name: string; labels: string[] }[] = [
  { name: "Disagree to agree", labels: ["Strongly disagree", "Disagree", "Neutral", "Agree", "Strongly agree"] },
  { name: "Never to always", labels: ["Never", "Rarely", "Sometimes", "Often", "Always"] },
  { name: "Poor to excellent", labels: ["Poor", "Fair", "Good", "Very good", "Excellent"] },
  { name: "1 to 5", labels: ["1", "2", "3", "4", "5"] },
  { name: "0 to 10", labels: ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10"] },
];

export type ChoicePatch = { options?: QuestionOption[]; subquestions?: QuestionOption[] };

// What a question starts with when its kind of answer changes: boxes to
// fill in where it needs them, and a usual scale where it's a scale.
// Anything already typed is kept.
export function startingChoices(
  type: string,
  current: { options: QuestionOption[]; subquestions?: QuestionOption[] },
): ChoicePatch {
  const patch: ChoicePatch = {};
  const isScale = type === "rating_scale" || type === "rating_grid";
  if ((CHOICE_TYPES.has(type) || isGridType(type)) && current.options.length === 0) {
    patch.options = isScale ? labelled(type === "rating_scale" ? SCALE_PRESETS[3].labels : SCALE_PRESETS[0].labels) : [blank(), blank()];
  }
  if (isGridType(type) && (current.subquestions ?? []).length === 0) patch.subquestions = [blank(), blank()];
  return patch;
}

// The options as one line, for a published version read back.
export function choicesSummary(q: { type: string; options: QuestionOption[]; subquestions?: QuestionOption[] }) {
  if (isGridType(q.type)) {
    const rows = (q.subquestions ?? []).map((o) => o.label).join(" / ");
    const cols = q.options.map((o) => o.label).join(" / ");
    return `${rows} — ${cols}`;
  }
  return q.options.map((o) => o.label).join(" / ");
}

function OptionList({
  title,
  hint,
  noun,
  list,
  onChange,
  presets,
}: {
  title: string;
  hint?: string;
  noun: string;
  list: QuestionOption[];
  onChange: (list: QuestionOption[]) => void;
  presets?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm">
        {title}
        {hint && <span className="text-xs text-ds-muted"> · {hint}</span>}
      </span>
      {presets && (
        <div className="flex flex-wrap items-center gap-1 text-xs text-ds-muted">
          Use a scale:
          {SCALE_PRESETS.map((p) => (
            <button
              key={p.name}
              type="button"
              onClick={() => onChange(labelled(p.labels))}
              title={`Replaces the ${noun}s with: ${p.labels.join(", ")}`}
              className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
            >
              {p.name}
            </button>
          ))}
        </div>
      )}
      {list.map((o, j) => (
        <div key={o.value} className="flex gap-2">
          <input
            value={o.label}
            aria-label={`${noun[0].toUpperCase()}${noun.slice(1)} ${j + 1}`}
            onChange={(e) => onChange(list.map((x, k) => (k === j ? { ...x, label: e.target.value } : x)))}
            className={`${inputClass} flex-1`}
          />
          <button
            type="button"
            disabled={j === 0}
            onClick={() => {
              const next = [...list];
              [next[j - 1], next[j]] = [next[j], next[j - 1]];
              onChange(next);
            }}
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
            aria-label={`Move ${noun} ${j + 1} up`}
          >
            ↑
          </button>
          <button
            type="button"
            onClick={() => onChange(list.filter((_, k) => k !== j))}
            className="nmbm-btn nmbm-btn--danger nmbm-btn--sm"
          >
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...list, blank()])}
        className="self-start text-xs text-ds-muted underline underline-offset-2"
      >
        Add {/^[aeiou]/.test(noun) ? "an" : "a"} {noun}
      </button>
    </div>
  );
}

// The options of a choice question, or a grid's questions and choices,
// in any of the three builders. Nothing for a question that has none.
export function ChoiceEditor({
  type,
  options,
  subquestions,
  onChange,
}: {
  type: string | null | undefined;
  options: QuestionOption[];
  subquestions?: QuestionOption[];
  onChange: (patch: ChoicePatch) => void;
}) {
  if (!type) return null;
  if (type === "rating_grid") {
    return (
      <div className="flex flex-col gap-3 rounded bg-ds-subtle p-2">
        <OptionList
          title="Questions"
          hint="down the left, one answer each"
          noun="question"
          list={subquestions ?? []}
          onChange={(list) => onChange({ subquestions: list })}
        />
        <OptionList
          title="Scale"
          hint="across the top"
          noun="point"
          list={options}
          onChange={(list) => onChange({ options: list })}
          presets
        />
      </div>
    );
  }
  if (type === "checkbox_grid") {
    return (
      <div className="flex flex-col gap-3 rounded bg-ds-subtle p-2">
        <OptionList
          title="Questions"
          hint="across the top, any number ticked under each"
          noun="question"
          list={subquestions ?? []}
          onChange={(list) => onChange({ subquestions: list })}
        />
        <OptionList
          title="Choices"
          hint="down the left"
          noun="choice"
          list={options}
          onChange={(list) => onChange({ options: list })}
        />
      </div>
    );
  }
  if (!CHOICE_TYPES.has(type)) return null;
  return (
    <OptionList
      title={type === "rating_scale" ? "Scale" : "Options"}
      hint={type === "rating_scale" ? "lowest first, shown in a row" : undefined}
      noun={type === "rating_scale" ? "point" : "option"}
      list={options}
      onChange={(list) => onChange({ options: list })}
      presets={type === "rating_scale"}
    />
  );
}
