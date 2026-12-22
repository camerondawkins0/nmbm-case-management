import { useRef } from "react";
import { DOCUMENT_CONTENT_TYPES, MAX_FILES_PER_ITEM } from "@nmbm/shared";

export type UploadedFile = { key: string; name: string; size: number; problem?: string | null };

// A document a form or an intake asks for: what's been added, and a
// button for more. It holds nothing itself, because the two differ in
// when a file is sent: an intake's go with the whole intake, a form's as
// each is chosen.
export function UploadField({
  id,
  title,
  help,
  required,
  files,
  onAdd,
  onOpen,
  onRemove,
  busy,
  problem,
  disabled,
}: {
  id: string;
  title: string;
  help: string | null;
  required: boolean;
  files: UploadedFile[];
  onAdd: (files: File[]) => void;
  // Given where the person may open what's there (staff, on the record).
  onOpen?: (index: number) => void;
  onRemove: (index: number) => void;
  busy?: boolean;
  problem?: string | null;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const full = files.length >= MAX_FILES_PER_ITEM;
  return (
    <div className="flex flex-col gap-1.5">
      <span id={`${id}-label`} className="text-sm font-medium text-ds-ink">
        {title}
        {required && <span className="text-state-alert"> *</span>}
      </span>
      {help && <p className="text-xs text-ds-muted">{help}</p>}
      {files.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {files.map((f, i) => (
            <li key={f.key} className="flex flex-wrap items-center gap-2">
              {onOpen ? (
                <button type="button" onClick={() => onOpen(i)} className="text-left text-ds-ink underline-offset-2 hover:underline">
                  {f.name}
                </button>
              ) : (
                <span className="text-ds-ink">{f.name}</span>
              )}
              <span className="text-xs text-ds-muted">{Math.max(1, Math.round(f.size / 1024))} KB</span>
              {f.problem && <span className="text-xs text-state-alert">{f.problem}</span>}
              {!disabled && !busy && (
                <button type="button" onClick={() => onRemove(i)} className="ds-text-btn" aria-label={`Remove ${f.name}`}>
                  Remove
                </button>
              )}
            </li>
          ))}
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
              e.target.value = "";
              if (chosen.length > 0) onAdd(chosen);
            }}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => input.current?.click()}
            className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
          >
            {busy ? "Uploading…" : files.length === 0 ? "Choose a file or take a photo" : "Add another"}
          </button>
          <span className="ml-2 text-xs text-ds-muted">PDF or photo, up to 10 MB</span>
        </div>
      )}
      {problem && (
        <p className="text-xs text-state-alert" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
