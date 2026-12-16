import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import {
  CHOICE_TYPES,
  NOTE_CORE_FIELD_INFO,
  NOTE_FIELD_TYPES,
  NOTE_FIELD_TYPE_LABELS,
  YES_NO_OPTIONS,
  noteTemplateDefaults,
  noteTemplatePublishProblems,
  saveNoteTemplateItemsSchema,
  type AnswerValue,
  type Answers,
  type ContactResult,
  type NoteFieldType,
  type NoteTemplateItem,
  type NoteTemplateItemKind,
  type QuestionOption,
  type QuestionType,
  type ShowIf,
  type ShowIfCondition,
} from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import type { DraftSaveFields } from "../../lib/types.js";
import { forgetConfig } from "../../lib/config.js";
import { Breadcrumbs } from "../../components/breadcrumbs.js";
import { PageLoading } from "../../components/page-loading.js";
import { AutosaveStatus } from "../../components/autosave-status.js";
import { saveProblem, useDraftAutosave } from "../../lib/draft-autosave.js";
import { Pill } from "../../components/flags.js";
import { IntakeText } from "../../components/intake-form-fields.js";
import { NoteTemplateFields } from "../../components/note-template-fields.js";

// A built note template's questions (Settings → Note templates → Fields).
// The intake builder's layout and life on purpose: edit a draft beside a
// live preview, publish it, and edit a published version only as a new
// draft — notes written on it keep exactly its questions.

type Builder = {
  id: string;
  name: string;
  description: string | null;
  retiredAt: string | null;
  versions: { id: string; versionNumber: number; status: "draft" | "published"; publishedAt: string | null; publishedByName: string | null }[];
};
type Version = DraftSaveFields & { id: string; templateId: string; versionNumber: number; status: "draft" | "published"; items: NoteTemplateItem[] };

const inputClass = "nmbm-control";
const newValue = () => crypto.randomUUID().slice(0, 8);

const KIND_LABELS: Record<NoteTemplateItemKind, string> = { section: "Section", question: "Question", info: "Guidance" };
const TITLE_LABELS: Record<NoteTemplateItemKind, string> = { section: "Section heading", question: "Question", info: "Heading" };

function blank(kind: NoteTemplateItemKind): NoteTemplateItem {
  return {
    stableId: crypto.randomUUID(),
    sortOrder: 0,
    kind,
    questionType: kind === "question" ? "long_text" : null,
    title: "",
    body: null,
    placeholder: null,
    required: false,
    options: [],
    showIf: null,
    defaultValue: null,
  };
}

// What a rule can follow: the contact's outcome, then any earlier
// question with set answers or a number.
type Target = { id: string; label: string; type: NoteFieldType; options: QuestionOption[] };

function targetsBefore(items: NoteTemplateItem[], index: number): Target[] {
  const earlier: Target[] = [];
  for (const x of items.slice(0, index)) {
    const t = x.questionType;
    if (x.kind === "question" && t && (t === "yes_no" || t === "number" || CHOICE_TYPES.has(t as QuestionType))) {
      earlier.push({ id: x.stableId, label: x.title || "untitled question", type: t, options: t === "yes_no" ? YES_NO_OPTIONS : x.options });
    }
  }
  return [...NOTE_CORE_FIELD_INFO.map((f) => ({ id: f.id, label: f.label, type: f.type as NoteFieldType, options: f.options })), ...earlier];
}

const OP_WORDS: Record<string, string> = { eq: "is", ne: "is not", lt: "is under", gt: "is over", in: "is", not_in: "is not" };

function describeRule(rule: ShowIf, targets: Target[], kind: NoteTemplateItemKind) {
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
const toPayload = (items: NoteTemplateItem[]) => ({
  items: items.map(({ sortOrder: _s, ...x }) => ({ ...x, title: x.title || "Untitled" })),
});

export default function NoteTemplateBuilderPage() {
  const { id } = useParams();
  // The new-template page lands here once it has made the template.
  const arrivedWith = (useLocation().state as { notice?: string } | null)?.notice ?? null;
  const [template, setTemplate] = useState<Builder | null>(null);
  const [version, setVersion] = useState<Version | null>(null);
  const [items, setItems] = useState<NoteTemplateItem[]>([]);
  const [notice, setNotice] = useState<string | null>(arrivedWith);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The preview's own answers and outcome. Nothing in it is saved.
  const [previewAnswers, setPreviewAnswers] = useState<Answers>({});
  const [previewOutcome, setPreviewOutcome] = useState<ContactResult>("contacted");
  const [previewOnly, setPreviewOnly] = useState(false);

  // Saved as the administrator types (lib/draft-autosave.ts), and only
  // ever to a draft: publishing stays the button below.
  const isDraftNow = version?.status === "draft";
  const payload = useMemo(() => (isDraftNow ? toPayload(items) : null), [isDraftNow, items]);
  const problem = useMemo(
    () =>
      payload
        ? saveProblem(saveNoteTemplateItemsSchema.safeParse(payload), (i) =>
            items[i]?.title ? `“${items[i].title.slice(0, 60)}”` : `${KIND_LABELS[items[i]?.kind ?? "question"].toLowerCase()} ${i + 1}`,
          )
        : null,
    [payload, items],
  );
  const reloadRef = useRef(() => {});
  const autosave = useDraftAutosave({
    saveUrl: isDraftNow ? `/api/admin/note-template-versions/${version!.id}/items` : null,
    versionUrl: version ? `/api/note-template-versions/${version.id}` : null,
    payload,
    problem,
    reload: () => reloadRef.current(),
  });

  const load = useCallback(
    async (versionId?: string) => {
      try {
        const t = await api<Builder>(`/api/admin/note-templates/${id}`);
        setTemplate(t);
        const pick = versionId ?? t.versions.find((v) => v.status === "draft")?.id ?? t.versions[0]?.id;
        if (pick) {
          const v = await api<Version>(`/api/note-template-versions/${pick}`);
          setVersion(v);
          setItems(v.items);
          autosave.reset(v, toPayload(v.items));
          setPreviewAnswers(noteTemplateDefaults(v.items));
        }
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Could not load the template");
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

  function update(index: number, patch: Partial<NoteTemplateItem>) {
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
      forgetConfig();
      setNotice(message);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  if (error && !template) return <p className="nmbm-alert nmbm-alert--alert">{error}</p>;
  if (!template || !version) return <PageLoading />;

  const isDraft = version.status === "draft";
  const hasDraft = template.versions.some((v) => v.status === "draft");
  const ordered = items.map((x, i) => ({ ...x, sortOrder: i, title: x.title || "Untitled" }));
  const problems = isDraft ? noteTemplatePublishProblems(ordered) : [];

  const preview = (
    <div className="flex flex-col gap-3">
      <div className="nmbm-card nmbm-card--dense flex flex-col gap-2">
        <p className="text-xs text-ds-muted">
          Preview: try answering, and sections and questions appear and disappear as they will on a note. Nothing here is saved.
        </p>
        <div className="flex flex-wrap gap-4 text-sm">
          {(["contacted", "no_contact"] as const).map((value) => (
            <label key={value} className="flex items-center gap-2">
              <input type="radio" checked={previewOutcome === value} onChange={() => setPreviewOutcome(value)} />
              {value === "contacted" ? "Reached them" : "Could not reach"}
            </label>
          ))}
        </div>
      </div>
      <div className="nmbm-card nmbm-card--dense">
        <NoteTemplateFields
          items={ordered}
          answers={previewAnswers}
          contactResult={previewOutcome}
          onAnswer={(sid, v) =>
            setPreviewAnswers((a) => {
              const next = { ...a };
              if (v === null) delete next[sid];
              else next[sid] = v;
              return next;
            })
          }
        />
      </div>
    </div>
  );

  return (
    <div>
      <Breadcrumbs trail={[{ label: "Note templates", to: "/admin/settings?tab=note-templates" }, { label: template.name }]} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="ds-display">{template.name}</h1>
          <p className="mt-1 text-sm text-ds-muted">
            Version {version.versionNumber} · {isDraft ? "draft, not yet offered" : "published"}
            {template.description && ` · ${template.description}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {template.retiredAt && <Pill tone="alert">retired</Pill>}
          <select aria-label="Version" value={version.id} onChange={(e) => void switchTo(e.target.value)} className={inputClass}>
            {template.versions.map((v) => (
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
      <p className="mt-2 text-sm text-ds-muted">
        Its name, service, outcome and who it's offered to are under{" "}
        <Link to="/admin/settings?tab=note-templates" className="ds-link">
          Settings → Note templates
        </Link>
        .
      </p>

      {notice && <p className="nmbm-alert nmbm-alert--ok mt-4">{notice}</p>}
      {error && <p className="nmbm-alert nmbm-alert--alert mt-4">{error}</p>}

      {previewOnly ? (
        <div className="mt-6 max-w-3xl">{preview}</div>
      ) : (
        <div className="ds-split ds-split--even mt-6">
          <div>
            {!isDraft && (
              <div className="nmbm-alert nmbm-alert--info">
                This version is published and can't be changed: notes written on it keep exactly these questions.{" "}
                {hasDraft ? (
                  "There's already a draft of the next version — choose it above."
                ) : template.retiredAt ? (
                  "Bring the template back in Settings to change it."
                ) : (
                  <button
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const draft = await api<{ id: string }>(`/api/admin/note-templates/${template.id}/drafts`, { method: "POST" });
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

            {ordered.length === 0 && isDraft && (
              <p className="mt-4 text-sm text-ds-muted">
                No questions yet. Add a section to group questions under a heading, a question, or guidance for whoever writes the note.
              </p>
            )}

            <ol className="mt-4 flex flex-col gap-3">
              {ordered.map((item, i) => (
                <li key={item.stableId} className={`nmbm-card nmbm-card--dense ${item.kind === "section" ? "mt-3" : ""}`}>
                  {isDraft ? (
                    <ItemEditor
                      item={items[i]}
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
                  {(["section", "question", "info"] as const).map((kind) => (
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
                      if (!window.confirm("Publish this version? New notes will use it from now on, and it can't be edited afterward.")) return;
                      run(async () => {
                        // Published as last saved, which is everything typed:
                        // the server refuses if another tab has saved since.
                        const revision = await autosave.flush();
                        await api(`/api/admin/note-template-versions/${version.id}/publish`, { method: "POST", body: JSON.stringify({ revision }) });
                        await load(version.id);
                      }, `Version ${version.versionNumber} published. It's offered on the note form now.`);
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
          </div>

          <aside className="ds-builder__preview" aria-label="Preview">
            {preview}
          </aside>
        </div>
      )}
    </div>
  );
}

function defaultWords(item: NoteTemplateItem) {
  const v = item.defaultValue;
  if (v === null || v === undefined || v === "") return null;
  const options = item.questionType === "yes_no" ? YES_NO_OPTIONS : item.options;
  const label = (x: string) => options.find((o) => o.value === x)?.label ?? x;
  return Array.isArray(v) ? v.map(label).join(", ") : options.length ? label(String(v)) : String(v);
}

function ItemSummary({ item, targets }: { item: NoteTemplateItem; targets: Target[] }) {
  const starts = defaultWords(item);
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
          {NOTE_FIELD_TYPE_LABELS[item.questionType]}
          {item.options.length > 0 && `: ${item.options.map((o) => o.label).join(" / ")}`}
          {starts && ` · starts as “${starts}”`}
        </p>
      )}
      {item.kind === "question" && item.body && <p className="text-xs text-ds-secondary">{item.body}</p>}
      {item.kind === "info" && item.body && <IntakeText text={item.body} className="text-xs text-ds-secondary" />}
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
  item: NoteTemplateItem;
  index: number;
  count: number;
  targets: Target[];
  onChange: (patch: Partial<NoteTemplateItem>) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const type = item.questionType ?? "long_text";
  const isChoice = item.kind === "question" && CHOICE_TYPES.has(type as QuestionType);
  const textual = type === "short_text" || type === "long_text";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Pill tone={item.kind === "section" ? "gold" : "muted"}>{KIND_LABELS[item.kind]}</Pill>
        <div className="flex gap-1 text-xs">
          <button disabled={index === 0} onClick={() => onMove(-1)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" aria-label="Move up">
            ↑
          </button>
          <button disabled={index === count - 1} onClick={() => onMove(1)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" aria-label="Move down">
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
            value={type}
            onChange={(e) => {
              const next = e.target.value as NoteFieldType;
              onChange({
                questionType: next,
                // A starting answer of another kind wouldn't fit.
                defaultValue: null,
                placeholder: next === "short_text" || next === "long_text" ? item.placeholder : null,
                options:
                  CHOICE_TYPES.has(next as QuestionType) && item.options.length === 0
                    ? [
                        { value: newValue(), label: "" },
                        { value: newValue(), label: "" },
                      ]
                    : item.options,
              });
            }}
            className={inputClass}
          >
            {NOTE_FIELD_TYPES.map((t) => (
              <option key={t} value={t}>
                {NOTE_FIELD_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
      )}

      {item.kind !== "section" && (
        <label className="flex flex-col gap-1 text-sm">
          {item.kind === "info" ? "Text" : "Help text (optional)"}
          {item.kind === "info" ? (
            <textarea rows={3} value={item.body ?? ""} onChange={(e) => onChange({ body: e.target.value || null })} className={inputClass} />
          ) : (
            <input value={item.body ?? ""} onChange={(e) => onChange({ body: e.target.value || null })} className={inputClass} />
          )}
          {item.kind === "info" && <span className="text-xs text-ds-muted">Shown to whoever writes the note; it isn't saved on the note.</span>}
        </label>
      )}

      {item.kind === "question" && textual && (
        <label className="flex flex-col gap-1 text-sm">
          Example inside the box (optional)
          <input
            value={item.placeholder ?? ""}
            onChange={(e) => onChange({ placeholder: e.target.value || null })}
            className={inputClass}
            placeholder="e.g. Met at the shelter; discussed housing applications"
          />
          <span className="text-xs text-ds-muted">Grey text that disappears when they type. Never saved on the note.</span>
        </label>
      )}

      {isChoice && (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm">Options</span>
          {item.options.map((o, j) => (
            <div key={o.value} className="flex gap-2">
              <input
                value={o.label}
                aria-label={`Option ${j + 1}`}
                onChange={(e) => onChange({ options: item.options.map((x, k) => (k === j ? { ...x, label: e.target.value } : x)) })}
                className={`${inputClass} flex-1`}
              />
              <button onClick={() => onChange({ options: item.options.filter((_, k) => k !== j) })} className="nmbm-btn nmbm-btn--danger nmbm-btn--sm">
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

      {item.kind === "question" && <DefaultEditor item={item} onChange={(defaultValue) => onChange({ defaultValue })} />}

      {item.kind === "question" && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={item.required} onChange={(e) => onChange({ required: e.target.checked })} />
          Required (when shown): the note won't save without it
        </label>
      )}

      <RuleEditor item={item} targets={targets} onChange={(showIf) => onChange({ showIf })} />
    </div>
  );
}

// What a question starts with on a new note. The worker can change it.
function DefaultEditor({ item, onChange }: { item: NoteTemplateItem; onChange: (v: AnswerValue | null) => void }) {
  const type = item.questionType ?? "long_text";
  const v = item.defaultValue;
  const options = type === "yes_no" ? YES_NO_OPTIONS : item.options;
  let control;
  if (type === "single_choice" || type === "yes_no") {
    control = (
      <select value={typeof v === "string" ? v : ""} onChange={(e) => onChange(e.target.value || null)} className={`${inputClass} max-w-xs`}>
        <option value="">Nothing chosen</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label || "(blank option)"}
          </option>
        ))}
      </select>
    );
  } else if (type === "multi_choice") {
    const chosen = Array.isArray(v) ? v : [];
    control = (
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {options.map((o) => (
          <label key={o.value} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={chosen.includes(o.value)}
              onChange={(e) => {
                const next = e.target.checked ? [...chosen, o.value] : chosen.filter((x) => x !== o.value);
                onChange(next.length ? next : null);
              }}
            />
            {o.label || "(blank option)"}
          </label>
        ))}
      </div>
    );
  } else if (type === "number") {
    control = (
      <input
        type="number"
        value={typeof v === "number" ? String(v) : ""}
        onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
        className={`${inputClass} w-32`}
      />
    );
  } else if (type === "long_text") {
    control = <textarea rows={2} value={typeof v === "string" ? v : ""} onChange={(e) => onChange(e.target.value || null)} className={inputClass} />;
  } else {
    control = (
      <input
        type={type === "date" ? "date" : type === "time" ? "time" : "text"}
        value={typeof v === "string" ? v : ""}
        onChange={(e) => onChange(e.target.value || null)}
        className={`${inputClass} ${type === "short_text" ? "" : "w-44"}`}
      />
    );
  }
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span>Starting answer (optional)</span>
      {control}
      <span className="text-xs text-ds-muted">Filled in on a new note; whoever writes it can change it.</span>
    </div>
  );
}

// One condition on the outcome or an earlier answer. The engine takes
// more (several conditions, any/all); a rule like that is shown with a
// way to remove it.
function RuleEditor({ item, targets, onChange }: { item: NoteTemplateItem; targets: Target[]; onChange: (showIf: ShowIf | null) => void }) {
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
            set(t.type === "number" ? { questionId: t.id, op: "gt", value: 0 } : { questionId: t.id, op: "eq", value: t.options[0]?.value ?? "" });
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
            <select aria-label="Condition" value={c.op} onChange={(e) => set({ ...c, op: e.target.value as ShowIfCondition["op"] })} className={inputClass}>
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
              <select aria-label="Answer" value={String(c.value ?? "")} onChange={(e) => set({ ...c, value: e.target.value })} className={`${inputClass} max-w-[12rem]`}>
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
