import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { readableError } from '@/lib/errors'
import { useAuth } from '@/app/auth'
import { ROLE_HELP, ROLE_LABEL, type Role } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Alert } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { AuthLayout } from '@/features/auth/AuthLayout'

interface InvitePreview { household_name: string; role: Role; email: string; inviter: string | null; status: string; expires_at: string }

export function AcceptInvite() {
  const { token = '' } = useParams()
  const { session, signOut } = useAuth()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const preview = useQuery({
    queryKey: ['invite', token],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('get_invite', { p_token: token })
      if (error) throw error
      return ((data as InvitePreview[])[0] ?? null)
    },
  })
  const inv = preview.data
  const next = `/invite/${token}`

  if (preview.isLoading) return <AuthLayout title="Loading invite"><Skeleton className="h-24" /></AuthLayout>
  if (preview.error) return <AuthLayout title="Couldn’t load this invite"><Alert variant="error">{readableError(preview.error)}</Alert></AuthLayout>
  if (!inv) return <AuthLayout title="Invite not found"><Alert variant="error">This link is not valid. It may have been replaced by a newer invite. Ask for a new one.</Alert></AuthLayout>
  if (inv.status !== 'open') {
    const msg = { accepted: 'This invite was already used.', revoked: 'This invite was cancelled.', expired: 'This invite has expired.' }[inv.status] ?? 'This invite is not open.'
    return <AuthLayout title="Invite unavailable" footer={<Link className="underline underline-offset-4" to="/">Go to A Tax</Link>}><Alert variant="error">{msg} Ask {inv.inviter ?? 'the household owner'} for a new one.</Alert></AuthLayout>
  }

  const wrongAccount = session && session.user.email?.toLowerCase() !== inv.email.toLowerCase()

  async function accept() {
    setBusy(true); setError(null)
    const { data, error } = await supabase.rpc('accept_invite', { p_token: token })
    setBusy(false)
    if (error) return setError(readableError(error))
    localStorage.setItem('atax-household', data as string)
    await qc.invalidateQueries({ queryKey: ['memberships'] })
    navigate('/', { replace: true })
  }

  return (
    <AuthLayout title={`Join ${inv.household_name}`} subtitle={<>{inv.inviter ?? 'Someone'} invited <span className="text-foreground">{inv.email}</span> as {ROLE_LABEL[inv.role]}.</>}>
      <div className="grid gap-4">
        <p className="rounded-lg border px-4 py-3 text-sm text-muted-foreground"><span className="font-medium text-foreground">{ROLE_LABEL[inv.role]}:</span> {ROLE_HELP[inv.role]}.</p>
        {error && <Alert variant="error">{error}</Alert>}
        {!session && (
          <>
            <Button asChild><Link to={`/sign-up?next=${encodeURIComponent(next)}&email=${encodeURIComponent(inv.email)}`}>Create an account to join</Link></Button>
            <Button asChild variant="outline"><Link to={`/sign-in?next=${encodeURIComponent(next)}&email=${encodeURIComponent(inv.email)}`}>I already have an account</Link></Button>
          </>
        )}
        {session && wrongAccount && (
          <>
            <Alert variant="error">You’re signed in as {session.user.email}. This invite is for {inv.email}.</Alert>
            <Button variant="outline" onClick={() => signOut()}>Sign out and switch account</Button>
          </>
        )}
        {session && !wrongAccount && <Button onClick={accept} loading={busy}>Accept and join</Button>}
      </div>
    </AuthLayout>
  )
}
