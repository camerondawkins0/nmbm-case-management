import { PageLoading } from "../../components/page-loading.js";
import { Breadcrumbs } from "../../components/breadcrumbs.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import {
  publishProblems,
  saveQuestionsSchema,
  withSectionHeadings,
  type AnswerValue,
  type Answers,
  type FormFileInput,
  type FormItemKind,
} from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import type { AssessmentFormDetail, FormFile, FormQuestion, FormVersion, IntakeItem, Me } from "../../lib/types.js";
import { can } from "../../lib/use-me.js";
import { Pill } from "../../components/flags.js";
import { FormFields, useFormFiles } from "../../components/form-fields.js";
import {
  AddItemBar,
  ITEM_KIND_LABELS,
  ItemEditor,
  ItemSummary,
  PublishProblems,
  targetsBefore,
} from "../../components/item-editor.js";
import { AutosaveStatus } from "../../components/autosave-status.js";
import { saveProblem, useDraftAutosave } from "../../lib/draft-autosave.js";
import { PageHeader } from "../../components/page-header.js";

const inputClass = "nmbm-control";

const KINDS = ["section", "question", "document", "info"] as const;

function blank(kind: FormItemKind, prompt = ""): FormQuestion {
  return {
    stableId: crypto.randomUUID(),
    sortOrder: 0,
    kind,
    type: kind === "question" ? "short_text" : null,
    prompt,
    helpText: null,
    section: null,
    required: false,
    options: [],
    showIf: null,
  };
}

// The editor is the intake builder's, which calls an item's words its
// title and body.
function asItem(q: FormQuestion): IntakeItem {
  const { type, prompt, helpText, section: _s, ...rest } = q;
  return { ...rest, questionType: type, title: prompt, body: helpText, consentType: null, signature: "none" };
}

function fromPatch({ title, body, questionType, kind: _k, consentType: _c, signature: _sig, ...same }: Partial<IntakeItem>) {
  const patch: Partial<FormQuestion> = same;
  if (title !== undefined) patch.prompt = title;
  if (body !== undefined) patch.helpText = body;
  if (questionType !== undefined) patch.type = questionType;
  return patch;
}

const toPayload = (questions: FormQuestion[]) => ({ questions: questions.map(({ sortOrder: _s, ...q }) => q) });

// The preview's files stay in the browser: nothing in it is saved.
const previewRoutes = () => {
  const chosen = new Map<string, FormFile>();
  return {
    start: async (input: FormFileInput) => {
      const id = crypto.randomUUID();
      chosen.set(id, { id, itemId: input.itemId, originalFilename: input.filename, sizeBytes: input.sizeBytes });
      return { documentId: id, upload: null };
    },
    confirm: async (id: string) => chosen.get(id)!,
    remove: async () => undefined,
  };
};

export default function FormBuilderPage({ me }: { me: Me }) {
  const { id } = useParams();
  const clinicalStaff = can(me, "notes.clinical_staff");
  const [form, setForm] = useState<AssessmentFormDetail | null>(null);
  const [version, setVersion] = useState<FormVersion | null>(null);
  const [questions, setQuestions] = useState<FormQuestion[]>([]);
  const [preview, setPreview] = useState(false);
  const [previewAnswers, setPreviewAnswers] = useState<Answers>({});
  const previewFiles = useFormFiles(useMemo(previewRoutes, []));
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // What a save sends: the questions in order. Saved as the
  // administrator types (lib/draft-autosave.ts), and only ever to a draft.
  const isDraftNow = version?.status === "draft";
  const payload = useMemo(
    () => (isDraftNow ? toPayload(questions) : null),
    [isDraftNow, questions],
  );
  const problem = useMemo(
    () =>
      payload
        ? saveProblem(
            saveQuestionsSchema.safeParse(payload),
            (i) => `item ${i + 1} (${ITEM_KIND_LABELS[questions[i]?.kind ?? "question"].toLowerCase()})`,
          )
        : null,
    [payload, questions],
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
          // A draft from before headings were items of their own names each
          // question's section on the question. It opens with headings,
          // which counts as a change, so autosave puts it on the draft.
          setQuestions(v.status === "draft" ? withSectionHeadings(v.questions, (title) => blank("section", title)) : v.questions);
          autosave.reset(v, toPayload(v.questions));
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
  const items = ordered.map(asItem);
  const problems = isDraft ? publishProblems(ordered.map((q) => ({ ...q, prompt: q.prompt || "Untitled" }))) : [];

  const previewCard = (
    <div className="flex flex-col gap-4">
      <div className="nmbm-card nmbm-card--dense">
        <p className="text-xs text-ds-muted">
          Preview: try answering, and sections and questions appear and disappear as they will on the form. Nothing here is
          saved.
        </p>
      </div>
      <FormFields
        questions={ordered.map((q) => ({ ...q, prompt: q.prompt || "Untitled" }))}
        answers={previewAnswers}
        onChange={(stableId: string, v: AnswerValue | null) =>
          setPreviewAnswers((a) => {
            const next = { ...a };
            if (v === null) delete next[stableId];
            else next[stableId] = v;
            return next;
          })
        }
        files={previewFiles}
      />
    </div>
  );

  return (
    <div>
      <Breadcrumbs trail={[{ label: "Forms", to: "/admin/forms" }, { label: form.name }]} />
      <PageHeader
        title={form.name}
        intro={
          <>
            Version {version.versionNumber} · {isDraft ? "draft — not yet in use" : "published"}
          </>
        }
        actions={
          <>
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
                previewFiles.reset();
              }}
              className="nmbm-btn nmbm-btn--secondary nmbm-btn--md"
            >
              {preview ? "Back to editing" : "Preview"}
            </button>
          </>
        }
      />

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
            {ordered.map((q, i) => (
              <li key={q.stableId} className={`nmbm-card nmbm-card--dense ${q.kind === "section" ? "mt-3" : ""}`}>
                {isDraft ? (
                  <ItemEditor
                    item={items[i]}
                    index={i}
                    count={ordered.length}
                    targets={targetsBefore(items, i)}
                    onChange={(patch) => update(i, fromPatch(patch))}
                    onMove={(by) => move(i, by)}
                    onRemove={() => setQuestions((qs) => qs.filter((_, j) => j !== i))}
                  />
                ) : (
                  <>
                    {/* A version from before headings were items of their own. */}
                    {q.section && (i === 0 || ordered[i - 1].section !== q.section) && (
                      <p className="nmbm-label mb-1">{q.section}</p>
                    )}
                    <ItemSummary item={items[i]} targets={targetsBefore(items, i)} />
                  </>
                )}
              </li>
            ))}
          </ol>

          {isDraft && (
            <div className="sticky bottom-0 mt-4 flex flex-col gap-2 border-t border-ds-border bg-ds-surface py-3">
              <AddItemBar kinds={KINDS} onAdd={(kind) => setQuestions((qs) => [...qs, blank(kind)])} />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  disabled={busy || problems.length > 0}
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
              <PublishProblems problems={problems} />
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
              className="ds-text-btn"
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
