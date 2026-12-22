import { createContext, useCallback, useContext, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { readableError } from '@/lib/errors'
import { pool, precheck, sha256 } from '@/lib/upload/checks'
import { detectInBrowser } from '@/lib/upload/detect'
import { uploadStatement } from '@/lib/upload/tus'
import { startWorker } from '@/lib/statements'
import type { Picked } from '@/lib/upload/collect'
import type { Detection } from '@a-tax/parser'
import type { StatementStatus } from '@/lib/types'

export type RowStatus = 'checking' | 'waiting' | 'uploading' | 'finishing' | 'queued' | 'duplicate' | 'failed' | 'cancelled'
export interface Row {
  id: string
  name: string
  path: string
  size: number
  file: File
  status: RowStatus
  progress: number
  reason?: string
  sha?: string
  detection?: Detection | null
  memberId: string
  folderId: string | null
  suggested?: boolean
  statementId?: string
  existingStatus?: StatementStatus
}

interface Ctx {
  rows: Row[]
  add: (picked: Picked[], dest: { householdId: string; memberId: string; folderId: string | null; canAssignOthers: boolean }) => void
  setRow: (id: string, patch: Partial<Row>) => void
  retry: (ids: string[]) => void
  cancel: (id: string) => void
  clearFinished: () => void
  active: number
}

const UploadContext = createContext<Ctx | null>(null)
const CONCURRENCY = 4

export function UploadProvider({ children }: { children: React.ReactNode }) {
  const qc = useQueryClient()
  const [rows, setRows] = useState<Row[]>([])
  const rowsRef = useRef<Row[]>([])
  const controllers = useRef(new Map<string, AbortController>())
  const household = useRef<string>('')
  const canAssign = useRef(false)

  const setRow = useCallback((id: string, patch: Partial<Row>) => {
    rowsRef.current = rowsRef.current.map((r) => (r.id === id ? { ...r, ...patch } : r))
    setRows(rowsRef.current)
  }, [])
  const get = (id: string) => rowsRef.current.find((r) => r.id === id)!

  // Same account as an earlier upload? Suggest the same person. The folder is never changed:
  // the person picked where these files go, and overriding it sent uploads to an old folder.
  const suggest = useCallback(async (row: Row, det: Detection) => {
    if (!det.bank || !det.last4) return
    const { data } = await supabase.from('statements').select('owner_member_id')
      .eq('household_id', household.current).eq('bank_hint', det.bank).eq('last4_hint', det.last4)
      .order('created_at', { ascending: false }).limit(1)
    const prev = data?.[0]
    if (prev && !get(row.id).suggested && (canAssign.current || prev.owner_member_id === row.memberId)) {
      setRow(row.id, { memberId: prev.owner_member_id, suggested: true })
    }
  }, [setRow])

  const process = useCallback(async (id: string) => {
    const ctrl = new AbortController()
    controllers.current.set(id, ctrl)
    try {
      let row = get(id)
      if (row.status === 'cancelled') return
      setRow(id, { status: 'checking', reason: undefined, progress: 0 })
      const problem = await precheck(row.file)
      if (problem) return setRow(id, { status: 'failed', reason: problem })
      const sha = row.sha ?? await sha256(row.file)
      const twin = rowsRef.current.find((r) => r.id !== id && r.sha === sha && r.status !== 'failed' && r.status !== 'cancelled')
      if (twin) return setRow(id, { sha, status: 'duplicate', reason: `Same file as ${twin.path} in this batch` })
      const detection = row.detection !== undefined ? row.detection : await detectInBrowser(row.file)
      setRow(id, { sha, detection, status: 'waiting' })
      if (detection) await suggest(get(id), detection)
      row = get(id)
      if (ctrl.signal.aborted) return

      const { data, error } = await supabase.rpc('begin_upload', {
        p_household: household.current, p_owner_member: row.memberId, p_folder: row.folderId, p_file_name: row.name,
        p_size: row.size, p_sha256: sha, p_bank_hint: detection?.bank ?? null, p_last4_hint: detection?.last4 ?? null, p_page_count: null,
      })
      if (error) throw error
      const r = (data as { statement_id: string; storage_path: string | null; duplicate: boolean; duplicate_name: string | null; duplicate_status: StatementStatus | null }[])[0]
      if (r.duplicate) {
        return setRow(id, { status: 'duplicate', statementId: r.statement_id, existingStatus: r.duplicate_status ?? undefined,
          reason: `Already uploaded${r.duplicate_name && r.duplicate_name !== row.name ? ` as ${r.duplicate_name}` : ''}` })
      }
      setRow(id, { status: 'uploading', statementId: r.statement_id })
      await uploadStatement(row.file, r.storage_path!, (progress) => setRow(id, { progress }), ctrl.signal)
      setRow(id, { status: 'finishing', progress: 100 })
      const fin = await supabase.rpc('finish_upload', { p_statement: r.statement_id })
      if (fin.error) throw fin.error
      setRow(id, { status: 'queued' })
      void startWorker(fin.data as string)
    } catch (e) {
      if ((e as Error).name === 'AbortError') setRow(id, { status: 'cancelled', reason: 'Cancelled' })
      else setRow(id, { status: 'failed', reason: readableError(e) })
    } finally {
      controllers.current.delete(id)
    }
  }, [setRow, suggest])

  const run = useCallback((ids: string[]) => {
    void pool(ids, CONCURRENCY, process).then(() => {
      void qc.invalidateQueries({ queryKey: ['statements', household.current] })
      void qc.invalidateQueries({ queryKey: ['folders', household.current] })
    })
  }, [process, qc])

  const add: Ctx['add'] = useCallback((picked, dest) => {
    household.current = dest.householdId
    canAssign.current = dest.canAssignOthers
    const fresh: Row[] = picked.map((p) => ({
      id: crypto.randomUUID(), name: p.name?.trim() || p.file.name, path: p.path, size: p.file.size, file: p.file,
      status: 'waiting', progress: 0, memberId: dest.memberId, folderId: dest.folderId,
      ...(p.detection !== undefined ? { detection: p.detection } : {}),
    }))
    rowsRef.current = [...fresh, ...rowsRef.current]
    setRows(rowsRef.current)
    run(fresh.map((r) => r.id))
  }, [run])

  const retry = useCallback((ids: string[]) => run(ids), [run])
  const cancel = useCallback((id: string) => {
    const c = controllers.current.get(id)
    if (c) c.abort(); else setRow(id, { status: 'cancelled', reason: 'Cancelled' })
  }, [setRow])
  const clearFinished = useCallback(() => {
    rowsRef.current = rowsRef.current.filter((r) => !['queued', 'duplicate', 'cancelled'].includes(r.status))
    setRows(rowsRef.current)
  }, [])

  const active = rows.filter((r) => ['checking', 'waiting', 'uploading', 'finishing'].includes(r.status)).length
  return <UploadContext.Provider value={{ rows, add, setRow, retry, cancel, clearFinished, active }}>{children}</UploadContext.Provider>
}

export function useUploads() {
  const c = useContext(UploadContext)
  if (!c) throw new Error('useUploads must be inside UploadProvider')
  return c
}
