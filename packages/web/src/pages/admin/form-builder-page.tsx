import { PageLoading } from "../../components/page-loading.js";
import { Breadcrumbs } from "../../components/breadcrumbs.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import {
  CHOICE_TYPES,
  QUESTION_TYPES,
  YES_NO_OPTIONS,
  saveQuestionsSchema,
  visibleQuestionIds,
  type AnswerValue,
  type Answers,
  type QuestionType,
  type ShowIfCondition,
} from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import { QUESTION_TYPE_LABELS } from "../../lib/labels.js";
import type { AssessmentFormDetail, FormQuestion, FormVersion, Me } from "../../lib/types.js";
import { can } from "../../lib/use-me.js";
import { Pill } from "../../components/flags.js";
import { QuestionField } from "../../components/question-field.js";
import { AutosaveStatus } from "../../components/autosave-status.js";
import { saveProblem, useDraftAutosave } from "../../lib/draft-autosave.js";

const inputClass = "nmbm-control";

// Option values are made here, once, and never shown. Rewording an
// option's label keeps its value, so answers and rules that name it
// survive the edit.
const newValue = () => crypto.randomUUID().slice(0, 8);

function blankQuestion(section: string | null): FormQuestion {
  return {
    stableId: crypto.randomUUID(),
    sortOrder: 0,
    type: "short_text",
    prompt: "",
    helpText: null,
    section,
    required: false,
    options: [],
    showIf: null,
  };
}

// The one kind of rule the builder writes: show this question when an
// earlier one has a particular answer. The API takes more (several
// conditions, any/all); a rule like that is shown read-only here.
function simpleRule(q: FormQuestion): ShowIfCondition | null | "complex" {
  if (!q.showIf) return null;
  if (q.showIf.conditions.length !== 1) return "complex";
  return q.showIf.conditions[0];
}

function optionsOf(q: FormQuestion) {
  return q.type === "yes_no" ? YES_NO_OPTIONS : q.options;
}

function describeRule(c: ShowIfCondition, questions: FormQuestion[]) {
  const target = questions.find((x) => x.stableId === c.questionId);
  if (!target) return "Depends on a question that has been removed";
  const name = `“${target.prompt || "untitled question"}”`;
  if (c.op === "answered") return `Shown when ${name} is answered`;
  if (c.op === "not_answered") return `Shown when ${name} is not answered`;
  const label = (v: string | number) => optionsOf(target).find((o) => o.value === String(v))?.label ?? String(v);
  const values = Array.isArray(c.value) ? c.value.map(label).join(" or ") : label(c.value ?? "");
  const verb = { eq: "is", ne: "is not", in: "is", not_in: "is not", gt: "is more than", lt: "is less than" }[c.op];
  return `Shown when ${name} ${verb} ${values}`;
}

export default function FormBuilderPage({ me }: { me: Me }) {
  const { id } = useParams();
  const clinicalStaff = can(me, "notes.clinical_staff");
  const [form, setForm] = useState<AssessmentFormDetail | null>(null);
  const [version, setVersion] = useState<FormVersion | null>(null);
  const [questions, setQuestions] = useState<FormQuestion[]>([]);
  const [preview, setPreview] = useState(false);
  const [previewAnswers, setPreviewAnswers] = useState<Answers>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // What a save sends: the questions in order. Saved as the
  // administrator types (lib/draft-autosave.ts), and only ever to a draft.
  const isDraftNow = version?.status === "draft";
  const payload = useMemo(
    () => (isDraftNow ? { questions: questions.map(({ sortOrder: _s, ...q }) => q) } : null),
    [isDraftNow, questions],
  );
  const problem = useMemo(
    () => (payload ? saveProblem(saveQuestionsSchema.safeParse(payload), (i) => `question ${i + 1}`) : null),
    [payload],
  );
  const reloadRef = useRef(() => {});
  const autosave = useDraftAutosave({
    saveUrl: isDraftNow ? `/api/assessment-versions/${version!.id}/questions` : null,
    versionUrl: version ? `/api/assessment-versions/${version.id}` : null,
    payload,
    problem,
    reload: () => reloadRef.current(),
  });

  const load = useCallback(
    async (versionId?: string) => {
      try {
        const f = await api<AssessmentFormDetail>(`/api/assessment-forms/${id}`);
        setForm(f);
        // The draft if there is one — that's what there is to work on —
        // otherwise the live version.
        const pick = versionId ?? f.versions.find((v) => v.status === "draft")?.id ?? f.versions[0]?.id;
        if (pick) {
          const v = await api<FormVersion>(`/api/assessment-versions/${pick}`);
          setVersion(v);
          setQuestions(v.questions);
          autosave.reset(v, { questions: v.questions.map(({ sortOrder: _s, ...q }) => q) });
        }
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Could not load the form");
      }
    },
    // autosave.reset is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id],
  );
  reloadRef.current = () => void load(version?.id);
  useEffect(() => {
    load();
  }, [load]);

  // Another version chosen: what's typed here is saved first.
  async function switchTo(versionId: string) {
    try {
      await autosave.flush();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong");
      return;
    }
    await load(versionId);
  }

  function update(index: number, patch: Partial<FormQuestion>) {
    setQuestions((qs) => qs.map((q, i) => (i === index ? { ...q, ...patch } : q)));
  }

  function move(index: number, by: -1 | 1) {
    setQuestions((qs) => {
      const next = [...qs];
      const [q] = next.splice(index, 1);
      next.splice(index + by, 0, q);
      return next;
    });
  }

  async function run(fn: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(message);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  if (error && !form) return <p className="text-sm text-state-alert">{error}</p>;
  if (!form || !version) return <PageLoading />;

  const isDraft = version.status === "draft";
  const hasDraft = form.versions.some((v) => v.status === "draft");
  const ordered = questions.map((q, i) => ({ ...q, sortOrder: i }));
  const visible = visibleQuestionIds(ordered, previewAnswers);

  const previewCard = (
    <div className="nmbm-card nmbm-card--dense flex flex-col gap-5">
      <p className="text-xs text-ds-muted">
        Try answering — follow-up questions appear and disappear as they will for staff.
        Nothing here is saved.
      </p>
      {ordered
        .filter((q) => visible.has(q.stableId))
        .map((q) => (
          <QuestionField
            key={q.stableId}
            question={q}
            value={previewAnswers[q.stableId]}
            onChange={(v: AnswerValue | null) =>
              setPreviewAnswers((a) => {
                const next = { ...a };
                if (v === null) delete next[q.stableId];
                else next[q.stableId] = v;
                return next;
              })
            }
          />
        ))}
    </div>
  );

  return (
    <div>
      <Breadcrumbs trail={[{ label: "Forms", to: "/admin/forms" }, { label: form.name }]} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="ds-display">{form.name}</h1>
          <p className="mt-1 text-sm text-ds-muted">
            Version {version.versionNumber} · {isDraft ? "draft — not yet in use" : "published"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!form.active && <Pill tone="alert">retired</Pill>}
          {form.clinical && <Pill tone="muted">clinical</Pill>}
          <select
            aria-label="Version"
            value={version.id}
            onChange={(e) => void switchTo(e.target.value)}
            className={inputClass}
          >
            {form.versions.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.versionNumber} {v.status === "draft" ? "(draft)" : ""}
              </option>
            ))}
          </select>
          <button
            onClick={() => {
              setPreview((p) => !p);
              setPreviewAnswers({});
            }}
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--md"
          >
            {preview ? "Back to editing" : "Preview"}
          </button>
        </div>
      </div>

      {notice && (
        <p className="nmbm-alert nmbm-alert--ok mt-4">
          {notice}
        </p>
      )}
      {error && (
        <p className="nmbm-alert nmbm-alert--alert mt-4">
          {error}
        </p>
      )}

      {preview ? (
        <div className="mt-6">{previewCard}</div>
      ) : (
        // On a wide screen the preview sits beside the questions and follows
        // every edit, so there is no switching back and forth to check a
        // show-if rule. Narrower, it is the Preview button as before.
        <div className="ds-split ds-split--even mt-6">
        <div>
          {!isDraft && (
            <div className="nmbm-alert nmbm-alert--info mt-4">
              This version is published and can't be changed.{" "}
              {hasDraft ? (
                "There's already a draft of the next version — choose it above."
              ) : (
                <button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const draft = await api<{ id: string }>(`/api/assessment-forms/${form.id}/drafts`, {
                        method: "POST",
                      });
                      await load(draft.id);
                    }, "A new draft has been started from this version.")
                  }
                  className="font-medium text-ds-ink underline underline-offset-2"
                >
                  Edit as a new version
                </button>
              )}
            </div>
          )}

          <ol className="mt-6 flex flex-col gap-3">
            {ordered.map((q, i) => {
              const rule = simpleRule(q);
              const earlier = ordered
                .slice(0, i)
                .filter((x) => x.type === "yes_no" || CHOICE_TYPES.has(x.type));
              return (
                <li key={q.stableId} className="nmbm-card nmbm-card--dense">
                  {!isDraft ? (
                    <div>
                      {q.section && (i === 0 || ordered[i - 1].section !== q.section) && (
                        <p className="nmbm-label">
                          {q.section}
                        </p>
                      )}
                      <p className="text-sm font-medium text-ds-ink">
                        {i + 1}. {q.prompt}
                        {q.required && <span className="text-state-alert"> *</span>}
                      </p>
                      <p className="text-xs text-ds-muted">
                        {QUESTION_TYPE_LABELS[q.type]}
                        {optionsOf(q).length > 0 && `: ${optionsOf(q).map((o) => o.label).join(" / ")}`}
                      </p>
                      {rule && rule !== "complex" && (
                        <p className="mt-1 text-xs text-ds-muted">{describeRule(rule, ordered)}</p>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-col gap-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-ds-muted">Question {i + 1}</span>
                        <div className="flex gap-1 text-xs">
                          <button
                            disabled={i === 0}
                            onClick={() => move(i, -1)}
                            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
                            aria-label="Move up"
                          >
                            ↑
                          </button>
                          <button
                            disabled={i === ordered.length - 1}
                            onClick={() => move(i, 1)}
                            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
                            aria-label="Move down"
                          >
                            ↓
                          </button>
                          <button
                            onClick={() => setQuestions((qs) => qs.filter((_, j) => j !== i))}
                            className="nmbm-btn nmbm-btn--danger nmbm-btn--sm"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                      <label className="flex flex-col gap-1 text-sm">
                        Question
                        <input
                          value={q.prompt}
                          onChange={(e) => update(i, { prompt: e.target.value })}
                          className={inputClass}
                        />
                      </label>
                      <div className="flex flex-col gap-3 sm:flex-row">
                        <label className="flex flex-col gap-1 text-sm">
                          Answer
                          <select
                            value={q.type}
                            onChange={(e) => {
                              const type = e.target.value as QuestionType;
                              update(i, {
                                type,
                                options:
                                  CHOICE_TYPES.has(type) && q.options.length === 0
                                    ? [
                                        { value: newValue(), label: "" },
                                        { value: newValue(), label: "" },
                                      ]
                                    : q.options,
                              });
                            }}
                            className={inputClass}
                          >
                            {QUESTION_TYPES.map((t) => (
                              <option key={t} value={t}>
                                {QUESTION_TYPE_LABELS[t]}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="flex flex-1 flex-col gap-1 text-sm">
                          Section heading (optional)
                          <input
                            value={q.section ?? ""}
                            onChange={(e) => update(i, { section: e.target.value || null })}
                            className={inputClass}
                          />
                        </label>
                      </div>
                      <label className="flex flex-col gap-1 text-sm">
                        Help text (optional)
                        <input
                          value={q.helpText ?? ""}
                          onChange={(e) => update(i, { helpText: e.target.value || null })}
                          className={inputClass}
                        />
                      </label>

                      {CHOICE_TYPES.has(q.type) && (
                        <div className="flex flex-col gap-1.5">
                          <span className="text-sm">Options</span>
                          {q.options.map((o, j) => (
                            <div key={o.value} className="flex gap-2">
                              <input
                                value={o.label}
                                aria-label={`Option ${j + 1}`}
                                onChange={(e) =>
                                  update(i, {
                                    options: q.options.map((x, k) => (k === j ? { ...x, label: e.target.value } : x)),
                                  })
                                }
                                className={`${inputClass} flex-1`}
                              />
                              <button
                                onClick={() => update(i, { options: q.options.filter((_, k) => k !== j) })}
                                className="nmbm-btn nmbm-btn--danger nmbm-btn--sm"
                              >
                                Remove
                              </button>
                            </div>
                          ))}
                          <button
                            onClick={() => update(i, { options: [...q.options, { value: newValue(), label: "" }] })}
                            className="self-start text-xs text-ds-muted underline underline-offset-2"
                          >
                            Add an option
                          </button>
                        </div>
                      )}

                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={q.required}
                          onChange={(e) => update(i, { required: e.target.checked })}
                        />
                        Required (when shown)
                      </label>

                      {rule === "complex" ? (
                        <p className="text-xs text-ds-muted">
                          Has a rule with several conditions.{" "}
                          <button onClick={() => update(i, { showIf: null })} className="underline">
                            Remove it
                          </button>
                        </p>
                      ) : earlier.length > 0 || rule ? (
                        <div className="flex flex-col gap-1.5 rounded bg-ds-subtle p-2 text-sm">
                          <span className="text-xs text-ds-muted">
                            {rule ? describeRule(rule, ordered) : "Always shown"}
                          </span>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs">Only show when</span>
                            <select
                              aria-label="Depends on"
                              value={rule?.questionId ?? ""}
                              onChange={(e) => {
                                const target = earlier.find((x) => x.stableId === e.target.value);
                                update(i, {
                                  showIf: target
                                    ? {
                                        mode: "all",
                                        conditions: [
                                          { questionId: target.stableId, op: "eq", value: optionsOf(target)[0]?.value ?? "" },
                                        ],
                                      }
                                    : null,
                                });
                              }}
                              className={`${inputClass} max-w-[14rem]`}
                            >
                              <option value="">— always show —</option>
                              {earlier.map((x) => (
                                <option key={x.stableId} value={x.stableId}>
                                  {x.prompt || "untitled question"}
                                </option>
                              ))}
                            </select>
                            {rule && (
                              <>
                                <select
                                  aria-label="Condition"
                                  value={rule.op === "ne" ? "ne" : "eq"}
                                  onChange={(e) =>
                                    update(i, {
                                      showIf: {
                                        mode: "all",
                                        conditions: [{ ...rule, op: e.target.value as "eq" | "ne" }],
                                      },
                                    })
                                  }
                                  className={inputClass}
                                >
                                  <option value="eq">is</option>
                                  <option value="ne">is not</option>
                                </select>
                                <select
                                  aria-label="Answer"
                                  value={String(rule.value ?? "")}
                                  onChange={(e) =>
                                    update(i, {
                                      showIf: { mode: "all", conditions: [{ ...rule, value: e.target.value }] },
                                    })
                                  }
                                  className={`${inputClass} max-w-[12rem]`}
                                >
                                  {optionsOf(ordered.find((x) => x.stableId === rule.questionId) ?? q).map((o) => (
                                    <option key={o.value} value={o.value}>
                                      {o.label || "(blank option)"}
                                    </option>
                                  ))}
                                </select>
                              </>
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>

          {isDraft && (
            <div className="sticky bottom-0 mt-4 flex flex-wrap items-center gap-2 border-t border-ds-border bg-ds-surface py-3">
              <button
                onClick={() => setQuestions((qs) => [...qs, blankQuestion(qs[qs.length - 1]?.section ?? null)])}
                className="nmbm-btn nmbm-btn--secondary nmbm-btn--md"
              >
                Add a question
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  if (
                    !window.confirm(
                      "Publish this version? New forms will use it from now on, and it can't be edited afterward.",
                    )
                  )
                    return;
                  run(async () => {
                    // Published as last saved, which is everything typed:
                    // the server refuses if another tab has saved since.
                    const revision = await autosave.flush();
                    await api(`/api/assessment-versions/${version.id}/publish`, {
                      method: "POST",
                      body: JSON.stringify({ revision }),
                    });
                    await load(version.id);
                  }, `Version ${version.versionNumber} published.`);
                }}
                className="nmbm-btn nmbm-btn--primary nmbm-btn--md"
              >
                Publish
              </button>
              <AutosaveStatus autosave={autosave} />
            </div>
          )}

          <div className="mt-8 border-t border-ds-border pt-4">
            <p className="text-sm font-medium text-ds-ink">
              {form.clinical ? "Clinical form" : "Not a clinical form"}
            </p>
            <p className="mt-1 text-xs text-ds-muted">
              {form.clinical
                ? "Only clinical staff can fill it in, send it to a participant, or open what's filled in. Everyone else who can see the record sees that it was done, and when, but not the answers."
                : "Anyone who can see a client's record can open what's filled in on it."}
            </p>
            {form.clinical && !clinicalStaff ? (
              <p className="mt-2 text-xs text-ds-muted">
                Only clinical staff can take the clinical mark off, because doing so opens every answer already given.
              </p>
            ) : (
              <button
                disabled={busy}
                onClick={() => {
                  const message = form.clinical
                    ? "Take the clinical mark off this form? Everything already filled in on it, on every version, becomes readable by anyone who can see the client's record."
                    : "Mark this form clinical? From now on only clinical staff can fill it in, send it, or open what's filled in on it, including everything already filled in. Other staff will see only that it was done.";
                  if (!window.confirm(message)) return;
                  run(async () => {
                    await api(`/api/assessment-forms/${form.id}/clinical`, {
                      method: "PUT",
                      body: JSON.stringify({ clinical: !form.clinical }),
                    });
                    await load(version.id);
                  }, form.clinical ? "The clinical mark is off." : "Marked clinical. Only clinical staff can open its answers now.");
                }}
                className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm mt-2"
              >
                {form.clinical ? "Take off the clinical mark" : "Mark as a clinical form"}
              </button>
            )}
          </div>

          <div className="mt-6 border-t border-ds-border pt-4">
            <button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await autosave.flush();
                  await api(`/api/assessment-forms/${form.id}/active`, {
                    method: "POST",
                    body: JSON.stringify({ active: !form.active }),
                  });
                  await load(version.id);
                }, form.active ? "Form retired." : "Form back in use.")
              }
              className="text-sm text-ds-muted underline-offset-2 hover:underline"
            >
              {form.active ? "Retire this form" : "Bring this form back into use"}
            </button>
            <p className="mt-1 text-xs text-ds-muted">
              A retired form can't be started. Everything already filled in stays on the record.
            </p>
          </div>
        </div>
        <aside className="ds-builder__preview" aria-label="Preview">
          {previewCard}
        </aside>
        </div>
      )}
    </div>
  );
}
