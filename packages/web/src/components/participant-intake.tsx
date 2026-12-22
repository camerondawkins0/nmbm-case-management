import { useState } from "react";
import { intakeSubmissionProblems, type AnswerValue, type Answers, type IntakeSignature } from "@nmbm/shared";
import type { IntakeItem, IntakeUpload } from "../lib/types.js";
import {
  IntakeFormFields,
  intakeDocuments,
  intakeSignatureList,
  uploadIntakeFiles,
  type IntakeFiles,
  type IntakeSignatures,
} from "./intake-form-fields.js";
import { fileProblem } from "../lib/documents.js";

// The intake form as the participant fills it in themselves, on the
// kiosk or from their link (Cameron, 2026-12-09). The server has already
// decided every rule on their health plan and age (foldCoreRules), so
// neither value is here and the rules run on their answers alone.
export type ParticipantIntakeView = { kind: "intake"; formName: string; items: IntakeItem[]; answers: Answers };

// No health plan or age: those rules were settled on the server.
const NO_CORE = {};

export function useParticipantIntake() {
  const [files, setFiles] = useState<IntakeFiles>({});
  const [signatures, setSignatures] = useState<IntakeSignatures>({});
  const [problems, setProblems] = useState<string[]>([]);
  return {
    files,
    signatures,
    problems,
    setProblems,
    setFile: (id: string, list: File[]) => {
      setProblems([]);
      setFiles((f) => ({ ...f, [id]: list }));
    },
    setSignature: (id: string, value: IntakeSignature | null) => {
      setProblems([]);
      setSignatures((all) => {
        const next = { ...all };
        if (value === null) delete next[id];
        else next[id] = value;
        return next;
      });
    },
    // The next person on the kiosk starts with nothing of this one's.
    reset: () => {
      setFiles({});
      setSignatures({});
      setProblems([]);
    },
  };
}

export function ParticipantIntakeFields({
  view,
  answers,
  onAnswer,
  state,
  disabled,
}: {
  view: ParticipantIntakeView;
  answers: Answers;
  onAnswer: (stableId: string, value: AnswerValue | null) => void;
  state: ReturnType<typeof useParticipantIntake>;
  disabled?: boolean;
}) {
  return (
    <div className="mt-6 flex flex-col gap-4">
      {/* Answers save as they go; a file or a signature is only sent
          with the rest, so stopping partway means adding them again. */}
      <p className="text-xs text-ds-muted">Photos, files and signatures are sent when you press Send my answers.</p>
      <IntakeFormFields
        items={view.items}
        answers={answers}
        onAnswer={onAnswer}
        files={state.files}
        onFiles={state.setFile}
        signatures={state.signatures}
        onSignature={state.setSignature}
        core={NO_CORE}
        signer="self"
        disabled={disabled}
      />
      {state.problems.length > 0 && (
        <div className="nmbm-alert nmbm-alert--alert" role="alert">
          <div>
            <p className="font-medium">A few things still need doing:</p>
            <ul className="ml-5 mt-1 list-disc text-sm">
              {state.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

// Sending it: checked here first so everything missing is said at once,
// then filed (the server checks again), then each file straight to
// storage, then finished, which checks the files in and ends the
// session. Returns null when something is still missing.
export async function sendParticipantIntake(
  view: ParticipantIntakeView,
  answers: Answers,
  state: ReturnType<typeof useParticipantIntake>,
  post: <T>(path: string, body?: unknown) => Promise<T>,
  onProgress?: (done: number, of: number) => void,
): Promise<{ missing: number } | null> {
  const sent = intakeDocuments(view.items, answers, NO_CORE, state.files);
  const signatures = intakeSignatureList(view.items, answers, NO_CORE, state.signatures);
  const found = intakeSubmissionProblems(view.items, { answers, documents: sent.map((d) => d.meta), signatures }, NO_CORE)
    .problems;
  const badFiles = sent.filter((d) => fileProblem(d.file)).map((d) => `${d.file.name}: ${fileProblem(d.file)}`);
  if (found.length + badFiles.length > 0) {
    state.setProblems([...found, ...badFiles]);
    return null;
  }
  const { uploads } = await post<{ uploads: IntakeUpload[] }>("/intake/submit", {
    documents: sent.map((d) => d.meta),
    signatures,
  });
  if (uploads.length > 0) {
    onProgress?.(0, uploads.length);
    await uploadIntakeFiles(null, uploads, sent, (done) => onProgress?.(done, uploads.length));
  }
  const finished = await post<{ received: number; missing: number }>("/intake/finish");
  return { missing: finished.missing };
}
