import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { asCommit, createUser, freshDatabase, type TestUser } from '../../../supabase/tests/db'
import { drain } from '../src/run'

const fixtures = join(import.meta.dirname, '../../../fixtures/bofa')
let pool: pg.Pool, db: pg.PoolClient, owner: TestUser, hh: string, member: string
const stored = new Map<string, Uint8Array>()
const files = { download: async (p: string) => { const b = stored.get(p); if (!b) throw new Error('Object not found'); return b } }

async function upload(name: string, bytes: Uint8Array, storedBytes = bytes) {
  const sha = createHash('sha256').update(bytes).digest('hex')
  const r = await asCommit(pool, owner, async (c) => (await c.query('select * from public.begin_upload($1,$2,null,$3,$4,$5)', [hh, member, name, bytes.length, sha])).rows[0])
  await asCommit(pool, owner, (c) => c.query(`insert into storage.objects (bucket_id, name, metadata) values ('statements', $1, $2)`, [r.storage_path, { size: bytes.length }]))
  stored.set(r.storage_path, storedBytes)
  const job = await asCommit(pool, owner, async (c) => (await c.query('select public.finish_upload($1) j', [r.statement_id])).rows[0].j)
  return { id: r.statement_id as string, job: job as string }
}

beforeAll(async () => {
  pool = await freshDatabase('atax_worker_test')
  owner = await createUser(pool, 'owner@w.test', 'Owner')
  hh = await asCommit(pool, owner, async (c) => (await c.query(`select public.create_household('W')`)).rows[0].create_household)
  member = (await pool.query('select id from public.household_members where user_id = $1', [owner.id])).rows[0].id
  db = await pool.connect()
}, 60_000)
afterAll(async () => { db?.release(); await pool?.end() })

describe('background worker', () => {
  it('reads every transaction on both real statements, proves them, and marks them done', async () => {
    const a = await upload('jan.pdf', new Uint8Array(readFileSync(join(fixtures, 'bofa-business-checking-2026-01.pdf'))))
    const b = await upload('feb.pdf', new Uint8Array(readFileSync(join(fixtures, 'bofa-business-checking-2026-02.pdf'))))
    const results = await drain(db, files, { worker: 'test', firstJob: a.job, budgetMs: 60_000 })
    expect(results.map((r) => r.status)).toEqual(['done', 'done'])
    const rows = (await pool.query('select id, status, page_count, bank_hint, txn_count, complete, status_reason, opening_cents, closing_cents, period_start::text from public.statements where id = any($1) order by file_name desc', [[a.id, b.id]])).rows
    expect(rows.map((r) => [r.page_count, r.bank_hint, r.txn_count, r.complete, r.period_start])).toEqual([[8, 'bofa', 75, true, '2026-01-01'], [6, 'bofa', 57, true, '2026-02-01']])
    expect(rows[0].status_reason).toBe('All 75 transactions read and proven against the bank’s own totals.')
    // what is stored adds up to the bank's own balances, to the cent
    for (const r of rows) {
      const sum = Number((await pool.query('select sum(amount_cents) s from public.transactions where statement_id = $1 and deleted_at is null', [r.id])).rows[0].s)
      expect(Number(r.opening_cents) + sum).toBe(Number(r.closing_cents))
    }
    // both months land in the same account; nothing is marked as a duplicate
    expect((await pool.query('select count(distinct account_id)::int n, count(duplicate_of)::int d from public.transactions')).rows[0]).toEqual({ n: 1, d: 0 })
    // most rows get a category straight away
    const cats = (await pool.query(`select count(*) filter (where category_id is not null)::int c, count(*)::int n from public.transactions`)).rows[0]
    expect(cats.n).toBe(132)
    expect(cats.c).toBeGreaterThan(66)
    const pages = (await pool.query('select count(*)::int n from public.statement_pages where statement_id = $1', [a.id])).rows[0].n
    expect(pages).toBe(8)
    const jobs = (await pool.query('select state from public.parse_jobs where id = any($1)', [[a.job, b.job]])).rows
    expect(jobs.every((j) => j.state === 'done')).toBe(true)
    const log = (await pool.query(`select action, actor_label from public.activity_log where object_id = $1 order by id`, [a.id])).rows
    expect(log.map((l) => l.action)).toEqual(['statement.uploaded', 'statement.parsing', 'statement.done'])
    expect(log[2].actor_label).toBe('System')
  })

  it('the same statement uploaded under a different file is caught as duplicate rows and sent to review', async () => {
    const real = new Uint8Array(readFileSync(join(fixtures, 'bofa-business-checking-2026-02.pdf')))
    const copy = new Uint8Array([...real, 10]) // different bytes, same content
    const s = await upload('feb-again.pdf', copy)
    const [r] = await drain(db, files, { worker: 'test', firstJob: s.job, budgetMs: 60_000 })
    expect(r.status).toBe('needs_review')
    expect(r.reason).toMatch(/57 also appear on another statement/)
  })

  it('reads a Chase credit card statement: proven, done, card payment and interest categorized', async () => {
    const s = await upload('chase.pdf', new Uint8Array(readFileSync(join(fixtures, '../chase/chase-credit-card-2026-11.pdf'))))
    // a statement a built-in reader proves never goes to the AI reader
    const llm = { readChunk: async () => { throw new Error('AI reader must not be called') } }
    const [r] = await drain(db, files, { worker: 'test', firstJob: s.job, budgetMs: 60_000, llm })
    expect(r.reason).toBe('All 2 transactions read and proven against the bank’s own totals.')
    expect(r.status).toBe('done')
    const rows = (await pool.query(`select t.amount_cents::int a, c.key from public.transactions t left join public.categories c on c.id = t.category_id where statement_id = $1 order by seq`, [s.id])).rows
    expect(rows).toEqual([{ a: 50000, key: 'card_payment' }, { a: -33527, key: 'interest_other' }])
    const acct = (await pool.query('select a.kind, a.bank, a.last4 from public.accounts a join public.statements s on s.account_id = a.id where s.id = $1', [s.id])).rows[0]
    expect(acct).toEqual({ kind: 'credit_card', bank: 'chase', last4: '6802' })
  })

  it('reads a scanned statement with OCR: every row proven against the balances, and always sent to review', async () => {
    await pool.query('delete from public.transactions') // keep the duplicate check out of this test
    const s = await upload('feb-scanned.pdf', new Uint8Array(readFileSync(join(fixtures, 'bofa-business-checking-2026-02-scanned.pdf'))))
    const [r] = await drain(db, files, { worker: 'test', firstJob: s.job, budgetMs: 600_000 })
    expect(r.status).toBe('needs_review')
    expect(r.reason).toMatch(/scanned/)
    const st = (await pool.query('select txn_count, opening_cents, closing_cents, checks from public.statements where id = $1', [s.id])).rows[0]
    expect(st.txn_count).toBe(57)
    // OCR can misread a printed figure (this scan reads one summary total wrong); the checks must say so
    // rather than pass. The rows themselves still match the opening, closing and every daily balance.
    const ok = Object.fromEntries((st.checks as { id: string; ok: boolean }[]).map((c) => [c.id, c.ok]))
    expect(ok).toMatchObject({ balance: true, daily_balances: true, section_totals: true, leftovers: true })
    const sum = Number((await pool.query('select sum(amount_cents) s from public.transactions where statement_id = $1', [s.id])).rows[0].s)
    expect(Number(st.opening_cents) + sum).toBe(Number(st.closing_cents))
    const ocr = (await pool.query('select count(*) filter (where ocr_used)::int n from public.statement_pages where statement_id = $1', [s.id])).rows[0].n
    expect(ocr).toBe(6)
  }, 600_000)

  it('fails right away, with a reason, when the stored file was altered', async () => {
    const real = new Uint8Array(readFileSync(join(fixtures, 'bofa-business-checking-2026-01.pdf')))
    const tampered = real.slice(); tampered[tampered.length - 10] ^= 1
    const s = await upload('tampered.pdf', new Uint8Array([...real, 1]), tampered)
    const [r] = await drain(db, files, { worker: 'test', firstJob: s.job, budgetMs: 60_000 })
    expect(r.status).toBe('failed')
    const st = (await pool.query('select status, status_reason from public.statements where id = $1', [s.id])).rows[0]
    expect(st).toEqual({ status: 'failed', status_reason: 'The stored file doesn’t match the one you uploaded. Upload it again.' })
  })

  it('fails right away on a file that is not a PDF, without retrying', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4 this is not really a pdf')
    const s = await upload('broken.pdf', bytes)
    const [r] = await drain(db, files, { worker: 'test', firstJob: s.job, budgetMs: 60_000 })
    expect(r.status).toBe('failed')
    expect(r.reason).toMatch(/readable PDF/)
    const job = (await pool.query('select state, attempts from public.parse_jobs where id = $1', [s.job])).rows[0]
    expect(job).toEqual({ state: 'failed', attempts: 1 })
  })

  it('retries temporary errors (storage hiccup) instead of failing', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4 retry case')
    const s = await upload('later.pdf', bytes)
    stored.delete((await pool.query('select storage_path from public.statements where id = $1', [s.id])).rows[0].storage_path)
    const [r] = await drain(db, files, { worker: 'test', firstJob: s.job, budgetMs: 60_000 })
    expect(r.status).toBe('retry')
    const st = (await pool.query('select status, status_reason from public.statements where id = $1', [s.id])).rows[0]
    expect(st.status).toBe('uploaded')
    expect(st.status_reason).toMatch(/^Retrying: Processing error: Object not found/)
  })
})
