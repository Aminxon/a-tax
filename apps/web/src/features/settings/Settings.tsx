import { useEffect, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Download, ShieldCheck, Trash2, UserX } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { readableError } from '@/lib/errors'
import { useProfile, useUpdateProfile } from '@/lib/queries'
import { useAuth } from '@/app/auth'
import { useHousehold, useRole } from '@/app/household'
import { PageHeader, Section } from '@/app/Layout'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field } from '@/features/auth/AuthLayout'
import { MfaChallenge, MfaEnroll } from '@/features/auth/Mfa'
import { CURRENCIES } from '@/features/onboarding/Onboarding'
import { exportHousehold, type ExportProgress } from '@/lib/exportAll'
import { download } from '@/lib/reports'
import { CategoriesSection } from './Categories'
import { CombinedReportsSection } from './CombinedReports'

function Tabs() {
  const { canManage } = useRole()
  const tabs = [['/settings', 'Profile'], ['/settings/security', 'Security'], ['/settings/categories', 'Categories'], ...(canManage ? [['/settings/household', 'Household']] : [])]
  return (
    <nav className="mb-8 flex gap-1 border-b" aria-label="Settings">
      {tabs.map(([to, label]) => (
        <NavLink key={to} to={to} end className={({ isActive }) => cn('-mb-px border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground', isActive && 'border-foreground text-foreground')}>{label}</NavLink>
      ))}
    </nav>
  )
}

export function ProfileSettings() {
  const profile = useProfile()
  const update = useUpdateProfile()
  const [form, setForm] = useState({ full_name: '', phone: '', timezone: '', currency: 'USD' })
  useEffect(() => { if (profile.data) setForm({ full_name: profile.data.full_name ?? '', phone: profile.data.phone ?? '', timezone: profile.data.timezone, currency: profile.data.currency }) }, [profile.data])
  return (
    <>
      <PageHeader title="Settings" />
      <Tabs />
      {profile.isLoading ? <Skeleton className="h-64" /> : (
        <form className="grid max-w-md gap-4" onSubmit={async (e) => {
          e.preventDefault()
          try { await update.mutateAsync({ full_name: form.full_name.trim(), phone: form.phone.trim() || null, timezone: form.timezone, currency: form.currency }); toast.success('Profile saved') }
          catch (err) { toast.error(readableError(err)) }
        }}>
          <Field label="Email" htmlFor="email" hint="Sign-in email can’t be changed here yet."><Input id="email" value={profile.data?.email ?? ''} disabled /></Field>
          <Field label="Full name" htmlFor="name"><Input id="name" required value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></Field>
          <Field label="Phone" htmlFor="phone"><Input id="phone" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Time zone" htmlFor="tz"><Input id="tz" value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} /></Field>
            <Field label="Currency" htmlFor="cur">
              <Select value={form.currency} onValueChange={(v) => setForm({ ...form, currency: v })}>
                <SelectTrigger id="cur"><SelectValue /></SelectTrigger>
                <SelectContent>{CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          </div>
          <Button type="submit" className="justify-self-start" loading={update.isPending}>Save</Button>
        </form>
      )}
    </>
  )
}

export function SecuritySettings() {
  const { hasVerifiedTotp, refreshAal } = useAuth()
  const { memberships } = useHousehold()
  const ownsAny = memberships.some((m) => m.role === 'owner')
  const [enrolling, setEnrolling] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <>
      <PageHeader title="Settings" />
      <Tabs />
      <Section title="Two-step verification" description="A 6-digit code from an authenticator app, on top of your password.">
        <div className="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3">
          <ShieldCheck className="size-5 text-muted-foreground" />
          <span className="flex-1 text-sm">{hasVerifiedTotp ? 'On. You’ll be asked for a code when you sign in.' : 'Off.'}</span>
          {hasVerifiedTotp ? <Badge variant="success">On</Badge> : <Button size="sm" onClick={() => setEnrolling(true)}>Turn on</Button>}
          {hasVerifiedTotp && !ownsAny && <Button size="sm" variant="ghost" onClick={async () => {
            const { data } = await supabase.auth.mfa.listFactors()
            for (const f of data?.totp ?? []) { const { error } = await supabase.auth.mfa.unenroll({ factorId: f.id }); if (error) return toast.error(readableError(error)) }
            await refreshAal(); toast.success('Two-step verification turned off')
          }}>Turn off</Button>}
        </div>
        {hasVerifiedTotp && ownsAny && <p className="mt-2 text-xs text-muted-foreground">Owners can’t turn this off.</p>}
      </Section>
      <Section title="Password">
        <form className="flex max-w-md gap-2" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true)
          const { error } = await supabase.auth.updateUser({ password })
          setBusy(false)
          if (error) toast.error(readableError(error)); else { toast.success('Password changed'); setPassword('') }
        }}>
          <Input type="password" autoComplete="new-password" placeholder="New password" minLength={10} required value={password} onChange={(e) => setPassword(e.target.value)} aria-label="New password" />
          <Button type="submit" variant="outline" loading={busy}>Change</Button>
        </form>
      </Section>
      <Section title="Delete account">
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 px-4 py-3">
          <p className="flex-1 text-sm">Deletes your login. Households only you use are erased with their PDFs. Statements you added to other households stay there, with their owner.</p>
          <Button variant="destructive" size="sm" onClick={() => setDeleting(true)}><UserX /> Delete my account</Button>
        </div>
      </Section>
      <DeleteAccountDialog open={deleting} onOpenChange={setDeleting} />
      <Dialog open={enrolling} onOpenChange={setEnrolling}>
        <DialogContent>
          <DialogHeader><DialogTitle>Turn on two-step verification</DialogTitle></DialogHeader>
          {enrolling && <MfaEnroll onDone={() => { setEnrolling(false); toast.success('Two-step verification is on') }} />}
        </DialogContent>
      </Dialog>
    </>
  )
}

export function HouseholdSettings() {
  const { current } = useHousehold()
  const { isOwner } = useRole()
  const { aal } = useAuth()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState(current!.households.name)
  const [currency, setCurrency] = useState(current!.households.default_currency)
  const [busy, setBusy] = useState(false)
  const [del, setDel] = useState(false)
  const [confirmName, setConfirmName] = useState('')
  const [delError, setDelError] = useState<string | null>(null)
  useEffect(() => { setName(current!.households.name); setCurrency(current!.households.default_currency) }, [current])

  return (
    <>
      <PageHeader title="Settings" />
      <Tabs />
      <Section title="Household">
        <form className="grid max-w-md gap-4" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true)
          const { error } = await supabase.from('households').update({ name: name.trim(), default_currency: currency }).eq('id', current!.household_id)
          setBusy(false)
          if (error) toast.error(readableError(error)); else { toast.success('Household saved'); void qc.invalidateQueries({ queryKey: ['memberships'] }) }
        }}>
          <Field label="Name" htmlFor="hh-name"><Input id="hh-name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Default currency" htmlFor="hh-cur">
            <Select value={currency} onValueChange={setCurrency}>
              <SelectTrigger id="hh-cur"><SelectValue /></SelectTrigger>
              <SelectContent>{CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Button type="submit" className="justify-self-start" loading={busy}>Save</Button>
        </form>
      </Section>
      <Section title="Billing" description="A Tax is free while it’s being tested. No payment details are collected.">
        <Badge variant="secondary">Free test plan</Badge>
      </Section>
      <CombinedReportsSection />
      {isOwner && <ExportSection householdId={current!.household_id} name={current!.households.name} />}
      {isOwner && (
        <Section title="Danger zone">
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 px-4 py-3">
            <p className="flex-1 text-sm">Delete this household for everyone. Members lose access right away, and everything is erased for good after 30 days.</p>
            <Button variant="destructive" size="sm" onClick={() => setDel(true)}><Trash2 /> Delete household</Button>
          </div>
        </Section>
      )}
      <Dialog open={del} onOpenChange={setDel}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {current!.households.name}?</DialogTitle>
            <DialogDescription>Everyone loses access. Type the household name to confirm.</DialogDescription>
          </DialogHeader>
          {aal.current !== 'aal2' ? <MfaChallenge onDone={() => {}} /> : (
            <>
              <Input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} aria-label="Household name" placeholder={current!.households.name} />
              {delError && <Alert variant="error">{delError}</Alert>}
              <DialogFooter>
                <Button variant="outline" onClick={() => setDel(false)}>Cancel</Button>
                <Button variant="destructive" disabled={confirmName !== current!.households.name} onClick={async () => {
                  const { error } = await supabase.rpc('delete_household', { p_household: current!.household_id, p_confirm_name: confirmName })
                  if (error) return setDelError(readableError(error))
                  localStorage.removeItem('atax-household')
                  await qc.invalidateQueries({ queryKey: ['memberships'] })
                  toast.success('Household deleted'); navigate('/')
                }}>Delete forever</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

export function NewHousehold() {
  const { setCurrent } = useHousehold()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <>
      <PageHeader title="New household" description="A separate space with its own members and data." />
      <form className="grid max-w-md gap-4" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(null)
        const { data, error } = await supabase.rpc('create_household', { p_name: name.trim() })
        setBusy(false)
        if (error) return setError(readableError(error))
        setCurrent(data as string); await qc.invalidateQueries({ queryKey: ['memberships'] }); navigate('/')
      }}>
        <Field label="Name" htmlFor="name"><Input id="name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        {error && <Alert variant="error">{error}</Alert>}
        <Button type="submit" className="justify-self-start" loading={busy}>Create</Button>
      </form>
    </>
  )
}

function ExportSection({ householdId, name }: { householdId: string; name: string }) {
  const [progress, setProgress] = useState<ExportProgress | null>(null)
  return (
    <Section title="Your data" description="Download everything this household has stored: every transaction, the activity log, and the original PDFs and receipts.">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3">
        <div className="min-w-48 flex-1 text-sm">
          {progress ? <>
            <p>{progress.step}{progress.total > 0 && ` (${progress.done} of ${progress.total})`}</p>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.total ? (progress.done / progress.total) * 100 : 0)}>
              <div className="h-full rounded-full bg-foreground transition-[width]" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
            </div>
          </> : <p>One zip file. Large households can take a few minutes.</p>}
        </div>
        <Button variant="outline" size="sm" loading={!!progress} onClick={async () => {
          setProgress({ step: 'Starting', done: 0, total: 0 })
          try {
            const blob = await exportHousehold(householdId, name, setProgress)
            download(new Uint8Array(await blob.arrayBuffer()), `${name.replace(/[^\w -]+/g, '').trim() || 'household'} - A Tax export.zip`, 'application/zip')
            toast.success('Export downloaded')
          } catch (e) { toast.error(readableError(e)) }
          setProgress(null)
        }}><Download /> Download everything</Button>
      </div>
    </Section>
  )
}

function DeleteAccountDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { aal, hasVerifiedTotp, signOut } = useAuth()
  const [blockers, setBlockers] = useState<{ name: string; other_people: number }[] | null>(null)
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!open) { setConfirm(''); setError(null); return }
    void supabase.rpc('account_deletion_blockers').then(({ data, error: e }) => { if (e) setError(readableError(e)); else setBlockers(data ?? []) })
  }, [open])
  const needsCode = hasVerifiedTotp && aal.current !== 'aal2'
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete your account?</DialogTitle>
          <DialogDescription>This can’t be undone. Download anything you want to keep first.</DialogDescription>
        </DialogHeader>
        {blockers && blockers.length > 0 ? (
          <Alert variant="error">
            You still own {blockers.map((b) => `${b.name} (${b.other_people} other ${b.other_people === 1 ? 'person' : 'people'})`).join(', ')}.
            Make someone else the owner on the Members page, or delete the household, then come back.
          </Alert>
        ) : needsCode ? <MfaChallenge onDone={() => {}} /> : (
          <>
            <Field label="Type DELETE to confirm" htmlFor="del-confirm"><Input id="del-confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" /></Field>
            {error && <Alert variant="error">{error}</Alert>}
            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button variant="destructive" disabled={confirm !== 'DELETE' || !blockers} loading={busy} onClick={async () => {
                setBusy(true); setError(null)
                const { data } = await supabase.auth.getSession()
                const res = await fetch('/api/delete-account', {
                  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${data.session?.access_token ?? ''}` },
                  body: JSON.stringify({ confirm }),
                }).catch(() => null)
                setBusy(false)
                const body = await res?.json().catch(() => ({})) as { error?: string } | undefined
                if (!res?.ok) return setError(body?.error ?? 'Could not reach the server. Nothing was deleted.')
                localStorage.removeItem('atax-household')
                toast.success('Your account was deleted')
                await signOut()
              }}>Delete my account</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function CategorySettings() {
  return (
    <>
      <PageHeader title="Settings" />
      <Tabs />
      <CategoriesSection />
    </>
  )
}
