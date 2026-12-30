import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { PARTICIPANT_LABEL_PLURAL, ageOn, intakeSubmissionProblems, type Answers } from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { useClientTab } from "../lib/tab-title.js";
import type { IntakeFormInUse, IntakeRecord, IntakeUpload, ParticipantDetail, ParticipantIntake } from "../lib/types.js";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import { PageLoading } from "../components/page-loading.js";
import {
  IntakeFormFields,
  intakeDocuments,
  intakeSignatureList,
  uploadIntakeFiles,
  type IntakeFiles,
  type IntakeSignatures,
} from "../components/intake-form-fields.js";
import { fileProblem } from "../lib/documents.js";
import { PageHeader } from "../components/page-header.js";

// The intake form for somebody already on the caseload whose stay's
// intake isn't finished: opened for staff at readmission, one the
// participant started on the kiosk or a link and is finishing here with
// their worker (their answers so far come with it, on the version it
// was opened on), or a stay from before the intake form. Filed against
// the open stay, with the record's health plan and age to branch on.
export default function RecordIntakePage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [record, setRecord] = useState<ParticipantDetail | null>(null);
  const [forms, setForms] = useState<IntakeFormInUse[] | null>(null);
  const [formId, setFormId] = useState("");
  const [answers, setAnswers] = useState<Answers>({});
  const [files, setFiles] = useState<IntakeFiles>({});
  const [signatures, setSignatures] = useState<IntakeSignatures>({});
  // The open stay's intake, when one is under way.
  const [underWay, setUnderWay] = useState<IntakeRecord | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<{ done: number; of: number } | null>(null);

  async function loadForms(keep?: string) {
    const offered = await api<IntakeFormInUse[]>("/api/intake-forms/in-use");
    setForms(offered);
    setFormId((current) => {
      const want = keep ?? current;
      return offered.some((f) => f.id === want) ? want : ((offered.find((f) => f.isDefault) ?? offered[0])?.id ?? "");
    });
  }

  useEffect(() => {
    api<ParticipantDetail>(`/api/participants/${id}`)
      .then(async (r) => {
        const list = await api<ParticipantIntake[]>(`/api/participants/${id}/intakes`);
        const open = list.find((i) => i.episodeId === r.episodeId && !i.completedAt);
        if (open) {
          const intake = await api<IntakeRecord>(`/api/intakes/${open.id}`);
          setUnderWay(intake);
          setAnswers(intake.answers);
        }
        setRecord(r);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the record"));
    loadForms().catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the intake form"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useClientTab(record?.clientId, "Intake form");
  useEffect(() => setProblems([]), [answers, files, signatures, formId]);

  if (error && (!record || !forms)) return <p className="nmbm-alert nmbm-alert--alert">{error}</p>;
  if (!record || !forms) return <PageLoading />;

  // One under way keeps the version it was opened on.
  const form: IntakeFormInUse | null = underWay
    ? {
        id: underWay.id,
        name: underWay.formName,
        description: null,
        isDefault: false,
        version: { id: underWay.versionId, versionNumber: underWay.versionNumber, items: underWay.items },
      }
    : (forms.find((f) => f.id === formId) ?? null);
  const core = {
    payer: record.payer,
    age: record.startDate ? ageOn(record.dateOfBirth, record.startDate) : null,
  };
  const name = `${record.firstName} ${record.lastName}`;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setError(null);
    const sent = intakeDocuments(form.version.items, answers, core, files);
    const signed = intakeSignatureList(form.version.items, answers, core, signatures);
    const found = intakeSubmissionProblems(
      form.version.items,
      { answers, documents: sent.map((d) => d.meta), signatures: signed },
      core,
    ).problems;
    const badFiles = sent.filter((d) => fileProblem(d.file)).map((d) => `${d.file.name}: ${fileProblem(d.file)}`);
    setProblems([...found, ...badFiles]);
    if (found.length + badFiles.length > 0) return;
    setSaving(true);
    try {
      const result = await api<{ intakeId: string; uploads: IntakeUpload[] }>(`/api/participants/${id}/intakes`, {
        method: "POST",
        body: JSON.stringify({ versionId: form.version.id, answers, documents: sent.map((d) => d.meta), signatures: signed }),
      });
      let failed: string[] = [];
      if (result.uploads.length > 0) {
        setUploading({ done: 0, of: result.uploads.length });
        failed = await uploadIntakeFiles(result.intakeId, result.uploads, sent, (done) =>
          setUploading({ done, of: result.uploads.length }),
        );
      }
      navigate(`/participants/${id}?tab=forms`, {
        state: {
          notice:
            "Intake form saved." +
            (failed.length > 0 ? ` These didn't upload, so add them under Documents: ${failed.join(", ")}.` : ""),
        },
      });
    } catch (e) {
      if (e instanceof ApiError && e.code === "intake_version_changed") await loadForms(formId);
      setError(e instanceof ApiError ? e.message : "Could not save the intake form");
      setSaving(false);
      setUploading(null);
    }
  }

  return (
    <div className="ds-centered">
      <Breadcrumbs
        trail={[
          { label: PARTICIPANT_LABEL_PLURAL, to: "/participants" },
          { label: name, to: `/participants/${id}?tab=forms` },
          { label: "Intake form" },
        ]}
      />
      <PageHeader
        title={<>Intake form for {name}</>}
        intro="Filed against the current stay. Consents agreed to are recorded on the record, and files go to its documents."
      />

      {error && <p className="nmbm-alert nmbm-alert--alert mt-4">{error}</p>}
      {underWay?.mode === "self" && (
        <p className="nmbm-alert nmbm-alert--info mt-4">
          This intake was sent to {record.firstName} to fill in. Anything they've answered so far is filled in below.
          Saving it here stops their kiosk code or link.
        </p>
      )}
      {forms.length === 0 && !underWay ? (
        <p className="nmbm-alert nmbm-alert--info mt-4">
          There's no intake form in use yet. An administrator publishes one in Settings.
        </p>
      ) : (
        <form onSubmit={submit} className="mt-6 flex flex-col gap-4">
          {forms.length > 1 && !underWay && (
            <label className="ds-field max-w-sm">
              Form
              <select value={formId} onChange={(e) => setFormId(e.target.value)} className="nmbm-control">
                {forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                    {f.isDefault ? " (default)" : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          {form && (
            <IntakeFormFields
              items={form.version.items}
              answers={answers}
              onAnswer={(item, v) =>
                setAnswers((a) => {
                  const next = { ...a };
                  if (v === null) delete next[item];
                  else next[item] = v;
                  return next;
                })
              }
              files={files}
              onFiles={(item, list) => setFiles((f) => ({ ...f, [item]: list }))}
              signatures={signatures}
              onSignature={(item, v) =>
                setSignatures((all) => {
                  const next = { ...all };
                  if (v === null) delete next[item];
                  else next[item] = v;
                  return next;
                })
              }
              core={core}
              disabled={saving}
            />
          )}
          {problems.length > 0 && (
            <div className="nmbm-alert nmbm-alert--alert" role="alert">
              <div>
                <p className="font-medium">The intake form isn't complete yet:</p>
                <ul className="ml-5 mt-1 list-disc text-sm">
                  {problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          <button type="submit" disabled={saving || !form} className="nmbm-btn nmbm-btn--primary nmbm-btn--md self-start">
            {uploading ? `Uploading files (${uploading.done} of ${uploading.of})…` : saving ? "Saving…" : "Save the intake form"}
          </button>
        </form>
      )}
    </div>
  );
}
