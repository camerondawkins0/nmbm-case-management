import { useCallback, useEffect, useRef, useState } from "react";
import { visibleQuestionIds, type AnswerValue, type Answers } from "@nmbm/shared";
import { QuestionField, bySection } from "./question-field.js";
import type { FormQuestion } from "../lib/types.js";

// The two places a participant fills in a form themselves — their own
// link and the kiosk — share this, so a question can't be asked, shown
// or saved one way in one and another way in the other.

export type ParticipantFormView = { formName: string; questions: FormQuestion[]; answers: Answers };
export type SaveState = "saved" | "unsaved" | "saving";

// Answers save themselves a moment after the participant stops typing,
// sending only what changed. Anything typed while a save can't get
// through is kept and sent with the next one.
export function useAutosavedAnswers(
  send: (patch: Record<string, AnswerValue | null>) => Promise<unknown>,
  onError: (e: unknown) => void,
  active: boolean,
) {
  const [answers, setAnswers] = useState<Answers>({});
  const [saving, setSaving] = useState<SaveState>("saved");
  const dirty = useRef(new Set<string>());
  const answersRef = useRef<Answers>({});
  answersRef.current = answers;

  const flush = useCallback(async () => {
    if (dirty.current.size === 0) return true;
    const keys = [...dirty.current];
    dirty.current.clear();
    setSaving("saving");
    try {
      await send(Object.fromEntries(keys.map((k) => [k, answersRef.current[k] ?? null])));
      setSaving(dirty.current.size > 0 ? "unsaved" : "saved");
      return true;
    } catch (e) {
      keys.forEach((k) => dirty.current.add(k));
      setSaving("unsaved");
      onError(e);
      return false;
    }
  }, [send, onError]);

  useEffect(() => {
    if (saving !== "unsaved" || !active) return;
    const timer = setTimeout(flush, 800);
    return () => clearTimeout(timer);
  }, [answers, saving, active, flush]);

  const change = useCallback((stableId: string, value: AnswerValue | null) => {
    setAnswers((prev) => {
      const next = { ...prev };
      if (value === null) delete next[stableId];
      else next[stableId] = value;
      return next;
    });
    dirty.current.add(stableId);
    setSaving("unsaved");
  }, []);

  // The server's answers, with anything typed here and not yet saved
  // laid over them.
  const adopt = useCallback((server: Answers) => {
    setAnswers((local) => ({
      ...server,
      ...Object.fromEntries([...dirty.current].map((k) => [k, local[k]])),
    }));
    if (dirty.current.size > 0) setSaving("unsaved");
  }, []);

  // Forget everything — the kiosk handing the tablet to the next person.
  const reset = useCallback(() => {
    dirty.current.clear();
    setAnswers({});
    setSaving("saved");
  }, []);

  return { answers, saving, change, flush, adopt, reset };
}

export function ParticipantFormFields({
  questions,
  answers,
  onChange,
}: {
  questions: FormQuestion[];
  answers: Answers;
  onChange: (stableId: string, value: AnswerValue | null) => void;
}) {
  const visible = visibleQuestionIds(questions, answers);
  return (
    <div className="mt-6 flex flex-col gap-6">
      {bySection(questions.filter((q) => visible.has(q.stableId))).map((group, i) => (
        <fieldset key={i} className="nmbm-card nmbm-card--dense">
          {group.section && <legend className="ds-section-heading px-1">{group.section}</legend>}
          <div className="flex flex-col gap-5">
            {group.questions.map((q) => (
              <QuestionField
                key={q.stableId}
                question={q}
                value={answers[q.stableId]}
                onChange={(v) => onChange(q.stableId, v)}
              />
            ))}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

export function SaveIndicator({ saving }: { saving: SaveState }) {
  return (
    <span className="text-xs text-ds-muted" aria-live="polite">
      {saving === "saving" ? "Saving…" : saving === "unsaved" ? "Not saved yet" : "Saved"}
    </span>
  );
}
