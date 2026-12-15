import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase, appUrl } from '@/lib/supabase'
import { readableError } from '@/lib/errors'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Alert } from '@/components/ui/alert'
import { AuthLayout, Field, GoogleIcon } from './AuthLayout'

export function SignIn() {
  const [params] = useSearchParams()
  const next = params.get('next') ?? '/'
  const navigate = useNavigate()
  const [mode, setMode] = useState<'password' | 'magic'>('password')
  const [email, setEmail] = useState(params.get('email') ?? '')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const redirect = `${appUrl()}/auth/callback?next=${encodeURIComponent(next)}`

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null)
    if (mode === 'password') {
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      if (error) setError(readableError(error))
      else navigate(next, { replace: true })
    } else {
      const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: redirect, shouldCreateUser: false } })
      if (error) setError(readableError(error))
      else setSent(true)
    }
    setBusy(false)
  }

  async function google() {
    setError(null)
    const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirect } })
    if (error) setError(/provider is not enabled/i.test(error.message) ? 'Google sign-in is not turned on for this site yet.' : readableError(error))
  }

  if (sent) {
    return (
      <AuthLayout title="Check your email" subtitle={<>We sent a sign-in link to <span className="text-foreground">{email}</span>. It expires in 1 hour.</>}
        footer={<button className="underline underline-offset-4" onClick={() => setSent(false)}>Use a different email</button>}>
        <Alert>Open the link on this device to finish signing in.</Alert>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title="Welcome back" subtitle="Sign in to your household."
      footer={<>New to A Tax? <Link className="text-foreground underline underline-offset-4" to={`/sign-up?next=${encodeURIComponent(next)}`}>Create an account</Link></>}>
      <div className="grid gap-4">
        <Button variant="outline" onClick={google}><GoogleIcon /> Continue with Google</Button>
        <div className="flex items-center gap-3 text-xs text-muted-foreground"><span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" /></div>
        <form onSubmit={submit} className="grid gap-4">
          <Field label="Email" htmlFor="email">
            <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          {mode === 'password' && (
            <Field label="Password" htmlFor="password">
              <Input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
          )}
          {error && <Alert variant="error">{error}</Alert>}
          <Button type="submit" loading={busy}>{mode === 'password' ? 'Sign in' : 'Email me a sign-in link'}</Button>
        </form>
        <div className="flex justify-between text-sm">
          <button className="text-muted-foreground hover:text-foreground" onClick={() => { setMode(mode === 'password' ? 'magic' : 'password'); setError(null) }}>
            {mode === 'password' ? 'Use a magic link instead' : 'Use a password instead'}
          </button>
          {mode === 'password' && <Link className="text-muted-foreground hover:text-foreground" to="/forgot-password">Forgot password?</Link>}
        </div>
      </div>
    </AuthLayout>
  )
}
