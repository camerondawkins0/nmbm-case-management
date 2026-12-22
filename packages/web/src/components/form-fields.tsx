import { useCallback, useMemo, useRef, useState } from "react";
import {
  MAX_FILES_PER_ITEM,
  formSections,
  isQuestionItem,
  visibleQuestionIds,
  type AnswerValue,
  type Answers,
  type FormFileInput,
} from "@nmbm/shared";
import type { FormFile, FormQuestion, SignedUpload } from "../lib/types.js";
import { contentTypeOf, fileProblem, putFile } from "../lib/documents.js";
import { QuestionField } from "./question-field.js";
import { InfoBlock } from "./info-text.js";
import { UploadField } from "./upload-field.js";

// How a page reaches its form's files: the record's routes for staff,
// the link's or the kiosk's for the participant.
export type FormFileRoutes = {
  // No upload in the builder's preview, where a file goes nowhere.
  start: (input: FormFileInput) => Promise<{ documentId: string; upload: SignedUpload | null }>;
  confirm: (documentId: string) => Promise<FormFile>;
  remove: (documentId: string) => Promise<unknown>;
};

// The files on a form being filled in. Each goes up as it's chosen, so
// leaving partway keeps it, the way answers are kept.
//
// `onRefused` sees every failure first and says whether it dealt with it
// (the kiosk's session ending, say); otherwise the reason goes beside
// the item it happened on.
export function useFormFiles(routes: FormFileRoutes, onRefused?: (e: unknown) => boolean) {
  const [files, setFiles] = useState<FormFile[]>([]);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [problems, setProblems] = useState<Record<string, string>>({});
  // Up by one at every reset, so an upload that finishes after the
  // kiosk has moved on to the next person changes nothing on their screen.
  const turn = useRef(0);

  const run = useCallback(
    async (itemId: string, work: (current: () => boolean) => Promise<string | null>) => {
      const mine = turn.current;
      const current = () => turn.current === mine;
      setBusy((b) => new Set(b).add(itemId));
      setProblems(({ [itemId]: _gone, ...rest }) => rest);
      let problem: string | null = null;
      try {
        problem = await work(current);
      } catch (e) {
        if (!current()) return;
        if (!onRefused?.(e)) problem = e instanceof Error && e.message ? e.message : "That didn't go through. Try again.";
      }
      if (!current()) return;
      if (problem) setProblems((p) => ({ ...p, [itemId]: problem }));
      setBusy((b) => {
        const next = new Set(b);
        next.delete(itemId);
        return next;
      });
    },
    [onRefused],
  );

  const add = useCallback(
    (itemId: string, chosen: File[]) =>
      run(itemId, async (current) => {
        const room = MAX_FILES_PER_ITEM - files.filter((f) => f.itemId === itemId).length;
        const refused: string[] = [];
        for (const file of chosen.slice(0, room)) {
          const why = fileProblem(file);
          if (why) {
            refused.push(`${file.name}: ${why}`);
            continue;
          }
          const { documentId, upload } = await routes.start({
            itemId,
            filename: file.name.slice(0, 200),
            contentType: contentTypeOf(file) as FormFileInput["contentType"],
            sizeBytes: file.size,
          });
          if (upload) await putFile(upload, file);
          const done = await routes.confirm(documentId);
          if (!current()) return null;
          setFiles((all) => [...all, done]);
        }
        if (chosen.length > room) refused.push(`Up to ${MAX_FILES_PER_ITEM} files can go here.`);
        return refused.length > 0 ? refused.join(" ") : null;
      }),
    [files, routes, run],
  );

  const remove = useCallback(
    (file: FormFile) =>
      run(file.itemId, async (current) => {
        await routes.remove(file.id);
        if (current()) setFiles((all) => all.filter((f) => f.id !== file.id));
        return null;
      }),
    [routes, run],
  );

  const adopt = useCallback((server: FormFile[]) => setFiles(server.filter((f) => f.status !== "voided")), []);
  const reset = useCallback(() => {
    turn.current += 1;
    setFiles([]);
    setBusy(new Set());
    setProblems({});
  }, []);

  return useMemo(
    () => ({ files, busy, problems, uploading: busy.size > 0, add, remove, adopt, reset }),
    [files, busy, problems, add, remove, adopt, reset],
  );
}
export type FormFiles = Pick<ReturnType<typeof useFormFiles>, "files" | "busy" | "problems" | "add" | "remove">;

// A form being filled in, by section: the staff page, the participant's
// link and kiosk, and the builder's preview, so an item looks the same
// to whoever wrote it and whoever answers it.
export function FormFields({
  questions,
  answers,
  onChange,
  files,
  onOpenFile,
  disabled,
}: {
  questions: FormQuestion[];
  answers: Answers;
  onChange: (stableId: string, value: AnswerValue | null) => void;
  files: FormFiles;
  onOpenFile?: (file: FormFile) => void;
  disabled?: boolean;
}) {
  const visible = visibleQuestionIds(questions, answers);
  return (
    <div className="flex flex-col gap-6">
      {formSections(questions.filter((q) => visible.has(q.stableId))).map((group, i) => (
        <fieldset key={i} className="nmbm-card nmbm-card--dense">
          {group.heading && <legend className="ds-section-heading px-1">{group.heading}</legend>}
          <div className="flex flex-col gap-5">
            {group.items.map((q) => {
              if (q.kind === "info") return <InfoBlock key={q.stableId} title={q.prompt} text={q.helpText} />;
              if (q.kind === "document") {
                const own = files.files.filter((f) => f.itemId === q.stableId);
                return (
                  <UploadField
                    key={q.stableId}
                    id={`doc-${q.stableId}`}
                    title={q.prompt}
                    help={q.helpText}
                    required={q.required}
                    files={own.map((f) => ({ key: f.id, name: f.originalFilename, size: f.sizeBytes }))}
                    onAdd={(chosen) => void files.add(q.stableId, chosen)}
                    onOpen={onOpenFile && ((n) => onOpenFile(own[n]))}
                    onRemove={(n) => void files.remove(own[n])}
                    busy={files.busy.has(q.stableId)}
                    problem={files.problems[q.stableId]}
                    disabled={disabled}
                  />
                );
              }
              if (!isQuestionItem(q)) return null;
              return (
                <QuestionField
                  key={q.stableId}
                  question={q}
                  value={answers[q.stableId]}
                  onChange={(v) => onChange(q.stableId, v)}
                  disabled={disabled}
                />
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
