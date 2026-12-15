import { createHash } from 'node:crypto'
import type pg from 'pg'
import { extractPdf, ExtractError } from '@a-tax/parser/extract'
import { detectStatement, BANKS } from '@a-tax/parser'

export interface FileStore { download(path: string): Promise<Uint8Array> }

export interface JobResult { jobId: string; statementId: string; status: 'needs_review' | 'done' | 'failed' | 'retry'; reason: string }

interface Job { id: string; statement_id: string; attempts: number; max_attempts: number }
interface Statement { id: string; storage_path: string; file_sha256: string; file_name: string }

/** Runs as the service role inside the given connection, the same as the Supabase API would. */
async function asService<T>(db: pg.ClientBase, fn: () => Promise<T>): Promise<T> {
  await db.query('begin')
  try {
    await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
    await db.query('set local role service_role')
    const out = await fn()
    await db.query('commit')
    return out
  } catch (e) {
    await db.query('rollback').catch(() => {})
    throw e
  }
}

export async function claim(db: pg.ClientBase, worker: string, jobId?: string): Promise<Job | null> {
  return asService(db, async () => (await db.query<Job>('select * from public.claim_parse_job($1, $2)', [worker, jobId ?? null])).rows[0] ?? null)
}

/**
 * Processes one claimed job: downloads the PDF, checks it is the exact file that was
 * uploaded, extracts positioned text from every page (account numbers masked), and
 * stores it. Transaction parsing plugs in here in Phase 3.
 */
export async function processJob(db: pg.ClientBase, files: FileStore, job: Job): Promise<JobResult> {
  const st = await asService(db, async () => {
    const s = (await db.query<Statement>('select id, storage_path, file_sha256, file_name from public.statements where id = $1 and deleted_at is null', [job.statement_id])).rows[0]
    if (s) await db.query(`update public.statements set status = 'parsing', status_reason = null where id = $1`, [s.id])
    return s
  })
  if (!st) {
    await asService(db, () => db.query('select public.finish_parse_job($1, true)', [job.id]))
    return { jobId: job.id, statementId: job.statement_id, status: 'done', reason: 'Statement was removed before processing' }
  }

  try {
    const bytes = await files.download(st.storage_path)
    const hash = createHash('sha256').update(bytes).digest('hex')
    if (hash !== st.file_sha256) throw new ExtractError('The stored file doesn’t match the one you uploaded. Upload it again.', true)

    const doc = await extractPdf(bytes)
    const scanned = doc.pages.filter((p) => !p.hasText).map((p) => p.pageNo)
    const det = detectStatement(doc.pages.slice(0, 2).map((p) => p.text).join('\n'))

    const reasons: string[] = []
    reasons.push(`Read ${doc.pageCount} page${doc.pageCount === 1 ? '' : 's'}${det.bankName ? ` of a ${det.bankName} ${det.type === 'unknown' ? '' : det.type.replace('_', ' ') + ' '}statement` : ''}.`)
    if (scanned.length) reasons.push(`Page${scanned.length > 1 ? 's' : ''} ${scanned.join(', ')} ${scanned.length > 1 ? 'are' : 'is'} scanned images and will be read with OCR.`)
    if (!det.bank) reasons.push(`The bank wasn’t recognized. Supported: ${Object.values(BANKS).map((b) => b.name).join(', ')}.`)
    reasons.push('Transaction parsing arrives in the next release; this statement will be processed then.')

    await asService(db, async () => {
      await db.query('delete from public.statement_pages where statement_id = $1', [st.id])
      for (const p of doc.pages) {
        await db.query(
          `insert into public.statement_pages (statement_id, page_no, width, height, has_text, text, items) values ($1,$2,$3,$4,$5,$6,$7)`,
          [st.id, p.pageNo, p.width, p.height, p.hasText, p.text, JSON.stringify(p.items)],
        )
      }
      await db.query(
        `update public.statements set page_count = $2, bank_hint = coalesce($3, bank_hint), last4_hint = coalesce($4, last4_hint),
                status = 'needs_review', status_reason = $5, parsed_at = now() where id = $1`,
        [st.id, doc.pageCount, det.bank, det.last4, reasons.join(' ')],
      )
      await db.query('select public.finish_parse_job($1, true)', [job.id])
    })
    return { jobId: job.id, statementId: st.id, status: 'needs_review', reason: reasons.join(' ') }
  } catch (e) {
    const permanent = e instanceof ExtractError && e.permanent
    const message = e instanceof ExtractError ? e.message : `Processing error: ${(e as Error).message}`
    await asService(db, async () => {
      if (permanent) await db.query('update public.parse_jobs set max_attempts = attempts where id = $1', [job.id])
      await db.query('select public.finish_parse_job($1, false, $2)', [job.id, message])
    })
    const failed = permanent || job.attempts >= job.max_attempts
    return { jobId: job.id, statementId: st.id, status: failed ? 'failed' : 'retry', reason: message }
  }
}

/** Claims and processes jobs until the queue is empty or the time budget runs out. */
export async function drain(db: pg.ClientBase, files: FileStore, opts: { worker: string; firstJob?: string; budgetMs: number }) {
  const started = Date.now()
  const results: JobResult[] = []
  let next = opts.firstJob
  while (Date.now() - started < opts.budgetMs) {
    let job = await claim(db, opts.worker, next)
    if (!job && next) job = await claim(db, opts.worker) // that job was taken: take any other
    next = undefined
    if (!job) break
    results.push(await processJob(db, files, job))
  }
  return results
}
