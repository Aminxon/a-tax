import type { Config } from '@netlify/functions'
import { connect } from '../lib/shared.ts'
import { lookups } from '../lib/reports.ts'

/**
 * Read-only report links (no sign-in). GET /api/share-report?token=…            → the report, its dates and names
 *                                       GET /api/share-report?token=…&offset=N   → 1,000 rows from N
 * The token is checked by the database on every call, so a revoked or expired link stops at once.
 * Never returns more than one page, so responses stay well under Netlify's 6 MB limit.
 */
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' },
})

export default async (req: Request) => {
  if (req.method !== 'GET') return json(405, { error: 'Method not allowed' })
  const url = new URL(req.url)
  const token = url.searchParams.get('token') ?? ''
  if (!/^[0-9a-f]{64}$/.test(token)) return json(404, { error: 'This link doesn’t work. Ask for a new one.' })
  const offsetRaw = url.searchParams.get('offset')
  const db = await connect()
  try {
    await db.query('begin')
    await db.query('set local role service_role')
    if (offsetRaw === null) {
      const link = (await db.query('select household_id, report_name, template, definition, date_from::text, date_to::text, expires_at from public.resolve_share_link($1, true)', [token])).rows[0]
      if (!link) { await db.query('rollback'); return json(404, { error: 'This link has expired or was turned off. Ask for a new one.' }) }
      const count = (await db.query('select rows from public.share_link_count($1)', [token])).rows[0]
      const lk = await lookups(db, link.household_id)
      await db.query('commit')
      return json(200, {
        name: link.report_name, template: link.template, definition: link.definition, from: link.date_from, to: link.date_to,
        expiresAt: link.expires_at, total: Number(count.rows), lookups: lk,
      })
    }
    const offset = Number(offsetRaw)
    if (!Number.isInteger(offset) || offset < 0) { await db.query('rollback'); return json(400, { error: 'Bad request' }) }
    const { rows } = await db.query('select row_to_json(p) r from public.share_link_page($1, $2, 1000) p', [token, offset])
    await db.query('commit')
    return json(200, { rows: rows.map((x) => x.r) })
  } catch (e) {
    await db.query('rollback').catch(() => {})
    if (String((e as Error).message).includes('Link not found')) return json(404, { error: 'This link has expired or was turned off. Ask for a new one.' })
    console.error('share-report failed', e)
    return json(500, { error: 'Something went wrong. Try again in a minute.' })
  } finally {
    await db.end()
  }
}

export const config: Config = {
  path: '/api/share-report',
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ['ip', 'domain'] },
}
