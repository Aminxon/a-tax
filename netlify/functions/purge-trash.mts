import type { Config } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import { connect, env } from '../lib/shared.ts'

/**
 * Daily: permanently removes anything in the trash for more than 30 days, PDFs and receipts
 * included. The rows are deleted in a transaction that only commits once Storage has removed
 * the files, so a failure leaves everything in the trash for tomorrow's run.
 */
export default async () => {
  const db = await connect()
  const supabase = createClient(process.env.SUPABASE_URL ?? env('VITE_SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
  try {
    await db.query('begin')
    await db.query('set local role service_role')
    const rows = (await db.query<{ bucket: string; storage_path: string }>('select * from public.purge_trash()')).rows
    for (const bucket of ['statements', 'receipts']) {
      const paths = rows.filter((r) => r.bucket === bucket).map((r) => r.storage_path)
      for (let i = 0; i < paths.length; i += 100) {
        const { error } = await supabase.storage.from(bucket).remove(paths.slice(i, i + 100))
        if (error) throw new Error(`Storage: ${error.message}`)
      }
    }
    await db.query('commit')
    console.log(JSON.stringify({ purged: rows.length }))
  } catch (e) {
    await db.query('rollback').catch(() => {})
    console.error('purge failed; will retry tomorrow', e)
  } finally {
    await db.end()
  }
}

export const config: Config = { schedule: '17 9 * * *' }
