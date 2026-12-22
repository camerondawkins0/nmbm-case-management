import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import {
  INTAKE_CORE_FIELD_INFO,
  PAYERS,
  PAYER_LABELS,
  intakePublishProblems,
  saveIntakeItemsSchema,
  type Answers,
  type IntakeItemKind,
} from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import { AddItemBar, ITEM_KIND_LABELS, ItemEditor, ItemSummary, PublishProblems, targetsBefore } from "../../components/item-editor.js";
import type { IntakeFormDetail, IntakeItem, IntakeVersion } from "../../lib/types.js";
import { Breadcrumbs } from "../../components/breadcrumbs.js";
import { PageLoading } from "../../components/page-loading.js";
import { AutosaveStatus } from "../../components/autosave-status.js";
import { saveProblem, useDraftAutosave } from "../../lib/draft-autosave.js";
import { Pill } from "../../components/flags.js";
import {
  IntakeFormFields,
  type IntakeFiles,
  type IntakeSignatures,
} from "../../components/intake-form-fields.js";
import { PageHeader } from "../../components/page-header.js";

const inputClass = "nmbm-control";

// What a rule can follow before anything on the form: the admission
// fields.
const CORE_TARGETS = INTAKE_CORE_FIELD_INFO.map((f) => ({ id: f.id, label: f.label, type: f.type, options: f.options }));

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
            items[i]?.title ? `“${items[i].title.slice(0, 60)}”` : `${ITEM_KIND_LABELS[items[i]?.kind ?? "question"].toLowerCase()} ${i + 1}`,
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
      <PageHeader
        title={form.name}
        intro={
          <>
            Version {version.versionNumber} · {isDraft ? "draft, not yet in use" : "published"}
          </>
        }
        actions={
          <>
            {form.isDefault && <Pill tone="gold">default</Pill>}
            {!form.active && <Pill tone="alert">retired</Pill>}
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
            <button onClick={() => setPreviewOnly((p) => !p)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
              {previewOnly ? "Back to editing" : "Preview"}
            </button>
          </>
        }
      />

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
                      targets={[...CORE_TARGETS, ...targetsBefore(ordered, i)]}
                      onChange={(patch) => update(i, patch)}
                      onMove={(by) => move(i, by)}
                      onRemove={() => setItems((xs) => xs.filter((_, j) => j !== i))}
                    />
                  ) : (
                    <ItemSummary item={item} targets={[...CORE_TARGETS, ...targetsBefore(ordered, i)]} />
                  )}
                </li>
              ))}
            </ol>

            {isDraft && (
              <div className="sticky bottom-0 mt-4 flex flex-col gap-2 border-t border-ds-border bg-ds-surface py-3">
                <AddItemBar
                  kinds={["section", "question", "document", "consent", "info"]}
                  onAdd={(kind) => setItems((xs) => [...xs, blank(kind)])}
                />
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
                <PublishProblems problems={problems} />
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
                  className="ds-text-btn"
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
