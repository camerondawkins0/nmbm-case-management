import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError } from "../lib/api.js";
import { can } from "../lib/use-me.js";
import { ASSESSMENT_MODE_LABELS } from "../lib/labels.js";
import type {
  AssessmentFormSummary,
  IssuedKioskCode,
  IssuedLink,
  Me,
  ParticipantAssessment,
  ParticipantDetail,
} from "../lib/types.js";
import { Pill } from "./flags.js";
import { LinkHandover, LinkStatus } from "./participant-link.js";
import { KioskHandover, KioskStatusLine } from "./kiosk-handover.js";
import { Timestamp } from "./dates.js";

// How a form is started. "kiosk" and "self" both make a form the
// participant fills in themselves; they differ in how they reach it.
type Mode = "with_staff" | "from_paper" | "kiosk" | "self";

// M13: the registration form and the needs assessment, on the record.
export function AssessmentsSection({
  record,
  me,
  onError,
}: {
  record: ParticipantDetail;
  me: Me;
  onError: (message: string) => void;
}) {
  const navigate = useNavigate();
  const writable = can(me, "assessments.write");
  const clinicalStaff = can(me, "notes.clinical_staff");
  const [rows, setRows] = useState<ParticipantAssessment[] | null>(null);
  const [forms, setForms] = useState<AssessmentFormSummary[]>([]);
  const [starting, setStarting] = useState(false);
  const [formId, setFormId] = useState("");
  const [mode, setMode] = useState<Mode>("with_staff");
  const [issued, setIssued] = useState<IssuedLink | null>(null);
  const [code, setCode] = useState<IssuedKioskCode | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setRows(await api<ParticipantAssessment[]>(`/api/participants/${record.id}/assessments`));
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Could not load assessments");
    }
  }, [record.id, onError]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!starting) return;
    api<AssessmentFormSummary[]>("/api/assessment-forms")
      .then((all) => {
        // A clinical form is only clinical staff's to start; the server
        // refuses anyone else.
        const usable = all.filter((f) => f.active && f.currentVersionId && (clinicalStaff || !f.clinical));
        setForms(usable);
        setFormId((current) => current || usable[0]?.id || "");
      })
      .catch((e) => onError(e instanceof ApiError ? e.message : "Could not load forms"));
  }, [starting, onError, clinicalStaff]);

  async function start() {
    setBusy(true);
    try {
      if (mode === "kiosk") {
        setIssued(null);
        setCode(
          await api<IssuedKioskCode>(`/api/participants/${record.id}/kiosk-sessions`, {
            method: "POST",
            body: JSON.stringify({ formId }),
          }),
        );
        setStarting(false);
        setBusy(false);
        load();
        return;
      }
      if (mode === "self") {
        setCode(null);
        setIssued(
          await api<IssuedLink>(`/api/participants/${record.id}/assessment-links`, {
            method: "POST",
            body: JSON.stringify({ formId }),
          }),
        );
        setStarting(false);
        setBusy(false);
        load();
        return;
      }
      const created = await api<{ id: string }>(`/api/participants/${record.id}/assessments`, {
        method: "POST",
        body: JSON.stringify({ formId, mode }),
      });
      navigate(`/assessments/${created.id}`);
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Could not start the assessment");
      setBusy(false);
    }
  }

  return (
    <section className="nmbm-card nmbm-card--dense mt-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="ds-section-heading">
          Forms and assessments
        </h2>
        {writable && record.episodeStatus === "open" && !starting && (
          <button
            onClick={() => setStarting(true)}
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
          >
            Start a form
          </button>
        )}
      </div>

      {rows && rows.length === 0 && !starting && (
        <p className="mt-3 text-sm text-ds-muted">None yet.</p>
      )}

      <ul className="mt-3 flex flex-col gap-2">
        {(rows ?? []).map((a) => (
          <li key={a.id} className="ds-row">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {a.restricted ? (
                <span className={`font-medium ${a.status === "voided" ? "text-ds-muted line-through" : "text-ds-ink"}`}>
                  {a.formName}
                </span>
              ) : (
                <Link
                  to={`/assessments/${a.id}`}
                  className={`font-medium underline-offset-2 hover:underline ${a.status === "voided" ? "text-ds-muted line-through" : "text-ds-ink"}`}
                >
                  {a.formName}
                </Link>
              )}
              <Pill tone={a.status === "completed" ? "ok" : a.status === "voided" ? "alert" : "warn"}>
                {a.status === "in_progress" ? "in progress" : a.status}
              </Pill>
            </div>
            <p className="mt-0.5 text-xs text-ds-muted">
              v{a.versionNumber} · {ASSESSMENT_MODE_LABELS[a.mode].toLowerCase()} · started{" "}
              <Timestamp at={a.startedAt} />
              {a.startedByName && ` by ${a.startedByName}`}
              {a.completedAt && (
                <>
                  {" "}
                  · completed <Timestamp at={a.completedAt} />
                </>
              )}
            </p>
            {a.restricted && (
              <p className="mt-1 text-xs text-ds-muted">Clinical form: the answers are for clinical staff only.</p>
            )}
            {a.voidReason && <p className="mt-1 text-xs text-state-alert">Voided: {a.voidReason}</p>}
            {a.link && a.status === "in_progress" && (
              <LinkStatus
                path={`/api/assessments/${a.id}`}
                link={a.link}
                canManage={writable && record.episodeStatus === "open"}
                onIssued={(link) => {
                  setIssued(link);
                  load();
                }}
                onChanged={load}
                onError={onError}
              />
            )}
            {a.mode === "self" && a.status === "in_progress" && !a.restricted && (
              <KioskStatusLine
                path={`/api/assessments/${a.id}`}
                kiosk={a.kiosk}
                hasLink={a.link !== null}
                canManage={writable && record.episodeStatus === "open"}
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
                onError={onError}
              />
            )}
            {a.kiosk?.state === "submitted" && a.status === "completed" && (
              <p className="mt-1 text-xs text-ds-muted">Sent in at the kiosk</p>
            )}
          </li>
        ))}
      </ul>

      {issued && <LinkHandover issued={issued} onDone={() => setIssued(null)} />}
      {code && <KioskHandover issued={code} onDone={() => setCode(null)} />}

      {starting && (
        <div className="nmbm-card nmbm-card--dense mt-3">
          {forms.length === 0 ? (
            <p className="text-sm text-ds-muted">
              No forms you can start have been published yet. The Clinical Director or Program
              Manager sets them up under Forms; clinical forms are for clinical staff only.
            </p>
          ) : (
            <div className="flex flex-col gap-3 sm:flex-row">
              <label className="flex flex-1 flex-col gap-1 text-sm">
                Form
                <select
                  value={formId}
                  onChange={(e) => setFormId(e.target.value)}
                  className="nmbm-control nmbm-select"
                >
                  {forms.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.clinical ? `${f.name} (clinical)` : f.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">
                How
                <select
                  value={mode}
                  onChange={(e) => setMode(e.target.value as Mode)}
                  className="nmbm-control nmbm-select"
                >
                  <option value="with_staff">{ASSESSMENT_MODE_LABELS.with_staff}</option>
                  <option value="from_paper">{ASSESSMENT_MODE_LABELS.from_paper}</option>
                  <option value="kiosk">The participant, on the kiosk</option>
                  <option value="self">The participant, from a link</option>
                </select>
              </label>
            </div>
          )}
          <div className="mt-3 flex gap-2">
            <button
              disabled={busy || !formId}
              onClick={start}
              className="nmbm-btn nmbm-btn--dark nmbm-btn--md"
            >
              {mode === "self" ? "Make link and passcode" : mode === "kiosk" ? "Make kiosk code" : "Start"}
            </button>
            <button
              onClick={() => setStarting(false)}
              className="nmbm-btn nmbm-btn--secondary nmbm-btn--md"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
