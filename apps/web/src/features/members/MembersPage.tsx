import { useState } from 'react'
import { MoreHorizontal, RotateCw, Ban, UserMinus, Crown, LogOut } from 'lucide-react'
import { toast } from 'sonner'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '@/app/auth'
import { useHousehold, useRole } from '@/app/household'
import { useInvites, useMemberActions, useMembers, useResendInvite, useRevokeInvite } from '@/lib/queries'
import { readableError } from '@/lib/errors'
import { inviteStatus, ROLE_LABEL, type Role } from '@/lib/types'
import { timeAgo } from '@/lib/utils'
import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { MfaChallenge } from '@/features/auth/Mfa'
import { PageHeader, Section } from '@/app/Layout'
import { InviteForm, CopyLink } from './InviteForm'

export function MembersPage() {
  const { current } = useHousehold()
  const { canManage, isOwner, role: myRole } = useRole()
  const { session, aal } = useAuth()
  const navigate = useNavigate()
  const hh = current!.household_id
  const members = useMembers(hh)
  const invites = useInvites(hh, canManage)
  const actions = useMemberActions(hh)
  const resend = useResendInvite(hh)
  const revoke = useRevokeInvite(hh)
  const [link, setLink] = useState<{ link: string; note: string } | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'remove' | 'transfer' | 'leave'; memberId: string; name: string } | null>(null)
  const openInvites = (invites.data ?? []).filter((i) => inviteStatus(i) === 'open' || inviteStatus(i) === 'expired')

  const canEdit = (target: Role, isSelf: boolean) => !isSelf && target !== 'owner' && (myRole === 'owner' || (myRole === 'admin' && target !== 'admin'))

  async function run(p: Promise<unknown>, ok: string) {
    try { await p; toast.success(ok) } catch (e) { toast.error(readableError(e)) }
  }

  return (
    <>
      <PageHeader title="Members" description={`Everyone in ${current!.households.name} and what they can do.`} />
      {canManage && (
        <Section title="Invite someone">
          <InviteForm householdId={hh} />
        </Section>
      )}
      <Section title={`People${members.data ? ` · ${members.data.length}` : ''}`}>
        {members.isLoading && <div className="grid gap-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14" />)}</div>}
        {members.error && <Alert variant="error">{readableError(members.error)}</Alert>}
        <ul className="divide-y rounded-lg border">
          {members.data?.map((m) => {
            const name = m.profile?.full_name || m.display_name || m.profile?.email || 'Unknown'
            const isSelf = m.user_id === session?.user.id
            return (
              <li key={m.id} className="flex items-center gap-3 px-4 py-3">
                <Avatar name={name} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{name}{isSelf && <span className="text-muted-foreground"> (you)</span>}</p>
                  <p className="truncate text-xs text-muted-foreground">{m.profile?.email} · joined {timeAgo(m.joined_at)}</p>
                </div>
                {canEdit(m.role, isSelf) ? (
                  <Select value={m.role} onValueChange={(r) => run(actions.changeRole.mutateAsync({ memberId: m.id, role: r as Role }), `${name} is now ${ROLE_LABEL[r as Role]}`)}>
                    <SelectTrigger className="h-8 w-44" aria-label={`Role for ${name}`}><SelectValue /></SelectTrigger>
                    <SelectContent>{(['admin', 'member', 'viewer'] as Role[]).filter((r) => myRole === 'owner' || r !== 'admin' || m.role === 'admin').map((r) => <SelectItem key={r} value={r}>{ROLE_LABEL[r]}</SelectItem>)}</SelectContent>
                  </Select>
                ) : <Badge variant={m.role === 'owner' ? 'default' : 'secondary'}>{ROLE_LABEL[m.role]}</Badge>}
                {(canEdit(m.role, isSelf) || (isOwner && !isSelf) || (isSelf && m.role !== 'owner')) && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={`Actions for ${name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {isOwner && !isSelf && <DropdownMenuItem onSelect={() => setConfirm({ kind: 'transfer', memberId: m.id, name })}><Crown /> Make owner</DropdownMenuItem>}
                      {canEdit(m.role, isSelf) && <DropdownMenuItem variant="destructive" onSelect={() => setConfirm({ kind: 'remove', memberId: m.id, name })}><UserMinus /> Remove from household</DropdownMenuItem>}
                      {isSelf && m.role !== 'owner' && <DropdownMenuItem variant="destructive" onSelect={() => setConfirm({ kind: 'leave', memberId: m.id, name })}><LogOut /> Leave household</DropdownMenuItem>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </li>
            )
          })}
        </ul>
      </Section>

      {canManage && (
        <Section title="Pending invites">
          {invites.isLoading && <Skeleton className="h-14" />}
          {invites.error && <Alert variant="error">{readableError(invites.error)}</Alert>}
          {invites.data && openInvites.length === 0 && <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">No pending invites.</p>}
          {openInvites.length > 0 && (
            <ul className="divide-y rounded-lg border">
              {openInvites.map((i) => {
                const st = inviteStatus(i)
                return (
                  <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{i.email}</p>
                      <p className="text-xs text-muted-foreground">{ROLE_LABEL[i.role]} · sent {timeAgo(i.last_sent_at)}{i.send_count > 1 && ` · ${i.send_count} times`}</p>
                    </div>
                    <Badge variant={st === 'expired' ? 'warning' : 'outline'}>{st === 'expired' ? 'Expired' : `Expires ${new Date(i.expires_at).toLocaleDateString()}`}</Badge>
                    <Button size="sm" variant="outline" loading={resend.isPending && resend.variables === i.id} onClick={async () => {
                      try {
                        const r = await resend.mutateAsync(i.id)
                        if (r.sent) toast.success(`Invite re-sent to ${i.email}`)
                        setLink({ link: r.link, note: r.sent ? `Emailed to ${i.email}. The old link no longer works.` : `We couldn’t email ${i.email} (${r.reason}). Send them this new link; the old one no longer works.` })
                      } catch (e) { toast.error(readableError(e)) }
                    }}><RotateCw /> Resend</Button>
                    <Button size="sm" variant="ghost" onClick={() => run(revoke.mutateAsync(i.id), `Invite to ${i.email} cancelled`)}><Ban /> Revoke</Button>
                  </li>
                )
              })}
            </ul>
          )}
        </Section>
      )}

      <Dialog open={Boolean(link)} onOpenChange={(o) => !o && setLink(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>New invite link</DialogTitle></DialogHeader>
          {link && <CopyLink link={link.link} note={link.note} />}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(confirm)} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent>
          {confirm?.kind === 'transfer' ? (
            <>
              <DialogHeader>
                <DialogTitle>Make {confirm.name} the owner?</DialogTitle>
                <DialogDescription>They get full control, including billing and deleting the household. You become an admin. They’ll need to set up two-step verification.</DialogDescription>
              </DialogHeader>
              {aal.current !== 'aal2' ? <MfaChallenge onDone={() => {}} /> : (
                <DialogFooter>
                  <Button variant="outline" onClick={() => setConfirm(null)}>Cancel</Button>
                  <Button loading={actions.transfer.isPending} onClick={async () => { await run(actions.transfer.mutateAsync(confirm.memberId), `${confirm.name} now owns this household`); setConfirm(null) }}>Transfer ownership</Button>
                </DialogFooter>
              )}
            </>
          ) : confirm && (
            <>
              <DialogHeader>
                <DialogTitle>{confirm.kind === 'leave' ? 'Leave this household?' : `Remove ${confirm.name}?`}</DialogTitle>
                <DialogDescription>{confirm.kind === 'leave' ? 'You’ll lose access right away. Someone will need to invite you again.' : 'They lose access right away. Their past uploads and edits stay, and the activity log keeps the record.'}</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => setConfirm(null)}>Cancel</Button>
                <Button variant="destructive" loading={actions.remove.isPending} onClick={async () => {
                  await run(actions.remove.mutateAsync(confirm.memberId), confirm.kind === 'leave' ? 'You left the household' : `${confirm.name} was removed`)
                  setConfirm(null)
                  if (confirm.kind === 'leave') { localStorage.removeItem('atax-household'); navigate('/') }
                }}>{confirm.kind === 'leave' ? 'Leave' : 'Remove'}</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
