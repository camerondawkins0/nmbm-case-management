import { PageLoading } from "../components/page-loading.js";
import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../lib/api.js";
import { useClientTab } from "../lib/tab-title.js";
import { can } from "../lib/use-me.js";
import type {
  AssignableWorker,
  EpisodeSummary,
  IntakeFormInUse,
  IssuedKioskCode,
  IssuedLink,
  Me,
  ParticipantDetail,
} from "../lib/types.js";
import { KioskHandover } from "../components/kiosk-handover.js";
import { LinkHandover } from "../components/participant-link.js";
import type { EpisodeClosureReason } from "@nmbm/shared";
import { CarePlanPills, ContactPill, MolinaLetterPill, NoContactPill, Pill } from "../components/flags.js";
import { CarePlanSection } from "../components/care-plan-section.js";
import { CategoryTag } from "../components/care-plan-goals.js";
import { ConsentsSection } from "../components/consents-section.js";
import { DocumentsSection } from "../components/documents-section.js";
import { AssessmentsSection } from "../components/assessments-section.js";
import { IntakeSection } from "../components/intake-section.js";
import { ReferralsSection } from "../components/referrals-section.js";
import { Link } from "react-router-dom";
import { CLOSURE_REASON_LABELS, REFERRAL_SOURCE_LABELS } from "../lib/labels.js";
import { FOLLOW_UP_OUTCOME_LABELS } from "@nmbm/shared";
import type { FollowUpSchedule } from "../lib/types.js";
import { FollowUpCallForm } from "../components/follow-up-call-form.js";
import { ClientDetailsSection, hiddenDetailsFor } from "../components/client-details.js";
import { HousingSection } from "../components/housing-section.js";
import { AppointmentsSection } from "../components/appointments-section.js";
import { TransportationSection } from "../components/transportation-section.js";
import { FinancialAssistanceSection } from "../components/financial-assistance-section.js";
import { PlacementsPanel } from "../components/interim-housing/placements-panel.js";
import { OUTREACH_HOURS, PARTICIPANT_LABEL_PLURAL, todayInOrg } from "@nmbm/shared";
import { DateText, Timestamp, formatDay } from "../components/dates.js";
import { TabList, TabPanel } from "../components/tabs.js";
import { useShowMore } from "../components/show-more.js";
import { HistoryFilters, useHistoryFilter } from "../components/history-filters.js";
import { ClinicalNoteSummary, staffKind } from "../components/clinical-note.js";
import { newNoteHref, type NewNoteState } from "../components/note-form.js";
import { UnfinishedNotes } from "../components/unfinished-notes.js";
import { Breadcrumbs } from "../components/breadcrumbs.js";
import { ClientTagsSection, TagChips } from "../components/client-tags.js";
import { BillingSection } from "../components/billing/billing-section.js";
import { SupportPeopleSection } from "../components/support-people.js";
import { ClientCompliance } from "../components/compliance-report.js";
import { FirstOutreach, OutreachAnswerText } from "../components/first-outreach.js";
import { PageHeader } from "../components/page-header.js";
import { Dialog } from "../components/dialog.js";
import { rememberClient } from "../lib/recent-clients.js";

// The record was one page of a dozen sections, several screens long. It is
// now in tabs, by the kind of work: what a worker does on most visits is on
// Overview, and the rest is a tab away rather than a long scroll down.
const RECORD_TABS = [
  { id: "overview", label: "Overview" },
  { id: "care-plan", label: "Care plan" },
  { id: "housing", label: "Housing" },
  { id: "appointments", label: "Appointments" },
  { id: "transportation", label: "Transportation" },
  { id: "financial", label: "Financial assistance" },
  { id: "forms", label: "Forms & documents" },
  { id: "referrals", label: "Referrals & programs" },
  { id: "case", label: "Case" },
  { id: "compliance", label: "Compliance" },
] as const;

export default function ParticipantDetailPage({ me }: { me: Me }) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  // Arrived from the referrals queue to readmit a returning client.
  const [params, setParams] = useSearchParams();
  const fromReferral = params.get("referral");
  // The open tab is in the address, so a reload or a shared link lands on
  // the same tab, and Back still leaves the record rather than stepping
  // through every tab looked at.
  const tab = RECORD_TABS.some((t) => t.id === params.get("tab")) ? params.get("tab")! : "overview";
  function chooseTab(next: string) {
    const p = new URLSearchParams(params);
    if (next === "overview") p.delete("tab");
    else p.set("tab", next);
    setParams(p, { replace: true });
  }
  const [record, setRecord] = useState<ParticipantDetail | null>(null);
  // A failed load means there is nothing to show. A rejected action —
  // the disenrollment gate, say — must not take the record off screen
  // with it, so the two are tracked separately.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // The button refused can be well down a long tab, and this is at the top.
  const errorShown = useCallback((el: HTMLElement | null) => el?.scrollIntoView({ block: "center" }), []);
  // Moved on when a receipt goes up from another tab, so Documents reads its
  // list again.
  const [documentsVersion, setDocumentsVersion] = useState(0);
  // Arriving back from writing a note: what was saved (with the no-contact
  // count, which is the point of saying it), and which note it was, so the
  // row can show where it landed.
  const location = useLocation();
  const arrived = location.state as { notice?: string; noteId?: string } | null;
  const [notice, setNotice] = useState<string | null>(arrived?.notice ?? null);
  const [justAdded] = useState<string | null>(arrived?.noteId ?? null);
  useEffect(() => {
    // Said once: a reload or a return to this entry shouldn't repeat it.
    if (arrived?.notice) navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [arrived?.notice, location.pathname, location.search, navigate]);
  // Arriving at one note from a link shows them all, so the note is there to
  // scroll to however old it is.
  const history = useHistoryFilter(record?.notes ?? [], params, setParams);
  const contacts = useShowMore(history.found, 10, window.location.hash.startsWith("#note-"));

  const load = useCallback(() => {
    if (!id) return;
    api<ParticipantDetail>(`/api/participants/${id}`)
      .then((r) => {
        setRecord(r);
        rememberClient(me.id, r.id);
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "Could not load record"));
  }, [id, me.id]);

  useEffect(load, [load]);
  useClientTab(record?.clientId, RECORD_TABS.find((t) => t.id === tab)!.label);

  // Arriving from "Returned notes": the note isn't on the page
  // until the record has loaded, so the browser can't jump to it alone.
  useEffect(() => {
    if (!record || !window.location.hash.startsWith("#note-")) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: "center" });
  }, [record]);

  if (loadError) return <p className="text-sm text-state-alert">{loadError}</p>;
  if (!record) return <PageLoading />;

  const { noContact, carePlan } = record.flags;
  const isOpen = record.episodeStatus === "open";
  const lastEpisode = record.episodes[0];
  const canLogOutreach = can(me, "notes.write") && record.canWrite && isOpen;
  const outreachWaiting = record.referralsIn.find(
    (r) => r.episodeId === record.episodeId && (r.outreach?.state === "due" || r.outreach?.state === "missed"),
  )?.outreach;
  // The new-note page checks again, and the server on saving.
  const canAddNote = can(me, "notes.write") && record.canWrite && isOpen && !!record.episodeId;

  async function act(fn: () => Promise<unknown>, success: string) {
    setActionError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(success);
      load();
      return true;
    } catch (e) {
      // The gate messages from the API are the useful part — show them
      // verbatim rather than "something went wrong".
      setActionError(e instanceof ApiError ? e.message : "Action failed");
      return false;
    }
  }

  return (
    <div className="ds-record">
      <Breadcrumbs trail={[{ label: PARTICIPANT_LABEL_PLURAL, to: "/participants" }, { label: `${record.firstName} ${record.lastName}` }]} />
      <PageHeader
        title={
          <>
            {record.firstName} {record.lastName}
          </>
        }
        intro={
          <>
            <span className="font-mono text-ds-ink" title="Client ID">
              {record.clientId}
            </span>
            {record.externalId && (
              <>
                {" "}
                · External ID <span className="font-mono">{record.externalId}</span>
              </>
            )}{" "}
            · born <DateText value={record.dateOfBirth} />
            {record.workerName && ` · ${record.workerName}`}
            {record.secondaryWorkerName && `, ${record.secondaryWorkerName} (secondary)`}
            {record.startDate && (
              <>
                {" "}
                · enrolled <DateText value={record.startDate} />
              </>
            )}
          </>
        }
        actions={
          isOpen ? (
            <>
              <MolinaLetterPill flags={noContact} />
              <NoContactPill flags={noContact} />
              <CarePlanPills flags={carePlan} />
              {/* Above the tabs, so it's to hand on every one of them; put
                  down unsaved, the note comes back to the same tab. */}
              {canAddNote && (
                <Link
                  to={newNoteHref(record.id, {})}
                  state={{ back: `${location.pathname}${location.search}` } satisfies NewNoteState}
                  className="nmbm-btn nmbm-btn--dark nmbm-btn--md"
                >
                  Add a note
                </Link>
              )}
            </>
          ) : (
            <Pill tone="muted">Closed</Pill>
          )
        }
      >
        {/* What they're served under today; the dates are on the Case tab. */}
        <TagChips
          className="mt-2"
          tags={record.tags.filter((t) => t.state === "current").map((t) => ({ id: t.tagId, label: t.label }))}
        />
        {can(me, "records.export") && (
          <Link to={`/participants/${record.id}/export`} className="ds-text-btn mt-1 inline-block">
            Export the full record
          </Link>
        )}
      </PageHeader>

      {/* R10: retrievable, but plainly not active — nothing on this page
          is due, and it is on nobody's caseload. */}
      {!isOpen && lastEpisode && (
        <div className="nmbm-alert nmbm-alert--info mt-6">
          <p className="font-medium">
            Closed <DateText value={lastEpisode.endDate} />
            {lastEpisode.closureReason && ` — ${CLOSURE_REASON_LABELS[lastEpisode.closureReason]}`}
          </p>
          <p className="mt-1 text-ds-muted">
            Not on anyone's caseload. The history below is kept in full; readmitting opens a new
            episode with its own care plan clock and contact count.
          </p>
          {fromReferral && can(me, "episodes.write") && (
            <p className="mt-2 text-sm text-ds-secondary">
              Readmitting from a referral — the referral closes when they're readmitted.
            </p>
          )}
          {can(me, "episodes.write") && (
            <ReadmitForm
              participantId={record.id}
              incomingReferralId={fromReferral}
              earliest={lastEpisode.endDate}
              onDone={async (message) => {
                // Readmitted to somebody else's caseload, the record is an
                // active case the person who readmitted may not be able to
                // see — intake, usually. Tell them it worked rather than
                // showing "not found".
                try {
                  setRecord(await api<ParticipantDetail>(`/api/participants/${record.id}`));
                  setNotice(message);
                } catch {
                  navigate("/participants", {
                    state: { notice: `${record.firstName} ${record.lastName}: ${message}` },
                  });
                }
              }}
              onError={setActionError}
            />
          )}
        </div>
      )}

      {notice && (
        <p className="nmbm-alert nmbm-alert--ok mt-4">
          {notice}
        </p>
      )}
      {actionError && (
        <p key={actionError} ref={errorShown} role="alert" className="nmbm-alert nmbm-alert--alert mt-4">
          {actionError}
        </p>
      )}

      {/* The plans' 72 hours: asked here until somebody has reached out, so
          the case manager sees it whichever tab they open. */}
      {isOpen && outreachWaiting && (
        <div className={`nmbm-alert ${outreachWaiting.state === "missed" ? "nmbm-alert--alert" : "nmbm-alert--warn"} mt-6`}>
          <div className="nmbm-alert__body">
            <p className="font-medium">Was this client reached out to within {OUTREACH_HOURS} hours?</p>
            <p className="mt-1">
              <OutreachAnswerText outreach={outreachWaiting} now={new Date()} />{" "}
              {tab !== "referrals" && (
                <button type="button" className="ds-text-btn" onClick={() => chooseTab("referrals")}>
                  Log an attempt
                </button>
              )}
            </p>
          </div>
        </div>
      )}

      {/* M6: the prompt appears where the worker already is, rather than
          asking them to remember the rule. */}
      {noContact.warning && record.episodeStatus === "open" && (
        <div className="nmbm-alert nmbm-alert--warn mt-6">
          {/* One body, so the lines stack and read in order instead of
              becoming three narrow columns (and spilling off a phone). */}
          <div className="nmbm-alert__body">
          <p className="font-medium">
            {noContact.count} failed contact attempts — prepare exit documentation.
          </p>
          <p className="mt-1">
            {noContact.disenrollmentEligible
              ? "Disenrollment is now allowed."
              : `${noContact.attemptsUntilDisenrollment} more attempt(s) needed before disenrollment is allowed.`}
          </p>
          {noContact.molinaLetterRequired && (
            <p className="mt-2">
              Molina requires a disenrollment warning letter before this case can be closed.
              {can(me, "episodes.write") && record.episodeId && (
                <button
                  onClick={() =>
                    act(
                      () =>
                        api(`/api/episodes/${record.episodeId}/disenrollment-letter`, {
                          method: "POST",
                        }),
                      "Letter recorded.",
                    )
                  }
                  className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm ml-2"
                >
                  Record letter sent
                </button>
              )}
            </p>
          )}
          </div>
        </div>
      )}

      {/* A closed case isn't checked: nothing on it is due. */}
      <TabList tabs={RECORD_TABS.filter((t) => isOpen || t.id !== "compliance")} active={tab} onChange={chooseTab} idPrefix="record" label="Record sections" />

      {/* Overview: the day-to-day of a case. The contact history leads,
          because it's what a worker opens the record to see; writing a note
          is a page of its own (the button above the tabs), so the form
          no longer stands between the worker and the notes. The details a
          contact needs (a phone number) and the follow-up calls sit beside
          it where there is room. */}
      <TabPanel id="overview" active={tab} idPrefix="record">
        <div className="ds-record-grid">
          <div className="ds-col">
            <section className="flex flex-col">
              <h2 className="ds-section-heading">Contact History</h2>
              {canAddNote && <UnfinishedNotes participantId={record.id} />}
              <HistoryFilters history={history} />
              <ul className="ds-list mt-2">
                {/* Each note is a row that opens it on its own page. Read in
                    place, a SOAP note ran to a screen or more, and the
                    history around it to several; here it's two lines, and
                    its page has room for it, an address to send, and the
                    author's revision. */}
                {contacts.shown.map((note) => (
                  <li key={note.id} id={`note-${note.id}`} className={note.id === justAdded ? "ds-contact-new scroll-mt-6" : "scroll-mt-6"}>
                    <Link to={`/notes/${note.id}`} className="ds-contact-row">
                      <span className="ds-cols">
                        {note.clinicalForm && note.clinicalContent ? (
                          <ClinicalNoteSummary form={note.clinicalForm} content={note.clinicalContent} />
                        ) : (
                          <span className="ds-contact-row__text">{note.body}</span>
                        )}
                        <ContactPill result={note.contactResult} />
                      </span>
                      {/* The care plan goal it was for, when the writer said. */}
                      {note.goalId && (
                        <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ds-secondary">
                          <span className="text-ds-muted">For goal</span>
                          <CategoryTag name={note.goalCategoryName} />
                          <span>{note.goalTitle}</span>
                        </span>
                      )}
                      <span className="mt-1 block text-xs text-ds-muted">
                        {/* After a readmission the old episode's misses are still
                            here, but no longer count — say so, or a run of "No
                            contact" under a fresh episode reads as current. */}
                        {isOpen && note.episodeId !== record.episodeId && (
                          <span className="mr-1.5 rounded bg-ds-subtle px-1.5 py-0.5 text-ds-muted">
                            Earlier episode
                          </span>
                        )}
                        <span className="font-medium text-ds-secondary">
                          <DateText value={note.serviceDate} />
                        </span>
                        {note.serviceName && ` · ${note.serviceName}`} · {note.authorName}
                        {staffKind(note.authorClinical) && ` (${staffKind(note.authorClinical)!.toLowerCase()})`}
                        {/* Written up on a later day: both dates, so the gap is visible. */}
                        {formatDay(note.createdAt) !== note.serviceDate && (
                          <>
                            {" "}
                            · written <Timestamp at={note.createdAt} />
                          </>
                        )}
                        {note.clinicalReview && " · clinical review"}
                        {note.status === "approved" && " · approved"}
                        {note.status === "pending_review" && " · awaiting review"}
                      </span>
                      {/* U6: the author has to be able to see why it bounced,
                          and that it's theirs to fix — on the note's page. */}
                      {note.status === "needs_revision" && (
                        <span className="mt-1 block rounded bg-state-warn-bg px-2 py-1 text-xs text-state-warn">
                          Returned{note.reviewNote ? `: ${note.reviewNote}` : ""}
                          {note.authorId === me.id && " · open to revise and resubmit"}
                        </span>
                      )}
                    </Link>
                  </li>
                ))}
                {record.notes.length === 0 && (
                  <li className="px-4 py-3 text-sm text-ds-muted">No contact logged yet.</li>
                )}
                {record.notes.length > 0 && history.found.length === 0 && (
                  <li className="px-4 py-3 text-sm text-ds-muted">No notes match these filters.</li>
                )}
              </ul>
              {contacts.toggle}
            </section>
          </div>
          <div className="ds-col">
            <ClientDetailsSection
              participantId={record.id}
              details={record.details}
              canEdit={can(me, "participants.update") && record.canWrite}
              hidden={hiddenDetailsFor(me)}
              onSaved={(message) => {
                setNotice(message);
                load();
              }}
            />
            {record.followUps && (
              <FollowUpSection
                schedule={record.followUps}
                canRecord={can(me, "follow_ups.record")}
                onSaved={(message) => {
                  setNotice(message);
                  load();
                }}
              />
            )}
          </div>
        </div>
      </TabPanel>

      <TabPanel id="care-plan" active={tab} idPrefix="record">
        <div className="ds-col">
            <CarePlanSection
              record={record}
              me={me}
              onChanged={(message) => {
                setNotice(message);
                load();
              }}
            />
        </div>
      </TabPanel>

      <TabPanel id="housing" active={tab} idPrefix="record">
        <div className="ds-col">
            <PlacementsPanel participantId={record.id} me={me} />
            <HousingSection
              record={record}
              me={me}
              onChanged={(message) => {
                setActionError(null);
                setNotice(message);
              }}
              onError={(message) => {
                setNotice(null);
                setActionError(message);
              }}
            />
        </div>
      </TabPanel>

      <TabPanel id="appointments" active={tab} idPrefix="record">
        <AppointmentsSection record={record} me={me} onChanged={setNotice} />
      </TabPanel>

      <TabPanel id="transportation" active={tab} idPrefix="record">
        <TransportationSection record={record} me={me} onChanged={setNotice} />
      </TabPanel>

      <TabPanel id="financial" active={tab} idPrefix="record">
        <FinancialAssistanceSection
          record={record}
          me={me}
          onChanged={setNotice}
          onDocumentAdded={() => setDocumentsVersion((v) => v + 1)}
        />
      </TabPanel>

      <TabPanel id="forms" active={tab} idPrefix="record">
        <div className="ds-record-grid ds-record-grid--even">
          <div className="ds-col">
            <IntakeSection record={record} me={me} onError={setActionError} />
            <ConsentsSection
              record={record}
              me={me}
              onChanged={(message) => {
                setNotice(message);
                load();
              }}
              onError={setActionError}
            />
          </div>
          <div className="ds-col">
            <DocumentsSection
              key={documentsVersion}
              record={record}
              me={me}
              onChanged={(message) => {
                setNotice(message);
                load();
              }}
              onError={setActionError}
            />
          </div>
        </div>
        <div className="ds-col mt-6">
            <AssessmentsSection record={record} me={me} onError={setActionError} />
        </div>
      </TabPanel>

      <TabPanel id="referrals" active={tab} idPrefix="record">
        <div className="ds-record-grid ds-record-grid--even">
          <div className="ds-col">
            <ReferralsSection
              record={record}
              me={me}
              onChanged={(message) => {
                setNotice(message);
                load();
              }}
              onError={setActionError}
            />
          </div>
          <div className="ds-col">
            {record.referralsIn.length > 0 && (
              <section className="nmbm-card nmbm-card--dense mt-6">
                <h2 className="ds-section-heading">Referred to NMBM</h2>
                <ul className="mt-2 flex flex-col gap-2 text-sm">
                  {record.referralsIn.map((r) => (
                    <li key={r.id}>
                      <span className="font-medium text-ds-ink">{r.sourceName || REFERRAL_SOURCE_LABELS[r.sourceType]}</span>
                      <span className="text-xs text-ds-muted">
                        {" "}
                        · received {r.receivedAt ? <Timestamp at={r.receivedAt} withTime /> : <DateText value={r.receivedDate} />}
                      </span>
                      <p className="text-ds-secondary">{r.reason}</p>
                      {(r.outreach || r.attempts.length > 0) && (
                        <FirstOutreach
                          outreach={r.outreach}
                          attempts={r.attempts}
                          priority={r.priority}
                          logUrl={canLogOutreach ? `/api/participants/${record.id}/referrals-in/${r.id}/outreach` : null}
                          reason={
                            canLogOutreach
                              ? { url: `/api/participants/${record.id}/referrals-in/${r.id}/late-reason`, method: "POST" }
                              : null
                          }
                          canVoid={(a) => canLogOutreach && (a.recordedById === me.id || can(me, "incoming_referrals.manage"))}
                          onChanged={(message) => {
                            setNotice(message);
                            load();
                          }}
                        />
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {record.programs.length > 0 && (
              <section className="nmbm-card nmbm-card--dense mt-6">
                <h2 className="ds-section-heading">
                  Programs
                </h2>
                <ul className="mt-3 flex flex-col gap-2">
                  {record.programs.map((enrollment) => (
                    <li
                      key={enrollment.enrollmentId}
                      className="ds-row ds-cols"
                    >
                      <span>
                        <Link to={`/cohorts/${enrollment.cohortId}`} className="font-medium text-ds-ink hover:underline">
                          {enrollment.programName}
                        </Link>
                        <span className="block text-xs text-ds-muted">
                          {enrollment.cohortName} · {enrollment.status}
                        </span>
                      </span>
                      {/* M14: the reason this record exists — proof for a
                          probation officer, reachable from the case. */}
                      <Link
                        to={`/enrollments/${enrollment.enrollmentId}/participation`}
                        className="ds-link text-xs"
                      >
                        Proof of participation
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {record.referralsIn.length === 0 && record.programs.length === 0 && (
              <p className="nmbm-card nmbm-card--dense text-sm text-ds-muted">Not referred in, and in no programs.</p>
            )}
          </div>
        </div>
      </TabPanel>

      <TabPanel id="compliance" active={tab} idPrefix="record">
        {/* Read when it's opened, so it follows what was just put right. */}
        {tab === "compliance" && <ClientCompliance participantId={record.id} me={me} onTab={chooseTab} />}
      </TabPanel>

      <TabPanel id="case" active={tab} idPrefix="record">
        <div className="ds-record-grid ds-record-grid--even">
          <div className="ds-col">
            {/* Who holds the case, for anyone who can't change it; the
                reassign control says the same for those who can. */}
            {!(can(me, "participants.assign") && isOpen) && (
              <section className="nmbm-card nmbm-card--dense">
                <h2 className="ds-section-heading">Case Manager</h2>
                <p className="mt-2 text-sm">
                  {isOpen ? (record.workerName ?? "Nobody assigned") : "None: the case is closed."}
                </p>
                {isOpen && (
                  <>
                    <h2 className="ds-section-heading mt-4">Secondary Case Manager</h2>
                    <p className="mt-2 text-sm">{record.secondaryWorkerName ?? "None"}</p>
                  </>
                )}
              </section>
            )}
            {can(me, "participants.assign") && isOpen && (
              <>
                <AssignmentControl
                  participantId={record.id}
                  currentWorker={record.workerName}
                  onChanged={(message) => {
                    setNotice(message);
                    load();
                  }}
                  onError={setActionError}
                />
                <SecondaryAssignmentControl
                  participantId={record.id}
                  primaryWorkerId={record.workerId}
                  current={
                    record.secondaryWorkerId
                      ? { id: record.secondaryWorkerId, name: record.secondaryWorkerName ?? "" }
                      : null
                  }
                  onChanged={(message) => {
                    setNotice(message);
                    load();
                  }}
                  onError={setActionError}
                />
              </>
            )}
            {can(me, "episodes.write") && record.episodeStatus === "open" && record.episodeId && (
              <CloseEpisodeForm
                client={`${record.firstName} ${record.lastName}`}
                workers={[record.workerName, record.secondaryWorkerName].filter((n): n is string => !!n)}
                onClose={async (reason) => {
                  setActionError(null);
                  setNotice(null);
                  const name = `${record.firstName} ${record.lastName}`;
                  try {
                    await api(`/api/episodes/${record.episodeId}/close`, {
                      method: "POST",
                      body: JSON.stringify({ closureReason: reason }),
                    });
                  } catch (e) {
                    // The M6 gate's message says how many attempts are still
                    // needed, or that the Molina letter is outstanding.
                    // Said in the dialog, which stays open.
                    return e instanceof ApiError ? e.message : "Could not close episode";
                  }
                  // R10: closing ends the assignment. Whether the closer can
                  // still open the record depends on their role and on the
                  // former-worker window, which the server decides — so ask it,
                  // and if the answer is no, go to the list and say why rather
                  // than land on a 404.
                  try {
                    setRecord(await api<ParticipantDetail>(`/api/participants/${record.id}`));
                  } catch {
                    navigate("/participants", {
                      state: { notice: `Episode closed. ${name} has left your caseload.` },
                    });
                    return null;
                  }
                  setNotice(
                    record.workerName
                      ? `Episode closed. ${name} is no longer on ${record.workerName}'s caseload.`
                      : "Episode closed.",
                  );
                  return null;
                }}
              />
            )}
            <SupportPeopleSection
              participantId={record.id}
              support={record.supportPeople}
              consents={record.consents}
              editable={can(me, "participants.update") && record.canWrite}
              onChanged={(message) => {
                setActionError(null);
                setNotice(message);
                load();
              }}
            />
          </div>
          <div className="ds-col">
            <ClientTagsSection
              participantId={record.id}
              tags={record.tags}
              editable={can(me, "participants.tag") && record.canWrite}
              isAdmin={can(me, "admin.settings.manage")}
              onChanged={(message) => {
                setActionError(null);
                setNotice(message);
                load();
              }}
            />
            {can(me, "billing.view") && (
              <BillingSection
                participantId={record.id}
                canWrite={record.canWrite}
                me={me}
                onChanged={(message) => {
                  setActionError(null);
                  setNotice(message);
                }}
                onError={setActionError}
              />
            )}
            <EpisodeHistory episodes={record.episodes} />
          </div>
        </div>
      </TabPanel>
    </div>
  );
}


// Closing takes the client off their case manager's list at once, and
// there's no undoing it: the way back is a readmission, which is a new
// stay. So the reason is chosen, not already filled in, and the button
// asks first, saying what will happen and to whom.
function CloseEpisodeForm({
  client,
  workers,
  onClose,
}: {
  client: string;
  /** Whose caseloads they leave: the case manager, then the secondary. */
  workers: string[];
  /** What stopped it, or null once it's closed. */
  onClose: (reason: EpisodeClosureReason) => Promise<string | null>;
}) {
  const [reason, setReason] = useState<EpisodeClosureReason | "">("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm(chosen: EpisodeClosureReason) {
    setBusy(true);
    setError(null);
    const problem = await onClose(chosen);
    // Closed, this form has gone from the page.
    if (problem === null) return;
    setError(problem);
    setBusy(false);
  }

  return (
    <div className="nmbm-card nmbm-card--dense mt-6">
      <h2 className="ds-section-heading">
        Close This Episode
      </h2>
      <form
        className="mt-3 flex flex-wrap items-center gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          setAsking(true);
        }}
      >
        <select
          required
          aria-label="Why the episode is closing"
          value={reason}
          onChange={(e) => setReason(e.target.value as EpisodeClosureReason | "")}
          className="nmbm-control nmbm-select"
        >
          <option value="">Choose a reason…</option>
          {Object.entries(CLOSURE_REASON_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">Close episode</button>
      </form>
      {asking && reason && (
        <Dialog
          title={`Close ${client}'s Episode?`}
          description={`Reason: ${CLOSURE_REASON_LABELS[reason]}`}
          labelId="close-episode-title"
          onClose={() => setAsking(false)}
        >
          <ul className="flex list-disc flex-col gap-2 pl-5 text-sm">
            {workers.length > 0 && (
              <li>
                {client} leaves {workers.map((w) => `${w}'s`).join(" and ")} {workers.length > 1 ? "caseloads" : "caseload"} right away.
              </li>
            )}
            <li>No more notes can be saved for this stay, including any you've started and not finished.</li>
            <li>This can't be undone. To work with {client} again, they'd have to be readmitted, which starts a new stay.</li>
            <li>Everything on the record is kept.</li>
          </ul>
          {error && (
            <p role="alert" className="nmbm-alert nmbm-alert--alert mt-4">
              {error}
            </p>
          )}
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void confirm(reason)}
              className="nmbm-btn nmbm-btn--danger-solid nmbm-btn--md"
            >
              {busy ? "Closing…" : "Close episode"}
            </button>
            <button type="button" disabled={busy} onClick={() => setAsking(false)} className="nmbm-btn nmbm-btn--secondary nmbm-btn--md">
              Keep it open
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

// U3/M4: supervisors assign, and U9's "caseloads would be reassigned"
// is the same action — the previous assignment is closed, not erased.
function AssignmentControl({
  participantId,
  currentWorker,
  onChanged,
  onError,
}: {
  participantId: string;
  currentWorker: string | null;
  onChanged: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [workers, setWorkers] = useState<AssignableWorker[]>([]);
  const [workerId, setWorkerId] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<AssignableWorker[]>("/api/participants/assignable-workers")
      .then(setWorkers)
      .catch(() => setWorkers([]));
  }, []);

  async function submit() {
    setBusy(true);
    try {
      await api(`/api/participants/${participantId}/assignment`, {
        method: "POST",
        body: JSON.stringify({ workerId }),
      });
      setWorkerId("");
      onChanged("Reassigned.");
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Could not reassign");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="nmbm-card nmbm-card--dense mt-6">
      <h2 className="ds-section-heading">
        Assigned Worker
      </h2>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
        <span className="text-ds-secondary">{currentWorker ?? "Nobody assigned"}</span>
        <select
          value={workerId}
          onChange={(e) => setWorkerId(e.target.value)}
          className="nmbm-control nmbm-select"
        >
          <option value="">Reassign to…</option>
          {workers.map((w) => (
            <option key={w.id} value={w.id}>
              {w.displayName}
            </option>
          ))}
        </select>
        <button
          disabled={!workerId || busy}
          onClick={submit}
          className="nmbm-btn nmbm-btn--secondary nmbm-btn--md"
        >
          Reassign
        </button>
      </div>
    </div>
  );
}

// Optional: somebody who works the case alongside its case manager. They
// get it on their own caseload, so the list offers the same people the
// reassign list does, less the case manager (the server refuses that
// too). Taking them off ends their row rather than erasing it.
function SecondaryAssignmentControl({
  participantId,
  primaryWorkerId,
  current,
  onChanged,
  onError,
}: {
  participantId: string;
  primaryWorkerId: string | null;
  current: { id: string; name: string } | null;
  onChanged: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [workers, setWorkers] = useState<AssignableWorker[]>([]);
  const [workerId, setWorkerId] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<AssignableWorker[]>("/api/participants/assignable-workers")
      .then(setWorkers)
      .catch(() => setWorkers([]));
  }, []);

  async function save(next: string | null) {
    setBusy(true);
    try {
      await api(`/api/participants/${participantId}/secondary-assignment`, {
        method: "PUT",
        body: JSON.stringify({ workerId: next }),
      });
      setWorkerId("");
      onChanged(next ? "Secondary case manager set." : "Secondary case manager taken off.");
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Could not change the secondary case manager");
    } finally {
      setBusy(false);
    }
  }

  const choices = workers.filter((w) => w.id !== primaryWorkerId && w.id !== current?.id);

  return (
    <div className="nmbm-card nmbm-card--dense mt-6">
      <h2 className="ds-section-heading">Secondary Case Manager</h2>
      <p className="mt-1 text-xs text-ds-muted">Optional. Sees and works the case alongside the case manager.</p>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
        <span className="text-ds-secondary">{current?.name ?? "None"}</span>
        <select
          value={workerId}
          onChange={(e) => setWorkerId(e.target.value)}
          className="nmbm-control nmbm-select"
          aria-label="Secondary case manager"
        >
          <option value="">{current ? "Change to…" : "Choose…"}</option>
          {choices.map((w) => (
            <option key={w.id} value={w.id}>
              {w.displayName}
            </option>
          ))}
        </select>
        <button
          disabled={!workerId || busy}
          onClick={() => save(workerId)}
          className="nmbm-btn nmbm-btn--secondary nmbm-btn--md"
        >
          {current ? "Change" : "Add"}
        </button>
        {current && (
          <button
            disabled={busy}
            onClick={() => save(null)}
            className="nmbm-btn nmbm-btn--quiet nmbm-btn--md"
          >
            Take off
          </button>
        )}
      </div>
    </div>
  );
}

// M2: each stay is its own episode. Shown whenever there is more than
// one, or the record is closed, since that's when "which time?" matters.
// Every stay with NMBM, the current one included: on its own tab there is
// room, and "since when" is the first thing asked about a case.
function EpisodeHistory({ episodes }: { episodes: EpisodeSummary[] }) {
  if (episodes.length === 0) return null;
  return (
    <section className="nmbm-card nmbm-card--dense mt-6">
      <h2 className="ds-section-heading">
        Episodes
      </h2>
      <ol className="mt-3 flex flex-col gap-2 text-sm">
        {episodes.map((episode) => (
          <li
            key={episode.id}
            className="ds-row ds-cols ds-cols--wide"
          >
            <span className="text-ds-ink">
              <DateText value={episode.startDate} /> – {episode.endDate ? <DateText value={episode.endDate} /> : "present"}
              {episode.readmittedFromEpisodeId && (
                <span className="ml-2 text-xs text-ds-muted">readmission</span>
              )}
            </span>
            <span className="text-xs text-ds-muted">
              {episode.status === "open"
                ? "Open"
                : episode.closureReason
                  ? CLOSURE_REASON_LABELS[episode.closureReason]
                  : "Closed"}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

// Readmission (M2/R10): the same one act as intake — a start date and a
// named worker — for somebody already on file, so their history stays
// on one record instead of a duplicate being created at the front desk.
// The new stay comes with its intake form whenever one is in use
// (Cameron, 2026-12-09): filled in by staff on the record next, or
// handed to the participant on the kiosk or a link.
function ReadmitForm({
  participantId,
  incomingReferralId,
  earliest,
  onDone,
  onError,
}: {
  participantId: string;
  incomingReferralId: string | null;
  earliest: string | null;
  onDone: (message: string) => void | Promise<void>;
  onError: (message: string) => void;
}) {
  const [workers, setWorkers] = useState<AssignableWorker[]>([]);
  const [workerId, setWorkerId] = useState("");
  // Long Beach's today, not UTC's: after 4pm here UTC is already tomorrow.
  const [startDate, setStartDate] = useState(todayInOrg);
  const [busy, setBusy] = useState(false);
  const [forms, setForms] = useState<IntakeFormInUse[]>([]);
  const [formId, setFormId] = useState("");
  const [filler, setFiller] = useState<"staff" | "kiosk" | "link">("staff");
  const [handover, setHandover] = useState<{ kiosk: IssuedKioskCode | null; link: IssuedLink | null; message: string } | null>(
    null,
  );

  useEffect(() => {
    api<AssignableWorker[]>("/api/participants/assignable-workers")
      .then(setWorkers)
      .catch(() => setWorkers([]));
    api<IntakeFormInUse[]>("/api/intake-forms/in-use")
      .then((offered) => {
        setForms(offered);
        setFormId((offered.find((f) => f.isDefault) ?? offered[0])?.id ?? "");
      })
      .catch(() => setForms([]));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const result = await api<{ intake: { id: string; kiosk: IssuedKioskCode | null; link: IssuedLink | null } | null }>(
        "/api/episodes",
        {
          method: "POST",
          body: JSON.stringify({
            participantId,
            startDate,
            assignedWorkerId: workerId,
            incomingReferralId: incomingReferralId ?? undefined,
            intake: formId ? { formId, to: filler } : undefined,
          }),
        },
      );
      const worker = workers.find((w) => w.id === workerId)?.displayName ?? "the worker";
      const message =
        `Readmitted and assigned to ${worker}.` +
        (result.intake && filler === "staff" ? " The intake form for the new stay is waiting under Forms & documents." : "");
      if (result.intake?.kiosk || result.intake?.link) {
        setHandover({ kiosk: result.intake.kiosk, link: result.intake.link, message });
        return;
      }
      await onDone(message);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Could not readmit");
    } finally {
      setBusy(false);
    }
  }

  if (handover) {
    const done = () => void onDone(handover.message);
    return (
      <div className="max-w-xl">
        <p className="mt-3 text-sm text-ds-secondary">Readmitted. Their intake form for the new stay is waiting for them:</p>
        {handover.kiosk && <KioskHandover issued={handover.kiosk} onDone={done} />}
        {handover.link && <LinkHandover issued={handover.link} onDone={done} />}
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="mt-3 flex flex-wrap items-end gap-3">
      <label className="ds-field">
        Start date
        <input
          type="date"
          value={startDate}
          min={earliest ?? undefined}
          onChange={(e) => setStartDate(e.target.value)}
          required
          className="nmbm-control"
        />
      </label>
      <label className="ds-field">
        Assign to
        <select
          value={workerId}
          onChange={(e) => setWorkerId(e.target.value)}
          required
          className="nmbm-control nmbm-select"
        >
          <option value="">Choose a worker…</option>
          {workers.map((w) => (
            <option key={w.id} value={w.id}>
              {w.displayName}
            </option>
          ))}
        </select>
      </label>
      {forms.length > 0 && (
        <>
          {forms.length > 1 && (
            <label className="ds-field">
              Intake form
              <select value={formId} onChange={(e) => setFormId(e.target.value)} className="nmbm-control nmbm-select">
                {forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                    {f.isDefault ? " (default)" : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="ds-field">
            Intake form filled in by
            <select
              value={filler}
              onChange={(e) => setFiller(e.target.value as typeof filler)}
              className="nmbm-control nmbm-select"
            >
              <option value="staff">Staff, on the record next</option>
              <option value="kiosk">The participant, on the kiosk</option>
              <option value="link">The participant, from a link</option>
            </select>
          </label>
        </>
      )}
      <button
        type="submit"
        disabled={!workerId || busy}
        className="nmbm-btn nmbm-btn--dark nmbm-btn--md"
      >
        {busy ? "Readmitting…" : "Readmit"}
      </button>
    </form>
  );
}

const MILESTONE_TONE = {
  completed: "ok",
  due: "warn",
  overdue: "alert",
  upcoming: "muted",
  lapsed: "muted",
} as const;

const MILESTONE_LABEL = {
  completed: "Done",
  due: "Due now",
  overdue: "Overdue",
  upcoming: "Upcoming",
  lapsed: "Missed",
} as const;

// M12 on the record: all four calls, what each came to, and every
// attempt with who made it — so a supervisor reading the file can see
// "tried twice, then reached" rather than just the last word.
function FollowUpSection({
  schedule,
  canRecord,
  onSaved,
}: {
  schedule: FollowUpSchedule;
  canRecord: boolean;
  onSaved: (message: string) => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <section className="nmbm-card nmbm-card--dense mt-6">
      <h2 className="ds-section-heading">Follow-up Calls</h2>
      <p className="mt-1 text-xs text-ds-muted">Counted from the case closing on <DateText value={schedule.endDate} />.</p>
      <ol className="mt-3 flex flex-col gap-2">
        {schedule.milestones.map((m) => (
          <li key={m.months} className="ds-row">
            <div className="ds-cols ds-cols--wide">
              <span className="text-ds-ink">
                <span className="font-medium">{m.months}-month call</span>
                <span className="block text-xs text-ds-muted">due <DateText value={m.dueDate} /></span>
              </span>
              <span className="flex items-center gap-2">
                <Pill tone={MILESTONE_TONE[m.state]}>{MILESTONE_LABEL[m.state]}</Pill>
                {canRecord && (m.state === "due" || m.state === "overdue") && open !== m.months && (
                  <button
                    onClick={() => setOpen(m.months)}
                    className="nmbm-btn nmbm-btn--secondary nmbm-btn--sm"
                  >
                    Record call
                  </button>
                )}
              </span>
            </div>
            {m.attempts.map((call) => (
              <div key={call.id} className="mt-2 border-l-2 border-ds-border pl-3 text-xs text-ds-secondary">
                <p>
                  <span className="font-medium text-ds-ink">{FOLLOW_UP_OUTCOME_LABELS[call.outcome]}</span> ·{" "}
                  {call.calledByName} · <Timestamp at={call.calledAt} />
                </p>
                {call.note && <p className="mt-0.5">{call.note}</p>}
                {call.servicesFeedback && <p className="mt-0.5 italic">On NMBM's services: {call.servicesFeedback}</p>}
              </div>
            ))}
            {open === m.months && (
              <FollowUpCallForm
                episodeId={schedule.episodeId}
                months={m.months}
                onSaved={(message) => {
                  setOpen(null);
                  onSaved(message);
                }}
                onCancel={() => setOpen(null)}
              />
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
