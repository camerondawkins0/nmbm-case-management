import { useEffect, useState } from "react";
import { FEEDBACK_CATEGORY_LABELS, FEEDBACK_STATUS_LABELS, type FeedbackCategory, type FeedbackStatus } from "@nmbm/shared";
import { Timestamp, formatDayTime } from "../../components/dates.js";
import { COL, DataTable } from "../../components/data-table.js";
import { PageHeader } from "../../components/page-header.js";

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
      <PageHeader
        title="Feedback queue"
        intro={<>Issues and ideas staff send from "Report an issue", newest first.</>}
      />
      {error && <p className="nmbm-alert nmbm-alert--alert mt-4">{error}</p>}

      <div className="mt-6">
        <DataTable
          columns={[
            { label: "Subject" },
            { label: "Category", width: COL.short },
            { label: "Submitted", width: COL.dateTime },
            { label: "Status", width: COL.staff },
          ]}
          footer={items.length === 0 && !error && <p className="ds-panel__empty">Nothing has been reported yet.</p>}
        >
          {items.map((item) => (
            <tr key={item.id}>
              <td>
                <div className="font-medium text-ds-ink">{item.subject}</div>
                <div className="text-ds-muted">{item.description}</div>
              </td>
              <td>{FEEDBACK_CATEGORY_LABELS[item.category]}</td>
              <td>
                <Timestamp at={item.createdAt} />
                {item.emailedAt && <div className="text-xs text-ds-muted">Emailed {formatDayTime(item.emailedAt)}</div>}
                {item.emailError && <div className="text-xs text-state-warn">Email not sent. {item.emailError}</div>}
              </td>
              <td>
                <select
                  value={item.status}
                  disabled={savingId === item.id}
                  onChange={(e) => updateStatus(item.id, e.target.value as FeedbackStatus)}
                  aria-label={`Status of "${item.subject}"`}
                  className="nmbm-control nmbm-select w-full"
                >
                  {STATUS_OPTIONS.map((status) => (
                    <option key={status} value={status}>
                      {FEEDBACK_STATUS_LABELS[status]}
                    </option>
                  ))}
                </select>
              </td>
            </tr>
          ))}
        </DataTable>
      </div>
    </div>
  );
}
