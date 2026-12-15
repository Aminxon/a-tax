import type { Config } from '@netlify/functions'
import { connect, siteUrl } from '../lib/shared.ts'

/** Every minute: requeue jobs whose worker died, fail abandoned uploads, and wake the worker if jobs wait. */
export default async () => {
  const db = await connect()
  try {
    await db.query('begin')
    await db.query('set local role service_role')
    const swept = (await db.query('select * from public.sweep_jobs()')).rows[0]
    const waiting = Number((await db.query(`select count(*) from public.parse_jobs where state = 'queued' and run_after <= now()`)).rows[0].count)
    await db.query('commit')
    if (waiting > 0) {
      const res = await fetch(`${siteUrl()}/.netlify/functions/parse-statement-background`, { method: 'POST', body: '{}' })
      console.log(JSON.stringify({ ...swept, waiting, workerStarted: res.status }))
    }
  } finally {
    await db.end()
  }
}

export const config: Config = { schedule: '* * * * *' }
