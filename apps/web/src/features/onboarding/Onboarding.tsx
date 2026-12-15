import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { readableError } from '@/lib/errors'
import { useProfile, useUpdateProfile } from '@/lib/queries'
import { useHousehold } from '@/app/household'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Alert } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { AuthLayout, Field } from '@/features/auth/AuthLayout'
import { InviteForm } from '@/features/members/InviteForm'
import { cn } from '@/lib/utils'

export const CURRENCIES = ['USD', 'CAD', 'EUR', 'GBP', 'AUD', 'MXN']
const timezones = (() => {
  try { return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone') } catch { return ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'UTC'] }
})()

const STEPS = ['Your profile', 'Your household', 'Invite family'] as const

export function Onboarding() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const profile = useProfile()
  const update = useUpdateProfile()
  const { memberships, setCurrent } = useHousehold()
  const [step, setStep] = useState(0)
  const [form, setForm] = useState({ full_name: '', phone: '', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, currency: 'USD' })
  const [household, setHousehold] = useState('')
  const [householdId, setHouseholdId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (profile.data) setForm((f) => ({ ...f, full_name: profile.data.full_name ?? '', phone: profile.data.phone ?? '' }))
  }, [profile.data])
  useEffect(() => {
    // people who joined through an invite already have a household: skip that step
    if (step === 1 && memberships.length > 0) finish()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, memberships.length])

  const finished = useRef(false)
  async function finish() {
    if (finished.current) return
    finished.current = true
    if (!profile.data?.onboarded_at) await update.mutateAsync({ onboarded_at: new Date().toISOString() })
    navigate('/', { replace: true })
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault(); setError(null)
    try {
      await update.mutateAsync({ full_name: form.full_name.trim(), phone: form.phone.trim() || null, timezone: form.timezone, currency: form.currency })
      setStep(1)
    } catch (err) { setError(readableError(err)) }
  }

  async function createHousehold(e: React.FormEvent) {
    e.preventDefault(); setError(null); setBusy(true)
    const { data, error } = await supabase.rpc('create_household', { p_name: household.trim(), p_currency: form.currency })
    setBusy(false)
    if (error) return setError(readableError(error))
    setHouseholdId(data as string)
    setCurrent(data as string)
    await qc.invalidateQueries({ queryKey: ['memberships'] })
    setStep(2)
  }

  return (
    <AuthLayout title={STEPS[step]} subtitle={['Tell us a little about you.', 'A household is the shared space for your family’s accounts.', 'They’ll get an email with a secure link that expires in 7 days.'][step]}>
      <ol className="mb-8 flex gap-2" aria-label="Progress">
        {STEPS.map((s, i) => (
          <li key={s} className={cn('h-1 flex-1 rounded-full', i <= step ? 'bg-primary' : 'bg-muted')} aria-current={i === step ? 'step' : undefined}><span className="sr-only">{s}</span></li>
        ))}
      </ol>
      {step === 0 && (
        <form onSubmit={saveProfile} className="grid gap-4">
          <Field label="Full name" htmlFor="name"><Input id="name" required value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></Field>
          <Field label="Phone (optional)" htmlFor="phone"><Input id="phone" type="tel" autoComplete="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Time zone" htmlFor="tz">
              <Select value={form.timezone} onValueChange={(v) => setForm({ ...form, timezone: v })}>
                <SelectTrigger id="tz"><SelectValue /></SelectTrigger>
                <SelectContent>{timezones.map((t) => <SelectItem key={t} value={t}>{t.replace(/_/g, ' ')}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field label="Currency" htmlFor="cur">
              <Select value={form.currency} onValueChange={(v) => setForm({ ...form, currency: v })}>
                <SelectTrigger id="cur"><SelectValue /></SelectTrigger>
                <SelectContent>{CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          </div>
          {error && <Alert variant="error">{error}</Alert>}
          <Button type="submit" loading={update.isPending}>Continue</Button>
        </form>
      )}
      {step === 1 && (
        <form onSubmit={createHousehold} className="grid gap-4">
          <Field label="Household name" htmlFor="hh" hint="For example “The Rivera Family”. You can change it later.">
            <Input id="hh" required maxLength={80} value={household} onChange={(e) => setHousehold(e.target.value)} />
          </Field>
          {error && <Alert variant="error">{error}</Alert>}
          <Button type="submit" loading={busy}>Create household</Button>
        </form>
      )}
      {step === 2 && householdId && (
        <div className="grid gap-6">
          <InviteForm householdId={householdId} compact />
          <Button variant="outline" onClick={finish} loading={update.isPending}><Check /> Done, go to my dashboard</Button>
        </div>
      )}
    </AuthLayout>
  )
}
