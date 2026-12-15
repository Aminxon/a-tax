import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { readableError } from '@/lib/errors'
import { Alert } from '@/components/ui/alert'
import { AuthLayout } from './AuthLayout'
import { Loader2 } from 'lucide-react'

/** Landing page for email links and OAuth. supabase-js exchanges the code itself (detectSessionInUrl). */
export function AuthCallback() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(params.get('error_description'))
  useEffect(() => {
    if (error) return
    const next = params.get('next') ?? '/'
    const safeNext = next.startsWith('/') && !next.startsWith('//') ? next : '/'
    let tries = 0
    const timer = setInterval(async () => {
      const { data, error: e } = await supabase.auth.getSession()
      if (e) { clearInterval(timer); setError(readableError(e)); return }
      if (data.session) { clearInterval(timer); navigate(safeNext, { replace: true }) }
      else if (++tries > 20) { clearInterval(timer); setError('This link is invalid or has expired. Request a new one.') }
    }, 250)
    return () => clearInterval(timer)
  }, [error, navigate, params])
  return (
    <AuthLayout title={error ? 'That link didn’t work' : 'Signing you in'} footer={error && <Link className="underline underline-offset-4" to="/sign-in">Back to sign in</Link>}>
      {error ? <Alert variant="error">{error}</Alert> : <Loader2 className="size-5 animate-spin text-muted-foreground" />}
    </AuthLayout>
  )
}
