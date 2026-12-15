import { createHash } from 'node:crypto'
import type pg from 'pg'
import { extractPdf, ExtractError } from '../../parser/src/extract'
import { ocrPages } from '../../parser/src/ocr'
import { detectStatement, BANKS, parseStatement, normalize, reconcile } from '../../parser/src/index'
import { parseWithLlm, type LlmClient } from '../../parser/src/llm'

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
 * stores it, then parses every transaction and proves the result against the
 * bank's own printed figures before saving it.
 */
export async function processJob(db: pg.ClientBase, files: FileStore, job: Job, llm?: LlmClient | null): Promise<JobResult> {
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
    // Scanned pages have no text layer: read them with OCR on this server, then parse as usual.
    const scanned = doc.pages.filter((p) => !p.hasText).map((p) => p.pageNo)
    if (scanned.length) {
      const read = await ocrPages(bytes, scanned)
      doc.pages = doc.pages.map((p) => read.find((r) => r.pageNo === p.pageNo) ?? p)
    }
    // a page still without text after OCR is blank (e.g. the back of a printed page)
    const ocrRead = doc.pages.filter((p) => p.ocrUsed && p.hasText).map((p) => p.pageNo)
    const unreadable = doc.pages.filter((p) => !p.hasText).map((p) => p.pageNo)
    const det = detectStatement(doc.pages.slice(0, 2).map((p) => p.text).join('\n'))
    let parsed = parseStatement(doc.pages)
    // Last resort: no bank parser knows this layout and the general reader couldn't prove its rows.
    // The AI reader sees masked text only, and its result always goes to review.
    let llmNote = ''
    const unproven = !parsed || (parsed.statement.parser.startsWith('generic') && !parsed.checks.find((c) => c.id === 'balance')?.ok)
    if (unproven && llm) {
      try {
        const st = await parseWithLlm(doc.pages, llm)
        const viaLlm = st && reconcile(st)
        const llmProven = viaLlm?.checks.find((c) => c.id === 'balance')?.ok
        if (viaLlm && (!parsed || llmProven)) parsed = viaLlm
      } catch (e) {
        llmNote = `The AI reader couldn’t help with this one (${(e as Error).message}).`
      }
    }

    // Nothing we can prove: keep the pages and say exactly why it needs a person.
    const reasons: string[] = []
    if (!parsed) {
      reasons.push(`Read ${doc.pageCount} page${doc.pageCount === 1 ? '' : 's'}${det.bankName ? ` of a ${det.bankName} ${det.type === 'unknown' ? '' : det.type.replace('_', ' ') + ' '}statement` : ''}.`)
      if (ocrRead.length) reasons.push(`Page${ocrRead.length > 1 ? 's' : ''} ${ocrRead.join(', ')} ${ocrRead.length > 1 ? 'were' : 'was'} scanned and read with OCR.`)
      if (unreadable.length) reasons.push(`No text was found on page${unreadable.length > 1 ? 's' : ''} ${unreadable.join(', ')}. If ${unreadable.length > 1 ? 'they aren’t' : 'it isn’t'} blank, upload a clearer copy.`)
      if (llmNote) reasons.push(llmNote)
      if (!det.bank) reasons.push(`The bank wasn’t recognized. Supported: ${Object.values(BANKS).map((b) => b.name).join(', ')}.`)
      else reasons.push(`Automatic reading for this ${det.bankName} layout arrives in a later release. No transactions were saved yet.`)
    }

    const outcome = await asService(db, async () => {
      await db.query('delete from public.statement_pages where statement_id = $1', [st.id])
      for (const p of doc.pages) {
        await db.query(
          `insert into public.statement_pages (statement_id, page_no, width, height, has_text, ocr_used, text, items) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [st.id, p.pageNo, p.width, p.height, p.hasText, Boolean(p.ocrUsed), p.text, JSON.stringify(p.items)],
        )
      }
      await db.query(`update public.statements set page_count = $2, bank_hint = coalesce($3, bank_hint), last4_hint = coalesce($4, last4_hint) where id = $1`,
        [st.id, doc.pageCount, det.bank, det.last4])
      let result: { status: 'needs_review' | 'done'; reason: string }
      if (parsed) {
        const s = parsed.statement
        const payload = {
          bank: s.bank, accountType: s.accountType, last4: s.last4 ?? det.last4, periodStart: s.periodStart, periodEnd: s.periodEnd,
          printed: s.printed, leftovers: s.leftovers, parser: s.parser, complete: parsed.complete, checks: parsed.checks, ocr: ocrRead.length > 0,
          transactions: s.transactions.map((t) => ({ ...t, ...normalize(t) })),
        }
        const r = (await db.query('select * from public.save_parse_result($1, $2)', [st.id, JSON.stringify(payload)])).rows[0]
        const reason = (await db.query('select status_reason from public.statements where id = $1', [st.id])).rows[0].status_reason as string
        result = { status: r.o_status, reason }
      } else {
        await db.query(`update public.statements set status = 'needs_review', status_reason = $2, parsed_at = now() where id = $1`, [st.id, reasons.join(' ')])
        result = { status: 'needs_review', reason: reasons.join(' ') }
      }
      await db.query('select public.finish_parse_job($1, true)', [job.id])
      return result
    })
    return { jobId: job.id, statementId: st.id, status: outcome.status, reason: outcome.reason }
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
export async function drain(db: pg.ClientBase, files: FileStore, opts: { worker: string; firstJob?: string; budgetMs: number; llm?: LlmClient | null }) {
  const started = Date.now()
  const results: JobResult[] = []
  let next = opts.firstJob
  while (Date.now() - started < opts.budgetMs) {
    let job = await claim(db, opts.worker, next)
    if (!job && next) job = await claim(db, opts.worker) // that job was taken: take any other
    next = undefined
    if (!job) break
    results.push(await processJob(db, files, job, opts.llm))
  }
  return results
}
