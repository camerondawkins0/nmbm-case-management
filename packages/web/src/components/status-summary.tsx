import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CarePlanFlags, NoContactFlags } from "../lib/types.js";
import { DateText } from "./dates.js";
import { Pill } from "./flags.js";

type Tone = "alert" | "warn" | "muted" | "ok";

type StatusItem = {
  key: string;
  tone: Tone;
  // What fits in a table cell.
  short: string;
  // The wording Today and the record use, where the cell had to drop words
  // from it. Only three labels are shortened, so the list doesn't invent a
  // second vocabulary for the same rules.
  full?: React.ReactNode;
};

const RANK: Record<Tone, number> = { alert: 0, warn: 1, muted: 2, ok: 3 };

// The same rules as NoContactPill, MolinaLetterPill and CarePlanPills, in
// the order they're drawn there, so a stable sort by tone keeps that order
// among equals: the Molina letter before the ladder before the care plan.
function statusItems(noContact: NoContactFlags, carePlan: CarePlanFlags): StatusItem[] {
  const items: StatusItem[] = [];

  if (noContact.molinaLetterRequired) {
    items.push({ key: "molina", tone: "alert", short: "Molina letter due" });
  }

  if (noContact.count > 0) {
    const n = noContact.count;
    if (noContact.disenrollmentEligible) {
      items.push({
        key: "nc",
        tone: "alert",
        short: "Disenrollment allowed",
        full: `${n} missed · disenrollment allowed`,
      });
    } else if (noContact.warning) {
      items.push({
        key: "nc",
        tone: "warn",
        short: `${n} missed`,
        full: `${n} missed · ${noContact.attemptsUntilDisenrollment} more before disenrollment`,
      });
    } else {
      items.push({ key: "nc", tone: "muted", short: `${n} missed` });
    }
  }

  if (carePlan.missing) {
    if (carePlan.completionOverdue) {
      items.push({
        key: "cp-overdue",
        tone: "alert",
        short: "Care plan overdue",
        full: <>No care plan · <DateText value={carePlan.completionDueDate} /> passed</>,
      });
    } else if (carePlan.daysUntilCompletionDue !== null) {
      const d = carePlan.daysUntilCompletionDue;
      const when = d === 0 ? "today" : d === 1 ? "tomorrow" : `in ${d} days`;
      items.push({ key: "cp-due", tone: "warn", short: `Care plan due ${when}` });
    }
  } else {
    if (carePlan.awaitingApproval) {
      items.push({ key: "cp-approval", tone: "muted", short: "Awaiting approval" });
    }
    if (carePlan.needsRevision) {
      items.push({ key: "cp-revise", tone: "warn", short: "Returned for revision" });
    }
    if (carePlan.reviewOverdue) {
      items.push({ key: "cp-review", tone: "warn", short: "Review due" });
    }
  }

  // "Plan current" is the absence of news. Beside anything else it would
  // be a "+1" that opens to say nothing is wrong, so it only stands alone.
  if (items.length === 0 && !carePlan.missing) {
    items.push({ key: "cp-ok", tone: "ok", short: "Plan current" });
  }

  return items.sort((a, b) => RANK[a.tone] - RANK[b.tone]);
}

/** For sorting by status: the most urgent first, the same status together. */
export function statusSortValue(noContact: NoContactFlags, carePlan: CarePlanFlags): string | null {
  const first = statusItems(noContact, carePlan)[0];
  return first ? `${RANK[first.tone]} ${first.short}` : null;
}

// The Clients list's one-glance status: the most urgent thing about a
// client, and how many more there are. Several full-sentence pills per row
// made every row look equally alarming and pushed the column into a wall
// of color; Today already lists each piece of work in its own card, so
// this column only has to say which rows to open first. The rest is one
// hover or tap away, in the same words Today uses.
export function StatusSummary({ noContact, carePlan }: { noContact: NoContactFlags; carePlan: CarePlanFlags }) {
  const items = statusItems(noContact, carePlan);
  if (items.length === 0) return <span className="text-ds-muted">—</span>;

  const [first, ...rest] = items;
  // A lone item whose short label already says everything needs no
  // disclosure; one that dropped words (the ladder's "2 more before
  // disenrollment", the overdue date) still opens to show them.
  if (rest.length === 0 && first.full === undefined) return <Pill tone={first.tone}>{first.short}</Pill>;

  return <StatusDisclosure items={items} />;
}

function StatusDisclosure({ items }: { items: StatusItem[] }) {
  const [first, ...rest] = items;
  const [open, setOpen] = useState(false);
  // A click pins the list open; hover alone lets it go when the pointer
  // leaves. Without the pin, a mouse user who clicks would watch it close
  // the moment they move toward it.
  // A ref, not state: the hover timer reads it after a click that landed
  // while the timer was already running.
  const pinned = useRef(false);
  const [pos, setPos] = useState<{ top: number; left: number; above: boolean } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const leaveTimer = useRef<number | null>(null);
  const id = useId();

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    pinned.current = false;
    setPos(null);
    if (returnFocus) triggerRef.current?.focus();
  }, []);

  const cancelLeave = () => {
    if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
  };
  const scheduleLeave = () => {
    cancelLeave();
    // Long enough to cross the gap between the cell and the panel.
    leaveTimer.current = window.setTimeout(() => {
      if (!pinned.current) close(false);
    }, 140);
  };

  // The table scrolls sideways inside its panel, which would clip anything
  // positioned within it, so the list is drawn on the body and placed
  // against the button. It flips above when the row is near the bottom.
  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !panelRef.current) return;
    const t = triggerRef.current.getBoundingClientRect();
    const p = panelRef.current.getBoundingClientRect();
    const gap = 6;
    const above = t.bottom + gap + p.height > window.innerHeight - 8 && t.top - gap - p.height > 8;
    const left = Math.max(8, Math.min(t.left, window.innerWidth - p.width - 8));
    setPos({ top: above ? t.top - gap - p.height : t.bottom + gap, left, above });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(true);
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      close(false);
    };
    // A fixed panel would drift away from its row on scroll; closing is
    // calmer than chasing it.
    const onScroll = () => close(false);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open, close]);

  useEffect(() => cancelLeave, []);

  const label =
    rest.length > 0
      ? `${first.short}, and ${rest.length} more. Show all`
      : `${first.short}. Show details`;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="ds-status"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        onClick={() => {
          if (open && pinned.current) close(false);
          else {
            cancelLeave();
            pinned.current = true;
            setOpen(true);
          }
        }}
        onPointerEnter={(e) => {
          if (e.pointerType !== "mouse") return;
          cancelLeave();
          setOpen(true);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") scheduleLeave();
        }}
      >
        <Pill tone={first.tone}>{first.short}</Pill>
        {rest.length > 0 && <span className="ds-status__more">+{rest.length}</span>}
      </button>
      {open &&
        createPortal(
          <div
            ref={panelRef}
            id={id}
            role="region"
            aria-label="All status items"
            className="ds-status-panel"
            data-above={pos?.above ? "" : undefined}
            // Measured hidden on the first frame, then placed: no flash at 0,0.
            style={pos ? { top: pos.top, left: pos.left } : { visibility: "hidden", top: 0, left: 0 }}
            onPointerEnter={(e) => e.pointerType === "mouse" && cancelLeave()}
            onPointerLeave={(e) => e.pointerType === "mouse" && scheduleLeave()}
          >
            <ul>
              {items.map((item) => (
                <li key={item.key}>
                  <Pill tone={item.tone}>{item.full ?? item.short}</Pill>
                </li>
              ))}
            </ul>
          </div>,
          document.body,
        )}
    </>
  );
}
