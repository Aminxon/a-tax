import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { useAuth } from './auth'
import { HouseholdProvider, useHousehold } from './household'
import { AppLayout } from './Layout'
import { useProfile } from '@/lib/queries'
import { readableError } from '@/lib/errors'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { SignIn } from '@/features/auth/SignIn'
import { SignUp } from '@/features/auth/SignUp'
import { ForgotPassword, ResetPassword } from '@/features/auth/Password'
import { AuthCallback } from '@/features/auth/Callback'
import { MfaChallengePage, MfaRequiredPage } from '@/features/auth/Mfa'
import { Onboarding } from '@/features/onboarding/Onboarding'
import { AcceptInvite } from '@/features/invite/AcceptInvite'
import { Dashboard } from '@/features/dashboard/Dashboard'

// Each screen is downloaded the first time it's opened, so sign-in and the dashboard load fast.
const MembersPage = lazy(() => import('@/features/members/MembersPage').then((m) => ({ default: m.MembersPage })))
const UploadPage = lazy(() => import('@/features/upload/UploadPage').then((m) => ({ default: m.UploadPage })))
const StatementsPage = lazy(() => import('@/features/statements/StatementsPage').then((m) => ({ default: m.StatementsPage })))
const ReviewPage = lazy(() => import('@/features/review/ReviewPage').then((m) => ({ default: m.ReviewPage })))
const TransactionsPage = lazy(() => import('@/features/transactions/TransactionsPage').then((m) => ({ default: m.TransactionsPage })))
const FoldersPage = lazy(() => import('@/features/folders/FoldersPage').then((m) => ({ default: m.FoldersPage })))
const DocumentsPage = lazy(() => import('@/features/documents/DocumentsPage').then((m) => ({ default: m.DocumentsPage })))
const ReportsPage = lazy(() => import('@/features/reports/ReportsPage').then((m) => ({ default: m.ReportsPage })))
const ReportBuilder = lazy(() => import('@/features/reports/ReportBuilder').then((m) => ({ default: m.ReportBuilder })))
const SharedLinkPage = lazy(() => import('@/features/reports/SharedLinkPage').then((m) => ({ default: m.SharedLinkPage })))
const HouseholdSettings = lazy(() => import('@/features/settings/Settings').then((m) => ({ default: m.HouseholdSettings })))
const NewHousehold = lazy(() => import('@/features/settings/Settings').then((m) => ({ default: m.NewHousehold })))
const ProfileSettings = lazy(() => import('@/features/settings/Settings').then((m) => ({ default: m.ProfileSettings })))
const SecuritySettings = lazy(() => import('@/features/settings/Settings').then((m) => ({ default: m.SecuritySettings })))
const CategorySettings = lazy(() => import('@/features/settings/Settings').then((m) => ({ default: m.CategorySettings })))

export function FullPage({ children }: { children?: React.ReactNode }) {
  return <div className="flex min-h-svh items-center justify-center p-6">{children ?? <Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Loading" />}</div>
}

function RequireSession() {
  const { session, loading, aal } = useAuth()
  const loc = useLocation()
  const next = encodeURIComponent(loc.pathname + loc.search)
  if (loading) return <FullPage />
  if (!session) return <Navigate to={`/sign-in?next=${next}`} replace />
  // Needs the authenticator code first. The code page itself sits behind this guard, so it must not redirect to itself.
  if (aal.next === 'aal2' && aal.current === 'aal1' && !loc.pathname.startsWith('/mfa')) return <Navigate to={`/mfa?next=${next}`} replace />
  return <HouseholdProvider><Outlet /></HouseholdProvider>
}

function RequireReady() {
  const profile = useProfile()
  const { memberships, loading } = useHousehold()
  const { hasVerifiedTotp } = useAuth()
  if (profile.isLoading || loading) return <FullPage />
  if (profile.error) {
    return <FullPage><div className="grid max-w-sm gap-3"><Alert variant="error" title="Couldn’t load your account">{readableError(profile.error)}</Alert><Button variant="outline" onClick={() => location.reload()}>Try again</Button></div></FullPage>
  }
  if (!profile.data?.onboarded_at || memberships.length === 0) return <Navigate to="/onboarding" replace />
  if (memberships.some((m) => m.role === 'owner') && !hasVerifiedTotp) return <Navigate to="/mfa/setup" replace />
  return <AppLayout />
}

function NotFound() {
  return <FullPage><div className="text-center"><p className="text-sm text-muted-foreground">Page not found.</p><Button asChild variant="link"><a href="/">Go home</a></Button></div></FullPage>
}

export function Router() {
  return (
    <BrowserRouter>
      <Suspense fallback={<FullPage />}>
      <Routes>
        <Route path="/sign-in" element={<SignIn />} />
        <Route path="/sign-up" element={<SignUp />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/auth/callback" element={<AuthCallback />} />
        <Route path="/invite/:token" element={<AcceptInvite />} />
        <Route path="/r/:token" element={<SharedLinkPage />} />
        <Route element={<RequireSession />}>
          <Route path="/mfa" element={<MfaChallengePage />} />
          <Route path="/mfa/setup" element={<MfaRequiredPage />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/onboarding" element={<Onboarding />} />
          <Route element={<RequireReady />}>
            <Route index element={<Dashboard />} />
            <Route path="/upload" element={<UploadPage />} />
            <Route path="/statements" element={<StatementsPage />} />
            <Route path="/statements/:id" element={<ReviewPage />} />
            <Route path="/transactions" element={<TransactionsPage />} />
            <Route path="/folders" element={<FoldersPage />} />
            <Route path="/documents" element={<DocumentsPage />} />
            <Route path="/reports" element={<ReportsPage />} />
            <Route path="/reports/new" element={<ReportBuilder key="new" />} />
            <Route path="/reports/:id" element={<ReportBuilder />} />
            <Route path="/members" element={<MembersPage />} />
            <Route path="/settings" element={<ProfileSettings />} />
            <Route path="/settings/security" element={<SecuritySettings />} />
            <Route path="/settings/categories" element={<CategorySettings />} />
            <Route path="/settings/household" element={<HouseholdSettings />} />
            <Route path="/households/new" element={<NewHousehold />} />
          </Route>
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
      </Suspense>
    </BrowserRouter>
  )
}
