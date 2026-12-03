import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { reviewName, todayInOrg, HOUSING_BED_TYPE_LABELS } from "@nmbm/shared";
import { api, ApiError } from "../../lib/api.js";
import { useConfigLists } from "../../lib/config.js";
import { Dialog } from "../dialog.js";
import { Pill } from "../flags.js";
import { money } from "../housing-section.js";
import { DateText } from "../dates.js";
import { bedName, personName, type BedRow, type Placement } from "./types.js";

type Can = { manage: boolean; followUp: boolean };

// One placement, opened from its bed: who, since when, what they pay, the
// reviews, and moving, holding, ending or voiding it. Each button is also
// checked on the server.
export function PlacementDialog({
  stayId,
  beds,
  can,
  onClose,
  onChanged,
}: {
  stayId: string;
  beds: BedRow[];
  can: Can;
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const [p, setP] = useState<Placement | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    api<Placement>(`/api/housing/placements/${stayId}`)
      .then(setP)
      .catch((e) => setProblem(e instanceof ApiError ? e.message : "Could not load the placement"));
  }, [stayId]);
  useEffect(load, [load]);

  // Every change: send it, say what happened, and reload what's shown.
  async function send(path: string, method: string, body: unknown, message: string, close = false) {
    setBusy(true);
    setProblem(null);
    try {
      await api(path, { method, body: JSON.stringify(body) });
      onChanged(message);
      if (close) onClose();
      else load();
      return true;
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : "That didn't go through. Nothing was changed.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const title = p ? `Room ${p.roomName}, bed ${p.bedLabel} · ${HOUSING_BED_TYPE_LABELS[p.bedType]}` : "Placement";
  return (
    <Dialog labelId="placement-dialog-title" title={title} onClose={onClose}>
      {!p ? (
        <p className="text-sm text-ds-muted">{problem ?? "Loading…"}</p>
      ) : (
        <div className="flex flex-col gap-4">
          <div>
            <Link to={`/participants/${p.participantId}?tab=housing`} className="ds-person text-lg hover:underline">
              {personName(p)}
            </Link>
            <p className="mt-0.5 text-sm text-ds-muted">
              <span className="ds-num">{p.nights}</span> night{p.nights === 1 ? "" : "s"}, since <DateText value={p.entryDate} />
              {p.state === "on_hold" && (
                <>
                  {" "}
                  <Pill tone="warn">bed held</Pill>
                </>
              )}
            </p>
            {(p.agreementLabel || p.referralSourceLabel || p.targetPopulationLabel) && (
              <p className="mt-1 text-xs text-ds-secondary">{[p.agreementLabel, p.referralSourceLabel, p.targetPopulationLabel].filter(Boolean).join(" · ")}</p>
            )}
          </div>

          <RentControl p={p} canEdit={can.manage} busy={busy} send={send} />

          <Reviews p={p} canRecord={can.followUp} busy={busy} send={send} />

          {problem && (
            <p className="nmbm-alert nmbm-alert--alert" role="alert">
              {problem}
            </p>
          )}

          {can.manage && (
            <ManageActions p={p} beds={beds} busy={busy} send={send} />
          )}
        </div>
      )}
    </Dialog>
  );
}

type Send = (path: string, method: string, body: unknown, message: string, close?: boolean) => Promise<boolean>;

// Rent is the one fact on a placement that changes rather than gets
// corrected: a sliding scale is reassessed when income does.
function RentControl({ p, canEdit, busy, send }: { p: Placement; canEdit: boolean; busy: boolean; send: Send }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) {
    return (
      <div className="ds-inset flex items-center gap-2 rounded-md px-3 py-2 text-sm">
        <span className="text-ds-secondary">Rent</span>
        <span className="ds-num">{p.monthlyRent ? `${money(p.monthlyRent)} a month` : "Not set"}</span>
        <span className="flex-1" />
        {canEdit && (
          <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => setDraft(p.monthlyRent ?? "")}>
            Change
          </button>
        )}
      </div>
    );
  }
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        // Cleared is "no amount recorded", a different answer from a typed 0.
        if (await send(`/api/housing/placements/${p.id}`, "PATCH", { monthlyRent: draft.trim() || null }, `Rent changed for ${personName(p)}.`)) setDraft(null);
      }}
    >
      <label className="ds-field">
        <span>Rent a month</span>
        <input className="nmbm-control is-mono w-32" inputMode="decimal" value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus />
      </label>
      <button className="nmbm-btn nmbm-btn--dark nmbm-btn--sm" disabled={busy}>
        Save
      </button>
      <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => setDraft(null)}>
        Cancel
      </button>
    </form>
  );
}

// The reviews: done ones with what came of them (the last one is what you
// read before writing the next), due ones with a button, and ones not yet
// due with only their date.
function Reviews({ p, canRecord, busy, send }: { p: Placement; canRecord: boolean; busy: boolean; send: Send }) {
  const [writing, setWriting] = useState<number | null>(null);
  const [note, setNote] = useState("");
  if (p.reviews.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="nmbm-label">Reviews</h3>
      {p.reviews.map((r) =>
        r.record ? (
          <div key={r.dayOffset} className="ds-inset rounded-md px-3 py-2 text-sm">
            <span className="font-semibold">{reviewName(r.dayOffset)}</span> <Pill tone="ok">done <DateText value={r.record.completedOn} /></Pill>
            <p className="ds-their-words mt-1 whitespace-pre-wrap">{r.record.note}</p>
            <p className="mt-1 text-xs text-ds-muted">{r.record.recordedByName}</p>
          </div>
        ) : !r.due ? (
          <p key={r.dayOffset} className="px-3 text-sm text-ds-muted">
            {reviewName(r.dayOffset)} · due <DateText value={r.dueOn} />
          </p>
        ) : (
          <div key={r.dayOffset} className="rounded-md border border-[var(--state-warn)] px-3 py-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{reviewName(r.dayOffset)}</span>
              <Pill tone="warn">
                due <DateText value={r.dueOn} />
              </Pill>
              <span className="flex-1" />
              {canRecord && writing !== r.dayOffset && (
                <button type="button" className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" onClick={() => setWriting(r.dayOffset)}>
                  Write it up
                </button>
              )}
            </div>
            {writing === r.dayOffset && (
              <form
                className="mt-2 flex flex-col gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (await send(`/api/housing/placements/${p.id}/reviews`, "POST", { dayOffset: r.dayOffset, completedOn: todayInOrg(), note }, `${reviewName(r.dayOffset)} recorded for ${personName(p)}.`)) {
                    setWriting(null);
                    setNote("");
                  }
                }}
              >
                <label className="ds-field">
                  <span>What came out of the review</span>
                  <textarea className="nmbm-control" rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="How the placement is going, what was agreed, anything outstanding" required />
                </label>
                <div className="flex gap-2">
                  <button className="nmbm-btn nmbm-btn--dark nmbm-btn--sm" disabled={busy || !note.trim()}>
                    Save the review
                  </button>
                  <button type="button" className="nmbm-btn nmbm-btn--quiet nmbm-btn--sm" onClick={() => setWriting(null)}>
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        ),
      )}
    </div>
  );
}

function ManageActions({ p, beds, busy, send }: { p: Placement; beds: BedRow[]; busy: boolean; send: Send }) {
  const [open, setOpen] = useState<"move" | "exit" | null>(null);
  const lists = useConfigLists();
  const [exit, setExit] = useState({ exitDate: todayInOrg(), exitOutcomeId: "", terminated: false, vacancyReason: "" });
  // Only beds that are free now. The server refuses one that's taken for
  // any part of the placement, so one booked from Friday is refused there.
  const free = beds.filter((b) => !b.offline && b.occupancy === "vacant" && b.bedId !== p.bedId);
  const outcomes = lists?.housing_exit_outcomes ?? [];

  return (
    <div className="flex flex-col gap-3 border-t border-[var(--app-line)] pt-3">
      <div className="flex flex-wrap gap-2">
        <button type="button" className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" onClick={() => setOpen(open === "move" ? null : "move")}>
          Move to another bed
        </button>
        <button
          type="button"
          className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
          disabled={busy}
          onClick={() =>
            void send(
              `/api/housing/placements/${p.id}`,
              "PATCH",
              { state: p.state === "on_hold" ? "active" : "on_hold" },
              p.state === "on_hold" ? `${personName(p)} is back in residence.` : `Bed held for ${personName(p)}.`,
            )
          }
        >
          {p.state === "on_hold" ? "Back in residence" : "Hold the bed"}
        </button>
        <button type="button" className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm" onClick={() => setOpen(open === "exit" ? null : "exit")}>
          Record their exit
        </button>
        <span className="flex-1" />
        <button
          type="button"
          className="nmbm-btn nmbm-btn--danger nmbm-btn--sm"
          disabled={busy}
          onClick={() => {
            const reason = window.prompt("Why is this placement being voided? It stays on file, marked void, and leaves the board and the figures.");
            if (reason?.trim()) void send(`/api/housing/placements/${p.id}/void`, "POST", { reason }, `Placement voided.`, true);
          }}
        >
          Void
        </button>
      </div>

      {open === "move" &&
        (free.length === 0 ? (
          <p className="text-sm text-ds-muted">No other bed is free.</p>
        ) : (
          <div>
            <p className="text-xs text-ds-muted">
              The placement carries on: the move-in date, the reviews and the nights are unchanged. It counts as the type of the bed they move to.
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {free.map((b) => (
                <button
                  key={b.bedId}
                  type="button"
                  disabled={busy}
                  className="ds-bed ds-bed--vacant w-auto"
                  onClick={() => void send(`/api/housing/placements/${p.id}/move`, "POST", { bedId: b.bedId }, `Moved ${personName(p)} to ${bedName(b)}.`, true)}
                >
                  <span className="ds-bed__label">{bedName(b)}</span>
                  <span className="text-xs text-ds-muted">{HOUSING_BED_TYPE_LABELS[b.bedType]}</span>
                </button>
              ))}
            </div>
          </div>
        ))}

      {open === "exit" && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void send(
              `/api/housing/placements/${p.id}/exit`,
              "POST",
              { ...exit, vacancyReason: exit.vacancyReason || null },
              `Exit recorded for ${personName(p)}. The 30, 60 and 90-day calls are scheduled.`,
              true,
            );
          }}
        >
          {outcomes.length === 0 && (
            <p className="nmbm-alert nmbm-alert--warn">No exit outcomes are set up yet. An administrator adds them in Settings, under Housing lists.</p>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="ds-field">
              <span>Moved out</span>
              <input type="date" required className="nmbm-control" value={exit.exitDate} min={p.entryDate} max={todayInOrg()} onChange={(e) => setExit((x) => ({ ...x, exitDate: e.target.value }))} />
            </label>
            {/* Required: every quarterly rate is counted from it. */}
            <label className="ds-field">
              <span>Where they went</span>
              <select required className="nmbm-control" value={exit.exitOutcomeId} onChange={(e) => setExit((x) => ({ ...x, exitOutcomeId: e.target.value }))}>
                <option value="">Choose…</option>
                {outcomes.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="ds-field">
            <span>Why the bed came free (optional)</span>
            <input className="nmbm-control" value={exit.vacancyReason} onChange={(e) => setExit((x) => ({ ...x, vacancyReason: e.target.value }))} />
          </label>
          <label className="ds-check">
            <input type="checkbox" checked={exit.terminated} onChange={(e) => setExit((x) => ({ ...x, terminated: e.target.checked }))} />
            The agreement was terminated
          </label>
          <div>
            <button className="nmbm-btn nmbm-btn--dark nmbm-btn--sm" disabled={busy || !exit.exitOutcomeId}>
              Record the exit
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
