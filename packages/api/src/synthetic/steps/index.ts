import type { Db } from "@nmbm/db";
import * as everyArea from "./0001-every-area.js";
import * as communitySupportsBilling from "./0002-community-supports-billing.js";
import * as clientAssistance from "./0003-client-assistance.js";
import * as serviceSubcategories from "./0004-service-subcategories.js";
import * as firstOutreach from "./0005-first-outreach.js";
import * as complianceReport from "./0006-compliance-report.js";
import * as housingWorkNotes from "./0007-housing-work-notes.js";

// In order, each applied once per database and recorded by name in
// synthetic_data.applied. Never rename or edit one that has shipped:
// like a schema migration, a database that has it won't run it again.
// Add the next as 0008-…, and append it here.
export type SyntheticStep = { name: string; run: (db: Db) => Promise<string> };

export const STEPS: SyntheticStep[] = [
  { name: "0001_every_area", run: everyArea.run },
  { name: "0002_community_supports_billing", run: communitySupportsBilling.run },
  { name: "0003_client_assistance", run: clientAssistance.run },
  { name: "0004_service_subcategories", run: serviceSubcategories.run },
  { name: "0005_first_outreach", run: firstOutreach.run },
  { name: "0006_compliance_report", run: complianceReport.run },
  { name: "0007_housing_work_notes", run: housingWorkNotes.run },
];
