import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowDownLeft, ArrowUpRight, Link2 } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { readableError } from '@/lib/errors'
import { useHousehold, useRole } from '@/app/household'
import { Section } from '@/app/Layout'
import { timeAgo } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

interface ShareItem { id: string; direction: 'out' | 'in'; other_household: string | null; other_name: string | null; invite_email: string; status: 'pending' | 'active'; created_at: string; accepted_at: string | null }
interface Offer { id: string; from_household: string; household_name: string; offered_by: string | null; created_at: string }

const unwrap = <T,>(r: { data: T | null; error: unknown }): T => { if (r.error) throw r.error; return r.data as T }
const selectCls = 'h-9 rounded-md border bg-transparent px-2 text-sm'

/**
 * Reports across households. The owner of the data offers it to someone by email; that person
 * accepts it into a household they own. Either owner can stop it at any time.
 */
export function CombinedReportsSection() {
  const { current, memberships } = useHousehold()
  const { isOwner, canManage } = useRole()
  const hh = current!.household_id
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['household-shares', hh], queryFn: async () => unwrap<ShareItem[]>(await supabase.rpc('household_share_list', { p_household: hh })) })
  const offers = useQuery({ queryKey: ['share-offers'], queryFn: async () => unwrap<Offer[]>(await supabase.rpc('my_share_offers')) })
  const refresh = () => Promise.all([['household-shares'], ['share-offers'], ['incoming-shares'], ['report-rows'], ['activity']].map((k) => qc.invalidateQueries({ queryKey: k })))
  const ownedHouseholds = memberships.filter((m) => m.role === 'owner')

  const [email, setEmail] = useState('')
  const [ending, setEnding] = useState<ShareItem | null>(null)
  const offer = useMutation({
    mutationFn: async () => unwrap(await supabase.rpc('offer_household_share', { p_from: hh, p_email: email.trim() })),
    onSuccess: () => { toast.success(`Offer sent to ${email.trim()}. They’ll see it in Settings › Household when they sign in.`); setEmail(''); void refresh() },
    onError: (e) => toast.error(readableError(e)),
  })
  const accept = useMutation({
    mutationFn: async ({ id, to }: { id: string; to: string }) => unwrap(await supabase.rpc('accept_household_share', { p_id: id, p_to: to })),
    onSuccess: () => { toast.success('Accepted. Add it to a report with the Households filter.'); void refresh() },
    onError: (e) => toast.error(readableError(e)),
  })
  const decline = useMutation({
    mutationFn: async (id: string) => unwrap(await supabase.rpc('decline_household_share', { p_id: id })),
    onSuccess: () => { toast.success('Declined'); void refresh() },
    onError: (e) => toast.error(readableError(e)),
  })
  const end = useMutation({
    mutationFn: async (id: string) => unwrap(await supabase.rpc('end_household_share', { p_id: id })),
    onSuccess: () => { toast.success('Sharing stopped. It took effect right away.'); setEnding(null); void refresh() },
    onError: (e) => toast.error(readableError(e)),
  })

  const out = (list.data ?? []).filter((s) => s.direction === 'out')
  const incoming = (list.data ?? []).filter((s) => s.direction === 'in')
  if (!canManage && !(offers.data?.length) && !incoming.length) return null

  return (
    <Section title="Combined reports" description="Run reports that include another household’s data while each household stays separate. Nothing is shared until the data owner offers it and the other owner accepts. Either owner can stop it at any time.">
      <div className="grid max-w-2xl gap-5 text-sm">
        {(offers.data ?? []).length > 0 && (
          <div className="grid gap-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
            <h3 className="font-medium">Offers waiting for you</h3>
            {offers.data!.map((o) => <OfferRow key={o.id} offer={o} owned={ownedHouseholds.map((m) => ({ id: m.household_id, name: m.households.name }))} current={hh}
              busy={accept.isPending || decline.isPending} onAccept={(to) => accept.mutate({ id: o.id, to })} onDecline={() => decline.mutate(o.id)} />)}
          </div>
        )}

        <div className="grid gap-2">
          <h3 className="flex items-center gap-1.5 font-medium"><ArrowUpRight className="size-4" /> This household’s data shared with</h3>
          {out.length === 0 ? <p className="text-muted-foreground">Not shared with any household.</p> : (
            <ul className="divide-y rounded-md border">
              {out.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <span className="flex-1">{s.status === 'active' ? <><span className="font-medium">{s.other_name}</span> <span className="text-muted-foreground">({s.invite_email})</span></> : s.invite_email}</span>
                  <Badge variant={s.status === 'active' ? 'default' : 'secondary'}>{s.status === 'active' ? `Sharing since ${timeAgo(s.accepted_at!)}` : 'Waiting for them to accept'}</Badge>
                  {isOwner && <Button size="sm" variant="outline" onClick={() => setEnding(s)}>{s.status === 'active' ? 'Stop sharing' : 'Cancel offer'}</Button>}
                </li>
              ))}
            </ul>
          )}
          {isOwner ? (
            <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); offer.mutate() }}>
              <Input type="email" required className="w-72" placeholder="Other household owner’s email" aria-label="Other household owner’s email" value={email} onChange={(e) => setEmail(e.target.value)} />
              <Button type="submit" loading={offer.isPending} disabled={!email.trim()}><Link2 /> Offer to share</Button>
              <p className="basis-full text-xs text-muted-foreground">They can include this household’s transactions in their reports (read-only). They never see your PDFs, documents, or anything in a locked folder, and can’t change anything.</p>
            </form>
          ) : <p className="text-xs text-muted-foreground">Only the household owner can share its data.</p>}
        </div>

        <div className="grid gap-2">
          <h3 className="flex items-center gap-1.5 font-medium"><ArrowDownLeft className="size-4" /> Other households shared with this one</h3>
          {incoming.length === 0 ? <p className="text-muted-foreground">None yet.</p> : (
            <ul className="divide-y rounded-md border">
              {incoming.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <span className="flex-1 font-medium">{s.other_name}</span>
                  <span className="text-muted-foreground">since {timeAgo(s.accepted_at!)}</span>
                  {isOwner && <Button size="sm" variant="outline" onClick={() => setEnding(s)}>Stop receiving</Button>}
                </li>
              ))}
            </ul>
          )}
          {incoming.length > 0 && <p className="text-xs text-muted-foreground">In Reports, use the Households filter to add them. Owners, admins and viewers here can run those reports.</p>}
        </div>
      </div>

      <Dialog open={Boolean(ending)} onOpenChange={(o) => !o && setEnding(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{ending?.status === 'pending' ? 'Cancel this offer?' : 'Stop sharing?'}</DialogTitle>
            <DialogDescription>{ending?.status === 'pending' ? `${ending.invite_email} won’t be able to accept it.`
              : ending?.direction === 'out' ? `“${ending?.other_name}” will no longer see this household’s data in their reports, starting now.`
              : `This household will no longer see “${ending?.other_name}” data in reports, starting now.`} Both households see this in Activity.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEnding(null)}>Keep it</Button>
            <Button variant="destructive" loading={end.isPending} onClick={() => ending && end.mutate(ending.id)}>{ending?.status === 'pending' ? 'Cancel offer' : 'Stop sharing'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  )
}

function OfferRow({ offer, owned, current, busy, onAccept, onDecline }: {
  offer: Offer; owned: { id: string; name: string }[]; current: string; busy: boolean; onAccept: (to: string) => void; onDecline: () => void
}) {
  const choices = owned.filter((h) => h.id !== offer.from_household)
  const [to, setTo] = useState(choices.find((h) => h.id === current)?.id ?? choices[0]?.id ?? '')
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="flex-1"><span className="font-medium">{offer.offered_by ?? 'Someone'}</span> offered to share <span className="font-medium">“{offer.household_name}”</span></span>
      {choices.length === 0 ? <span className="text-xs text-muted-foreground">Create a household you own to accept it.</span> : <>
        <select className={selectCls} aria-label="Receive into" value={to} onChange={(e) => setTo(e.target.value)}>
          {choices.map((h) => <option key={h.id} value={h.id}>Into “{h.name}”</option>)}
        </select>
        <Button size="sm" disabled={!to || busy} onClick={() => onAccept(to)}>Accept</Button>
      </>}
      <Button size="sm" variant="ghost" disabled={busy} onClick={onDecline}>Decline</Button>
    </div>
  )
}
