import { Fragment, type ReactNode } from "react";
import { Routes, Route, Navigate, useLocation, useParams } from "react-router-dom";
import { useMe } from "./lib/use-me.js";
import { AppShell } from "./components/app-shell.js";
import LoginPage from "./pages/login-page.js";
import { AwaitingAccessPage, ServerUnavailablePage } from "./pages/holding-pages.js";
import DashboardPage from "./pages/dashboard-page.js";
import ParticipantsPage from "./pages/participants-page.js";
import ParticipantDetailPage from "./pages/participant-detail-page.js";
import CarePlanReviewPage from "./pages/care-plan-review-page.js";
import NoteReviewPage, { CaseManagerNotesPage } from "./pages/note-review-page.js";
import IntakePage from "./pages/intake-page.js";
import AdminUsersPage from "./pages/admin/users-page.js";
import ProgramsPage from "./pages/programs-page.js";
import CohortPage from "./pages/cohort-page.js";
import ParticipationRecordPage from "./pages/participation-record-page.js";
import FeedbackPage from "./pages/feedback-page.js";
import FeedbackAdminPage from "./pages/admin/feedback-admin-page.js";
import SettingsPage from "./pages/admin/settings-page.js";
import AuditPage from "./pages/admin/audit-page.js";
import FollowUpsPage from "./pages/follow-ups-page.js";
import HousingPage from "./pages/housing-page.js";
import ReportsPage from "./pages/reports-page.js";
import CompliancePage from "./pages/compliance-page.js";
import { ClientComplianceReportPage, ComplianceReportPage } from "./pages/compliance-report-page.js";
import BillingPage from "./pages/billing-page.js";
import FormsPage from "./pages/admin/forms-page.js";
import IntakeFormsPage from "./pages/admin/intake-forms-page.js";
import IntakeBuilderPage from "./pages/admin/intake-builder-page.js";
import NoteTemplateBuilderPage from "./pages/admin/note-template-builder-page.js";
import NewNoteTemplatePage from "./pages/admin/new-note-template-page.js";
import RecordIntakePage from "./pages/record-intake-page.js";
import IntakeViewPage from "./pages/intake-view-page.js";
import FormBuilderPage from "./pages/admin/form-builder-page.js";
import AssessmentPage from "./pages/assessment-page.js";
import SelfServePage from "./pages/self-serve-page.js";
import KioskPage from "./pages/kiosk-page.js";
import IncomingReferralsPage from "./pages/incoming-referrals-page.js";
import IncomingReferralPage from "./pages/incoming-referral-page.js";
import RecordExportPage from "./pages/record-export-page.js";
import NotePage from "./pages/note-page.js";
import NewNotePage from "./pages/new-note-page.js";
import PermissionsPage from "./pages/admin/permissions-page.js";
import PartnerLinksPage from "./pages/admin/partner-links-page.js";
import PartnerReferralPage from "./pages/partner-referral-page.js";

export default function App() {
  const location = useLocation();
  // A participant's own form link. Deliberately outside everything
  // below: no staff session is looked for, and nothing of the staff app
  // — its navigation, its sign-in redirect — is reachable from it.
  if (location.pathname.startsWith("/f/")) {
    return (
      <Routes>
        <Route path="/f/:token" element={<SelfServePage />} />
      </Routes>
    );
  }
  // A partner agency's referral link: the same separation, for the same
  // reason. Nobody sending a referral has, or needs, a staff session.
  if (location.pathname.startsWith("/refer/")) {
    return (
      <Routes>
        <Route path="/refer/:token" element={<PartnerReferralPage />} />
      </Routes>
    );
  }
  // The assessment kiosk, likewise: a tablet a participant holds. The
  // staff app is never loaded here, so there's no session check to
  // fall back to, no navigation, and no sign-in page to reach.
  if (location.pathname === "/kiosk" || location.pathname === "/kiosk/") {
    return <KioskPage />;
  }
  return <StaffApp />;
}

// A fresh page for each client. The search on every page goes straight from
// one record to the next, and React would keep the same page for both: the
// first client's record stays up, with whatever was half typed on it, until
// the second's arrives, and that typing would then be saved to the second.
function PerClient({ children }: { children: ReactNode }) {
  const { id } = useParams<{ id: string }>();
  return <Fragment key={id}>{children}</Fragment>;
}

function StaffApp() {
  const session = useMe();
  const location = useLocation();

  if (session.status === "loading") {
    return <p className="p-6 text-sm text-ds-muted">Loading…</p>;
  }

  if (session.status === "unavailable") {
    return <ServerUnavailablePage onRetry={session.retry} />;
  }

  if (session.status === "signed-out") {
    // Everything behind the shell needs a session. The server enforces
    // this too — this only saves a round trip of 401s.
    return (
      <Routes>
        <Route path="/login" element={<LoginPage expired={session.expired} />} />
        <Route path="*" element={<Navigate to="/login" replace state={{ from: location }} />} />
      </Routes>
    );
  }

  const { me } = session;

  // Signed in, but nobody has assigned a role: no permission to open
  // anything, so there's no app to show — only what to do about it.
  if (me.roles.length === 0) {
    return <AwaitingAccessPage me={me} />;
  }

  return (
    <AppShell me={me}>
      <Routes>
        <Route path="/" element={<DashboardPage me={me} />} />
        <Route
          path="/participants"
          element={
            <ParticipantsPage
              meId={me.id}
              canAdmit={me.permissions.includes("participants.write")}
              seesAllClosed={
                me.permissions.includes("participants.read.all") ||
                me.permissions.includes("participants.read.closed")
              }
            />
          }
        />
        <Route path="/participants/new" element={<IntakePage me={me} />} />
        <Route path="/participants/:id" element={<PerClient><ParticipantDetailPage me={me} /></PerClient>} />
        <Route path="/participants/:id/export" element={<PerClient><RecordExportPage /></PerClient>} />
        <Route path="/participants/:id/compliance" element={<PerClient><ClientComplianceReportPage /></PerClient>} />
        <Route path="/participants/:id/intake" element={<PerClient><RecordIntakePage /></PerClient>} />
        <Route path="/intakes/:id" element={<IntakeViewPage />} />
        <Route path="/participants/:id/notes/new" element={<PerClient><NewNotePage me={me} /></PerClient>} />
        <Route path="/referrals-in" element={<IncomingReferralsPage />} />
        <Route path="/referrals-in/:id" element={<IncomingReferralPage />} />
        <Route path="/care-plans/review" element={<CarePlanReviewPage />} />
        <Route path="/notes/review" element={<NoteReviewPage />} />
        <Route path="/notes/review/:caseManagerId" element={<CaseManagerNotesPage />} />
        <Route path="/notes/:id" element={<NotePage me={me} />} />
        <Route path="/programs" element={<ProgramsPage me={me} />} />
        <Route path="/cohorts/:id" element={<CohortPage me={me} />} />
        <Route path="/enrollments/:id/participation" element={<ParticipationRecordPage />} />
        <Route path="/admin/users" element={<AdminUsersPage />} />
        <Route path="/feedback" element={<FeedbackPage />} />
        <Route path="/admin/feedback" element={<FeedbackAdminPage />} />
        <Route path="/admin/settings" element={<SettingsPage />} />
        <Route path="/admin/audit" element={<AuditPage />} />
        <Route path="/admin/permissions" element={<PermissionsPage />} />
        <Route path="/admin/partner-links" element={<PartnerLinksPage />} />
        <Route path="/follow-ups" element={<FollowUpsPage me={me} />} />
        <Route path="/housing" element={<HousingPage me={me} />} />
        <Route path="/reports" element={<ReportsPage me={me} />} />
        <Route path="/compliance" element={<CompliancePage me={me} />} />
        <Route path="/compliance/report" element={<ComplianceReportPage />} />
        <Route path="/billing" element={<BillingPage me={me} />} />
        <Route path="/admin/forms" element={<FormsPage />} />
        <Route path="/admin/forms/:id" element={<FormBuilderPage me={me} />} />
        <Route path="/admin/intake" element={<IntakeFormsPage />} />
        <Route path="/admin/intake/:id" element={<IntakeBuilderPage />} />
        <Route path="/admin/note-templates/new" element={<NewNoteTemplatePage />} />
        <Route path="/admin/note-templates/:id" element={<NoteTemplateBuilderPage />} />
        <Route path="/assessments/:id" element={<AssessmentPage me={me} />} />
        <Route path="/login" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}
