import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { supabase, appUrl } from '@/lib/supabase'
import { readableError } from '@/lib/errors'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Alert } from '@/components/ui/alert'
import { AuthLayout, Field, GoogleIcon } from './AuthLayout'

export function passwordProblem(p: string) {
  if (p.length < 10) return 'Use at least 10 characters.'
  if (!/[a-z]/.test(p) || !/[A-Z]/.test(p) || !/\d/.test(p)) return 'Mix upper and lower case letters and a number.'
  return null
}

export function SignUp() {
  const [params] = useSearchParams()
  const next = params.get('next') ?? '/'
  const [name, setName] = useState('')
  const [email, setEmail] = useState(params.get('email') ?? '')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const redirect = `${appUrl()}/auth/callback?next=${encodeURIComponent(next)}`

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const problem = passwordProblem(password)
    if (problem) return setError(problem)
    setBusy(true); setError(null)
    const { data, error } = await supabase.auth.signUp({ email, password, options: { data: { full_name: name.trim() }, emailRedirectTo: redirect } })
    setBusy(false)
    if (error) return setError(readableError(error))
    // Supabase returns a user with no identities when the email is already registered
    if (data.user && data.user.identities?.length === 0) return setError('An account with that email already exists. Try signing in.')
    setDone(true)
  }

  if (done) {
    return (
      <AuthLayout title="Verify your email" subtitle={<>We sent a link to <span className="text-foreground">{email}</span>. Click it to activate your account.</>}
        footer={<Link className="underline underline-offset-4" to="/sign-in">Back to sign in</Link>}>
        <Alert>Can’t find it? Check spam, or wait a minute and sign up again to resend.</Alert>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title="Create your account" subtitle="Organize your family’s statements in one place."
      footer={<>Already have an account? <Link className="text-foreground underline underline-offset-4" to={`/sign-in?next=${encodeURIComponent(next)}`}>Sign in</Link></>}>
      <div className="grid gap-4">
        <Button variant="outline" onClick={async () => {
          const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: redirect } })
          if (error) setError(/provider is not enabled/i.test(error.message) ? 'Google sign-in is not turned on for this site yet.' : readableError(error))
        }}><GoogleIcon /> Sign up with Google</Button>
        <div className="flex items-center gap-3 text-xs text-muted-foreground"><span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" /></div>
        <form onSubmit={submit} className="grid gap-4">
          <Field label="Full name" htmlFor="name"><Input id="name" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Email" htmlFor="email"><Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="Password" htmlFor="password" hint="At least 10 characters, with upper and lower case and a number.">
            <Input id="password" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          {error && <Alert variant="error">{error}</Alert>}
          <Button type="submit" loading={busy}>Create account</Button>
        </form>
      </div>
    </AuthLayout>
  )
}
