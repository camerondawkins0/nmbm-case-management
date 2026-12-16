import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import {
  CHOICE_TYPES,
  CONSENT_ANSWER_OPTIONS,
  CONSENT_TYPES,
  CONSENT_TYPE_LABELS,
  INTAKE_SIGNATURE_LABELS,
  INTAKE_SIGNATURE_OPTIONS,
  INTAKE_CORE_FIELD_INFO,
  PAYERS,
  PAYER_LABELS,
  QUESTION_TYPES,
  YES_NO_OPTIONS,
  intakePublishProblems,
  saveIntakeItemsSchema,
  type Answers,
  type IntakeItemKind,
  type QuestionOption,
  type QuestionType,
  type ShowIf,
  type ShowIfCondition,
} from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import { QUESTION_TYPE_LABELS } from "../../lib/labels.js";
import type { IntakeFormDetail, IntakeItem, IntakeVersion } from "../../lib/types.js";
import { Breadcrumbs } from "../../components/breadcrumbs.js";
import { PageLoading } from "../../components/page-loading.js";
import { AutosaveStatus } from "../../components/autosave-status.js";
import { saveProblem, useDraftAutosave } from "../../lib/draft-autosave.js";
import { Pill } from "../../components/flags.js";
import {
  IntakeFormFields,
  IntakeText,
  type IntakeFiles,
  type IntakeSignatures,
} from "../../components/intake-form-fields.js";

const inputClass = "nmbm-control";
const newValue = () => crypto.randomUUID().slice(0, 8);

const KIND_LABELS: Record<IntakeItemKind, string> = {
  section: "Section",
  question: "Question",
  document: "Document upload",
  consent: "Consent",
  info: "Information",
};

const TITLE_LABELS: Record<IntakeItemKind, string> = {
  section: "Section heading",
  question: "Question",
  document: "Document to upload",
  consent: "Name of the consent",
  info: "Heading",
};

function blank(kind: IntakeItemKind): IntakeItem {
  return {
    stableId: crypto.randomUUID(),
    sortOrder: 0,
    kind,
    questionType: kind === "question" ? "short_text" : null,
    title: "",
    body: null,
    required: false,
    options: [],
    showIf: null,
    consentType: kind === "consent" ? "general_services" : null,
    // A new consent asks for a signature, typed or drawn: what a paper
    // consent did. "No signature" is a choice the builder makes.
    signature: kind === "consent" ? "either" : "none",
  };
}

// What a rule can follow: the admission fields, then any question or
// consent before this item.
type Target = { id: string; label: string; type: QuestionType; options: QuestionOption[] };

function targetsBefore(items: IntakeItem[], index: number): Target[] {
  const earlier: Target[] = [];
  for (const x of items.slice(0, index)) {
    if (x.kind === "consent")
      earlier.push({
        id: x.stableId,
        label: x.title || "untitled consent",
        type: "single_choice",
        options: CONSENT_ANSWER_OPTIONS,
      });
    if (
      x.kind === "question" &&
      x.questionType &&
      (x.questionType === "yes_no" || x.questionType === "number" || CHOICE_TYPES.has(x.questionType))
    ) {
      earlier.push({
        id: x.stableId,
        label: x.title || "untitled question",
        type: x.questionType,
        options: x.questionType === "yes_no" ? YES_NO_OPTIONS : x.options,
      });
    }
  }
  return [...INTAKE_CORE_FIELD_INFO.map((f) => ({ id: f.id, label: f.label, type: f.type, options: f.options })), ...earlier];
}

const OP_WORDS: Record<string, string> = { eq: "is", ne: "is not", lt: "is under", gt: "is over", in: "is", not_in: "is not" };

function describeRule(rule: ShowIf, targets: Target[], kind: IntakeItemKind) {
  const parts = rule.conditions.map((c) => {
    const t = targets.find((x) => x.id === c.questionId);
    if (!t) return "something that isn't before it";
    if (c.op === "answered") return `“${t.label}” is answered`;
    if (c.op === "not_answered") return `“${t.label}” isn't answered`;
    const label = (v: string | number) => t.options.find((o) => o.value === String(v))?.label ?? String(v);
    const value = Array.isArray(c.value) ? c.value.map(label).join(" or ") : label(c.value ?? "");
    return `“${t.label}” ${OP_WORDS[c.op]} ${value}`;
  });
  return `${kind === "section" ? "Asked only when" : "Shown only when"} ${parts.join(rule.mode === "any" ? " or " : " and ")}`;
}

// What a save sends: the items in order, each with a title (a blank one
// is saved as "Untitled" rather than holding the whole draft back).
const toPayload = (items: IntakeItem[]) => ({
  items: items.map(({ sortOrder: _s, ...x }) => ({ ...x, title: x.title || "Untitled" })),
});

export default function IntakeBuilderPage() {
  const { id } = useParams();
  const [form, setForm] = useState<IntakeFormDetail | null>(null);
  const [version, setVersion] = useState<IntakeVersion | null>(null);
  const [items, setItems] = useState<IntakeItem[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The preview's own answers and admission fields, so a rule on the
  // health plan or age can be tried. Nothing in the preview is saved.
  const [previewAnswers, setPreviewAnswers] = useState<Answers>({});
  const [previewFiles, setPreviewFiles] = useState<IntakeFiles>({});
  const [previewSignatures, setPreviewSignatures] = useState<IntakeSignatures>({});
  const [previewPayer, setPreviewPayer] = useState("");
  const [previewAge, setPreviewAge] = useState("30");
  // On a narrow screen there's no room beside the editor: the preview
  // takes the page instead, as on the forms builder.
  const [previewOnly, setPreviewOnly] = useState(false);

  // Saved as the administrator types (lib/draft-autosave.ts), and only
  // ever to a draft: publishing stays the button below.
  const isDraftNow = version?.status === "draft";
  const payload = useMemo(() => (isDraftNow ? toPayload(items) : null), [isDraftNow, items]);
  const problem = useMemo(
    () =>
      payload
        ? saveProblem(saveIntakeItemsSchema.safeParse(payload), (i) =>
            items[i]?.title ? `“${items[i].title.slice(0, 60)}”` : `${KIND_LABELS[items[i]?.kind ?? "question"].toLowerCase()} ${i + 1}`,
          )
        : null,
    [payload, items],
  );
  const reloadRef = useRef(() => {});
  const autosave = useDraftAutosave({
    saveUrl: isDraftNow ? `/api/intake-versions/${version!.id}/items` : null,
    versionUrl: version ? `/api/intake-versions/${version.id}` : null,
    payload,
    problem,
    reload: () => reloadRef.current(),
  });

  const load = useCallback(
    async (versionId?: string) => {
      try {
        const f = await api<IntakeFormDetail>(`/api/intake-forms/${id}`);
        setForm(f);
        const pick = versionId ?? f.versions.find((v) => v.status === "draft")?.id ?? f.versions[0]?.id;
        if (pick) {
          const v = await api<IntakeVersion>(`/api/intake-versions/${pick}`);
          setVersion(v);
          setItems(v.items);
          autosave.reset(v, toPayload(v.items));
        }
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Could not load the intake form");
      }
    },
    // autosave.reset is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id],
  );
  reloadRef.current = () => void load(version?.id);
  useEffect(() => {
    void load();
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

  function update(index: number, patch: Partial<IntakeItem>) {
    setItems((xs) => xs.map((x, i) => (i === index ? { ...x, ...patch } : x)));
  }

  function move(index: number, by: -1 | 1) {
    setItems((xs) => {
      const next = [...xs];
      const [x] = next.splice(index, 1);
      next.splice(index + by, 0, x);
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

  if (error && !form) return <p className="nmbm-alert nmbm-alert--alert">{error}</p>;
  if (!form || !version) return <PageLoading />;

  const isDraft = version.status === "draft";
  const hasDraft = form.versions.some((v) => v.status === "draft");
  const published = form.versions.some((v) => v.status === "published");
  const ordered = items.map((x, i) => ({ ...x, sortOrder: i }));
  const problems = isDraft ? intakePublishProblems(ordered.map((x) => ({ ...x, title: x.title || "Untitled" }))) : [];
  const core = { payer: previewPayer || null, age: previewAge === "" ? null : Number(previewAge) };

  const preview = (
    <div className="flex flex-col gap-3">
      <div className="nmbm-card nmbm-card--dense flex flex-col gap-2">
        <p className="text-xs text-ds-muted">
          Preview: try answering, and sections and questions appear and disappear as they will at intake. Nothing here is saved.
        </p>
        <div className="flex flex-wrap gap-3">
          <label className="ds-field">
            Health plan
            <select value={previewPayer} onChange={(e) => setPreviewPayer(e.target.value)} className={inputClass}>
              <option value="">Not recorded</option>
              {PAYERS.map((p) => (
                <option key={p} value={p}>
                  {PAYER_LABELS[p]}
                </option>
              ))}
            </select>
          </label>
          <label className="ds-field">
            Age at enrollment
            <input
              type="number"
              min={0}
              max={120}
              value={previewAge}
              onChange={(e) => setPreviewAge(e.target.value)}
              className={`${inputClass} w-24`}
            />
          </label>
        </div>
      </div>
      <IntakeFormFields
        items={ordered.map((x) => ({ ...x, title: x.title || "Untitled" }))}
        answers={previewAnswers}
        onAnswer={(sid, v) =>
          setPreviewAnswers((a) => {
            const next = { ...a };
            if (v === null) delete next[sid];
            else next[sid] = v;
            return next;
          })
        }
        files={previewFiles}
        onFiles={(sid, list) => setPreviewFiles((f) => ({ ...f, [sid]: list }))}
        signatures={previewSignatures}
        onSignature={(sid, v) =>
          setPreviewSignatures((all) => {
            const next = { ...all };
            if (v === null) delete next[sid];
            else next[sid] = v;
            return next;
          })
        }
        core={core}
      />
    </div>
  );

  return (
    <div>
      <Breadcrumbs trail={[{ label: "Intake forms", to: "/admin/intake" }, { label: form.name }]} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="ds-display">{form.name}</h1>
          <p className="mt-1 text-sm text-ds-muted">
            Version {version.versionNumber} · {isDraft ? "draft, not yet in use" : "published"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {form.isDefault && <Pill tone="gold">default</Pill>}
          {!form.active && <Pill tone="alert">retired</Pill>}
          <select aria-label="Version" value={version.id} onChange={(e) => void switchTo(e.target.value)} className={inputClass}>
            {form.versions.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.versionNumber} {v.status === "draft" ? "(draft)" : ""}
              </option>
            ))}
          </select>
          <button onClick={() => setPreviewOnly((p) => !p)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
            {previewOnly ? "Back to editing" : "Preview"}
          </button>
        </div>
      </div>

      {notice && <p className="nmbm-alert nmbm-alert--ok mt-4">{notice}</p>}
      {error && <p className="nmbm-alert nmbm-alert--alert mt-4">{error}</p>}

      {previewOnly ? (
        <div className="mt-6 max-w-3xl">{preview}</div>
      ) : (
        <div className="ds-split ds-split--even mt-6">
          <div>
            {!isDraft && (
              <div className="nmbm-alert nmbm-alert--info">
                This version is published and can't be changed: intakes filled in on it keep exactly these words.{" "}
                {hasDraft ? (
                  "There's already a draft of the next version — choose it above."
                ) : (
                  <button
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const draft = await api<{ id: string }>(`/api/intake-forms/${form.id}/drafts`, { method: "POST" });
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

            <ol className="mt-4 flex flex-col gap-3">
              {ordered.map((item, i) => (
                <li key={item.stableId} className={`nmbm-card nmbm-card--dense ${item.kind === "section" ? "mt-3" : ""}`}>
                  {isDraft ? (
                    <ItemEditor
                      item={item}
                      index={i}
                      count={ordered.length}
                      targets={targetsBefore(ordered, i)}
                      onChange={(patch) => update(i, patch)}
                      onMove={(by) => move(i, by)}
                      onRemove={() => setItems((xs) => xs.filter((_, j) => j !== i))}
                    />
                  ) : (
                    <ItemSummary item={item} targets={targetsBefore(ordered, i)} />
                  )}
                </li>
              ))}
            </ol>

            {isDraft && (
              <div className="sticky bottom-0 mt-4 flex flex-col gap-2 border-t border-ds-border bg-ds-surface py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-ds-muted">Add:</span>
                  {(["section", "question", "document", "consent", "info"] as const).map((kind) => (
                    <button
                      key={kind}
                      onClick={() => setItems((xs) => [...xs, blank(kind)])}
                      className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
                    >
                      {KIND_LABELS[kind]}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    disabled={busy || problems.length > 0}
                    onClick={() => {
                      if (
                        !window.confirm(
                          "Publish this version? New intakes will use it from now on, and it can't be edited afterward.",
                        )
                      )
                        return;
                      run(async () => {
                        // Published as last saved, which is everything typed:
                        // the server refuses if another tab has saved since.
                        const revision = await autosave.flush();
                        await api(`/api/intake-versions/${version.id}/publish`, { method: "POST", body: JSON.stringify({ revision }) });
                        await load(version.id);
                      }, `Version ${version.versionNumber} published.`);
                    }}
                    className="nmbm-btn nmbm-btn--primary nmbm-btn--md"
                  >
                    Publish
                  </button>
                  <AutosaveStatus autosave={autosave} />
                </div>
                {problems.length > 0 && (
                  <div className="text-xs text-ds-muted">
                    <p>Before this can be published:</p>
                    <ul className="ml-4 list-disc">
                      {problems.map((p, k) => (
                        <li key={k}>{p.message}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            <div className="mt-8 flex flex-col gap-3 border-t border-ds-border pt-4 text-sm">
              {form.active && published && !form.isDefault && (
                <div>
                  <button
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await autosave.flush();
                        await api(`/api/intake-forms/${form.id}/default`, { method: "POST" });
                        await load(version.id);
                      }, "This is now the intake form the new-client page opens with.")
                    }
                    className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
                  >
                    Make this the default intake form
                  </button>
                  <p className="mt-1 text-xs text-ds-muted">
                    The new-client page opens with the default. Staff can pick another that's in use.
                  </p>
                </div>
              )}
              <div>
                <button
                  disabled={busy}
                  onClick={() =>
                    run(
                      async () => {
                        await autosave.flush();
                        await api(`/api/intake-forms/${form.id}/active`, {
                          method: "POST",
                          body: JSON.stringify({ active: !form.active }),
                        });
                        await load(version.id);
                      },
                      form.active ? "Intake form retired." : "Intake form back in use.",
                    )
                  }
                  className="text-ds-muted underline-offset-2 hover:underline"
                >
                  {form.active ? "Retire this intake form" : "Bring this intake form back into use"}
                </button>
                <p className="mt-1 text-xs text-ds-muted">
                  A retired intake form isn't offered at intake. Intakes already filled in stay on their records.
                </p>
              </div>
            </div>
          </div>

          <aside className="ds-builder__preview" aria-label="Preview">
            {preview}
          </aside>
        </div>
      )}
    </div>
  );
}

function ItemSummary({ item, targets }: { item: IntakeItem; targets: Target[] }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={item.kind === "section" ? "gold" : "muted"}>{KIND_LABELS[item.kind]}</Pill>
        <span className="text-sm font-medium text-ds-ink">
          {item.title}
          {item.required && <span className="text-state-alert"> *</span>}
        </span>
      </div>
      {item.kind === "question" && item.questionType && (
        <p className="text-xs text-ds-muted">
          {QUESTION_TYPE_LABELS[item.questionType]}
          {item.options.length > 0 && `: ${item.options.map((o) => o.label).join(" / ")}`}
        </p>
      )}
      {item.kind === "consent" && item.consentType && (
        <p className="text-xs text-ds-muted">
          {CONSENT_TYPE_LABELS[item.consentType]} · {INTAKE_SIGNATURE_LABELS[item.signature]}
        </p>
      )}
      {(item.kind === "consent" || item.kind === "info") && item.body && (
        <details className="text-xs text-ds-secondary">
          <summary className="cursor-pointer text-ds-muted">The text</summary>
          <IntakeText text={item.body} className="mt-1" />
        </details>
      )}
      {item.showIf && <p className="text-xs text-ds-muted">{describeRule(item.showIf, targets, item.kind)}</p>}
    </div>
  );
}

function ItemEditor({
  item,
  index,
  count,
  targets,
  onChange,
  onMove,
  onRemove,
}: {
  item: IntakeItem;
  index: number;
  count: number;
  targets: Target[];
  onChange: (patch: Partial<IntakeItem>) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Pill tone={item.kind === "section" ? "gold" : "muted"}>{KIND_LABELS[item.kind]}</Pill>
        <div className="flex gap-1 text-xs">
          <button
            disabled={index === 0}
            onClick={() => onMove(-1)}
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
            aria-label="Move up"
          >
            ↑
          </button>
          <button
            disabled={index === count - 1}
            onClick={() => onMove(1)}
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
            aria-label="Move down"
          >
            ↓
          </button>
          <button onClick={onRemove} className="nmbm-btn nmbm-btn--danger nmbm-btn--sm">
            Remove
          </button>
        </div>
      </div>

      <label className="flex flex-col gap-1 text-sm">
        {TITLE_LABELS[item.kind]}
        <input value={item.title} onChange={(e) => onChange({ title: e.target.value })} className={inputClass} />
      </label>

      {item.kind === "question" && (
        <label className="flex flex-col gap-1 text-sm">
          Answer
          <select
            value={item.questionType ?? "short_text"}
            onChange={(e) => {
              const type = e.target.value as QuestionType;
              onChange({
                questionType: type,
                options:
                  CHOICE_TYPES.has(type) && item.options.length === 0
                    ? [
                        { value: newValue(), label: "" },
                        { value: newValue(), label: "" },
                      ]
                    : item.options,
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
      )}

      {item.kind === "consent" && (
        <label className="flex flex-col gap-1 text-sm">
          Kind of consent
          <select
            value={item.consentType ?? "general_services"}
            onChange={(e) => onChange({ consentType: e.target.value as IntakeItem["consentType"] })}
            className={inputClass}
          >
            {CONSENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {CONSENT_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
          <span className="text-xs text-ds-muted">
            Agreeing records this consent on the client's record, expiring a year after enrollment. A release of information is
            what lets staff refer them out.
          </span>
        </label>
      )}

      {item.kind === "consent" && (
        <label className="flex flex-col gap-1 text-sm">
          Signature
          <select
            value={item.signature}
            onChange={(e) => onChange({ signature: e.target.value as IntakeItem["signature"] })}
            className={inputClass}
          >
            {INTAKE_SIGNATURE_OPTIONS.map((o) => (
              <option key={o} value={o}>
                {INTAKE_SIGNATURE_LABELS[o]}
              </option>
            ))}
          </select>
          <span className="text-xs text-ds-muted">
            Asked for once they agree. Typed is their full name; drawn is signed on the screen with a finger, stylus or mouse.
          </span>
        </label>
      )}

      {item.kind !== "section" && (
        <label className="flex flex-col gap-1 text-sm">
          {item.kind === "consent" ? "The consent's text" : item.kind === "info" ? "Text" : "Help text (optional)"}
          {item.kind === "consent" || item.kind === "info" ? (
            <textarea
              rows={item.kind === "consent" ? 8 : 3}
              value={item.body ?? ""}
              onChange={(e) => onChange({ body: e.target.value || null })}
              className={inputClass}
            />
          ) : (
            <input value={item.body ?? ""} onChange={(e) => onChange({ body: e.target.value || null })} className={inputClass} />
          )}
          {(item.kind === "consent" || item.kind === "info") && (
            <span className="text-xs text-ds-muted">
              A blank line starts a new paragraph; lines starting with “- ” make a list.
            </span>
          )}
        </label>
      )}

      {item.kind === "question" && item.questionType && CHOICE_TYPES.has(item.questionType) && (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm">Options</span>
          {item.options.map((o, j) => (
            <div key={o.value} className="flex gap-2">
              <input
                value={o.label}
                aria-label={`Option ${j + 1}`}
                onChange={(e) =>
                  onChange({ options: item.options.map((x, k) => (k === j ? { ...x, label: e.target.value } : x)) })
                }
                className={`${inputClass} flex-1`}
              />
              <button
                onClick={() => onChange({ options: item.options.filter((_, k) => k !== j) })}
                className="nmbm-btn nmbm-btn--danger nmbm-btn--sm"
              >
                Remove
              </button>
            </div>
          ))}
          <button
            onClick={() => onChange({ options: [...item.options, { value: newValue(), label: "" }] })}
            className="self-start text-xs text-ds-muted underline underline-offset-2"
          >
            Add an option
          </button>
        </div>
      )}

      {(item.kind === "question" || item.kind === "document" || item.kind === "consent") && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={item.required} onChange={(e) => onChange({ required: e.target.checked })} />
          {item.kind === "consent"
            ? "Required for admission (must be agreed to)"
            : item.kind === "document"
              ? "Required (when shown): a file must be chosen"
              : "Required (when shown)"}
        </label>
      )}

      <RuleEditor item={item} targets={targets} onChange={(showIf) => onChange({ showIf })} />
    </div>
  );
}

// The rule the builder writes: one condition on an earlier answer or an
// admission field. The engine takes more (several conditions, any/all);
// a rule like that is shown read-only with a way to remove it.
function RuleEditor({
  item,
  targets,
  onChange,
}: {
  item: IntakeItem;
  targets: Target[];
  onChange: (showIf: ShowIf | null) => void;
}) {
  const rule = item.showIf;
  if (rule && rule.conditions.length !== 1) {
    return (
      <p className="text-xs text-ds-muted">
        {describeRule(rule, targets, item.kind)}.{" "}
        <button onClick={() => onChange(null)} className="underline">
          Remove the rule
        </button>
      </p>
    );
  }
  const c: ShowIfCondition | null = rule?.conditions[0] ?? null;
  const target = c ? (targets.find((t) => t.id === c.questionId) ?? null) : null;
  const set = (next: ShowIfCondition) => onChange({ mode: "all", conditions: [next] });
  const numeric = target?.type === "number";

  return (
    <div className="flex flex-col gap-1.5 rounded bg-ds-subtle p-2 text-sm">
      <span className="text-xs text-ds-muted">
        {rule && target ? describeRule(rule, targets, item.kind) : item.kind === "section" ? "Always asked" : "Always shown"}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs">{item.kind === "section" ? "Skip this section unless" : "Only show when"}</span>
        <select
          aria-label="Depends on"
          value={c?.questionId ?? ""}
          onChange={(e) => {
            const t = targets.find((x) => x.id === e.target.value);
            if (!t) return onChange(null);
            set(
              t.type === "number"
                ? { questionId: t.id, op: "lt", value: 18 }
                : { questionId: t.id, op: "eq", value: t.options[0]?.value ?? "" },
            );
          }}
          className={`${inputClass} max-w-[14rem]`}
        >
          <option value="">{item.kind === "section" ? "— always ask —" : "— always show —"}</option>
          {targets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
        {c && target && (
          <>
            <select
              aria-label="Condition"
              value={c.op}
              onChange={(e) => set({ ...c, op: e.target.value as ShowIfCondition["op"] })}
              className={inputClass}
            >
              {(numeric ? (["lt", "gt", "eq"] as const) : (["eq", "ne"] as const)).map((op) => (
                <option key={op} value={op}>
                  {OP_WORDS[op]}
                </option>
              ))}
            </select>
            {numeric ? (
              <input
                aria-label="Number"
                type="number"
                value={typeof c.value === "number" ? c.value : Number(c.value ?? 0)}
                onChange={(e) => set({ ...c, value: Number(e.target.value) })}
                className={`${inputClass} w-24`}
              />
            ) : (
              <select
                aria-label="Answer"
                value={String(c.value ?? "")}
                onChange={(e) => set({ ...c, value: e.target.value })}
                className={`${inputClass} max-w-[12rem]`}
              >
                {target.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label || "(blank option)"}
                  </option>
                ))}
              </select>
            )}
          </>
        )}
      </div>
    </div>
  );
}
