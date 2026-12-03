import type { ExitOutcomeCount, HousingBedType, HousingStayState } from "@nmbm/shared";

// What the interim housing endpoints answer (modules/interim-housing).

export type HousingSite = { id: string; name: string; active: boolean };

export type BedRow = {
  bedId: string;
  bedLabel: string;
  bedType: HousingBedType;
  roomId: string;
  roomName: string;
  roomMonthlyRent: string | null;
  offline: boolean;
  offlineReason: string | null;
  occupancy: "vacant" | "occupied" | "on_hold";
  // Taken by a client the viewer can't see: nobody is named.
  hidden: boolean;
  stayId: string | null;
  participantId: string | null;
  firstName: string | null;
  lastName: string | null;
  entryDate: string | null;
  nights: number | null;
  monthlyRent: string | null;
};

export type DueReview = { stayId: string; participantId: string; firstName: string; lastName: string; roomName: string; bedLabel: string; dayOffset: number; dueOn: string };
export type DueFollowUp = { stayId: string; participantId: string; firstName: string; lastName: string; exitDate: string; dayOffset: number; dueOn: string };
export type Board = { site: HousingSite; beds: BedRow[]; due: { reviews: DueReview[]; followUps: DueFollowUp[] } };

export type Placement = {
  id: string;
  bedId: string;
  bedLabel: string;
  // As placed: what this stay counts as.
  bedType: HousingBedType;
  roomId: string;
  roomName: string;
  siteId: string;
  siteName: string;
  participantId: string;
  firstName: string;
  lastName: string;
  entryDate: string;
  exitDate: string | null;
  state: HousingStayState;
  monthlyRent: string | null;
  agreementId: string | null;
  agreementLabel: string | null;
  referralSourceId: string | null;
  referralSourceLabel: string | null;
  targetPopulationId: string | null;
  targetPopulationLabel: string | null;
  enrolledInEducation: boolean | null;
  servicePlanCompleted: boolean | null;
  exitOutcomeId: string | null;
  exitOutcomeLabel: string | null;
  exitCounts: ExitOutcomeCount[];
  vacancyReason: string | null;
  notes: string | null;
  recordedByName: string;
  nights: number;
  reviews: { dayOffset: number; dueOn: string; due: boolean; record: { id: string; completedOn: string; note: string; recordedByName: string } | null }[];
  followUps: { dayOffset: number; dueOn: string; due: boolean; record: { id: string; completedOn: string; stillHoused: boolean; note: string | null; recordedByName: string } | null }[];
};

export type UtilizationMonth = {
  month: string;
  bedsInService: number;
  occupancyRate: number | null;
  admissions: number;
  exits: number;
  averageStayDays: number | null;
  exitsPositiveHousing: number;
  exitsEmployment: number;
  exitsInstitution: number;
  exitsFamilyReunification: number;
  totalBedsOverride: number | null;
  narrative: string | null;
};
export type UtilizationQuarter = {
  quarter: string;
  start: string;
  end: string;
  residentsServed: number;
  exits: number;
  positiveHousingRate: number | null;
  employmentRate: number | null;
  educationRate: number | null;
  housedAt90Rate: number | null;
  occupancyRate: number | null;
};

export type SetupOutage = { id: string; startsOn: string; endsOn: string | null; reason: string | null };
export type SetupBed = { id: string; label: string; bedType: HousingBedType; active: boolean; outages: SetupOutage[] };
export type SetupRoom = { id: string; name: string; monthlyRent: string | null; active: boolean; beds: SetupBed[] };
export type Setup = { site: HousingSite; rooms: SetupRoom[] };

export const personName = (p: { firstName: string | null; lastName: string | null }) => `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim();
export const bedName = (p: { roomName: string; bedLabel: string }) => `${p.roomName}${p.bedLabel}`;

// The kind most of a room's beds are, or null when they're mixed.
export function roomBedType(beds: { bedType: HousingBedType; active: boolean }[]): HousingBedType | null {
  const kinds = new Set(beds.filter((b) => b.active).map((b) => b.bedType));
  return kinds.size === 1 ? [...kinds][0] : null;
}
