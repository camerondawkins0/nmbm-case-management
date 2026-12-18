import { YES_NO_OPTIONS, isGridAnswer, type AnswerValue, type GridAnswer, type QuestionOption } from "@nmbm/shared";
import type { FormQuestion } from "../lib/types.js";

const inputClass = "nmbm-control";

// One question as the person filling the form sees it. The same
// component renders the staff page, the builder's preview, and — when
// it's built — the participant's own link, so a question can't look one
// way to the author and another to the person answering.
export function QuestionField({
  question,
  value,
  onChange,
  disabled,
}: {
  question: FormQuestion;
  value: AnswerValue | undefined;
  onChange: (value: AnswerValue | null) => void;
  disabled?: boolean;
}) {
  const id = `q-${question.stableId}`;
  const options = question.type === "yes_no" ? YES_NO_OPTIONS : question.options;

  let control;
  switch (question.type) {
    case "short_text":
      control = (
        <input
          id={id}
          disabled={disabled}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
          className={inputClass}
        />
      );
      break;
    case "long_text":
      control = (
        <textarea
          id={id}
          rows={3}
          disabled={disabled}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
          className={inputClass}
        />
      );
      break;
    case "date":
      control = (
        <input
          id={id}
          type="date"
          disabled={disabled}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
          className={`${inputClass} w-44`}
        />
      );
      break;
    case "number":
      control = (
        <input
          id={id}
          type="number"
          disabled={disabled}
          value={typeof value === "number" ? String(value) : ""}
          onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
          className={`${inputClass} w-32`}
        />
      );
      break;
    case "dropdown":
      control = (
        <select
          id={id}
          disabled={disabled}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
          className={`${inputClass} max-w-md`}
        >
          {/* Left in even when required: picking nothing is how a
              dropdown says it hasn't been answered yet. */}
          <option value="">Choose…</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
      break;
    case "rating_scale":
      control = (
        <div role="radiogroup" aria-labelledby={`${id}-label`} className="flex flex-col gap-1">
          <div className="ds-scale">
            {options.map((o) => (
              <label key={o.value} className="ds-scale__point">
                <input
                  type="radio"
                  name={id}
                  disabled={disabled}
                  checked={value === o.value}
                  onChange={() => onChange(o.value)}
                />
                <span>{o.label}</span>
              </label>
            ))}
          </div>
          {value !== undefined && !disabled && !question.required && (
            <button
              type="button"
              onClick={() => onChange(null)}
              className="self-start text-xs text-ds-muted underline-offset-2 hover:underline"
            >
              Clear
            </button>
          )}
        </div>
      );
      break;
    case "rating_grid":
    case "checkbox_grid":
      control = (
        <GridField
          id={id}
          kind={question.type}
          rows={question.subquestions ?? []}
          options={options}
          value={isGridAnswer(value) ? value : {}}
          onChange={onChange}
          disabled={disabled}
          clearable={!question.required}
        />
      );
      break;
    case "yes_no":
    case "single_choice":
      control = (
        <div role="radiogroup" aria-labelledby={`${id}-label`} className="flex flex-col gap-1">
          {options.map((o) => (
            <label key={o.value} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name={id}
                disabled={disabled}
                checked={value === o.value}
                onChange={() => onChange(o.value)}
              />
              {o.label}
            </label>
          ))}
          {/* A radio can't be unticked, and "I picked the wrong one and
              they didn't answer" is a real thing to need. */}
          {value !== undefined && !disabled && !question.required && (
            <button
              type="button"
              onClick={() => onChange(null)}
              className="self-start text-xs text-ds-muted underline-offset-2 hover:underline"
            >
              Clear
            </button>
          )}
        </div>
      );
      break;
    case "multi_choice": {
      const chosen = Array.isArray(value) ? value : [];
      control = (
        <div role="group" aria-labelledby={`${id}-label`} className="flex flex-col gap-1">
          {options.map((o) => (
            <label key={o.value} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                disabled={disabled}
                checked={chosen.includes(o.value)}
                onChange={(e) => {
                  const next = e.target.checked
                    ? [...chosen, o.value]
                    : chosen.filter((v) => v !== o.value);
                  onChange(next.length === 0 ? null : next);
                }}
              />
              {o.label}
            </label>
          ))}
        </div>
      );
      break;
    }
  }

  // Everything but a typed answer and a dropdown is a group of radios or
  // boxes.
  const grouped = !["short_text", "long_text", "date", "number", "dropdown"].includes(question.type);
  const prompt = (
    <>
      {question.prompt}
      {question.required && <span className="text-state-alert"> *</span>}
    </>
  );

  return (
    <div className="flex flex-col gap-1.5">
      {/* A group of radios or boxes has no single input to point a
          <label> at; the group names itself from this heading instead. */}
      {grouped ? (
        <span id={`${id}-label`} className="text-sm font-medium text-ds-ink">
          {prompt}
        </span>
      ) : (
        <label id={`${id}-label`} htmlFor={id} className="text-sm font-medium text-ds-ink">
          {prompt}
        </label>
      )}
      {question.helpText && <p className="text-xs text-ds-muted">{question.helpText}</p>}
      {control}
    </div>
  );
}

// A grid: several questions answered from one set of choices.
//
// A rating scale grid has its questions down the left and the scale
// across the top, one choice a row. A checkbox grid is the other way
// round, as Cameron asked: its questions across the top and the choices
// down the left, any number ticked in each column. Where there isn't
// room for the table (a phone, the builder's preview), each question
// becomes its own short list instead: the same questions, choices and
// answer. Which one shows is the CSS's choice, by the space the grid has.
function GridField({
  id,
  kind,
  rows,
  options,
  value,
  onChange,
  disabled,
  clearable,
}: {
  id: string;
  kind: "rating_grid" | "checkbox_grid";
  rows: QuestionOption[];
  options: QuestionOption[];
  value: GridAnswer;
  onChange: (value: AnswerValue | null) => void;
  disabled?: boolean;
  clearable: boolean;
}) {
  const checkbox = kind === "checkbox_grid";
  const picked = (row: string) => value[row];
  const isOn = (row: string, option: string) => {
    const v = picked(row);
    return Array.isArray(v) ? v.includes(option) : v === option;
  };
  // An empty grid is sent as a cleared answer, not as {}: nothing ticked
  // is not answered, the same as an empty multiple choice.
  const commit = (next: GridAnswer) => onChange(Object.keys(next).length === 0 ? null : next);
  const set = (row: string, option: string, on: boolean) => {
    const next = { ...value };
    if (!checkbox) next[row] = option;
    else {
      const was = Array.isArray(next[row]) ? (next[row] as string[]) : [];
      const list = on ? [...was.filter((v) => v !== option), option] : was.filter((v) => v !== option);
      // Kept in the choices' order, whatever order they were ticked in.
      const ordered = options.map((o) => o.value).filter((v) => list.includes(v));
      if (ordered.length === 0) delete next[row];
      else next[row] = ordered;
    }
    commit(next);
  };
  const clearRow = (row: string) => {
    const next = { ...value };
    delete next[row];
    commit(next);
  };

  const input = (row: QuestionOption, option: QuestionOption, layout: "table" | "list") => (
    <input
      type={checkbox ? "checkbox" : "radio"}
      // Each row's radios are their own group, and the phone list's
      // apart from the table's, so the two never take each other's ticks.
      name={checkbox ? undefined : `${id}-${layout}-${row.value}`}
      disabled={disabled}
      checked={isOn(row.value, option.value)}
      onChange={(e) => set(row.value, option.value, e.target.checked)}
      aria-label={layout === "table" ? `${row.label}: ${option.label}` : undefined}
    />
  );
  const clear = (row: QuestionOption) =>
    !checkbox && clearable && !disabled && picked(row.value) !== undefined ? (
      <button
        type="button"
        onClick={() => clearRow(row.value)}
        className="text-xs text-ds-muted underline-offset-2 hover:underline"
        aria-label={`Clear ${row.label}`}
      >
        Clear
      </button>
    ) : null;

  return (
    <div role="group" aria-labelledby={`${id}-label`} className="ds-grid-question">
      <div className="ds-grid-question__table">
        <table>
          {checkbox ? (
            <>
              <thead>
                <tr>
                  <td />
                  {rows.map((r) => (
                    <th key={r.value} scope="col">
                      {r.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {options.map((o) => (
                  <tr key={o.value}>
                    <th scope="row">{o.label}</th>
                    {rows.map((r) => (
                      <td key={r.value}>{input(r, o, "table")}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </>
          ) : (
            <>
              <thead>
                <tr>
                  <td />
                  {options.map((o) => (
                    <th key={o.value} scope="col">
                      {o.label}
                    </th>
                  ))}
                  {clearable && !disabled && <td />}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.value}>
                    <th scope="row">{r.label}</th>
                    {options.map((o) => (
                      <td key={o.value}>{input(r, o, "table")}</td>
                    ))}
                    {clearable && !disabled && <td>{clear(r)}</td>}
                  </tr>
                ))}
              </tbody>
            </>
          )}
        </table>
      </div>
      <div className="ds-grid-question__list">
        {rows.map((r) => (
          <fieldset key={r.value}>
            <legend>{r.label}</legend>
            {options.map((o) => (
              <label key={o.value} className="flex items-center gap-2 text-sm">
                {input(r, o, "list")}
                {o.label}
              </label>
            ))}
            {clear(r)}
          </fieldset>
        ))}
      </div>
    </div>
  );
}

// Kept as a re-export so pages import one module for questions.
export { answerText } from "@nmbm/shared";

// Consecutive questions under the same heading print together.
export function bySection<Q extends { section: string | null }>(questions: Q[]) {
  const groups: { section: string | null; questions: Q[] }[] = [];
  for (const q of questions) {
    const last = groups[groups.length - 1];
    if (last && last.section === q.section) last.questions.push(q);
    else groups.push({ section: q.section, questions: [q] });
  }
  return groups;
}
