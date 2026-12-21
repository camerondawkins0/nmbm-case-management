import { PageLoading } from "../components/page-loading.js";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../lib/api.js";
import type { CarePlanStatus } from "@nmbm/shared";
import { Timestamp } from "../components/dates.js";
import { PageHeader } from "../components/page-header.js";

type PendingPlan = {
  id: string;
  goals: string;
  status: CarePlanStatus;
  updatedAt: string;
  participantId: string;
  firstName: string;
  lastName: string;
};

// U6: the Clinical Director's queue. Returning a plan needs a reason —
// the API rejects it without one, because a bounce with no explanation
// just costs the author another round trip.
export default function CarePlanReviewPage() {
  const [plans, setPlans] = useState<PendingPlan[] | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<PendingPlan[]>("/api/care-plans/awaiting-review")
      .then(setPlans)
      .catch(() => setPlans([]));
  }, []);

  useEffect(load, [load]);

  async function act(planId: string, action: "approve" | "return") {
    setError(null);
    try {
      await api(`/api/care-plans/${planId}/${action}`, {
        method: "POST",
        body: action === "return" ? JSON.stringify({ reviewNote: notes[planId] ?? "" }) : undefined,
      });
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Action failed");
    }
  }

  if (!plans) return <PageLoading />;

  return (
    <div>
      <PageHeader
        title="Care plans awaiting review"
        intro={plans.length === 0 ? "Nothing waiting." : `${plans.length} waiting for a decision.`}
      />

      {error && (
        <p className="nmbm-alert nmbm-alert--alert mt-4">
          {error}
        </p>
      )}

      <ul className="ds-tiles ds-tiles--wide mt-6">
        {plans.map((plan) => (
          <li key={plan.id} className="nmbm-card nmbm-card--dense">
            <div className="ds-cols ds-cols--wide">
              <span className="ds-person">
                {plan.firstName} {plan.lastName}
              </span>
              <span className="text-xs text-ds-muted">
                Submitted <Timestamp at={plan.updatedAt} />
              </span>
            </div>
            <p className="mt-2 whitespace-pre-wrap text-sm text-ds-secondary">{plan.goals}</p>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                onClick={() => act(plan.id, "approve")}
                className="nmbm-btn nmbm-btn--dark nmbm-btn--md"
              >
                Approve
              </button>
              <input
                value={notes[plan.id] ?? ""}
                onChange={(e) => setNotes({ ...notes, [plan.id]: e.target.value })}
                placeholder="Reason for returning"
                className="nmbm-control min-w-[16rem] flex-1"
              />
              <button
                onClick={() => act(plan.id, "return")}
                className="nmbm-btn nmbm-btn--secondary nmbm-btn--md"
              >
                Return for revision
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
