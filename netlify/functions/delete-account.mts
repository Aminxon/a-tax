import type { Config } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import { connect, env } from '../lib/shared.ts'

/**
 * Deletes the signed-in person's account for good (POST, body {"confirm":"DELETE"}).
 * Refuses while they own a household other people still use. Households only they use are
 * erased with every PDF and receipt; statements they uploaded to other households stay there,
 * handed to that household's owner. People with two-step sign-in must have just used it.
 * Database changes commit only after Storage removed the files, then the login is deleted.
 */
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

export default async (req: Request) => {
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' })
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer /, '')
  if (!token) return json(401, { error: 'Sign in first' })
  let body: { confirm?: string }
  try { body = await req.json() } catch { return json(400, { error: 'Bad request' }) }
  if (body.confirm !== 'DELETE') return json(400, { error: 'Type DELETE to confirm' })

  const admin = createClient(process.env.SUPABASE_URL ?? env('VITE_SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
  const { data: { user }, error } = await admin.auth.getUser(token)
  if (error || !user) return json(401, { error: 'Sign in again' })
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { aal?: string }
  if ((user.factors ?? []).some((f) => f.status === 'verified') && claims.aal !== 'aal2') {
    return json(403, { error: 'Confirm with your authenticator app first' })
  }

  const db = await connect()
  try {
    await db.query('begin')
    await db.query('set local role service_role')
    const rows = (await db.query<{ bucket: string; storage_path: string }>('select * from public.delete_account_data($1)', [user.id])).rows
    for (const bucket of ['statements', 'receipts']) {
      const paths = rows.filter((r) => r.bucket === bucket).map((r) => r.storage_path)
      for (let i = 0; i < paths.length; i += 100) {
        const { error: e } = await admin.storage.from(bucket).remove(paths.slice(i, i + 100))
        if (e) throw new Error(`Storage: ${e.message}`)
      }
    }
    await db.query('commit')
  } catch (e) {
    await db.query('rollback').catch(() => {})
    const msg = e instanceof Error ? e.message : String(e)
    if (/Transfer ownership/.test(msg)) return json(409, { error: msg })
    console.error('delete-account failed', e)
    return json(500, { error: 'Could not delete your data. Nothing was removed; try again.' })
  } finally {
    await db.end()
  }
  const { error: delErr } = await admin.auth.admin.deleteUser(user.id)
  if (delErr) {
    console.error('deleteUser failed', delErr)
    return json(500, { error: 'Your data was deleted but the login was not. Try again to finish.' })
  }
  return json(200, { ok: true })
}

export const config: Config = { path: '/api/delete-account', rateLimit: { windowLimit: 5, windowSize: 60, aggregateBy: ['ip'] } }
