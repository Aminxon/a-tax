import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { Download, Filter, Undo2, ArrowRight, X } from 'lucide-react'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import { activityQuery, fetchActivityPage, useMembers, type ActivityFilters } from '@/lib/queries'
import { readableError } from '@/lib/errors'
import type { ActivityEntry, Role } from '@/lib/types'
import { useAuth } from '@/app/auth'
import { useHousehold, useRole } from '@/app/household'
import { cn, timeAgo } from '@/lib/utils'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { changes, describe, linkFor, OBJECT_TYPES, setActivityNames, toCsv } from './describe'
import { useAllCategories } from '@/features/settings/Categories'
import { useFolders } from '@/lib/statements'

const PAGE = 50
const ALL = '__all'

export function ActivityFeed() {
  const { current } = useHousehold()
  const { canManage } = useRole()
  const { session } = useAuth()
  const hh = current!.household_id
  const qc = useQueryClient()
  const cats = useAllCategories(hh)
  const folders = useFolders(hh)
  setActivityNames('category_id', new Map((cats.data ?? []).map((c) => [c.id, c.name])))
  setActivityNames('folder_id', new Map((folders.data ?? []).map((f) => [f.id, f.name])))
  const members = useMembers(hh)
  const [filters, setFilters] = useState<ActivityFilters>({})
  const [showFilters, setShowFilters] = useState(false)
  const key = useMemo(() => ['activity', hh, filters], [hh, filters])

  const feed = useInfiniteQuery({
    queryKey: key,
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => fetchActivityPage(hh, filters, pageParam, PAGE),
    getNextPageParam: (last) => (last.length === PAGE ? last[last.length - 1].id : undefined),
  })

  // Live updates: new rows are pushed by Supabase Realtime (RLS still applies).
  useEffect(() => {
    const channel = supabase.channel(`activity:${hh}:${crypto.randomUUID()}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'activity_log', filter: `household_id=eq.${hh}` }, (payload) => {
        const row = payload.new as ActivityEntry
        const f = filters
        if ((f.actor && row.actor_user_id !== f.actor) || (f.objectType && row.object_type !== f.objectType) || f.from || f.to) return
        qc.setQueryData<InfiniteData<ActivityEntry[]>>(key, (old) => {
          if (!old || old.pages[0]?.some((r) => r.id === row.id)) return old
          return { ...old, pages: [[row, ...old.pages[0]], ...old.pages.slice(1)] }
        })
        // things shown elsewhere may have changed too
        if (row.object_type === 'member' || row.object_type === 'invite') {
          void qc.invalidateQueries({ queryKey: ['members', hh] }); void qc.invalidateQueries({ queryKey: ['invites', hh] })
        }
      })
      .subscribe()
    return () => { void supabase.removeChannel(channel) }
  }, [hh, key, filters, qc])

  const exportCsv = useCallback(async () => {
    try {
      const all: ActivityEntry[] = []
      for (let from = 0; ; from += 1000) {
        const { data, error } = await activityQuery(hh, filters).range(from, from + 999)
        if (error) throw error
        all.push(...(data as ActivityEntry[]))
        if ((data ?? []).length < 1000) break
      }
      const blob = new Blob([toCsv(all)], { type: 'text/csv' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `activity-${current!.households.name.replace(/\W+/g, '-').toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`
      a.click()
      URL.revokeObjectURL(a.href)
      toast.success(`Exported ${all.length} entries`)
    } catch (e) { toast.error(readableError(e)) }
  }, [hh, filters, current])

  const rows = feed.data?.pages.flat() ?? []
  const activeFilters = Object.values(filters).filter(Boolean).length

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 border-b px-4 py-3">
        <h2 className="flex-1 text-sm font-semibold">Activity</h2>
        <span className="mr-1 inline-flex items-center gap-1.5 text-xs text-muted-foreground"><span className="size-1.5 rounded-full bg-success" />Live</span>
        <Button variant="ghost" size="icon" className={cn('size-8', activeFilters && 'text-brand')} aria-label="Filter activity" onClick={() => setShowFilters((s) => !s)}><Filter /></Button>
        <Button variant="ghost" size="icon" className="size-8" aria-label="Export activity to CSV" onClick={exportCsv}><Download /></Button>
      </div>
      {showFilters && (
        <div className="grid gap-2 border-b px-4 py-3">
          {canManage && (
            <Select value={filters.actor ?? ALL} onValueChange={(v) => setFilters({ ...filters, actor: v === ALL ? undefined : v })}>
              <SelectTrigger className="h-8" aria-label="Filter by person"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Everyone</SelectItem>
                {members.data?.map((m) => <SelectItem key={m.user_id} value={m.user_id}>{m.profile?.full_name || m.profile?.email}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <Select value={filters.objectType ?? ALL} onValueChange={(v) => setFilters({ ...filters, objectType: v === ALL ? undefined : v })}>
            <SelectTrigger className="h-8" aria-label="Filter by type"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All types</SelectItem>
              {OBJECT_TYPES.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <div className="grid grid-cols-2 gap-2">
            <Input type="date" className="h-8" aria-label="From date" value={filters.from ?? ''} onChange={(e) => setFilters({ ...filters, from: e.target.value || undefined })} />
            <Input type="date" className="h-8" aria-label="To date" value={filters.to ?? ''} onChange={(e) => setFilters({ ...filters, to: e.target.value || undefined })} />
          </div>
          {activeFilters > 0 && <Button variant="ghost" size="sm" onClick={() => setFilters({})}><X /> Clear filters</Button>}
        </div>
      )}
      <div className="flex-1 overflow-y-auto">
        {feed.isLoading && <div className="grid gap-3 p-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12" />)}</div>}
        {feed.error && <div className="p-4"><Alert variant="error">{readableError(feed.error)}</Alert></div>}
        {feed.data && rows.length === 0 && <p className="px-4 py-10 text-center text-sm text-muted-foreground">{activeFilters ? 'Nothing matches these filters.' : 'No activity yet. Changes appear here the moment they happen.'}</p>}
        <ol>
          {rows.map((e) => <ActivityItem key={e.id} entry={e} canUndo={canUndo(e, session?.user.id, canManage)} />)}
        </ol>
        {feed.hasNextPage && <div className="p-4"><Button variant="outline" size="sm" className="w-full" loading={feed.isFetchingNextPage} onClick={() => feed.fetchNextPage()}>Load older</Button></div>}
      </div>
    </div>
  )
}

function canUndo(e: ActivityEntry, me: string | undefined, canManage: boolean) {
  if (!e.before || e.actor_user_id !== me) return false
  if (Date.now() - new Date(e.created_at).getTime() > 7 * 86_400_000) return false
  if (e.action === 'profile.updated') return e.object_id === me && !('onboarded_at' in e.before)
  if (e.action === 'household.updated') return canManage && !('deleted_at' in e.before)
  if (e.action === 'member.role_changed') return canManage
  return false
}

function ActivityItem({ entry: e, canUndo }: { entry: ActivityEntry; canUndo: boolean }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const d = describe(e)
  const diff = changes(e)
  const href = linkFor(e)

  async function undo() {
    setBusy(true)
    const b = e.before ?? {}
    const pick = (keys: string[]) => Object.fromEntries(Object.entries(b).filter(([k]) => keys.includes(k)))
    const res = e.action === 'member.role_changed'
      ? await supabase.rpc('change_member_role', { p_member: e.object_id, p_role: b.role as Role })
      : e.action === 'profile.updated'
        ? await supabase.from('profiles').update(pick(['full_name', 'phone', 'timezone', 'currency'])).eq('id', e.object_id!)
        : await supabase.from('households').update(pick(['name', 'default_currency'])).eq('id', e.object_id!)
    setBusy(false)
    if (res.error) return toast.error(readableError(res.error))
    toast.success('Change undone. The undo is logged too.')
    void qc.invalidateQueries()
  }

  return (
    <li className="group flex gap-3 border-b px-4 py-3 last:border-0">
      <Avatar name={d.actor} className="size-7 text-[10px]" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="leading-snug"><span className="font-medium">{d.actor}</span> <span className="text-muted-foreground">{d.verb}</span>{d.object && <> <span className="font-medium">{d.object}</span></>}</p>
        {diff.length > 0 && (
          <ul className="mt-1.5 grid gap-1">
            {diff.map((c) => (
              <li key={c.key} className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                <span>{c.field}:</span>
                <span className="rounded bg-destructive/10 px-1 line-through decoration-destructive/40">{c.before}</span>
                <ArrowRight className="size-3" />
                <span className="rounded bg-success/10 px-1 text-foreground">{c.after}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-1 flex items-center gap-3 text-xs text-muted-foreground">
          <time dateTime={e.created_at} title={new Date(e.created_at).toLocaleString()}>{timeAgo(e.created_at)}</time>
          {href && <Link to={href} className="hover:text-foreground">Open</Link>}
          {canUndo && <button className="inline-flex items-center gap-1 hover:text-foreground disabled:opacity-50" disabled={busy} onClick={undo}><Undo2 className="size-3" /> Undo</button>}
        </div>
      </div>
    </li>
  )
}
