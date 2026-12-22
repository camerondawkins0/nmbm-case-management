import { useCallback, useEffect, useRef, useState } from "react";
import { KIOSK_CODE_LENGTH, normalizeKioskCode, type AnswerValue } from "@nmbm/shared";
import { BrandMark } from "../components/brand-mark.js";
import {
  SaveIndicator,
  useAutosavedAnswers,
  type ParticipantFormView,
} from "../components/participant-form.js";
import { FormFields, useFormFiles, type FormFileRoutes } from "../components/form-fields.js";
import {
  ParticipantIntakeFields,
  sendParticipantIntake,
  useParticipantIntake,
  type ParticipantIntakeView,
} from "../components/participant-intake.js";

// A form, or since 2026-12-09 an intake: the same code opens either.
type View = ((ParticipantFormView & { kind: "form" }) | ParticipantIntakeView) & { idleMinutes: number };
type Screen = "code" | "form" | "locked" | "done" | "offline";

class Refused extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

// Not lib/api: that one sends a 401 to the staff sign-in page, and the
// kiosk must never lead there. A 401 here only means "this session is
// over".
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/kiosk${path}`, {
    credentials: "same-origin",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    ...init,
  });
  if (!res.ok) {
    let message = "Something went wrong. Please try again.";
    try {
      const body = await res.json();
      if (body?.message) message = body.message;
    } catch {
      // The status says enough.
    }
    throw new Refused(res.status, message);
  }
  return res.json() as Promise<T>;
}

const fileRoutes: FormFileRoutes = {
  start: (input) => call("/files", { method: "POST", body: JSON.stringify(input) }),
  confirm: (id) => call(`/files/${id}/confirm`, { method: "POST" }),
  remove: (id) => call(`/files/${id}/remove`, { method: "POST" }),
};

// How long before locking the "still there?" question goes up, and how
// long a finished or locked screen stays before the next person's code
// screen replaces it.
const WARN_SECONDS = 60;
const DONE_SECONDS = 20;
const LOCKED_SECONDS = 45;
// The server's idle clock only moves when the tablet talks to it.
// Someone reading a long question without answering is still there.
const KEEPALIVE_SECONDS = 60;

const LOCKED_TEXT =
  "Your answers so far are saved. To carry on, ask a staff member for a new code.";

// The assessment kiosk (M13). A tablet at NMBM sits on this page; a
// worker starts a form on a client's record and reads them a code; the
// client types it here and fills in that one form. Nothing else of the
// system is reachable from this page, and nothing about the person is
// shown — see modules/assessments/kiosk.ts for why that holds on the
// server, not only here.
export default function KioskPage() {
  const [screen, setScreen] = useState<Screen>("code");
  const [view, setView] = useState<View | null>(null);
  const [code, setCode] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState<number | null>(null);
  const intake = useParticipantIntake();
  const [uploading, setUploading] = useState<{ done: number; of: number } | null>(null);
  const lastTouch = useRef(Date.now());
  const lastServer = useRef(Date.now());

  useEffect(() => {
    const before = document.title;
    document.title = "NMBM kiosk";
    return () => {
      document.title = before;
    };
  }, []);

  // Everything on screen about the last person goes, whatever ended
  // their turn.
  const clearAway = useRef<() => void>(() => {});
  const endTurn = useCallback((next: Screen, text: string | null) => {
    clearAway.current();
    setView(null);
    setWarning(null);
    setCode("");
    setMessage(text);
    setScreen(next);
  }, []);

  const handle = useCallback(
    (e: unknown) => {
      if (e instanceof Refused) {
        if (e.status === 401) {
          endTurn("locked", LOCKED_TEXT);
          return;
        }
        setMessage(e.message);
        return;
      }
      setScreen("offline");
    },
    [endTurn],
  );

  // For a file: only the session ending takes over the page. Any other
  // refusal is said beside the upload it happened on.
  const sessionEnded = useCallback(
    (e: unknown) => {
      if (!(e instanceof Refused) || e.status !== 401) return false;
      handle(e);
      return true;
    },
    [handle],
  );

  const send = useCallback(async (patch: Record<string, AnswerValue | null>) => {
    await call("/answers", { method: "PATCH", body: JSON.stringify({ answers: patch }) });
    lastServer.current = Date.now();
  }, []);
  const { answers, saving, change: setAnswer, flush, adopt, reset } = useAutosavedAnswers(
    send,
    handle,
    screen === "form",
  );
  const files = useFormFiles(fileRoutes, sessionEnded);
  const { adopt: adoptFiles } = files;
  clearAway.current = () => {
    reset();
    files.reset();
    intake.reset();
    setUploading(null);
  };

  const load = useCallback(async () => {
    try {
      const v = await call<View>("/form");
      lastServer.current = Date.now();
      setView(v);
      adopt(v.answers);
      if (v.kind === "form") adoptFiles(v.files);
      setScreen("form");
    } catch (e) {
      handle(e);
    }
  }, [adopt, adoptFiles, handle]);

  const start = useCallback(
    async (typed: string) => {
      setBusy(true);
      setMessage(null);
      try {
        await call("/start", { method: "POST", body: JSON.stringify({ code: typed }) });
        setCode("");
        lastTouch.current = Date.now();
        await load();
      } catch (e) {
        if (e instanceof Refused) setMessage(e.message);
        else setScreen("offline");
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  // A worker who handed over their own device arrives with the code in
  // the address's fragment (never sent to the server, never logged).
  // It's taken out of the address before anything else.
  useEffect(() => {
    const match = /^#code=([A-Za-z0-9-]+)$/.exec(window.location.hash);
    if (!match) return;
    window.history.replaceState(null, "", window.location.pathname);
    start(match[1]);
  }, [start]);

  // Idle: a touch anywhere counts. A minute before locking, ask.
  useEffect(() => {
    if (screen !== "form" || !view) return;
    const touched = () => {
      lastTouch.current = Date.now();
      setWarning(null);
      if (Date.now() - lastServer.current > KEEPALIVE_SECONDS * 1000) {
        lastServer.current = Date.now();
        call("/form").catch(handle);
      }
    };
    const events = ["pointerdown", "keydown", "input", "scroll", "touchstart"] as const;
    events.forEach((e) => window.addEventListener(e, touched, { passive: true }));
    const tick = setInterval(() => {
      const idleFor = (Date.now() - lastTouch.current) / 1000;
      const limit = view.idleMinutes * 60;
      if (idleFor >= limit) {
        call("/leave", { method: "POST" }).catch(() => {});
        endTurn("locked", "The kiosk locked itself because nobody touched it for a while. " + LOCKED_TEXT);
      } else if (idleFor >= limit - WARN_SECONDS) {
        setWarning(Math.ceil(limit - idleFor));
      }
    }, 1000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, touched));
      clearInterval(tick);
    };
  }, [screen, view, endTurn, handle]);

  // A finished or locked screen gives way to the code screen for the
  // next person.
  useEffect(() => {
    if (screen !== "done" && screen !== "locked") return;
    const timer = setTimeout(() => endTurn("code", null), (screen === "done" ? DONE_SECONDS : LOCKED_SECONDS) * 1000);
    return () => clearTimeout(timer);
  }, [screen, endTurn]);

  function change(stableId: string, value: AnswerValue | null) {
    setMessage(null);
    setAnswer(stableId, value);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!window.confirm("Send your answers now? You won't be able to change them afterward.")) return;
    setBusy(true);
    setMessage(null);
    try {
      if (!(await flush())) return;
      if (view?.kind === "intake") {
        const sent = await sendParticipantIntake(
          view,
          answers,
          intake,
          (path, body) => call(path, { method: "POST", body: JSON.stringify(body ?? {}) }),
          (done, of) => setUploading({ done, of }),
        );
        if (!sent) return;
        endTurn(
          "done",
          sent.missing > 0
            ? `${sent.missing === 1 ? "One file" : `${sent.missing} files`} didn't come through. A staff member will help you add ${sent.missing === 1 ? "it" : "them"}.`
            : null,
        );
        return;
      }
      await call("/submit", { method: "POST" });
      endTurn("done", null);
    } catch (err) {
      handle(err);
    } finally {
      setBusy(false);
      setUploading(null);
    }
  }

  async function stop() {
    if (!window.confirm("Stop for now? Your answers so far are saved, and a staff member can give you a new code to carry on.")) return;
    setBusy(true);
    try {
      await flush();
      await call("/leave", { method: "POST" });
    } catch {
      // Ending is ending: the screen clears whether or not that got through.
    } finally {
      setBusy(false);
      endTurn("locked", "You've stopped for now. " + LOCKED_TEXT);
    }
  }

  return (
    <div className="min-h-screen bg-ds-surface px-4 py-8">
      <div className="mx-auto max-w-2xl">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <BrandMark size={40} />
            <span className="text-lg font-semibold text-ds-ink">NMBM</span>
          </div>
          {screen === "form" && (
            <button
              type="button"
              disabled={busy}
              onClick={stop}
              className="nmbm-btn nmbm-btn--secondary nmbm-btn--md"
            >
              Stop for now
            </button>
          )}
        </div>

        {screen === "code" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              start(code);
            }}
            className="mt-12 max-w-md"
          >
            <h1 className="ds-display">Welcome</h1>
            <p className="mt-2 text-base text-ds-secondary">
              Enter the code a staff member gives you to start your form.
            </p>
            <label htmlFor="kiosk-code" className="mt-6 block text-sm font-medium text-ds-ink">
              Code
            </label>
            <input
              id="kiosk-code"
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              maxLength={KIOSK_CODE_LENGTH + 2}
              value={code}
              onChange={(e) => {
                setMessage(null);
                setCode(e.target.value.toUpperCase());
              }}
              className="nmbm-control mt-1 w-56 font-mono text-2xl tracking-[0.3em]"
            />
            {message && (
              <p className="mt-3 text-sm text-state-alert" role="alert">
                {message}
              </p>
            )}
            <button
              type="submit"
              disabled={busy || normalizeKioskCode(code).length !== KIOSK_CODE_LENGTH}
              className="nmbm-btn nmbm-btn--primary nmbm-btn--md mt-6 block"
            >
              Start
            </button>
          </form>
        )}

        {screen === "locked" && (
          <div className="mt-12">
            <h1 className="ds-display">This form is closed for now</h1>
            <p className="mt-2 text-base text-ds-secondary">{message}</p>
            <button onClick={() => endTurn("code", null)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md mt-6">
              OK
            </button>
          </div>
        )}

        {screen === "offline" && (
          <div className="mt-12">
            <h1 className="ds-display">We can't reach the form right now</h1>
            <p className="mt-2 text-base text-ds-secondary">
              Check the tablet's internet connection and try again. Anything already answered has
              been saved.
            </p>
            <button
              onClick={() => (view ? load() : endTurn("code", null))}
              className="nmbm-btn nmbm-btn--secondary nmbm-btn--md mt-4"
            >
              Try again
            </button>
          </div>
        )}

        {screen === "done" && (
          <div className="mt-12">
            <h1 className="ds-display">Thank you</h1>
            <p className="mt-2 text-base text-ds-secondary">
              Your answers have been sent. Please hand the tablet back to a staff member.
            </p>
            {message && <p className="mt-2 text-base text-state-warn">{message}</p>}
          </div>
        )}

        {screen === "form" && view && (
          <form onSubmit={submit} className="mt-8">
            <h1 className="ds-display">{view.formName}</h1>
            <p className="mt-1 text-sm text-ds-muted">
              Your answers save as you go. Questions marked <span className="text-state-alert">*</span>{" "}
              need an answer.
            </p>
            {view.kind === "intake" ? (
              <ParticipantIntakeFields view={view} answers={answers} onAnswer={change} state={intake} disabled={busy} />
            ) : (
              <div className="mt-6">
                <FormFields questions={view.questions} answers={answers} onChange={change} files={files} disabled={busy} />
              </div>
            )}
            {message && <p className="nmbm-alert nmbm-alert--alert mt-4">{message}</p>}
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={busy || files.uploading}
                className="nmbm-btn nmbm-btn--primary nmbm-btn--md"
              >
                {uploading ? `Sending your files (${uploading.done} of ${uploading.of})…` : "Send my answers"}
              </button>
              <SaveIndicator saving={saving} />
            </div>
          </form>
        )}
      </div>

      {warning !== null && screen === "form" && (
        <div
          role="alertdialog"
          aria-labelledby="kiosk-still-there"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4"
        >
          <div className="nmbm-card max-w-sm text-center">
            <h2 id="kiosk-still-there" className="ds-section-heading">
              Are you still there?
            </h2>
            <p className="mt-2 text-sm text-ds-secondary">
              To keep your answers private, this form closes in {warning} seconds.
            </p>
            <button
              type="button"
              onClick={() => setWarning(null)}
              className="nmbm-btn nmbm-btn--primary nmbm-btn--md mt-4"
            >
              I'm still here
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
