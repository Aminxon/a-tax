import type { Config } from '@netlify/functions'
import { connect, siteUrl } from '../lib/shared.ts'

/** Hourly: if any monthly report email is due, wake the background sender (which claims and sends them). */
export default async () => {
  const db = await connect()
  try {
    const due = Number((await db.query(`select count(*) from public.report_schedules where active and next_run_at <= now()`)).rows[0].count)
    if (due > 0) {
      const res = await fetch(`${siteUrl()}/.netlify/functions/report-email-background`, { method: 'POST', body: '{}' })
      console.log(JSON.stringify({ due, senderStarted: res.status }))
    }
  } finally {
    await db.end()
  }
}

export const config: Config = { schedule: '5 * * * *' }
