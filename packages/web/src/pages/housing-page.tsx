import { PageLoading } from "../components/page-loading.js";
import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CS_SERVICE_LABELS, HOUSING_BED_TYPE_LABELS, HOUSING_BED_TYPES, todayInOrg, type HousingBedType } from "@nmbm/shared";
import { api, ApiError } from "../lib/api.js";
import { can } from "../lib/use-me.js";
import type { HousingOverview, Me } from "../lib/types.js";
import { money } from "../components/housing-section.js";
import { DateText } from "../components/dates.js";
import { TabList, TabPanel, type TabDef } from "../components/tabs.js";
import { BedBoard, BoardSummary } from "../components/interim-housing/bed-board.js";
import { PlaceDialog } from "../components/interim-housing/place-dialog.js";
import { PlacementDialog } from "../components/interim-housing/placement-dialog.js";
import { DueLists } from "../components/interim-housing/due-lists.js";
import { PlacementsExport, PlacementsTable } from "../components/interim-housing/placements-table.js";
import { UtilizationTables } from "../components/interim-housing/utilization-tables.js";
import { RoomsAdmin } from "../components/interim-housing/rooms-admin.js";
import type {
  BedRow,
  Board,
  HousingSite,
  Placement,
  Setup,
  UtilizationMonth,
  UtilizationQuarter,
} from "../components/interim-housing/types.js";

const COMMUNITY_SUPPORTS = ["housing.write", "housing.authorizations", "housing.deposits.approve", "housing.export"];

// Housing: the interim housing bed board (ported from the WSL system),
// and Community Supports (M24) beside it. Each tab is offered to whoever
// holds a permission for it; the server checks every request regardless.
export default function HousingPage({ me }: { me: Me }) {
  const [params, setParams] = useSearchParams();
  const beds = can(me, "housing.beds.view");
  const configure = can(me, "housing.beds.configure");
  const cs = COMMUNITY_SUPPORTS.some((p) => can(me, p));
  const tabs: TabDef[] = [
    ...(beds
      ? [
          { id: "board", label: "Bed board" },
          { id: "placements", label: "Placements" },
          { id: "utilization", label: "Utilization" },
          ...(configure ? [{ id: "rooms", label: "Rooms and beds" }] : []),
        ]
      : []),
    ...(cs ? [{ id: "supports", label: "Community Supports" }] : []),
  ];
  const asked = params.get("tab");
  const tab = tabs.some((t) => t.id === asked) ? asked! : tabs[0]?.id ?? "supports";
  const choose = (id: string) => setParams(id === tabs[0]?.id ? {} : { tab: id }, { replace: true });

  return (
    <div>
      <h1 className="ds-display">Housing</h1>
      {tabs.length > 1 && (
        <div className="mt-4">
          <TabList tabs={tabs} active={tab} onChange={choose} idPrefix="housing" label="Housing" />
        </div>
      )}
      {beds && <InterimHousing me={me} tab={tab} />}
      {cs && (
        <TabPanel id="supports" active={tab} idPrefix="housing">
          <CommunitySupports me={me} />
        </TabPanel>
      )}
    </div>
  );
}

// The bed board and everything that hangs off it, for one house at a time.
function InterimHousing({ me, tab }: { me: Me; tab: string }) {
  const [sites, setSites] = useState<HousingSite[] | null>(null);
  const [siteId, setSiteId] = useState<string | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [placements, setPlacements] = useState<{ placements: Placement[]; notShown: number } | null>(null);
  const [utilization, setUtilization] = useState<{ monthly: UtilizationMonth[]; quarterly: UtilizationQuarter[] } | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [placing, setPlacing] = useState<BedRow | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  // One kind of bed, or all of them, across the board, the placements and
  // the figures alike.
  const [bedType, setBedType] = useState<HousingBedType | "">("");
  const configure = can(me, "housing.beds.configure");
  const canPlace = can(me, "housing.beds.manage");

  const loadSites = useCallback(() => {
    api<HousingSite[]>("/api/housing/sites")
      .then((rows) => {
        setSites(rows);
        // Retired houses are kept to be brought back, not to be worked in.
        setSiteId((current) => current ?? rows.find((s) => s.active)?.id ?? rows[0]?.id ?? null);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load housing"));
  }, []);
  useEffect(loadSites, [loadSites]);

  const load = useCallback(() => {
    if (!siteId) return;
    const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : "Could not load housing");
    api<Board>(`/api/housing/sites/${siteId}/board`).then(setBoard).catch(fail);
    api<{ placements: Placement[]; notShown: number }>(`/api/housing/sites/${siteId}/placements`).then(setPlacements).catch(fail);
    api<Setup>(`/api/housing/sites/${siteId}/setup`).then(setSetup).catch(fail);
  }, [siteId]);
  useEffect(load, [load]);
  const loadUtilization = useCallback(() => {
    if (!siteId) return;
    api<{ monthly: UtilizationMonth[]; quarterly: UtilizationQuarter[] }>(`/api/housing/sites/${siteId}/utilization${bedType ? `?type=${bedType}` : ""}`)
      .then(setUtilization)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load housing"));
  }, [siteId, bedType]);
  useEffect(loadUtilization, [loadUtilization]);

  const changed = (message: string) => {
    setNotice(message);
    loadSites();
    load();
    loadUtilization();
  };
  const ofType = <T extends { bedType: HousingBedType }>(rows: T[]) => (bedType ? rows.filter((r) => r.bedType === bedType) : rows);

  if (error) return <p className="mt-4 text-sm text-state-alert">{error}</p>;
  if (!sites) return <p className="mt-4 text-sm text-ds-muted">Loading…</p>;

  const site = sites.find((s) => s.id === siteId) ?? null;
  const panels = ["board", "placements", "utilization", "rooms"];

  return (
    <>
      {sites.length === 0 ? (
        panels.map((id) => (
          <TabPanel key={id} id={id} active={tab} idPrefix="housing">
            <NoHouse canAdd={configure} onAdded={(id) => { setSiteId(id); changed("House added. Add its rooms and beds next."); }} />
          </TabPanel>
        ))
      ) : (
        <>
          {panels.includes(tab) && (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              {sites.length > 1 ? (
                <label className="flex items-center gap-2 text-sm text-ds-secondary">
                  House
                  <select className="nmbm-control" value={siteId ?? ""} onChange={(e) => { setBoard(null); setSiteId(e.target.value); }}>
                    {sites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                        {s.active ? "" : " (retired)"}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="ds-section-heading">{site?.name}</p>
              )}
              {tab !== "rooms" && (
                <label className="flex items-center gap-2 text-sm text-ds-secondary">
                  Beds
                  <select className="nmbm-control" value={bedType} onChange={(e) => setBedType(e.target.value as HousingBedType | "")}>
                    <option value="">All types</option>
                    {HOUSING_BED_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {HOUSING_BED_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <p className="text-sm text-ds-muted">
                Occupancy is worked out from move-in and move-out dates, so a bed can't read as free while somebody is living in it.
              </p>
            </div>
          )}
          {notice && (
            <p className="nmbm-alert nmbm-alert--ok mt-3" role="status">
              {notice}
            </p>
          )}

          <TabPanel id="board" active={tab} idPrefix="housing">
            {!board ? (
              <p className="mt-4 text-sm text-ds-muted">Loading…</p>
            ) : (
              <div className="mt-4 flex flex-col gap-4">
                <DueLists
                  reviews={board.due.reviews}
                  followUps={board.due.followUps}
                  canRecord={can(me, "housing.beds.follow_up")}
                  onOpen={setOpened}
                  onChanged={changed}
                />
                {ofType(board.beds).length > 0 && <BoardSummary beds={ofType(board.beds)} />}
                {bedType && board.beds.length > 0 && ofType(board.beds).length === 0 ? (
                  <p className="nmbm-card nmbm-card--dense text-sm text-ds-muted">This house has no {HOUSING_BED_TYPE_LABELS[bedType].toLowerCase()} beds.</p>
                ) : (
                <BedBoard
                  beds={ofType(board.beds)}
                  canPlace={canPlace && site?.active !== false}
                  onPick={(b) => (b.occupancy === "vacant" ? setPlacing(b) : b.stayId && setOpened(b.stayId))}
                />
                )}
              </div>
            )}
          </TabPanel>

          <TabPanel id="placements" active={tab} idPrefix="housing">
            <div className="mt-4">
              {placements ? <PlacementsTable rows={ofType(placements.placements)} notShown={placements.notShown} onOpen={setOpened} /> : <p className="text-sm text-ds-muted">Loading…</p>}
              {siteId && can(me, "housing.export") && <PlacementsExport siteId={siteId} />}
            </div>
          </TabPanel>

          <TabPanel id="utilization" active={tab} idPrefix="housing">
            <div className="mt-4">
              {utilization && siteId ? (
                <UtilizationTables siteId={siteId} bedType={bedType || null} monthly={utilization.monthly} quarterly={utilization.quarterly} canEdit={configure} onChanged={changed} />
              ) : (
                <p className="text-sm text-ds-muted">Loading…</p>
              )}
            </div>
          </TabPanel>

          {configure && (
            <TabPanel id="rooms" active={tab} idPrefix="housing">
              <div className="mt-4 flex flex-col gap-5">
                {setup ? <RoomsAdmin setup={setup} onChanged={changed} /> : <p className="text-sm text-ds-muted">Loading…</p>}
                <NoHouse canAdd another onAdded={(id) => { setSiteId(id); changed("House added. Add its rooms and beds next."); }} />
              </div>
            </TabPanel>
          )}
        </>
      )}

      {placing && (
        <PlaceDialog
          bed={placing}
          onClose={() => setPlacing(null)}
          onPlaced={(message) => {
            setPlacing(null);
            changed(message);
          }}
        />
      )}
      {opened && (
        <PlacementDialog
          stayId={opened}
          beds={board?.beds ?? []}
          can={{ manage: canPlace, followUp: can(me, "housing.beds.follow_up") }}
          onClose={() => setOpened(null)}
          onChanged={changed}
        />
      )}
    </>
  );
}

// Before there's a house, or to add another.
function NoHouse({ canAdd, another = false, onAdded }: { canAdd: boolean; another?: boolean; onAdded: (id: string) => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!canAdd) return <p className="mt-4 text-sm text-ds-muted">No house is set up yet. Somebody who can set up the house adds it here.</p>;
  return (
    <form
      className="nmbm-card nmbm-card--dense mt-4 max-w-4xl"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setProblem(null);
        try {
          const site = await api<HousingSite>("/api/housing/sites", { method: "POST", body: JSON.stringify({ name: name.trim() }) });
          setName("");
          onAdded(site.id);
        } catch (err) {
          setProblem(err instanceof ApiError ? err.message : "That didn't go through.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2 className="ds-section-heading">{another ? "Add another house" : "Set up the house"}</h2>
      <p className="mt-1 text-xs text-ds-muted">{another ? "Each house has its own rooms, beds and figures." : "Name the house, then add its rooms and beds on the Rooms and beds tab."}</p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="ds-field">
          <span>Name</span>
          <input className="nmbm-control" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <button className="nmbm-btn nmbm-btn--dark nmbm-btn--md" disabled={busy || !name.trim()}>
          Add the house
        </button>
      </div>
      {problem && <p className="mt-2 text-sm text-state-alert">{problem}</p>}
    </form>
  );
}

// Community Supports across the caseload (M24): what's waiting on
// somebody, for the clients the person looking can see. The work itself
// is done on each client's record.
function CommunitySupports({ me }: { me: Me }) {
  const [data, setData] = useState<HousingOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<HousingOverview>("/api/housing/overview")
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load housing"));
  }, []);

  if (error) return <p className="text-sm text-state-alert">{error}</p>;
  if (!data) return <PageLoading />;

  const person = (p: { participantId: string; firstName: string; lastName: string }) => (
    <Link to={`/participants/${p.participantId}?tab=housing`} className="ds-person hover:underline">
      {p.firstName} {p.lastName}
    </Link>
  );

  return (
    <div>
      <p className="mt-4 text-sm text-ds-muted">
        Community Supports for the clients you can see: what's waiting on somebody, and who's moved in.
        {" "}{data.active.length} active authorization{data.active.length === 1 ? "" : "s"}.
      </p>

      <div className="ds-flow mt-6">
      <List title="Authorizations awaiting the plan's decision" empty="None waiting." rows={data.awaitingDecision}>
        {(a) => (
          <>
            {person(a)} · {CS_SERVICE_LABELS[a.service]} <Muted>requested <DateText value={a.requestedDate} /></Muted>
          </>
        )}
      </List>

      <List title={`Ending within ${data.warningDays} days — ask for a renewal`} empty="None ending soon." rows={data.expiring}>
        {(a) => (
          <>
            {person(a)} · {CS_SERVICE_LABELS[a.service]} {a.authorizationNumber && <Muted>{a.authorizationNumber}</Muted>}{" "}
            <Muted>covers to <DateText value={a.lastCoveredDay} /></Muted>
          </>
        )}
      </List>

      <List title="Deposits waiting for approval" empty="None waiting." rows={data.depositsAwaitingDecision}>
        {(d) => (
          <>
            {person(d)} · {money(d.amount)} to {d.payee}
            {d.requestedById === me.id && <Muted> (yours — somebody else approves it)</Muted>}
          </>
        )}
      </List>

      <List title="Approved deposits not yet paid" empty="None waiting." rows={data.depositsAwaitingPayment}>
        {(d) => (
          <>
            {person(d)} · {money(d.amount)} to {d.payee}
          </>
        )}
      </List>

      <List title="Authorized, with no housing situation recorded" empty="Everyone has one." rows={data.noSituation}>
        {(p) => person(p)}
      </List>

      <List title="Moved in during the last 90 days" empty="Nobody yet." rows={data.movedIn}>
        {(t) => (
          <>
            {person(t)} <Muted>moved in <DateText value={t.moveInDate} /></Muted>
          </>
        )}
      </List>
      </div>

      {can(me, "housing.export") && <ExportPanel />}
    </div>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return <span className="text-xs text-ds-muted">{children}</span>;
}

function List<T extends { participantId: string }>({
  title,
  empty,
  rows,
  children,
}: {
  title: string;
  empty: string;
  rows: T[];
  children: (row: T) => React.ReactNode;
}) {
  return (
    <section className="mt-6">
      <h2 className="ds-section-heading">
        {title} <span className="text-ds-muted">({rows.length})</span>
      </h2>
      {rows.length === 0 ? (
        <p className="mt-1 text-sm text-ds-muted">{empty}</p>
      ) : (
        <ul className="ds-list mt-2">
          {rows.map((row, i) => (
            <li key={(row as { id?: string }).id ?? `${row.participantId}-${i}`} className="px-3 py-2 text-sm">
              {children(row)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// The service log as a spreadsheet, for reporting to ILS. Every download
// is logged with its dates.
function ExportPanel() {
  const today = todayInOrg();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/housing/service-export", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from, to }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message ?? "Could not export");
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `housing-services-${from}-to-${to}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={download} className="nmbm-card nmbm-card--dense mt-8">
      <h2 className="ds-section-heading">Service log for reporting</h2>
      <p className="mt-1 text-xs text-ds-muted">
        A spreadsheet of housing work in a period: client, Medi-Cal CIN, authorization, activity and minutes — not
        the notes. Each download is recorded in the audit log.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-ds-secondary">
          From
          <input type="date" required value={from} onChange={(e) => setFrom(e.target.value)} className="nmbm-control" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-ds-secondary">
          To
          <input type="date" required value={to} min={from} onChange={(e) => setTo(e.target.value)} className="nmbm-control" />
        </label>
        <button disabled={busy} className="nmbm-btn nmbm-btn--dark nmbm-btn--md">
          {busy ? "Preparing…" : "Download CSV"}
        </button>
      </div>
      {error && <p className="mt-2 text-sm text-state-alert">{error}</p>}
    </form>
  );
}
