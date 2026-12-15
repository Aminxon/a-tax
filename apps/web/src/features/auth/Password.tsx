import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase, appUrl } from '@/lib/supabase'
import { readableError } from '@/lib/errors'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Alert } from '@/components/ui/alert'
import { AuthLayout, Field } from './AuthLayout'
import { passwordProblem } from './SignUp'

export function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  return (
    <AuthLayout title="Reset your password" subtitle="We’ll email you a link to choose a new one."
      footer={<Link className="underline underline-offset-4" to="/sign-in">Back to sign in</Link>}>
      {sent ? <Alert variant="success" title="Check your email">If an account exists for {email}, a reset link is on its way.</Alert> : (
        <form className="grid gap-4" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setError(null)
          const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${appUrl()}/auth/callback?next=/reset-password` })
          setBusy(false)
          if (error) setError(readableError(error)); else setSent(true)
        }}>
          <Field label="Email" htmlFor="email"><Input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          {error && <Alert variant="error">{error}</Alert>}
          <Button type="submit" loading={busy}>Send reset link</Button>
        </form>
      )}
    </AuthLayout>
  )
}

export function ResetPassword() {
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <AuthLayout title="Choose a new password">
      <form className="grid gap-4" onSubmit={async (e) => {
        e.preventDefault()
        const problem = passwordProblem(password)
        if (problem) return setError(problem)
        setBusy(true); setError(null)
        const { error } = await supabase.auth.updateUser({ password })
        setBusy(false)
        if (error) setError(readableError(error)); else navigate('/', { replace: true })
      }}>
        <Field label="New password" htmlFor="password" hint="At least 10 characters, with upper and lower case and a number.">
          <Input id="password" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error && <Alert variant="error">{error}</Alert>}
        <Button type="submit" loading={busy}>Save password</Button>
      </form>
    </AuthLayout>
  )
}
