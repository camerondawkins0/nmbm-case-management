import { PageLoading } from "../components/page-loading.js";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import {
  PARTICIPANT_LABEL_PLURAL,
  formSections,
  isQuestionItem,
  visibleQuestionIds,
  type AnswerValue,
  type Answers,
} from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { useClientTab } from "../lib/tab-title.js";
import { can } from "../lib/use-me.js";
import { ASSESSMENT_MODE_LABELS } from "../lib/labels.js";
import type { AssessmentDetail, FormFile, IssuedKioskCode, IssuedLink, Me, ParticipantDetail } from "../lib/types.js";
import { LinkHandover, LinkStatus } from "../components/participant-link.js";
import { KioskHandover, KioskStatusLine } from "../components/kiosk-handover.js";
import { Pill } from "../components/flags.js";
import { answerText } from "../components/question-field.js";
import { FormFields, useFormFiles, type FormFileRoutes } from "../components/form-fields.js";
import { Timestamp } from "../components/dates.js";
import { DocumentViewer } from "../components/document-viewer.js";
import { PageHeader } from "../components/page-header.js";

type SaveState = "saved" | "unsaved" | "saving" | "failed";

export default function AssessmentPage({ me }: { me: Me }) {
  const { id } = useParams();
  const [assessment, setAssessment] = useState<AssessmentDetail | null>(null);
  const [participant, setParticipant] = useState<ParticipantDetail | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<IssuedLink | null>(null);
  const [code, setCode] = useState<IssuedKioskCode | null>(null);
  const [viewing, setViewing] = useState<FormFile | null>(null);
  // Questions changed since the last save. Only these are sent, so two
  // people on the same form don't overwrite each other's answers.
  const dirty = useRef(new Set<string>());
  const answersRef = useRef<Answers>({});
  answersRef.current = answers;

  const routes = useMemo<FormFileRoutes>(
    () => ({
      start: (input) => api(`/api/assessments/${id}/files`, { method: "POST", body: JSON.stringify(input) }),
      confirm: (documentId) => api(`/api/assessments/${id}/files/${documentId}/confirm`, { method: "POST" }),
      remove: (documentId) => api(`/api/assessments/${id}/files/${documentId}/remove`, { method: "POST" }),
    }),
    [id],
  );
  const files = useFormFiles(routes);
  const { adopt: adoptFiles } = files;

  const load = useCallback(async () => {
    try {
      const a = await api<AssessmentDetail>(`/api/assessments/${id}`);
      setAssessment(a);
      setAnswers(a.answers);
      adoptFiles(a.files);
      dirty.current.clear();
      setSaveState("saved");
      setParticipant(await api<ParticipantDetail>(`/api/participants/${a.participantId}`));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load the assessment");
    }
  }, [id, adoptFiles]);

  useEffect(() => {
    load();
  }, [load]);

  useClientTab(participant?.clientId, "Form");

  const flush = useCallback(async () => {
    if (dirty.current.size === 0) return true;
    const keys = [...dirty.current];
    dirty.current.clear();
    const patch = Object.fromEntries(keys.map((k) => [k, answersRef.current[k] ?? null]));
    setSaveState("saving");
    try {
      await api(`/api/assessments/${id}/answers`, { method: "PATCH", body: JSON.stringify({ answers: patch }) });
      setSaveState(dirty.current.size > 0 ? "unsaved" : "saved");
      return true;
    } catch (e) {
      // Put them back so the next attempt sends them again.
      keys.forEach((k) => dirty.current.add(k));
      setSaveState("failed");
      setError(e instanceof ApiError ? e.message : "Could not save");
      return false;
    }
  }, [id]);

  // Saved a moment after the last change, so typing a paragraph is one
  // request rather than one per letter.
  useEffect(() => {
    if (saveState !== "unsaved") return;
    const timer = setTimeout(flush, 800);
    return () => clearTimeout(timer);
  }, [answers, saveState, flush]);

  function change(stableId: string, value: AnswerValue | null) {
    setError(null);
    setAnswers((prev) => {
      const next = { ...prev };
      if (value === null) delete next[stableId];
      else next[stableId] = value;
      return next;
    });
    dirty.current.add(stableId);
    setSaveState("unsaved");
  }

  async function complete() {
    setBusy(true);
    setError(null);
    try {
      if (!(await flush())) return;
      await api(`/api/assessments/${id}/complete`, { method: "POST" });
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not complete");
    } finally {
      setBusy(false);
    }
  }

  async function voidIt() {
    const reason = window.prompt(
      "Why is this assessment being voided? It stays on the record, marked void.",
    );
    if (!reason) return;
    setBusy(true);
    try {
      await api(`/api/assessments/${id}/void`, { method: "POST", body: JSON.stringify({ reason }) });
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not void");
    } finally {
      setBusy(false);
    }
  }

  if (error && !assessment) return <p className="text-sm text-state-alert">{error}</p>;
  if (!assessment) return <PageLoading />;

  const { form } = assessment;
  // A participant's own form is theirs to fill in; staff see it, but
  // the API won't take their edits, so neither does the page.
  const editable = assessment.status === "in_progress" && assessment.mode !== "self" && can(me, "assessments.write");
  const visible = visibleQuestionIds(form.questions, answers);
  const shown = form.questions.filter((q) => visible.has(q.stableId));
  const name = participant ? `${participant.firstName} ${participant.lastName}` : "";

  return (
    <div className="ds-centered">
      <Breadcrumbs
        trail={[
          { label: PARTICIPANT_LABEL_PLURAL, to: "/participants" },
          { label: name || "Record", to: `/participants/${assessment.participantId}?tab=forms` },
          { label: form.formName },
        ]}
      />
      <PageHeader
        title={form.formName}
        intro={
          <>
            {name && `${name} · `}version {form.versionNumber} · {ASSESSMENT_MODE_LABELS[assessment.mode].toLowerCase()}{" "}
            · started <Timestamp at={assessment.startedAt} />
            {assessment.startedByName && ` by ${assessment.startedByName}`}
          </>
        }
        actions={
          <>
            {assessment.status === "completed" && <Pill tone="ok">completed</Pill>}
            {assessment.status === "voided" && <Pill tone="alert">voided</Pill>}
            {editable && (
              <span className="text-xs text-ds-muted" aria-live="polite">
                {saveState === "saving"
                  ? "Saving…"
                  : saveState === "unsaved"
                    ? "Unsaved changes"
                    : saveState === "failed"
                      ? "Not saved"
                      : "All changes saved"}
              </span>
            )}
            {assessment.status !== "in_progress" && (
              <button onClick={() => window.print()} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
                Print
              </button>
            )}
          </>
        }
      >
        {assessment.completedAt && (
          <p className="text-sm text-ds-muted">
            Completed <Timestamp at={assessment.completedAt} />
            {assessment.completedByName && ` by ${assessment.completedByName}`}
          </p>
        )}
      </PageHeader>

      {assessment.mode === "self" && assessment.status === "in_progress" && (
        <div className="nmbm-alert nmbm-alert--info mt-4 print:hidden">
          The participant is filling this in themselves, {assessment.kiosk && !assessment.link ? "on the kiosk" : "from their own link"}.
          Their answers so far are below and appear here as they save them.
          {assessment.link && (
            <LinkStatus
              path={`/api/assessments/${assessment.id}`}
              link={assessment.link}
              canManage={can(me, "assessments.write")}
              onIssued={(link) => {
                setIssued(link);
                load();
              }}
              onChanged={load}
              onError={setError}
            />
          )}
          <KioskStatusLine
            path={`/api/assessments/${assessment.id}`}
            kiosk={assessment.kiosk}
            hasLink={assessment.link !== null}
            canManage={can(me, "assessments.write")}
            onIssued={(issuedCode) => {
              setIssued(null);
              setCode(issuedCode);
              load();
            }}
            onLinkIssued={(link) => {
              setCode(null);
              setIssued(link);
              load();
            }}
            onChanged={load}
            onError={setError}
          />
          {issued && <LinkHandover issued={issued} onDone={() => setIssued(null)} />}
          {code && <KioskHandover issued={code} onDone={() => setCode(null)} />}
        </div>
      )}
      {assessment.voidReason && (
        <p className="nmbm-alert nmbm-alert--alert mt-4">
          Voided: {assessment.voidReason}
        </p>
      )}
      {error && (
        <p className="nmbm-alert nmbm-alert--alert mt-4 print:hidden">
          {error}
        </p>
      )}

      {editable ? (
        <form
          className="mt-6 flex flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (window.confirm("Complete this assessment? It can't be edited afterward.")) complete();
          }}
        >
          <FormFields
            questions={form.questions}
            answers={answers}
            onChange={change}
            files={files}
            onOpenFile={setViewing}
            disabled={busy}
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy || files.uploading}
              className="nmbm-btn nmbm-btn--primary nmbm-btn--md"
            >
              Complete
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={voidIt}
              className="nmbm-btn nmbm-btn--secondary nmbm-btn--md"
            >
              Void
            </button>
          </div>
          <p className="text-xs text-ds-muted">
            Answers save as you go; you can leave and come back. Questions marked * are required
            when they're shown.
          </p>
        </form>
      ) : (
        <div className="mt-6 flex flex-col gap-6">
          {/* Information was there to be read while answering; nothing was
              given for it, so it isn't part of what was filed. */}
          {formSections(shown.filter((q) => q.kind !== "info")).map((group, i) => (
            <section key={i} className="nmbm-card nmbm-card--dense print:border-0 print:p-0">
              {group.heading && (
                <h2 className="ds-section-heading mb-3">
                  {group.heading}
                </h2>
              )}
              <dl className="flex flex-col gap-3">
                {group.items.map((q) => (
                  <div key={q.stableId}>
                    <dt className="text-sm font-medium text-ds-ink">{q.prompt}</dt>
                    <dd className="mt-0.5 whitespace-pre-wrap text-sm text-ds-secondary">
                      {q.kind === "document" ? (
                        <FilesGiven files={assessment.files.filter((f) => f.itemId === q.stableId)} onOpen={setViewing} />
                      ) : (
                        (isQuestionItem(q) && answerText(q, answers[q.stableId])) || (
                          <span className="text-ds-muted">Not answered</span>
                        )
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          {(assessment.status === "completed" || assessment.status === "in_progress") &&
            can(me, "assessments.write") && (
            <div className="print:hidden">
              <button
                disabled={busy}
                onClick={voidIt}
                className="nmbm-btn nmbm-btn--danger nmbm-btn--md"
              >
                Void this assessment
              </button>
              <p className="mt-1 text-xs text-ds-muted">
                {assessment.status === "completed"
                  ? "A completed assessment can't be edited. To correct one, void it and start a new one."
                  : "Voiding stops the participant's link working. Answers so far stay on the record."}
              </p>
            </div>
          )}
        </div>
      )}
      {viewing && <DocumentViewer id={viewing.id} title={viewing.originalFilename} onClose={() => setViewing(null)} />}
    </div>
  );
}

// The files given for one item, each opened from here as it is from the
// record's documents (and logged the same way).
function FilesGiven({ files, onOpen }: { files: FormFile[]; onOpen: (file: FormFile) => void }) {
  if (files.length === 0) return <span className="text-ds-muted">No file</span>;
  return (
    <ul className="flex flex-col gap-1">
      {files.map((f) => (
        <li key={f.id} className="flex flex-wrap items-center gap-2">
          {f.status === "voided" ? (
            <>
              <span className="text-ds-muted line-through">{f.originalFilename}</span>
              <Pill tone="alert">voided</Pill>
            </>
          ) : (
            <button type="button" onClick={() => onOpen(f)} className="text-left text-ds-ink underline underline-offset-2">
              {f.originalFilename}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
