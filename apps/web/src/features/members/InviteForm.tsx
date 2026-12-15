import { useState } from 'react'
import { Copy, Check, Send } from 'lucide-react'
import { toast } from 'sonner'
import { useCreateInvite } from '@/lib/queries'
import { readableError } from '@/lib/errors'
import { ROLE_HELP, ROLE_LABEL, type Role } from '@/lib/types'
import { useRole } from '@/app/household'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Alert } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export function CopyLink({ link, note }: { link: string; note?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="grid gap-2">
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      <div className="flex gap-2">
        <Input readOnly value={link} className="font-mono text-xs" onFocus={(e) => e.target.select()} aria-label="Invite link" />
        <Button type="button" variant="outline" size="icon" aria-label="Copy link" onClick={async () => {
          await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1500)
        }}>{copied ? <Check /> : <Copy />}</Button>
      </div>
    </div>
  )
}

export function InviteForm({ householdId, compact, onSent }: { householdId: string; compact?: boolean; onSent?: () => void }) {
  const { role: myRole } = useRole()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Role>('member')
  const [result, setResult] = useState<{ link: string; sent: boolean; reason?: string; email: string } | null>(null)
  const create = useCreateInvite(householdId)
  const roles: Role[] = myRole === 'owner' || compact ? ['admin', 'member', 'viewer'] : ['member', 'viewer', 'admin']

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    try {
      const r = await create.mutateAsync({ email: email.trim(), role })
      setResult({ ...r, email: email.trim() })
      if (r.sent) toast.success(`Invite sent to ${email.trim()}`)
      setEmail('')
      onSent?.()
    } catch { /* error shown below */ }
  }

  return (
    <div className="grid gap-4">
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
        <div className="grid gap-2">
          <label htmlFor="invite-email" className="text-sm font-medium">Email</label>
          <Input id="invite-email" type="email" placeholder="name@example.com" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="grid gap-2">
          <label htmlFor="invite-role" className="text-sm font-medium">Role</label>
          <Select value={role} onValueChange={(v) => setRole(v as Role)}>
            <SelectTrigger id="invite-role"><SelectValue /></SelectTrigger>
            <SelectContent>{roles.map((r) => <SelectItem key={r} value={r}>{ROLE_LABEL[r]}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <Button type="submit" loading={create.isPending}><Send /> Invite</Button>
      </form>
      <p className="text-xs text-muted-foreground">{ROLE_LABEL[role]}: {ROLE_HELP[role]}.</p>
      {create.error && <Alert variant="error">{readableError(create.error)}</Alert>}
      {result && (result.sent
        ? <Alert variant="success" title={`Invite emailed to ${result.email}`}><CopyLink link={result.link} note="You can also share this link directly. It works once and expires in 7 days." /></Alert>
        : <Alert title="Share this link yourself"><CopyLink link={result.link} note={`We couldn’t email ${result.email} (${result.reason}). Send them this link; it works once and expires in 7 days.`} /></Alert>)}
    </div>
  )
}
