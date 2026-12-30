import type {
  EcmEventType,
  EcmInvoiceStatus,
  EcmModality,
  EcmOutreachOutcome,
  EcmPopulation,
  EcmStaffType,
  EncounterState,
  CsLineState,
  CsService,
  HcpcsProgram,
  Payer,
} from "@nmbm/shared";

// Health plan billing (CalAIM ECM), as the API sends it. Money is a
// string throughout (CLAUDE.md rule 5).

export type BillingContract = {
  id: string;
  name: string;
  payer: Payer | null;
  invoicePayerName: string | null;
  invoicePayerId: string | null;
  unitRate: string | null;
  active: boolean;
};

export type EcmEnrollment = {
  id: string;
  contractId: string;
  contractName: string;
  payer: Payer | null;
  population: EcmPopulation | null;
  // As typed, from before there was a list.
  populationOfFocus: string | null;
  planNotifiedOn: string | null;
  endNotifiedOn: string | null;
  enrollmentDate: string;
  disenrollmentDate: string | null;
  disenrollmentReason: string | null;
  recordedByName: string | null;
};

export type EcmEncounter = {
  id: string;
  noteId: string;
  participantId: string;
  serviceDate: string;
  noteStatus: string;
  contactResult: string;
  renderedByName: string | null;
  staffType: EcmStaffType;
  eventType: EcmEventType;
  modality: EcmModality;
  outreachOutcome: EcmOutreachOutcome | null;
  hcpcsCode: string;
  modifier: string | null;
  codeDescription: string;
  placeOfService: string;
  homelessnessIndicator: boolean;
  unitCount: string;
  unitCost: string;
  chargeAmount: string;
  diagnosisCodes: string[];
  invoiceId: string | null;
  invoiceNumber: string | null;
  invoiceStatus: EcmInvoiceStatus | null;
  contractName: string | null;
  createdAt: string;
  recordedByName: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  state: EncounterState;
};

export type ParticipantBilling = { enrollments: EcmEnrollment[]; encounters: EcmEncounter[]; csLines: CsLine[] };

// The billing of a piece of Community Supports work: a logged housing
// service or a paid deposit. Its day and who rendered it are the work's.
export type CsLine = {
  id: string;
  participantId: string;
  authorizationId: string;
  housingServiceId: string | null;
  depositId: string | null;
  serviceDate: string;
  csService: CsService;
  authorizationNumber: string | null;
  renderedByName: string | null;
  minutes: number | null;
  // The contact note the work is, if it was written as one.
  noteId: string | null;
  hcpcsCodeId: string;
  hcpcsCode: string;
  modifier: string | null;
  codeDescription: string;
  codeService: string;
  codeUnit: string | null;
  placeOfService: string;
  homelessnessIndicator: boolean;
  unitCount: string;
  unitCost: string;
  chargeAmount: string;
  diagnosisCodes: string[];
  invoiceId: string | null;
  invoiceNumber: string | null;
  invoiceStatus: EcmInvoiceStatus | null;
  contractName: string | null;
  createdAt: string;
  recordedByName: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  state: CsLineState;
};

// A DHCS code the work could bill as, with what it would bill under it.
export type CsCodeOption = {
  id: string;
  hcpcsCode: string;
  modifier: string | null;
  description: string;
  service: string;
  unit: string | null;
  billingNote: string | null;
  unitCount: string | null;
  rate: string | null;
};

export type CsWorkBilling = {
  kind: "service" | "deposit";
  serviceDate: string | null;
  minutes: number | null;
  amount: string | null;
  csService: CsService;
  authorizationNumber: string | null;
  contractId: string | null;
  contractName: string | null;
  codes: CsCodeOption[];
  homelessSuggested: boolean;
  lines: CsLine[];
  diagnosisCodes: { code: string; name: string | null }[];
};

export type CsRate = {
  id: string;
  contractId: string;
  contractName: string;
  hcpcsCodeId: string;
  hcpcsCode: string;
  modifier: string | null;
  service: string;
  description: string;
  unit: string | null;
  rate: string;
  createdAt: string;
  createdByName: string | null;
};

// A code the note could bill as, offered on its billing form.
export type NoteCode = {
  id: string;
  hcpcsCode: string;
  modifier: string | null;
  eventType: EcmEventType | null;
  modality: EcmModality | null;
  staffType: EcmStaffType | null;
  description: string;
  unit: string | null;
};

export type NoteBilling = {
  encounters: EcmEncounter[];
  covering: { id: string; contractId: string; unitRate: string | null; contractName: string } | null;
  codes: NoteCode[];
  // NMBM's own list (Settings → Diagnosis codes).
  diagnosisCodes: { code: string; name: string | null }[];
};

export type EcmInvoice = {
  id: string;
  program: HcpcsProgram;
  contractId: string;
  contractName: string;
  periodStart: string;
  periodEnd: string;
  invoiceNumber: string;
  invoiceDate: string;
  status: EcmInvoiceStatus;
  totalAmount: string;
  encounterCount: number;
  generatedByName: string | null;
  generatedAt: string;
  statusChangedAt: string | null;
};

export type BillingProfile = {
  id: string;
  legalName: string;
  npi: string;
  tin: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  zip: string;
};

export type HcpcsCode = {
  id: string;
  hcpcsCode: string;
  modifier: string | null;
  staffType: EcmStaffType | null;
  modality: EcmModality | null;
  eventType: EcmEventType | null;
  program: HcpcsProgram;
  service: string;
  unit: string | null;
  billingNote: string | null;
  description: string;
  dhcsGuidanceVersion: string;
  active: boolean;
};

export type BillingSetup = {
  profile: BillingProfile | null;
  contracts: BillingContract[];
  codes: HcpcsCode[];
  staff: { id: string; displayName: string; email: string; npi: string | null; active: boolean }[];
  csRates: CsRate[];
};
