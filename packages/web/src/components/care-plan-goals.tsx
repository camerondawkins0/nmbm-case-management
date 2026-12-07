import { useState } from "react";
import { GOAL_OUTCOMES, GOAL_OUTCOME_LABELS, todayInOrg, type GoalOutcome } from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { useConfigLists, type ConfigItem } from "../lib/config.js";
import type { CarePlanGoal, ParticipantNote } from "../lib/types.js";
import { Pill } from "./flags.js";
import { DateText } from "./dates.js";

// The goals under a care plan. The plan's own text is the overall picture
// of what the client needs; each goal here is one thing being worked on,
// tagged with a category so the plan reads at a glance. Notes can say
// which goal they were for, and each goal lists its own.

export function CategoryTag({ name }: { name: string | null }) {
  return name ? <span className="ds-tag">{name}</span> : <span className="ds-tag ds-tag--none">No category</span>;
}

const pastTarget = (g: CarePlanGoal) => !g.outcome && !!g.targetDate && g.targetDate < todayInOrg();

const outcomeTone = (o: GoalOutcome) => (o === "met" ? "ok" : o === "not_met" ? "warn" : "muted");

export function CarePlanGoals({
  carePlanId,
  goals,
  notes,
  editable,
  onChanged,
  onPlanChanged,
}: {
  carePlanId: string;
  goals: CarePlanGoal[];
  notes: ParticipantNote[];
  // Writable now: care_plans.write, the client's current stay, and the plan
  // not with the Clinical Director.
  editable: boolean;
  onChanged: (message: string) => void;
  // For a change to the plan itself (a goal added, edited or voided), which
  // takes an approved plan back to draft.
  onPlanChanged: (message: string) => void;
}) {
  const categories = useConfigLists(editable)?.care_plan_goal_categories ?? [];
  const open = goals.filter((g) => !g.voidedAt && !g.outcome);
  const closed = goals.filter((g) => !g.voidedAt && g.outcome);
  const voided = goals.filter((g) => g.voidedAt);
  const [adding, setAdding] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const [showVoided, setShowVoided] = useState(false);

  // At a glance: the open goals by category, in the order they first appear.
  const byCategory = new Map<string, number>();
  for (const g of open) byCategory.set(g.categoryName ?? "", (byCategory.get(g.categoryName ?? "") ?? 0) + 1);

  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="ds-section-heading">Goals</h3>
        {editable && !adding && (
          <button onClick={() => setAdding(true)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
            Add a goal
          </button>
        )}
      </div>
      {byCategory.size > 0 && (
        <p className="mt-2 flex flex-wrap gap-1.5" aria-label="Open goals by category">
          {[...byCategory].map(([name, n]) => (
            <span key={name} className={name ? "ds-tag" : "ds-tag ds-tag--none"}>
              {name || "No category"} <span className="ds-tag__count">{n}</span>
            </span>
          ))}
        </p>
      )}

      {adding && (
        <GoalForm
          categories={categories}
          submitLabel="Add goal"
          onCancel={() => setAdding(false)}
          onSubmit={async (body) => {
            await api(`/api/care-plans/${carePlanId}/goals`, { method: "POST", body: JSON.stringify(body) });
            setAdding(false);
            onPlanChanged("Goal added.");
          }}
        />
      )}

      <ul className="ds-list mt-3">
        {open.map((g) => (
          <GoalRow key={g.id} goal={g} notes={notes} categories={categories} editable={editable} onChanged={onChanged} onPlanChanged={onPlanChanged} />
        ))}
        {open.length === 0 && (
          <li className="px-4 py-3 text-sm text-ds-muted">
            {goals.length === 0 ? "No goals yet." : "No open goals."}
            {editable && goals.length === 0 && " Add the first thing you and the client are working on."}
          </li>
        )}
      </ul>
      {editable && categories.length === 0 && (
        <p className="mt-2 text-xs text-ds-muted">
          There are no goal categories yet. An administrator adds them in Settings, under Care plan goals.
        </p>
      )}

      {closed.length > 0 && (
        <div className="mt-3">
          <button onClick={() => setShowClosed((v) => !v)} className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" aria-expanded={showClosed}>
            {showClosed ? "Hide" : "Show"} closed goals ({closed.length})
          </button>
          {showClosed && (
            <ul className="ds-list mt-2">
              {closed.map((g) => (
                <GoalRow key={g.id} goal={g} notes={notes} categories={categories} editable={editable} onChanged={onChanged} onPlanChanged={onPlanChanged} />
              ))}
            </ul>
          )}
        </div>
      )}
      {voided.length > 0 && (
        <div className="mt-2">
          <button onClick={() => setShowVoided((v) => !v)} className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" aria-expanded={showVoided}>
            {showVoided ? "Hide" : "Show"} voided goals ({voided.length})
          </button>
          {showVoided && (
            <ul className="ds-list mt-2">
              {voided.map((g) => (
                <li key={g.id} className="px-4 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <CategoryTag name={g.categoryName} />
                    <span className="text-ds-muted line-through">{g.title}</span>
                    <Pill tone="muted">Voided</Pill>
                  </div>
                  <p className="mt-1 text-xs text-ds-muted">
                    {g.voidedByName}: {g.voidReason}
                    {g.noteCount > 0 && ` · ${g.noteCount} note${g.noteCount === 1 ? "" : "s"} still name it`}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

type Mode = null | "edit" | "close" | "void" | "notes";

function GoalRow({
  goal,
  notes,
  categories,
  editable,
  onChanged,
  onPlanChanged,
}: {
  goal: CarePlanGoal;
  notes: ParticipantNote[];
  categories: ConfigItem[];
  editable: boolean;
  onChanged: (message: string) => void;
  onPlanChanged: (message: string) => void;
}) {
  const [mode, setMode] = useState<Mode>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<GoalOutcome>("met");
  const [text, setText] = useState("");
  const linked = notes.filter((n) => n.goalId === goal.id);

  async function run(fn: () => Promise<unknown>, message: string, changesPlan = false) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setMode(null);
      setText("");
      (changesPlan ? onPlanChanged : onChanged)(message);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }
  const toggle = (m: Mode) => {
    setMode((cur) => (cur === m ? null : m));
    setError(null);
    setText("");
  };

  if (mode === "edit") {
    return (
      <li className="px-4 py-3">
        <GoalForm
          goal={goal}
          categories={categories}
          submitLabel="Save goal"
          onCancel={() => setMode(null)}
          onSubmit={async (body) => {
            const changed =
              body.title !== goal.title || body.detail !== goal.detail || body.categoryId !== goal.categoryId || body.targetDate !== goal.targetDate;
            await api(`/api/care-plan-goals/${goal.id}`, { method: "PATCH", body: JSON.stringify(body) });
            setMode(null);
            (changed ? onPlanChanged : onChanged)("Goal saved.");
          }}
        />
      </li>
    );
  }

  return (
    <li className="px-4 py-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <CategoryTag name={goal.categoryName} />
          <span className="ds-their-words text-ds-ink">{goal.title}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {goal.outcome && <Pill tone={outcomeTone(goal.outcome)}>{GOAL_OUTCOME_LABELS[goal.outcome]}</Pill>}
          {pastTarget(goal) && <Pill tone="warn">Past target date</Pill>}
        </div>
      </div>
      {goal.detail && <p className="mt-1 whitespace-pre-wrap text-ds-secondary">{goal.detail}</p>}
      <p className="mt-1 text-xs text-ds-muted">
        {goal.targetDate && (
          <>
            Target <DateText value={goal.targetDate} /> ·{" "}
          </>
        )}
        {goal.outcome ? (
          <>
            Closed <DateText value={goal.closedOn!} /> by {goal.closedByName}
          </>
        ) : (
          <>Added by {goal.createdByName}</>
        )}
        {" · "}
        {goal.noteCount === 0 ? (
          "no notes yet"
        ) : (
          <button className="ds-link" onClick={() => toggle("notes")} aria-expanded={mode === "notes"}>
            {goal.noteCount} note{goal.noteCount === 1 ? "" : "s"}, latest <DateText value={goal.lastNoteDate!} />
          </button>
        )}
      </p>
      {goal.closingNote && <p className="mt-1 text-xs text-ds-secondary">{goal.closingNote}</p>}

      {mode === "notes" && (
        <ul className="ds-inset mt-2 flex flex-col gap-2">
          {linked.map((n) => (
            <li key={n.id} className="text-xs">
              <span className="font-medium text-ds-secondary">
                <DateText value={n.serviceDate} />
              </span>{" "}
              · {n.authorName} · <span className="text-ds-ink">{n.body}</span>
            </li>
          ))}
        </ul>
      )}

      {editable && (
        <div className="mt-2 flex flex-wrap gap-2">
          {goal.outcome ? (
            <button disabled={busy} onClick={() => run(() => api(`/api/care-plan-goals/${goal.id}/reopen`, { method: "POST" }), "Goal reopened.")} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
              Reopen
            </button>
          ) : (
            <>
              <button onClick={() => setMode("edit")} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
                Edit
              </button>
              <button onClick={() => toggle("close")} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" aria-expanded={mode === "close"}>
                Close goal
              </button>
            </>
          )}
          <button onClick={() => toggle("void")} className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" aria-expanded={mode === "void"}>
            Void
          </button>
        </div>
      )}

      {mode === "close" && (
        <form
          className="ds-inset mt-2 flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => api(`/api/care-plan-goals/${goal.id}/close`, { method: "POST", body: JSON.stringify({ outcome, note: text || null }) }),
              `Goal closed: ${GOAL_OUTCOME_LABELS[outcome].toLowerCase()}.`,
            );
          }}
        >
          <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
            <legend className="nmbm-label mb-1">How did it end?</legend>
            {GOAL_OUTCOMES.map((o) => (
              <label key={o} className="ds-check">
                <input type="radio" name={`outcome-${goal.id}`} checked={outcome === o} onChange={() => setOutcome(o)} />
                {GOAL_OUTCOME_LABELS[o]}
              </label>
            ))}
          </fieldset>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder="Anything to note (optional)" aria-label="Closing note" className="nmbm-control nmbm-textarea" />
          {error && <p className="text-sm text-state-alert">{error}</p>}
          <div className="flex gap-2">
            <button disabled={busy} className="nmbm-btn nmbm-btn--dark nmbm-btn--sm">Close goal</button>
            <button type="button" onClick={() => setMode(null)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">Cancel</button>
          </div>
        </form>
      )}

      {mode === "void" && (
        <form
          className="ds-inset mt-2 flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => api(`/api/care-plan-goals/${goal.id}/void`, { method: "POST", body: JSON.stringify({ reason: text }) }), "Goal voided.", true);
          }}
        >
          <p className="text-xs text-ds-secondary">
            Voiding is for a goal added by mistake. It stays on the record, marked voided
            {goal.noteCount > 0 && `, and the ${goal.noteCount} note${goal.noteCount === 1 ? "" : "s"} for it keep naming it`}. A goal that
            was worked on and finished is closed instead.
          </p>
          <input value={text} onChange={(e) => setText(e.target.value)} required placeholder="Why is it being voided?" aria-label="Why it is being voided" className="nmbm-control" />
          {error && <p className="text-sm text-state-alert">{error}</p>}
          <div className="flex gap-2">
            <button disabled={busy || !text.trim()} className="nmbm-btn nmbm-btn--danger nmbm-btn--sm">Void goal</button>
            <button type="button" onClick={() => setMode(null)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">Cancel</button>
          </div>
        </form>
      )}
      {error && mode === null && <p className="mt-1 text-sm text-state-alert">{error}</p>}
    </li>
  );
}

type GoalBody = { title: string; detail: string | null; categoryId: string | null; targetDate: string | null };

function GoalForm({
  goal,
  categories,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  goal?: CarePlanGoal;
  categories: ConfigItem[];
  submitLabel: string;
  onSubmit: (body: GoalBody) => Promise<void>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(goal?.title ?? "");
  const [detail, setDetail] = useState(goal?.detail ?? "");
  const [categoryId, setCategoryId] = useState(goal?.categoryId ?? "");
  const [targetDate, setTargetDate] = useState(goal?.targetDate ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A goal already tagged with a category that has since been retired keeps
  // it, so it's offered alongside the current ones.
  const retiredCurrent = goal?.categoryId && goal.categoryRetired && !categories.some((c) => c.id === goal.categoryId);

  return (
    <form
      className="ds-inset mt-3 flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          await onSubmit({ title, detail: detail || null, categoryId: categoryId || null, targetDate: targetDate || null });
        } catch (err) {
          // Kept on screen with what was typed.
          setError(err instanceof ApiError ? err.message : "Could not save the goal");
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
        {(categories.length > 0 || retiredCurrent) && (
          <label className="ds-field">
            Category
            {/* Asked for once NMBM lists categories; the API takes a goal
                without one, for an organization that hasn't listed any. */}
            <select required value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="nmbm-control">
              <option value="">Choose a category…</option>
              {retiredCurrent && <option value={goal!.categoryId!}>{goal!.categoryName} (retired)</option>}
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="ds-field">
          Goal
          <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} placeholder="e.g. Move into permanent housing" className="nmbm-control" />
        </label>
      </div>
      <label className="ds-field">
        Steps, and how you'll know it worked (optional)
        <textarea value={detail} onChange={(e) => setDetail(e.target.value)} rows={2} className="nmbm-control nmbm-textarea" />
      </label>
      <label className="ds-field w-fit">
        Target date (optional)
        <input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} className="nmbm-control" />
      </label>
      {error && <p className="text-sm text-state-alert">{error}</p>}
      <div className="flex gap-2">
        <button disabled={busy || !title.trim()} className="nmbm-btn nmbm-btn--dark nmbm-btn--sm">
          {busy ? "Saving…" : submitLabel}
        </button>
        <button type="button" onClick={onCancel} className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm">
          Cancel
        </button>
      </div>
    </form>
  );
}
