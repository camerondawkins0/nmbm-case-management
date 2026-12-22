import { useEffect, useState } from "react";
import { FEEDBACK_CATEGORY_LABELS, type FeedbackCategory, type FeedbackStatus } from "@nmbm/shared";
import { Timestamp, formatDayTime } from "../../components/dates.js";

type FeedbackItem = {
  id: string;
  category: FeedbackCategory;
  subject: string;
  description: string;
  status: FeedbackStatus;
  resolutionNote: string | null;
  createdAt: string;
  emailedAt: string | null;
  emailError: string | null;
};

const STATUS_OPTIONS: FeedbackStatus[] = ["open", "in_review", "resolved", "wont_fix"];

// Requires feedback.manage server-side (packages/api/src/modules/feedback/routes.ts)
// — a 403 here means the account isn't the queue's admin, not a bug.
// This is a raw internal queue, not the external triage workflow itself:
// see docs/SUPPORT.md for how Cameron reviews and summarizes this list.
export default function FeedbackAdminPage() {
  const [items, setItems] = useState<FeedbackItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  async function load() {
    const res = await fetch("/api/feedback", { credentials: "include" });
    if (res.status === 403) {
      setError("You don't have access to the feedback queue.");
      return;
    }
    if (res.ok) setItems(await res.json());
  }

  useEffect(() => {
    load();
  }, []);

  async function updateStatus(id: string, status: FeedbackStatus) {
    setSavingId(id);
    try {
      await fetch(`/api/feedback/${id}/status`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      await load();
    } finally {
      setSavingId(null);
    }
  }

  return (
    <div>
      <h1 className="ds-display">Feedback queue</h1>
      <p className="mt-1 text-sm text-ds-muted">Issues and ideas staff send from "Report an issue", newest first.</p>
      {error && <p className="nmbm-alert nmbm-alert--alert mt-4">{error}</p>}

      <div className="ds-panel mt-6">
        <div className="ds-panel__scroll">
          <table className="ds-table min-w-[640px]">
            <thead>
              <tr>
                <th>Subject</th>
                <th>Category</th>
                <th>Submitted</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="align-top">
                  <td>
                    <div className="font-medium text-ds-ink">{item.subject}</div>
                    <div className="max-w-md text-ds-muted">{item.description}</div>
                  </td>
                  <td>{FEEDBACK_CATEGORY_LABELS[item.category]}</td>
                  <td>
                    <Timestamp at={item.createdAt} />
                    {item.emailedAt && <div className="text-xs text-ds-muted">Emailed {formatDayTime(item.emailedAt)}</div>}
                    {item.emailError && (
                      <div className="max-w-xs text-xs text-state-warn">Email not sent. {item.emailError}</div>
                    )}
                  </td>
                  <td>
                    <select
                      value={item.status}
                      disabled={savingId === item.id}
                      onChange={(e) => updateStatus(item.id, e.target.value as FeedbackStatus)}
                      className="nmbm-control nmbm-select"
                    >
                      {STATUS_OPTIONS.map((status) => (
                        <option key={status} value={status}>
                          {status}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {items.length === 0 && !error && <p className="ds-panel__empty">Nothing has been reported yet.</p>}
      </div>
    </div>
  );
}
