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
  it('processes both real statements: pages stored, bank detected, honest status', async () => {
    const a = await upload('jan.pdf', new Uint8Array(readFileSync(join(fixtures, 'bofa-business-checking-2026-01.pdf'))))
    const b = await upload('feb.pdf', new Uint8Array(readFileSync(join(fixtures, 'bofa-business-checking-2026-02.pdf'))))
    const results = await drain(db, files, { worker: 'test', firstJob: a.job, budgetMs: 60_000 })
    expect(results.map((r) => r.status)).toEqual(['needs_review', 'needs_review'])
    const rows = (await pool.query('select id, status, page_count, bank_hint, status_reason from public.statements where id = any($1) order by file_name desc', [[a.id, b.id]])).rows
    expect(rows.map((r) => [r.page_count, r.bank_hint])).toEqual([[8, 'bofa'], [6, 'bofa']])
    expect(rows[0].status_reason).toMatch(/Read 8 pages of a Bank of America checking statement/)
    const pages = (await pool.query('select count(*)::int n from public.statement_pages where statement_id = $1', [a.id])).rows[0].n
    expect(pages).toBe(8)
    const jobs = (await pool.query('select state from public.parse_jobs where id = any($1)', [[a.job, b.job]])).rows
    expect(jobs.every((j) => j.state === 'done')).toBe(true)
    const log = (await pool.query(`select action, actor_label from public.activity_log where object_id = $1 order by id`, [a.id])).rows
    expect(log.map((l) => l.action)).toEqual(['statement.uploaded', 'statement.parsing', 'statement.needs_review'])
    expect(log[2].actor_label).toBe('System')
  })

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
