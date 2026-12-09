import { useRef } from "react";
import {
  CONSENT_ANSWER_OPTIONS,
  CONSENT_TYPE_LABELS,
  DOCUMENT_CONTENT_TYPES,
  DOCUMENT_MAX_BYTES,
  INTAKE_MAX_FILES_PER_ITEM,
  visibleIntakeItems,
  type AnswerValue,
  type Answers,
  type IntakeCoreValues,
  type IntakeDocument,
} from "@nmbm/shared";
import type { FormQuestion, IntakeItem, IntakeUpload } from "../lib/types.js";
import { api, ApiError } from "../lib/api.js";
import { QuestionField } from "./question-field.js";
import { contentTypeOf } from "./documents-section.js";
import { Pill } from "./flags.js";

// The files chosen for each upload item, held in the browser until the
// intake is accepted; only then do they go to storage.
export type IntakeFiles = Record<string, File[]>;

// Consent and information text as NMBM write it: a blank line starts a
// paragraph, and lines starting "- " are a list. Plain text throughout —
// nothing typed in the builder is ever read as HTML.
export function IntakeText({ text, className = "" }: { text: string; className?: string }) {
  const blocks = text.split(/\n\s*\n/).map((b) => b.split("\n"));
  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      {blocks.map((lines, i) => {
        const bullets = lines.filter((l) => /^\s*[-•]\s+/.test(l));
        if (bullets.length > 0 && bullets.length === lines.filter((l) => l.trim()).length) {
          return (
            <ul key={i} className="ml-5 list-disc">
              {bullets.map((l, j) => (
                <li key={j}>{l.replace(/^\s*[-•]\s+/, "")}</li>
              ))}
            </ul>
          );
        }
        // A paragraph that leads into a list: "I understand that:" then
        // the points.
        const firstBullet = lines.findIndex((l) => /^\s*[-•]\s+/.test(l));
        if (firstBullet > 0) {
          return (
            <div key={i}>
              <p>{lines.slice(0, firstBullet).join(" ")}</p>
              <ul className="ml-5 mt-1 list-disc">
                {lines.slice(firstBullet).map((l, j) => (
                  <li key={j}>{l.replace(/^\s*[-•]\s+/, "")}</li>
                ))}
              </ul>
            </div>
          );
        }
        return <p key={i}>{lines.join(" ")}</p>;
      })}
    </div>
  );
}

// An intake item as a question, so it renders exactly as the record's
// forms do.
export function asQuestion(item: IntakeItem): FormQuestion {
  return {
    stableId: item.stableId,
    sortOrder: item.sortOrder,
    type: item.questionType ?? "short_text",
    prompt: item.title,
    helpText: item.body,
    section: null,
    required: item.required,
    options: item.options,
    showIf: item.showIf,
  };
}

// Items in their sections, as they show: a section heading starts a
// group, and anything before the first heading is a group without one.
export function intakeSections(items: IntakeItem[], visible: Set<string>) {
  const groups: { heading: IntakeItem | null; items: IntakeItem[] }[] = [];
  for (const item of [...items].sort((a, b) => a.sortOrder - b.sortOrder)) {
    if (!visible.has(item.stableId)) continue;
    if (item.kind === "section") groups.push({ heading: item, items: [] });
    else if (groups.length === 0) groups.push({ heading: null, items: [item] });
    else groups[groups.length - 1].items.push(item);
  }
  return groups.filter((g) => g.items.length > 0);
}

export function fileProblem(file: File) {
  if (!(DOCUMENT_CONTENT_TYPES as readonly string[]).includes(contentTypeOf(file))) {
    return "Upload a PDF or a photo (JPEG, PNG, HEIC or WebP).";
  }
  if (file.size > DOCUMENT_MAX_BYTES) return "Files can be up to 10 MB.";
  return null;
}

// What the admission sends about the files: names, types and sizes, in
// a fixed order the upload links come back in.
export function intakeDocuments(items: IntakeItem[], answers: Answers, core: IntakeCoreValues, files: IntakeFiles) {
  const visible = visibleIntakeItems(items, answers, core);
  const sent: { itemId: string; file: File; meta: IntakeDocument }[] = [];
  for (const item of [...items].sort((a, b) => a.sortOrder - b.sortOrder)) {
    if (item.kind !== "document" || !visible.has(item.stableId)) continue;
    for (const file of files[item.stableId] ?? []) {
      sent.push({
        itemId: item.stableId,
        file,
        meta: {
          itemId: item.stableId,
          filename: file.name.slice(0, 200),
          contentType: contentTypeOf(file) as IntakeDocument["contentType"],
          sizeBytes: file.size,
        },
      });
    }
  }
  return sent;
}

// After the intake is accepted: each file straight to storage on its
// signed link, then confirmed through the intake. Returns the names of
// any that didn't make it, so the page can say which to add again.
export async function uploadIntakeFiles(
  intakeId: string,
  uploads: IntakeUpload[],
  sent: { itemId: string; file: File }[],
  onProgress?: (done: number) => void,
) {
  const failed: string[] = [];
  for (const [i, u] of uploads.entries()) {
    const local = sent[i];
    if (!local || local.itemId !== u.itemId) {
      failed.push(u.filename);
      continue;
    }
    try {
      const put = await fetch(u.upload.url, { method: u.upload.method, headers: u.upload.headers, body: local.file });
      if (!put.ok) throw new ApiError(put.status, "upload failed");
      await api(`/api/intakes/${intakeId}/documents/${u.documentId}/confirm`, { method: "POST" });
    } catch {
      failed.push(u.filename);
    }
    onProgress?.(i + 1);
  }
  return failed;
}

// The intake form being filled in. Used by the new-client page, by
// completing an intake on a record, and by the builder's preview, so an
// item looks the same to whoever wrote it and whoever answers it.
export function IntakeFormFields({
  items,
  answers,
  onAnswer,
  files,
  onFiles,
  core,
  disabled,
}: {
  items: IntakeItem[];
  answers: Answers;
  onAnswer: (stableId: string, value: AnswerValue | null) => void;
  files: IntakeFiles;
  onFiles: (stableId: string, files: File[]) => void;
  core: IntakeCoreValues;
  disabled?: boolean;
}) {
  const visible = visibleIntakeItems(items, answers, core);
  const sections = intakeSections(items, visible);

  return (
    <div className="flex flex-col gap-4">
      {sections.map((group, i) => (
        <section key={group.heading?.stableId ?? `start-${i}`} className="nmbm-card nmbm-card--dense flex flex-col gap-5">
          {group.heading && <h3 className="ds-section-heading">{group.heading.title}</h3>}
          {group.items.map((item) => {
            switch (item.kind) {
              case "question":
                return (
                  <QuestionField
                    key={item.stableId}
                    question={asQuestion(item)}
                    value={answers[item.stableId]}
                    onChange={(v) => onAnswer(item.stableId, v)}
                    disabled={disabled}
                  />
                );
              case "info":
                return (
                  <div key={item.stableId} className="nmbm-alert nmbm-alert--info text-sm">
                    <div>
                      <p className="font-medium text-ds-ink">{item.title}</p>
                      {item.body && <IntakeText text={item.body} className="mt-1" />}
                    </div>
                  </div>
                );
              case "document":
                return (
                  <DocumentField
                    key={item.stableId}
                    item={item}
                    files={files[item.stableId] ?? []}
                    onChange={(next) => onFiles(item.stableId, next)}
                    disabled={disabled}
                  />
                );
              case "consent":
                return (
                  <ConsentField
                    key={item.stableId}
                    item={item}
                    value={answers[item.stableId]}
                    onChange={(v) => onAnswer(item.stableId, v)}
                    disabled={disabled}
                  />
                );
              default:
                return null;
            }
          })}
        </section>
      ))}
    </div>
  );
}

function DocumentField({
  item,
  files,
  onChange,
  disabled,
}: {
  item: IntakeItem;
  files: File[];
  onChange: (files: File[]) => void;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const id = `doc-${item.stableId}`;
  const full = files.length >= INTAKE_MAX_FILES_PER_ITEM;
  return (
    <div className="flex flex-col gap-1.5">
      <span id={`${id}-label`} className="text-sm font-medium text-ds-ink">
        {item.title}
        {item.required && <span className="text-state-alert"> *</span>}
      </span>
      {item.body && <p className="text-xs text-ds-muted">{item.body}</p>}
      {files.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {files.map((f, i) => {
            const problem = fileProblem(f);
            return (
              <li key={`${f.name}-${i}`} className="flex flex-wrap items-center gap-2">
                <span className="text-ds-ink">{f.name}</span>
                <span className="text-xs text-ds-muted">{Math.max(1, Math.round(f.size / 1024))} KB</span>
                {problem && <span className="text-xs text-state-alert">{problem}</span>}
                {!disabled && (
                  <button
                    type="button"
                    onClick={() => onChange(files.filter((_, j) => j !== i))}
                    className="text-xs text-ds-muted underline-offset-2 hover:underline"
                  >
                    Remove
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!disabled && !full && (
        <div>
          <input
            ref={input}
            id={id}
            type="file"
            multiple
            aria-labelledby={`${id}-label`}
            accept={DOCUMENT_CONTENT_TYPES.join(",")}
            className="sr-only"
            onChange={(e) => {
              const chosen = Array.from(e.target.files ?? []);
              onChange([...files, ...chosen].slice(0, INTAKE_MAX_FILES_PER_ITEM));
              e.target.value = "";
            }}
          />
          <button type="button" onClick={() => input.current?.click()} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
            {files.length === 0 ? "Choose a file or take a photo" : "Add another"}
          </button>
          <span className="ml-2 text-xs text-ds-muted">PDF or photo, up to 10 MB</span>
        </div>
      )}
    </div>
  );
}

function ConsentField({
  item,
  value,
  onChange,
  disabled,
}: {
  item: IntakeItem;
  value: AnswerValue | undefined;
  onChange: (value: AnswerValue | null) => void;
  disabled?: boolean;
}) {
  const id = `consent-${item.stableId}`;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span id={`${id}-label`} className="text-sm font-medium text-ds-ink">
          {item.title}
          {item.required && <span className="text-state-alert"> *</span>}
        </span>
        {item.consentType && <Pill tone="muted">{CONSENT_TYPE_LABELS[item.consentType]}</Pill>}
      </div>
      {/* Read with the participant: long text scrolls in its own box so
          the choice stays next to it. */}
      <div
        tabIndex={0}
        aria-label={`${item.title}, the text`}
        className="max-h-64 overflow-y-auto rounded-md border border-ds-border bg-ds-subtle p-3 text-sm text-ds-secondary"
      >
        <IntakeText text={item.body ?? ""} />
      </div>
      <div role="radiogroup" aria-labelledby={`${id}-label`} className="flex flex-wrap gap-4">
        {CONSENT_ANSWER_OPTIONS.map((o) => (
          <label key={o.value} className="flex items-center gap-2 text-sm">
            <input type="radio" name={id} disabled={disabled} checked={value === o.value} onChange={() => onChange(o.value)} />
            {o.value === "agreed" ? "The participant agrees" : "The participant declines"}
          </label>
        ))}
      </div>
      {item.required && value === "declined" && <p className="text-xs text-state-alert">This consent is needed for admission.</p>}
    </div>
  );
}
