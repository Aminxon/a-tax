import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { readableError } from '@/lib/errors'
import { useAuth } from '@/app/auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Alert } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { AuthLayout, Field } from './AuthLayout'

/** Enrolls a TOTP factor: shows the QR code, then verifies a 6-digit code. */
export function MfaEnroll({ onDone }: { onDone: () => void }) {
  const { refreshAal } = useAuth()
  const [factor, setFactor] = useState<{ id: string; qr: string; secret: string } | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      // clear half-finished enrollments so a new QR code can be issued
      const list = await supabase.auth.mfa.listFactors()
      for (const f of list.data?.all ?? []) if (f.status === 'unverified') await supabase.auth.mfa.unenroll({ factorId: f.id })
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: `Authenticator ${new Date().toISOString().slice(0, 10)}` })
      if (cancelled) return
      if (error) setError(readableError(error))
      else setFactor({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret })
    })()
    return () => { cancelled = true }
  }, [])

  async function verify(e: React.FormEvent) {
    e.preventDefault()
    if (!factor) return
    setBusy(true); setError(null)
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code.trim() })
    setBusy(false)
    if (error) return setError(/invalid/i.test(error.message) ? 'That code didn’t match. Codes change every 30 seconds; try the current one.' : readableError(error))
    await refreshAal()
    onDone()
  }

  return (
    <div className="grid gap-5">
      <ol className="grid gap-1 text-sm text-muted-foreground list-decimal pl-4">
        <li>Open an authenticator app (1Password, Google Authenticator, Authy).</li>
        <li>Scan this code, or type the key by hand.</li>
        <li>Enter the 6-digit code it shows.</li>
      </ol>
      {factor ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border p-4">
          <img src={factor.qr} alt="QR code for your authenticator app" className="size-44 rounded bg-white p-2" />
          <code className="text-xs break-all text-muted-foreground select-all">{factor.secret}</code>
        </div>
      ) : !error && <Skeleton className="h-56 w-full" />}
      <form onSubmit={verify} className="grid gap-4">
        <Field label="6-digit code" htmlFor="code">
          <Input id="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
        </Field>
        {error && <Alert variant="error">{error}</Alert>}
        <Button type="submit" loading={busy} disabled={!factor}>Turn on two-step verification</Button>
      </form>
    </div>
  )
}

/** Steps a signed-in session up to aal2 with an existing TOTP factor. */
export function MfaChallenge({ onDone }: { onDone: () => void }) {
  const { refreshAal } = useAuth()
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function verify(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null)
    const { data } = await supabase.auth.mfa.listFactors()
    const factor = data?.totp?.find((f) => f.status === 'verified')
    if (!factor) { setBusy(false); return setError('No authenticator is set up on this account.') }
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code.trim() })
    setBusy(false)
    if (error) return setError(/invalid/i.test(error.message) ? 'That code didn’t match. Try the current one.' : readableError(error))
    await refreshAal()
    onDone()
  }
  return (
    <form onSubmit={verify} className="grid gap-4">
      <Field label="Code from your authenticator app" htmlFor="mfa-code">
        <Input id="mfa-code" autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
      </Field>
      {error && <Alert variant="error">{error}</Alert>}
      <Button type="submit" loading={busy}>Verify</Button>
    </form>
  )
}

export function MfaChallengePage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const { signOut } = useAuth()
  return (
    <AuthLayout title="Two-step verification" subtitle="Enter the code from your authenticator app."
      footer={<button className="underline underline-offset-4" onClick={() => signOut()}>Sign out</button>}>
      <MfaChallenge onDone={() => navigate(safeNext(params.get('next')), { replace: true })} />
    </AuthLayout>
  )
}

export function MfaRequiredPage() {
  const navigate = useNavigate()
  const { signOut } = useAuth()
  return (
    <AuthLayout title="Protect your household" subtitle="Owners must use two-step verification, because they control everyone’s financial data."
      footer={<button className="underline underline-offset-4" onClick={() => signOut()}>Sign out</button>}>
      <MfaEnroll onDone={() => navigate('/', { replace: true })} />
    </AuthLayout>
  )
}

/** Where to go after the code: a path in this app, never back to the code page or another site. */
export function safeNext(next: string | null): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/mfa')) return '/'
  return next
}
