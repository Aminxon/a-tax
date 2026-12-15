import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate'
import { supabase } from '@/lib/supabase'

/**
 * Everything a household has stored, for its owner: one zip with every table as JSON, every
 * transaction as CSV, and every original PDF and receipt. Built in the browser; files are
 * fetched with short-lived signed links, one at a time, so nothing passes through our servers.
 */
const TABLES = [
  'household_members', 'invites', 'folders', 'folder_grants', 'accounts', 'categories', 'category_rules',
  'statements', 'transactions', 'reports', 'report_runs', 'report_schedules', 'share_links', 'saved_views', 'activity_log',
] as const
const SECRET_KEYS = ['token_hash']
const PAGE = 1000

async function allRows(table: string, hh: string, onRows: (n: number) => void): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = []
  for (let from = 0; ; from += PAGE) {
    // categories include the built-in ones every household shares
    const q = supabase.from(table).select('*')
    const scoped = table === 'categories' ? q.or(`household_id.eq.${hh},household_id.is.null`) : q.eq('household_id', hh)
    const { data, error } = await scoped.order('id').range(from, from + PAGE - 1)
    if (error) throw new Error(`${table}: ${error.message}`)
    for (const r of data as Record<string, unknown>[]) { for (const k of SECRET_KEYS) delete r[k]; out.push(r) }
    onRows(data.length)
    if (data.length < PAGE) return out
  }
}

const risky = /^[=+\-@\t\r]/
function csv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return ''
  const cols = Object.keys(rows[0])
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return ''
    let s = typeof v === 'object' ? JSON.stringify(v) : String(v)
    if (typeof v === 'string' && risky.test(s)) s = `'${s}`
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n'
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120)

export interface ExportProgress { step: string; done: number; total: number }

export async function exportHousehold(hh: string, householdName: string, onProgress: (p: ExportProgress) => void): Promise<Blob> {
  const parts: BlobPart[] = []
  let failed: Error | null = null
  const zip = new Zip((err, chunk) => { if (err) failed = err; else parts.push(chunk.slice()) })
  const addText = (name: string, text: string) => { const f = new ZipDeflate(name, { level: 6 }); zip.add(f); f.push(strToU8(text), true) }

  const data: Record<string, Record<string, unknown>[]> = {}
  let rows = 0
  const { data: house, error } = await supabase.from('households').select('*').eq('id', hh).single()
  if (error) throw new Error(error.message)
  for (const [i, t] of TABLES.entries()) {
    onProgress({ step: `Reading ${t.replace(/_/g, ' ')}`, done: i, total: TABLES.length })
    data[t] = await allRows(t, hh, (n) => { rows += n })
  }
  const members = data.household_members.map((m) => m.user_id)
  const { data: profiles } = await supabase.from('profiles').select('id, email, full_name').in('id', members)

  addText('README.txt', [
    `A Tax export of "${householdName}", made ${new Date().toISOString()}.`,
    '',
    'data.json         every table, exactly as stored (invite and link secrets left out)',
    'transactions.csv  every transaction, one per line',
    'activity.csv      the household activity log',
    'statements/       the original PDFs, named <upload id>-<file name>',
    'receipts/         attached receipts',
    '',
    `${data.transactions.length} transactions, ${data.statements.length} statements, ${rows} rows in all.`,
  ].join('\r\n'))
  addText('data.json', JSON.stringify({ exported_at: new Date().toISOString(), household: house, profiles, ...data }, null, 1))
  addText('transactions.csv', csv(data.transactions))
  addText('activity.csv', csv(data.activity_log))

  const files: { bucket: string; path: string; name: string }[] = [
    ...data.statements.filter((s) => s.storage_path && s.status !== 'uploading').map((s) => ({
      bucket: 'statements', path: String(s.storage_path), name: `statements/${String(s.id).slice(0, 8)}-${safeName(String(s.file_name))}`,
    })),
    ...data.transactions.filter((t) => t.receipt_path).map((t) => ({
      bucket: 'receipts', path: String(t.receipt_path), name: `receipts/${String(t.id).slice(0, 8)}-${safeName(String(t.receipt_path).split('/').pop() ?? 'receipt')}`,
    })),
  ]
  const missing: string[] = []
  for (const [i, f] of files.entries()) {
    onProgress({ step: 'Adding PDFs and receipts', done: i, total: files.length })
    const { data: link, error: e } = await supabase.storage.from(f.bucket).createSignedUrl(f.path, 120)
    const res = e ? null : await fetch(link.signedUrl).catch(() => null)
    if (!res?.ok) { missing.push(f.name); continue }
    const entry = new ZipPassThrough(f.name)
    zip.add(entry)
    entry.push(new Uint8Array(await res.arrayBuffer()), true)
    if (failed) throw failed
  }
  if (missing.length) addText('MISSING_FILES.txt', `These files could not be downloaded:\r\n${missing.join('\r\n')}\r\n`)
  zip.end()
  if (failed) throw failed
  onProgress({ step: 'Done', done: files.length, total: files.length })
  return new Blob(parts, { type: 'application/zip' })
}
