import { useEffect, useState } from "react";
import {
  noteTemplateSections,
  visibleNoteTemplateItems,
  type AnswerValue,
  type Answers,
  type ContactResult,
  type NoteTemplateItem,
  type QuestionType,
} from "@nmbm/shared";
import { api } from "../lib/api.js";
import { QuestionField } from "./question-field.js";
import { IntakeText } from "./intake-form-fields.js";

const inputClass = "nmbm-control";

// A built note template's questions, as the worker fills them in. Used by
// the note form, a returned note's revision, and the builder's preview,
// so a question looks the same to whoever laid it out and whoever answers.
export function NoteTemplateFields({
  items,
  answers,
  onAnswer,
  contactResult,
  disabled,
}: {
  items: NoteTemplateItem[];
  answers: Answers;
  onAnswer: (stableId: string, value: AnswerValue | null) => void;
  contactResult: ContactResult;
  disabled?: boolean;
}) {
  const visible = visibleNoteTemplateItems(items, answers, { contactResult });
  const groups: { heading: NoteTemplateItem | null; items: NoteTemplateItem[] }[] = [];
  for (const item of [...items].sort((a, b) => a.sortOrder - b.sortOrder)) {
    if (!visible.has(item.stableId)) continue;
    if (item.kind === "section") groups.push({ heading: item, items: [] });
    else if (groups.length === 0) groups.push({ heading: null, items: [item] });
    else groups[groups.length - 1].items.push(item);
  }

  return (
    <div className="mt-3 flex flex-col gap-4">
      {groups
        .filter((g) => g.items.length > 0)
        .map((group, i) => (
          <section key={group.heading?.stableId ?? `start-${i}`} className="flex flex-col gap-4">
            {group.heading && <h3 className="ds-section-heading border-t border-ds-border pt-3">{group.heading.title}</h3>}
            {group.items.map((item) =>
              item.kind === "info" ? (
                <div key={item.stableId} className="nmbm-alert nmbm-alert--info text-sm">
                  <div>
                    <p className="font-medium text-ds-ink">{item.title}</p>
                    {item.body && <IntakeText text={item.body} className="mt-1" />}
                  </div>
                </div>
              ) : (
                <NoteQuestion
                  key={item.stableId}
                  item={item}
                  value={answers[item.stableId]}
                  onChange={(v) => onAnswer(item.stableId, v)}
                  disabled={disabled}
                />
              ),
            )}
          </section>
        ))}
    </div>
  );
}

// Text and time are drawn here, for the placeholder and the time of day
// the forms' questions don't have; the rest are the forms' own.
function NoteQuestion({
  item,
  value,
  onChange,
  disabled,
}: {
  item: NoteTemplateItem;
  value: AnswerValue | undefined;
  onChange: (value: AnswerValue | null) => void;
  disabled?: boolean;
}) {
  const type = item.questionType ?? "short_text";
  if (type !== "short_text" && type !== "long_text" && type !== "time") {
    return (
      <QuestionField
        question={{
          stableId: item.stableId,
          sortOrder: item.sortOrder,
          type: type as QuestionType,
          prompt: item.title,
          helpText: item.body ?? null,
          section: null,
          required: item.required,
          options: item.options,
          subquestions: item.subquestions,
          showIf: null,
        }}
        value={value}
        onChange={onChange}
        disabled={disabled}
      />
    );
  }
  const id = `nq-${item.stableId}`;
  const text = typeof value === "string" ? value : "";
  const set = (v: string) => onChange(v === "" ? null : v);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-ds-ink">
        {item.title}
        {item.required && <span className="text-state-alert"> *</span>}
      </label>
      {item.body && <p className="text-xs text-ds-muted">{item.body}</p>}
      {type === "long_text" ? (
        <textarea
          id={id}
          rows={4}
          disabled={disabled}
          value={text}
          placeholder={item.placeholder ?? undefined}
          onChange={(e) => set(e.target.value)}
          className={`${inputClass} nmbm-textarea`}
        />
      ) : type === "time" ? (
        <input id={id} type="time" disabled={disabled} value={text} onChange={(e) => set(e.target.value)} className={`${inputClass} w-36`} />
      ) : (
        <input
          id={id}
          disabled={disabled}
          value={text}
          placeholder={item.placeholder ?? undefined}
          onChange={(e) => set(e.target.value)}
          className={inputClass}
        />
      )}
    </div>
  );
}

// A built note read back: each section under its heading, label and
// answer, leaving out what wasn't answered — the same reading the
// stored text was written from.
export function BuiltNoteView({ items, answers, contactResult }: { items: NoteTemplateItem[]; answers: Answers; contactResult: ContactResult }) {
  const groups = noteTemplateSections(items, answers, { contactResult });
  if (groups.length === 0) return <p className="text-sm text-ds-muted">Nothing was filled in.</p>;
  return (
    <div className="flex flex-col gap-3">
      {groups.map((g, i) => (
        <div key={i}>
          {g.heading && <h4 className="text-sm font-medium text-ds-ink">{g.heading}</h4>}
          <dl className="mt-1 grid gap-x-3 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
            {g.lines.map((l, j) => (
              <div key={j} className="contents">
                <dt className="text-ds-muted">{l.label}</dt>
                <dd className="whitespace-pre-wrap text-ds-ink">{l.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}

// The questions of the version a note was written on. Versions never
// change once published, so one fetch each per visit is enough.
const versions = new Map<string, Promise<NoteTemplateItem[] | null>>();

export function useTemplateVersion(versionId: string | null) {
  const [items, setItems] = useState<NoteTemplateItem[] | null>(null);
  useEffect(() => {
    if (!versionId) return;
    let live = true;
    let pending = versions.get(versionId);
    if (!pending) {
      pending = api<{ items: NoteTemplateItem[] }>(`/api/note-template-versions/${versionId}`)
        .then((v) => v.items)
        .catch(() => null);
      versions.set(versionId, pending);
    }
    void pending.then((v) => live && setItems(v));
    return () => {
      live = false;
    };
  }, [versionId]);
  return items;
}
