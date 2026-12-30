import type {
  CarePlanCoverage,
  CarePlanShare,
  NoteContactDetails,
  PlanFeed,
  SupportPeople,
  AppointmentKind,
  AppointmentOutcome,
  ArrangementState,
  FinancialAssistanceKind,
  PaymentMethod,
  RideKind,
  RideOutcome,
  ClientTagState,
  ClinicalNoteContent,
  ClinicalNoteForm,
  GoalOutcome,
  IncomingReferralCloseReason,
  IncomingReferralSource,
  IncomingReferralStatus,
  FirstOutreachRow,
  OutreachAnswer,
  OutreachAttempt,
  OutreachFields,
  ReferralPriority,
  RecordExportPurpose,
  ParticipantDetails,
  RestrictedDetailField,
  HousingSituation,
  CsService,
  CsAuthorizationState,
  CsUnitType,
  HousingActivity,
  ServiceContactMethod,
  SubsidyType,
  DepositPurpose,
  DepositStatus,
  Answers,
  AssessmentMode,
  KioskState,
  AssessmentStatus,
  FormVersionStatus,
  QuestionOption,
  QuestionType,
  ShowIf,
  NoteDraftContent,
  NoteDraftStatus,
  Payer,
  CarePlanStatus,
  ContactResult,
  NoteStatus,
  ConsentType,
  IntakeItemKind,
  FormItemKind,
  IntakeSignatureOption,
  ReferralStatus,
  AttendanceStatus,
  CohortStatus,
  CohortEnrollmentStatus,
  Permission,
  EpisodeClosureReason,
  FollowUpOutcome,
} from "@nmbm/shared";

// Mirrors what the API sends. The flags are derived server-side — the
// client renders them, it never decides them (see lib/rules.ts in the
// API).
export type NoContactFlags = {
  count: number;
  warning: boolean;
  attemptsUntilDisenrollment: number;
  disenrollmentEligible: boolean;
  molinaLetterRequired: boolean;
};

export type CarePlanFlags = {
  status: CarePlanStatus | null;
  missing: boolean;
  completionDueDate: string | null;
  completionOverdue: boolean;
  daysUntilCompletionDue: number | null;
  reviewDueDate: string | null;
  reviewOverdue: boolean;
  awaitingApproval: boolean;
  needsRevision: boolean;
};

export type ParticipantRow = {
  id: string;
  // NMBM-0001: assigned by the system when the record is made, never changed.
  clientId: string;
  // Another agency's or funder's number, typed by staff; also in `details`.
  // Left out for someone without participants.external_id.view.
  externalId?: string | null;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  payer: Payer | null;
  workerId: string | null;
  workerName: string | null;
  secondaryWorkerId: string | null;
  secondaryWorkerName: string | null;
  episodeId: string | null;
  episodeStatus: string | null;
  startDate: string | null;
  // The last day anyone reached them this stay; null when nobody has yet.
  lastContactDate: string | null;
  carePlanId: string | null;
  carePlanGoals: string | null;
  carePlanReviewNote: string | null;
  carePlanCoverage: CarePlanCoverage | null;
  flags: { noContact: NoContactFlags; carePlan: CarePlanFlags };
  needsAttention: boolean;
  // The contracts and funded programs the client is under today.
  tags: TagChip[];
};

export type TagChip = { id: string; label: string };

// A tag on the record, ended and upcoming ones too; removed ones aren't sent.
export type ClientTag = {
  id: string;
  tagId: string;
  label: string;
  description: string | null;
  tagRetired: boolean;
  startsOn: string | null;
  endsOn: string | null;
  addedAt: string;
  addedByName: string | null;
  state: ClientTagState;
};

export type ParticipantNote = {
  id: string;
  participantId: string;
  contactResult: ContactResult;
  serviceDate: string;
  // The note service it was for, by its current name; null before services were listed.
  serviceName: string | null;
  // When that's a subcategory, the service it's under.
  serviceParentId: string | null;
  serviceParentName: string | null;
  // The care plan goal it was for, if any, with that goal's category.
  goalId: string | null;
  goalTitle: string | null;
  goalCategoryName: string | null;
  body: string;
  // A SOAP, DAP or GIRP note: shown section by section from its content.
  clinicalForm: ClinicalNoteForm | null;
  clinicalContent: ClinicalNoteContent | null;
  // A note from a built template: the version it was written on and its
  // answers, shown question by question.
  templateVersionId: string | null;
  templateAnswers: Answers | null;
  // The template it was written from; null on notes from before every
  // note had one.
  templateId: string | null;
  templateName: string | null;
  contactDetails: NoteContactDetails | null;
  createdAt: string;
  serviceId: string | null;
  clinicalReview: boolean;
  // Written by clinical staff or not, as it was when written; null before
  // that was recorded.
  authorClinical: boolean | null;
  authorName: string;
  authorId: string;
  episodeId: string;
  status: NoteStatus;
  reviewNote: string | null;
  approvedAt: string | null;
  // Housing work: how long it took and how it was done.
  workMinutes: number | null;
  workMethod: ServiceContactMethod | null;
  // The authorization it's logged under; null while it waits for one, once
  // somebody has taken it off the log, or when it isn't housing work.
  housingAuthorizationId: string | null;
  housingAuthorizationNumber: string | null;
  housingOffReason: string | null;
  // Its service counts as housing work today.
  housingCounts: boolean;
};

// What a note said before one of its author's changes.
export type NoteRevision = {
  id: string;
  replacedAt: string;
  replacedByName: string;
  contactResult: ContactResult;
  serviceDate: string;
  serviceName: string | null;
  goalTitle: string | null;
  templateName: string | null;
  contactDetails: NoteContactDetails | null;
  body: string;
  // Housing work: how long it took and how it was done.
  workMinutes: number | null;
  workMethod: ServiceContactMethod | null;
  status: NoteStatus;
  approvedByName: string | null;
  approvedAt: string | null;
};

// One note on its own page: the note, who it's about (for the heading and
// the way back), the current stay's goals (for its author's changes), and
// what it said before each change, latest first.
export type NoteDetail = ParticipantNote & {
  participant: {
    id: string;
    clientId: string;
    firstName: string;
    lastName: string;
    dateOfBirth: string | null;
    episodeId: string | null;
    episodeStatus: string | null;
    canWrite: boolean;
  };
  goals: CarePlanGoal[];
  earlierVersions: NoteRevision[];
  // The reader's own unfinished changes to it, when they're its author.
  draft: NoteDraft | null;
};

// A note, or changes to one, saved while being written (note-form.tsx).
export type NoteDraft = DraftSaveFields & {
  id: string;
  participantId: string;
  noteId: string | null;
  status: NoteDraftStatus;
  submittedNoteId: string | null;
  content: NoteDraftContent;
};

export type UnfinishedNote = {
  id: string;
  // The submitted note it changes; null for a new one.
  noteId: string | null;
  participantId: string;
  firstName: string;
  lastName: string;
  savedAt: string;
  serviceDate: string;
  contactResult: ContactResult;
  templateName: string | null;
  excerpt: string;
};

// A goal under the care plan. Closed with an outcome, or voided with a
// reason; whether it is past its target date is worked out on screen.
export type CarePlanGoal = {
  id: string;
  carePlanId: string;
  title: string;
  detail: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryRetired: boolean;
  targetDate: string | null;
  outcome: GoalOutcome | null;
  closedOn: string | null;
  closedByName: string | null;
  closingNote: string | null;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  createdAt: string;
  createdByName: string;
  noteCount: number;
  lastNoteDate: string | null;
};

export type AssignableWorker = { id: string; displayName: string; email: string };

export type AdminUser = {
  id: string;
  email: string;
  displayName: string;
  active: boolean;
  deactivatedAt: string | null;
  // From the audit log's sign-in lines; null if they never have.
  lastSignedInAt: string | null;
  roles: { code: string; label: string }[];
  // What their roles give, so an extra is only offered where it adds something.
  rolePermissions: Permission[];
  // Every extra they've been given, newest first: current, ended and removed.
  extras: PermissionExtra[];
};

// A permission given to one person on top of their roles. `state` is
// worked out by the server from the last day and removal, never stored.
export type PermissionExtra = {
  id: string;
  permission: Permission;
  label: string;
  reason: string;
  expiresOn: string | null;
  grantedAt: string;
  grantedByName: string;
  revokedAt: string | null;
  revokedByName: string | null;
  revokeReason: string | null;
  state: "current" | "ended" | "removed";
};

// Someone added on the Staff page who hasn't signed in yet.
export type StaffInvite = {
  id: string;
  email: string;
  displayName: string | null;
  createdAt: string;
  createdByName: string;
  roles: { code: string; label: string; retired: boolean }[];
};

export type AuditEntry = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  detail: string | null;
  createdAt: string;
  actorName: string | null;
  actorEmail: string | null;
  // Set when the entry is about a client and the reader can't see every
  // client: the server blanks detail and entityId rather than leak a name.
  redacted?: boolean;
};

export type PendingNote = {
  id: string;
  body: string;
  clinicalForm: ClinicalNoteForm | null;
  clinicalContent: ClinicalNoteContent | null;
  templateVersionId: string | null;
  templateAnswers: Answers | null;
  contactResult: ContactResult;
  serviceDate: string;
  serviceName: string | null;
  contactDetails: NoteContactDetails | null;
  // Housing work: how long it took and how it was done.
  workMinutes: number | null;
  workMethod: ServiceContactMethod | null;
  clinicalReview: boolean;
  authorClinical: boolean | null;
  createdAt: string;
  // How many times its author has changed it; sent back with the decision,
  // so a decision about an earlier version is refused.
  revision: number;
  authorName: string;
  participantId: string;
  firstName: string;
  lastName: string;
  // Whose caseload the client is on now; null once the case is closed.
  caseManagerId: string | null;
  caseManagerName: string | null;
};

export type ParticipantConsent = {
  id: string;
  type: ConsentType;
  formName: string;
  signedDate: string;
  expiresDate: string;
  // Derived server-side from the expiry date, not read off a stored
  // column that could disagree with it.
  status: "active" | "expired" | "revoked";
  revokedReason: string | null;
  recordedByName: string | null;
  documentUrl: string | null;
};

export type ParticipantReferral = {
  id: string;
  partnerName: string;
  serviceType: string;
  reason: string | null;
  status: ReferralStatus;
  referredAt: string;
  outcomeNote: string | null;
  outcomeRecordedAt: string | null;
  referredByName: string;
};

export type ReferralAwaitingOutcome = {
  id: string;
  partnerName: string;
  serviceType: string;
  status: ReferralStatus;
  referredAt: string;
  participantId: string;
  firstName: string;
  lastName: string;
  overdue: boolean;
  daysWaiting: number;
};

export type ProgramSummary = {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  defaultRequiredSessions: number | null;
  lateCounts: boolean;
  excusedCounts: boolean;
  cohorts: {
    id: string;
    name: string;
    status: CohortStatus;
    startDate: string;
    endDate: string | null;
    requiredSessions: number | null;
    facilitatorName: string | null;
  }[];
};

export type CohortDetail = {
  cohort: {
    id: string;
    name: string;
    programName: string;
    startDate: string;
    endDate: string | null;
    status: CohortStatus;
    requiredSessions: number | null;
    facilitatorId: string | null;
  };
  countedStatuses: AttendanceStatus[];
  sessions: { id: string; sessionDate: string; topic: string | null }[];
  roster: {
    enrollmentId: string;
    participantId: string;
    firstName: string;
    lastName: string;
    // R10: services with NMBM have ended; the class may carry on.
    servicesEndedOn: string | null;
    status: CohortEnrollmentStatus;
    withdrawnReason: string | null;
    attended: number;
    excused: number;
    absent: number;
  }[];
  marks: {
    sessionId: string;
    enrollmentId: string;
    status: AttendanceStatus;
    note: string | null;
    recordedAt: string;
    recordedByName: string;
  }[];
};

export type ParticipationRecord = {
  enrollment: {
    id: string;
    status: CohortEnrollmentStatus;
    firstName: string;
    lastName: string;
    dateOfBirth: string;
    participantId: string;
    cohortId: string;
    cohortName: string;
    programName: string;
    requiredSessions: number | null;
  };
  sessions: {
    sessionDate: string;
    topic: string | null;
    status: AttendanceStatus;
    recordedAt: string;
    recordedByName: string;
  }[];
  // Which marks this program counts as attending: NMBM set it per program.
  countedStatuses: AttendanceStatus[];
  attended: number;
  excused: number;
  absent: number;
  sessionsHeld: number;
  outcome: "no_requirement" | "met" | "in_progress" | "short";
};

export type ParticipantProgram = {
  enrollmentId: string;
  status: CohortEnrollmentStatus;
  cohortId: string;
  cohortName: string;
  programName: string;
  startDate: string;
};

// R10: a closed record is reached only by asking for it, and is shown
// by how it ended — that is what somebody looking for a former
// participant will recognize.
export type ClosedParticipantRow = {
  id: string;
  clientId: string;
  externalId?: string | null;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  payer: Payer | null;
  lastEpisodeId: string;
  startDate: string;
  endDate: string | null;
  closureReason: EpisodeClosureReason | null;
  // The last case manager: closing the case ended the assignment.
  workerId: string | null;
  workerName: string | null;
  // Set only for a former worker's view: the last day they can open it.
  accessUntil: string | null;
  tags: TagChip[];
};

export type AppSetting = {
  key: string;
  label: string;
  description: string;
  default: number;
  min: number;
  max: number;
  value: number;
  updatedAt: string | null;
  updatedByName: string | null;
};

export type EpisodeSummary = {
  id: string;
  status: "open" | "closed";
  startDate: string;
  endDate: string | null;
  closureReason: EpisodeClosureReason | null;
  closureNote: string | null;
  readmittedFromEpisodeId: string | null;
};

// M12. Mirrors lib/follow-ups.ts in the API: the schedule is derived
// there from the episode's end date; the client only renders it.
export type FollowUpCallRecord = {
  id: string;
  milestoneMonths: number;
  outcome: FollowUpOutcome;
  note: string | null;
  servicesFeedback: string | null;
  calledAt: string;
  calledByName: string;
};

export type FollowUpMilestone = {
  months: 3 | 5 | 9 | 12;
  dueDate: string;
  opensOn: string;
  lapsesOn: string;
  state: "upcoming" | "due" | "overdue" | "completed" | "lapsed";
  result: FollowUpCallRecord | null;
  attempts: FollowUpCallRecord[];
};

export type FollowUpSchedule = { episodeId: string; endDate: string; milestones: FollowUpMilestone[] };

export type FollowUpQueueItem = {
  episodeId: string;
  endDate: string;
  closureReason: EpisodeClosureReason | null;
  participantId: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  phone: string | null;
  months: 3 | 5 | 9 | 12;
  dueDate: string;
  lapsesOn: string;
  state: "upcoming" | "due" | "overdue";
  attempts: number;
  lastAttemptAt: string | null;
};

export type FollowUpQueue = {
  overdue: FollowUpQueueItem[];
  due: FollowUpQueueItem[];
  upcoming: FollowUpQueueItem[];
};

export type ReEnrollmentRequest = {
  callId: string;
  participantId: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  phone: string | null;
  milestoneMonths: number;
  note: string | null;
  calledAt: string;
  calledByName: string;
};

export type SearchResult = {
  id: string;
  clientId: string;
  externalId?: string | null;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  active: boolean;
  lastEndDate: string | null;
  workerName: string | null;
};

// Who referred a participant to NMBM, on their record.
export type ReferralIn = {
  id: string;
  receivedDate: string;
  sourceType: IncomingReferralSource;
  sourceName: string | null;
  reason: string;
  episodeId: string | null;
  outcomeReportedAt: string | null;
  receivedAt: string | null;
  priority: ReferralPriority | null;
  planReferralDate: string | null;
  planAssignedDate: string | null;
  planFeed: PlanFeed | null;
} & OutreachFields;

export type IncomingReferralRow = {
  id: string;
  receivedDate: string;
  sourceType: IncomingReferralSource;
  sourceName: string | null;
  firstName: string;
  lastName: string;
  dateOfBirth: string | null;
  reason: string;
  status: IncomingReferralStatus;
  closeReason: IncomingReferralCloseReason | null;
  participantId: string | null;
  outcomeReportedAt: string | null;
  recordedByName: string | null;
  viaPartnerLink: boolean;
  lastActivity: string | null;
  attempts: number;
  daysWaiting: number;
  priority: ReferralPriority | null;
  // Null when nothing runs a clock on it: not a health plan's, or from
  // before the time of receipt was kept.
  outreach: OutreachAnswer | null;
};

export type PartnerLink = {
  id: string;
  partnerName: string;
  sourceType: IncomingReferralSource;
  partnerContact: string | null;
  expiresOn: string | null;
  createdAt: string;
  createdByName: string;
  revokedAt: string | null;
  referralCount: number;
  lastReferralAt: string | null;
  state: "live" | "expired" | "revoked";
};

export type IssuedPartnerLink = {
  link: { id: string; partnerName: string; expiresOn: string | null };
  token: string;
};

export type IncomingReferralDetail = {
  id: string;
  receivedDate: string;
  sourceType: IncomingReferralSource;
  sourceName: string | null;
  sourceContact: string | null;
  firstName: string;
  lastName: string;
  dateOfBirth: string | null;
  phone: string | null;
  payer: Payer | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  // A plan the payer list doesn't name, as a partner wrote it.
  insuranceProvider: string | null;
  // From a partner link: what they ticked, as it read then, and what
  // they wrote; and when they confirmed the person agreed.
  requestedNeeds: string[] | null;
  additionalNeeds: string | null;
  consentAttestedAt: string | null;
  reason: string;
  status: IncomingReferralStatus;
  createdAt: string;
  receivedAt: string | null;
  priority: ReferralPriority | null;
  planReferralDate: string | null;
  planAssignedDate: string | null;
  planFeed: PlanFeed | null;
  outreach: OutreachAnswer | null;
  attempts: OutreachAttempt[];
  // Null when a partner sent it through their link.
  recordedByName: string | null;
  partnerLinkId: string | null;
  reference: string | null;
  participantId: string | null;
  admittedAt: string | null;
  admittedByName: string | null;
  closeReason: IncomingReferralCloseReason | null;
  closeNote: string | null;
  closedAt: string | null;
  closedByName: string | null;
  outcomeReportedAt: string | null;
  outcomeReportedByName: string | null;
  outcomeOwed: boolean;
  notes: { id: string; body: string; createdAt: string; createdByName: string }[];
};

export type RecordExport = {
  generatedAt: string;
  generatedByName: string | null;
  purpose: RecordExportPurpose;
  purposeNote: string | null;
  participant: {
    id: string;
    clientId: string;
    firstName: string;
    lastName: string;
    dateOfBirth: string;
    payer: Payer | null;
    recordCreatedAt: string;
    details: Record<keyof ParticipantDetails, string | null>;
  };
  housing: HousingRecord;
  appointments: AppointmentRow[];
  transportation: RidesRecord;
  financialAssistance: AssistanceRecord;
  episodes: {
    id: string;
    status: string;
    startDate: string;
    endDate: string | null;
    closureReason: EpisodeClosureReason | null;
    closureNote: string | null;
  }[];
  caseManagers: { name: string; startedAt: string; endedAt: string | null }[];
  secondaryCaseManagers: { name: string; startedAt: string; endedAt: string | null }[];
  tags: { label: string; startsOn: string | null; endsOn: string | null; state: ClientTagState }[];
  supportPeople: SupportPeople;
  referralsIn: ReferralIn[];
  notes: {
    id: string;
    contactResult: ContactResult;
    serviceDate: string;
    serviceName: string | null;
    goalTitle: string | null;
    goalCategoryName: string | null;
    body: string;
    clinicalForm: ClinicalNoteForm | null;
    clinicalContent: ClinicalNoteContent | null;
    contactDetails: NoteContactDetails | null;
    createdAt: string;
    authorName: string;
    authorClinical: boolean | null;
    status: NoteStatus;
    reviewNote: string | null;
    approvedAt: string | null;
    workMinutes: number | null;
    workMethod: ServiceContactMethod | null;
  }[];
  carePlans: {
    status: CarePlanStatus;
    goals: string;
    createdAt: string;
    approvedAt: string | null;
    approvedByName: string | null;
    firstApprovedAt: string | null;
    coverage: CarePlanCoverage;
    shares: CarePlanShare[];
    goalList: CarePlanGoal[];
  }[];
  consents: ParticipantConsent[];
  referralsOut: ParticipantReferral[];
  programs: {
    status: string;
    cohortName: string;
    programName: string;
    startDate: string;
    attendance: { date: string; topic: string | null; status: AttendanceStatus }[];
  }[];
  assessments: {
    id: string;
    formName: string;
    versionNumber: number;
    mode: AssessmentMode;
    status: AssessmentStatus;
    startedAt: string;
    completedAt: string | null;
    voidReason: string | null;
    clinical: boolean;
    // A clinical form exported by someone who isn't clinical staff.
    restricted: boolean;
    answers: { section: string | null; question: string; answer: string | null }[];
  }[];
  followUpCalls: {
    milestoneMonths: number;
    outcome: string;
    note: string | null;
    servicesFeedback: string | null;
    calledAt: string;
    calledByName: string;
  }[];
  documents: {
    description: string;
    // Null on a clinical form's file, for an exporter who isn't clinical.
    originalFilename: string | null;
    status: string;
    uploadedAt: string | null;
    uploadedByName: string | null;
    consentFormName: string | null;
    voidReason: string | null;
  }[];
  omitted: string[];
};

// The restricted details (External ID, prior authorization number) are
// left out, not blanked, for someone who may not see them.
export type ClientDetails = Record<Exclude<keyof ParticipantDetails, RestrictedDetailField>, string | null> &
  Partial<Record<RestrictedDetailField, string | null>> & { updatedAt: string | null };

export type ParticipantDetail = Omit<ParticipantRow, "tags"> & {
  // Whether the caller may change this record — false in the former
  // worker's read-only window, or for intake on a closed record.
  canWrite: boolean;
  details: ClientDetails;
  episodes: EpisodeSummary[];
  followUps: FollowUpSchedule | null;
  notes: ParticipantNote[];
  // The current stay's care plan goals, voided ones included.
  goals: CarePlanGoal[];
  carePlanShares: CarePlanShare[];
  supportPeople: SupportPeople;
  consents: ParticipantConsent[];
  referrals: ParticipantReferral[];
  programs: ParticipantProgram[];
  referralsIn: ReferralIn[];
  // Shadows the list's chips: on the record, every tag with its dates.
  tags: ClientTag[];
};

export type Me = {
  id: string;
  email: string;
  displayName: string;
  roles: { code: string; label: string }[];
  permissions: Permission[];
};

export type GridRole = { code: string; label: string; description: string | null; builtin: boolean; people: number };

export type PermissionGrid = {
  roles: GridRole[];
  permissions: { code: Permission; group: string; label: string; description: string }[];
  grants: Record<string, Permission[]>;
  defaults: Record<string, Permission[]>;
  changes: { role: string; permission: Permission; changedAt: string; changedByName: string }[];
  // Extras that apply today, soonest to end first, with each holder's roles.
  extras: GridExtra[];
};

export type GridExtra = {
  id: string;
  userId: string;
  displayName: string;
  email: string;
  permission: Permission;
  reason: string;
  expiresOn: string | null;
  grantedAt: string;
  grantedByName: string;
  roles: string[];
};

// A note a reviewer sent back to its author, with why (U6).
export type ReturnedNote = {
  id: string;
  body: string;
  serviceDate: string;
  reviewNote: string | null;
  createdAt: string;
  participantId: string;
  firstName: string;
  lastName: string;
};

/** An appointment on Today, with whose it is. */
export type ScheduledAppointment = {
  id: string;
  participantId: string;
  firstName: string;
  lastName: string;
  workerId: string | null;
  workerName: string | null;
  day: string;
  time: string | null;
  kind: AppointmentKind;
  withWhom: string;
  location: string | null;
};
export type UpcomingAppointment = ScheduledAppointment & {
  rides: { id: string; day: string; time: string | null; kind: RideKind }[];
};

export type Dashboard = {
  // Health plan referrals nobody has tried to reach. Null for a role that
  // works neither the queue nor a caseload.
  firstOutreach: FirstOutreachRow[] | null;
  // Null for someone who doesn't record appointments. `from` and `to` are
  // the first and last day `upcoming` covers; `past` has no outcome yet.
  schedule: { from: string; to: string; upcoming: UpcomingAppointment[]; past: ScheduledAppointment[] } | null;
  // Present only for the roles that act on them.
  followUps: { overdue: number; due: number } | null;
  reEnrollmentRequests: number | null;
  caseloadSize: number;
  needsAttention: number;
  noContactWarnings: ParticipantRow[];
  carePlansMissing: ParticipantRow[];
  carePlanReviewsDue: ParticipantRow[];
  carePlansReturned: ParticipantRow[];
  referralsAwaitingOutcome: ReferralAwaitingOutcome[];
  awaitingReview: {
    id: string;
    firstName: string;
    lastName: string;
    status: CarePlanStatus;
  }[];
};

export type ParticipantDocument = {
  id: string;
  description: string;
  consentId: string | null;
  consentFormName: string | null;
  // The form it was uploaded on, when it was.
  formName: string | null;
  // On a clinical form, for somebody who isn't clinical staff: that
  // there is a file, and when, with no name and no opening it.
  restricted: boolean;
  originalFilename: string | null;
  contentType: string;
  sizeBytes: number;
  status: "uploaded" | "voided";
  uploadedAt: string | null;
  uploadedByName: string | null;
  voidedAt: string | null;
  voidReason: string | null;
};

export type AssessmentFormSummary = {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  // Only clinical staff open or work on what's filled in on it (0045).
  clinical: boolean;
  currentVersionId: string | null;
  currentVersionNumber: number | null;
  draftVersionId: string | null;
};

export type AssessmentFormDetail = {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  // Forms only; intake forms have no such mark.
  clinical?: boolean;
  versions: {
    id: string;
    versionNumber: number;
    status: FormVersionStatus;
    publishedAt: string | null;
    publishedByName: string | null;
  }[];
};

// One item of a form: a question, or since migration 0050 a section
// heading, a document to upload or information.
export type FormQuestion = {
  stableId: string;
  sortOrder: number;
  kind: FormItemKind;
  // Questions only.
  type: QuestionType | null;
  prompt: string;
  helpText: string | null;
  // Only on versions from before a section was an item of its own.
  section: string | null;
  required: boolean;
  options: QuestionOption[];
  // A grid's own questions (migration 0046); absent or empty otherwise.
  subquestions?: QuestionOption[];
  showIf: ShowIf | null;
};

// A file on a form, as the form shows it. The participant's own page
// gets no status: it only ever lists what's there.
export type FormFile = {
  id: string;
  itemId: string;
  originalFilename: string;
  sizeBytes: number;
  status?: "uploaded" | "voided";
};

// Where a file goes: straight to storage, with exactly these headers.
export type SignedUpload = { url: string; method: "PUT"; headers: Record<string, string> };

// Where a builder's draft has got to (migration 0042): the revision a
// save names so it can't overwrite one it never saw, and who saved last.
export type DraftSaveFields = {
  revision: number;
  savedAt: string | null;
  savedByName: string | null;
};

export type FormVersion = DraftSaveFields & {
  id: string;
  formId: string;
  formName: string;
  versionNumber: number;
  status: FormVersionStatus;
  publishedAt: string | null;
  questions: FormQuestion[];
};

export type ParticipantAssessment = {
  id: string;
  formName: string;
  clinical: boolean;
  // A clinical form, for somebody who isn't clinical staff: that it was
  // done and when, with no void reason, link or kiosk.
  restricted: boolean;
  versionNumber: number;
  mode: AssessmentMode;
  status: AssessmentStatus;
  startedAt: string;
  startedByName: string | null;
  completedAt: string | null;
  voidReason: string | null;
  link: AssessmentLinkState | null;
  kiosk: KioskStatus | null;
};

// A self-serve form's link, as the record sees it.
export type AssessmentLinkState = {
  state: "live" | "locked" | "expired" | "revoked" | "submitted";
  expiresAt: string;
  openedAt: string | null;
};

// Shown to the case manager once, when the link is made.
export type IssuedLink = { token: string; passcode: string; expiresAt: string };

// A form's kiosk session, as the record sees it. Derived on the server.
export type KioskStatus = { state: KioskState; codeExpiresAt: string; startedAt: string | null };

// Shown to the worker once, when the code is made.
export type IssuedKioskCode = { code: string; codeExpiresAt: string };

export type AssessmentDetail = {
  id: string;
  participantId: string;
  episodeId: string;
  versionId: string;
  mode: AssessmentMode;
  status: AssessmentStatus;
  answers: Answers;
  startedAt: string;
  startedByName: string | null;
  completedAt: string | null;
  completedByName: string | null;
  voidReason: string | null;
  form: FormVersion;
  files: FormFile[];
  link: AssessmentLinkState | null;
  kiosk: KioskStatus | null;
};

// Housing Community Supports (M24).
type Voidable = { voidedAt: string | null; voidReason: string | null };
export type HousingStatusRow = Voidable & {
  id: string;
  situation: HousingSituation;
  effectiveDate: string;
  note: string | null;
  recordedByName: string | null;
};
export type CsAuthorizationRow = Voidable & {
  id: string;
  episodeId: string;
  service: CsService;
  status: "requested" | "approved" | "denied";
  state: CsAuthorizationState | "void";
  plan: Payer | null;
  authorizationNumber: string | null;
  contractId: string | null;
  requestedDate: string;
  decisionDate: string | null;
  startDate: string | null;
  endDate: string | null;
  lastCoveredDay: string | null;
  endedDate: string | null;
  endedReason: string | null;
  unitType: CsUnitType | null;
  unitsAuthorized: number | null;
  amountAuthorized: string | null;
  note: string | null;
  minutesLogged: number;
  unitsUsed: number | null;
  overAuthorized: boolean;
  amountCommitted: string;
  amountPaid: string;
  recordedByName: string | null;
  decidedByName: string | null;
};
export type HousingServiceRow = Voidable & {
  id: string;
  authorizationId: string;
  serviceDate: string;
  minutes: number;
  activity: HousingActivity;
  contactMethod: ServiceContactMethod;
  // What was done: its own text, or its contact note's.
  note: string;
  // The contact note this is, that note's review and the service it names;
  // null on work logged before housing work was written as notes.
  noteId: string | null;
  noteStatus: NoteStatus | null;
  serviceName: string | null;
  authorName: string | null;
};
// Housing work written as a note and not on the log: waiting for an
// authorization that covers it, or taken off by somebody.
export type WaitingHousingNote = {
  noteId: string;
  episodeId: string;
  serviceDate: string;
  minutes: number;
  contactMethod: ServiceContactMethod;
  serviceName: string | null;
  // What it counts as (Settings); null if that's since been turned off.
  services: CsService[] | null;
  activity: HousingActivity | null;
  text: string;
  status: NoteStatus;
  authorName: string | null;
  offAt: string | null;
  offByName: string | null;
  offReason: string | null;
};
export type TenancyRow = Voidable & {
  id: string;
  moveInDate: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  postalCode: string;
  landlordName: string | null;
  landlordPhone: string | null;
  subsidy: SubsidyType;
  monthlyRent: string | null;
  tenantPortion: string | null;
  leaseStart: string | null;
  leaseEnd: string | null;
  moveOutDate: string | null;
  moveOutReason: string | null;
};
export type DepositRow = Voidable & {
  id: string;
  authorizationId: string;
  purpose: DepositPurpose;
  payee: string;
  amount: string;
  status: DepositStatus;
  note: string | null;
  requestedById: string;
  requestedByName: string | null;
  requestedAt: string;
  decidedByName: string | null;
  decisionNote: string | null;
  paidDate: string | null;
  paymentReference: string | null;
};
export type HousingRecord = {
  current: HousingStatusRow | null;
  statuses: HousingStatusRow[];
  authorizations: CsAuthorizationRow[];
  services: HousingServiceRow[];
  waiting: WaitingHousingNote[];
  // Housing work is written as notes here (Settings).
  logsAsNotes: boolean;
  tenancies: TenancyRow[];
  deposits: DepositRow[];
};
type Who = { participantId: string; firstName: string; lastName: string };
export type HousingOverview = {
  awaitingDecision: (Who & { id: string; service: CsService; requestedDate: string })[];
  expiring: (Who & { id: string; service: CsService; lastCoveredDay: string | null; authorizationNumber: string | null })[];
  active: (Who & { id: string; service: CsService })[];
  depositsAwaitingDecision: (Who & { id: string; amount: string; payee: string; requestedById: string })[];
  depositsAwaitingPayment: (Who & { id: string; amount: string; payee: string })[];
  noSituation: Who[];
  movedIn: (Who & { id: string; moveInDate: string })[];
  warningDays: number;
};

// Appointments, transportation and financial assistance.
type Recorded = Voidable & { id: string; recordedByName: string | null; createdAt: string };
export type AppointmentRow = Recorded & {
  kind: AppointmentKind;
  appointmentDate: string;
  startTime: string | null;
  withWhom: string;
  location: string | null;
  note: string | null;
  outcome: AppointmentOutcome | null;
  state: ArrangementState<AppointmentOutcome> | "void";
  outcomeByName: string | null;
};
export type RideRow = Recorded & {
  kind: RideKind;
  rideDate: string;
  pickupTime: string | null;
  fromAddress: string;
  toAddress: string;
  roundTrip: boolean;
  price: string | null;
  driverOrConfirmation: string | null;
  appointmentId: string | null;
  appointment: { kind: AppointmentKind; withWhom: string } | null;
  note: string | null;
  outcome: RideOutcome | null;
  state: ArrangementState<RideOutcome> | "void";
  outcomeByName: string | null;
};
export type RidesRecord = { rides: RideRow[]; spent: string };
export type AssistanceRow = Recorded & {
  kind: FinancialAssistanceKind;
  givenDate: string;
  amount: string;
  paidTo: string;
  method: PaymentMethod;
  reference: string | null;
  fundingSource: string | null;
  note: string | null;
  documentId: string | null;
  receipt: { id: string; description: string; voided: boolean } | null;
};
export type AssistanceRecord = { entries: AssistanceRow[]; total: string; totalThisStay: string; housingDepositsPaid: string };

// The intake form (modules/intake-forms in the API).
export type IntakeItem = {
  stableId: string;
  sortOrder: number;
  kind: IntakeItemKind;
  questionType: QuestionType | null;
  title: string;
  body: string | null;
  required: boolean;
  options: QuestionOption[];
  subquestions?: QuestionOption[];
  showIf: ShowIf | null;
  consentType: ConsentType | null;
  signature: IntakeSignatureOption;
};

export type IntakeFormSummary = {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  isDefault: boolean;
  currentVersionId: string | null;
  currentVersionNumber: number | null;
  publishedAt: string | null;
  draftVersionId: string | null;
  intakesRecorded: number;
};

export type IntakeFormDetail = AssessmentFormDetail & { isDefault: boolean };

export type IntakeVersion = DraftSaveFields & {
  id: string;
  formId: string;
  formName: string;
  versionNumber: number;
  status: FormVersionStatus;
  publishedAt: string | null;
  items: IntakeItem[];
};

// What the intake page offers: active forms with a published version.
export type IntakeFormInUse = {
  id: string;
  name: string;
  description: string | null;
  isDefault: boolean;
  version: { id: string; versionNumber: number; items: IntakeItem[] };
};

export type IntakeUpload = {
  documentId: string;
  itemId: string;
  filename: string;
  upload: { url: string; method: "PUT"; headers: Record<string, string> };
};

// A kiosk code or link handed out for an intake, shown once.
export type IntakeKioskCode = IssuedKioskCode;
export type IntakeLink = IssuedLink;

export type ParticipantIntake = {
  id: string;
  episodeId: string;
  formName: string;
  versionNumber: number;
  mode: "staff" | "self";
  // Opened; finished is completedAt (null while under way).
  recordedAt: string;
  completedAt: string | null;
  // Who finished it: null while under way, or when the participant did.
  recordedByName: string | null;
  startedByName: string;
  kiosk: KioskStatus | null;
  link: AssessmentLinkState | null;
};

export type IntakeSignatureRecord = {
  itemId: string;
  kind: "typed" | "drawn";
  typedName: string | null;
  image: string | null;
  signedAt: string;
};

export type IntakeRecord = {
  id: string;
  participantId: string;
  episodeId: string;
  versionId: string;
  mode: "staff" | "self";
  recordedAt: string;
  completedAt: string | null;
  recordedByName: string | null;
  startedByName: string | null;
  formName: string;
  versionNumber: number;
  items: IntakeItem[];
  answers: Answers;
  signatures: IntakeSignatureRecord[];
  consents: {
    id: string;
    itemId: string;
    formName: string;
    type: ConsentType;
    signedDate: string;
    expiresDate: string;
    revokedAt: string | null;
    revokedReason: string | null;
    status: "active" | "expired" | "revoked";
  }[];
  documents: {
    id: string;
    itemId: string;
    originalFilename: string;
    contentType: string;
    sizeBytes: number;
    status: "pending" | "uploaded" | "voided";
    uploadedAt: string | null;
    voidReason: string | null;
  }[];
};
