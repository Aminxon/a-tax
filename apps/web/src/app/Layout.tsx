import { Suspense, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { LayoutDashboard, Table2, FolderTree, BarChart3, Users, Settings, Upload, FileText, PanelRight, Moon, Sun, Monitor, LogOut, ChevronsUpDown, Plus, Check, Menu } from 'lucide-react'
import { useAuth } from './auth'
import { useHousehold } from './household'
import { useTheme } from './theme'
import { useProfile } from '@/lib/queries'
import { ROLE_LABEL } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent } from '@/components/ui/sheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ActivityFeed } from '@/features/activity/ActivityPanel'
import { Logo } from '@/features/auth/AuthLayout'
import { UploadProvider, useUploads } from '@/features/upload/UploadManager'

const NAV = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/upload', label: 'Upload', icon: Upload },
  { to: '/transactions', label: 'Transactions', icon: Table2 },
  { to: '/statements', label: 'Statements', icon: FileText },
  { to: '/folders', label: 'Folders', icon: FolderTree },
  { to: '/reports', label: 'Reports', icon: BarChart3 },
  { to: '/members', label: 'Members', icon: Users },
  { to: '/settings', label: 'Settings', icon: Settings },
]

function useMediaQuery(q: string) {
  const [match, setMatch] = useState(() => matchMedia(q).matches)
  useEffect(() => {
    const mq = matchMedia(q); const on = () => setMatch(mq.matches)
    mq.addEventListener('change', on); return () => mq.removeEventListener('change', on)
  }, [q])
  return match
}

function HouseholdSwitcher() {
  const { memberships, current, setCurrent } = useHousehold()
  const navigate = useNavigate()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent">
        <span className="flex size-6 items-center justify-center rounded bg-muted text-xs font-semibold">{current?.households.name[0]}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{current?.households.name}</span>
          <span className="block text-xs text-muted-foreground">{current && ROLE_LABEL[current.role]}</span>
        </span>
        <ChevronsUpDown className="size-4 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuLabel>Households</DropdownMenuLabel>
        {memberships.map((m) => (
          <DropdownMenuItem key={m.household_id} onSelect={() => { setCurrent(m.household_id); navigate('/') }}>
            <span className="flex-1 truncate">{m.households.name}</span>
            {m.household_id === current?.household_id && <Check />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => navigate('/households/new')}><Plus /> New household</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <div className="flex h-full flex-col gap-6 p-3">
      <Logo className="px-2 pt-1" />
      <HouseholdSwitcher />
      <nav className="grid gap-0.5" aria-label="Main">
        {NAV.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} onClick={onNavigate}
            className={({ isActive }) => cn('flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground', isActive && 'bg-accent font-medium text-foreground')}>
            <Icon className="size-4" />{label}{to === '/upload' && <UploadBadge />}
          </NavLink>
        ))}
      </nav>
    </div>
  )
}

function UploadBadge() {
  const { active } = useUploads()
  return active ? <span className="ml-auto rounded-full bg-foreground px-1.5 text-[10px] font-medium text-background">{active}</span> : null
}

function UserMenu() {
  const { session, signOut } = useAuth()
  const { theme, setTheme } = useTheme()
  const profile = useProfile()
  const navigate = useNavigate()
  const name = profile.data?.full_name || session?.user.email
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" aria-label="Account menu"><Avatar name={name} /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-foreground"><span className="block truncate">{name}</span><span className="block truncate font-normal text-muted-foreground">{session?.user.email}</span></DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => navigate('/settings')}><Settings /> Settings</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        {([['light', Sun, 'Light'], ['dark', Moon, 'Dark'], ['system', Monitor, 'System']] as const).map(([t, Icon, label]) => (
          <DropdownMenuItem key={t} onSelect={(e) => { e.preventDefault(); setTheme(t) }}><Icon /> <span className="flex-1">{label}</span>{theme === t && <Check />}</DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={async () => { await signOut(); navigate('/sign-in') }}><LogOut /> Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function AppLayout() {
  const desktop = useMediaQuery('(min-width: 1024px)')
  // Spreadsheet pages use the full width, with the activity panel closed unless the person opens it there.
  const wide = useLocation().pathname.startsWith('/transactions')
  const [panelNormal, setPanelNormal] = useState(() => localStorage.getItem('atax-activity') !== 'closed')
  const [panelWide, setPanelWide] = useState(() => localStorage.getItem('atax-activity-wide') === 'open')
  const panelOpen = wide ? panelWide : panelNormal
  const setPanelOpen = (f: (o: boolean) => boolean) => (wide ? setPanelWide(f) : setPanelNormal(f))
  useEffect(() => { localStorage.setItem('atax-activity-wide', panelWide ? 'open' : 'closed') }, [panelWide])
  const [mobileNav, setMobileNav] = useState(false)
  const [mobilePanel, setMobilePanel] = useState(false)
  useEffect(() => { localStorage.setItem('atax-activity', panelNormal ? 'open' : 'closed') }, [panelNormal])

  return (
    <UploadProvider>
    <div className="flex h-svh overflow-hidden">
      <aside className="hidden w-60 shrink-0 border-r lg:block"><Sidebar /></aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
          <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open menu" onClick={() => setMobileNav(true)}><Menu /></Button>
          <div className="flex-1" />
          <Button variant="ghost" size="icon" aria-label={panelOpen ? 'Hide activity' : 'Show activity'} aria-pressed={desktop ? panelOpen : mobilePanel}
            onClick={() => (desktop ? setPanelOpen((o) => !o) : setMobilePanel(true))}><PanelRight /></Button>
          <UserMenu />
        </header>
        <main className="flex-1 overflow-y-auto">
          <div className={cn('mx-auto w-full px-4 sm:px-8', wide ? 'max-w-none py-6' : 'max-w-4xl py-8')}><Suspense fallback={<div className="flex justify-center py-24"><Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Loading" /></div>}><Outlet /></Suspense></div>
        </main>
      </div>
      {desktop && panelOpen && <aside className="w-80 shrink-0 border-l xl:w-96" aria-label="Activity log"><ActivityFeed /></aside>}
      {!desktop && (
        <>
          <Sheet open={mobilePanel} onOpenChange={setMobilePanel}><SheetContent title="Activity">{mobilePanel && <ActivityFeed />}</SheetContent></Sheet>
          <Sheet open={mobileNav} onOpenChange={setMobileNav}><SheetContent title="Menu" className="left-0 right-auto border-r border-l-0 w-64"><Sidebar onNavigate={() => setMobileNav(false)} /></SheetContent></Sheet>
        </>
      )}
    </div>
    </UploadProvider>
  )
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div><h1 className="text-2xl font-semibold tracking-tight">{title}</h1>{description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}</div>
      {actions}
    </div>
  )
}

export function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="mb-10">
      <h2 className="text-sm font-semibold">{title}</h2>
      {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      <div className="mt-3">{children}</div>
    </section>
  )
}
