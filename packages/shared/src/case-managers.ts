// The case manager filter on the Clients page, here so the tests can reach it.

export type CaseManagers = {
  workerId: string | null;
  workerName: string | null;
  // Closed records have no secondary: theirs ended with the case.
  secondaryWorkerId?: string | null;
  secondaryWorkerName?: string | null;
};

// Offered from the people on these clients, once each, by name: everyone on
// staff would mostly be names that lead to an empty table.
export function caseManagersOn(rows: CaseManagers[]) {
  const seen = new Map<string, string>();
  for (const r of rows) {
    if (r.workerId && r.workerName) seen.set(r.workerId, r.workerName);
    if (r.secondaryWorkerId && r.secondaryWorkerName) seen.set(r.secondaryWorkerId, r.secondaryWorkerName);
  }
  return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

// Either way of working the case counts, so choosing somebody shows the
// same clients their own list shows them (lib/caseload.ts in the API).
export function worksCase(row: CaseManagers, workerId: string) {
  return row.workerId === workerId || row.secondaryWorkerId === workerId;
}
