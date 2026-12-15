import type { Context } from '@netlify/functions'
import { drain } from '../../packages/worker/src/run'
import { anthropicClient } from '../../packages/parser/src/llm'
import { connect, storage } from '../lib/shared.ts'

/**
 * Background function (up to 15 minutes). Started by the browser right after an upload
 * finishes, and by the sweeper every minute while jobs are waiting. It only ever takes
 * jobs from the queue, so calling it extra times is harmless.
 */
export default async (req: Request, ctx: Context) => {
  let firstJob: string | undefined
  try {
    const body = await req.json()
    if (typeof body?.jobId === 'string' && /^[0-9a-f-]{36}$/i.test(body.jobId)) firstJob = body.jobId
  } catch { /* no body: just drain the queue */ }
  const db = await connect()
  try {
    const results = await drain(db, storage(), { worker: `netlify:${ctx.requestId}`, firstJob, budgetMs: 13 * 60_000, llm: anthropicClient() })
    console.log(JSON.stringify({ processed: results.length, results: results.map((r) => ({ job: r.jobId, status: r.status })) }))
  } catch (e) {
    console.error('worker crashed', e) // the sweeper requeues anything left running
  } finally {
    await db.end()
  }
}
