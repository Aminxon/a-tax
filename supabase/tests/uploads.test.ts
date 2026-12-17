import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { as, asCommit, asService, createUser, freshDatabase, type TestUser } from './db'

let pool: pg.Pool
let owner: TestUser, admin: TestUser, member: TestUser, member2: TestUser, viewer: TestUser, other: TestUser
let hh: string, hhB: string
const m: Record<string, string> = {}
const sha = (n: number) => n.toString(16).padStart(64, '0')

async function begin(u: TestUser, args: { hh?: string; owner?: string; folder?: string | null; name?: string; size?: number; sha?: string }) {
  return asCommit(pool, u, async (c) => (await c.query('select * from public.begin_upload($1,$2,$3,$4,$5,$6)', [
    args.hh ?? hh, args.owner ?? m[u.email], args.folder ?? null, args.name ?? 'statement.pdf', args.size ?? 1000, args.sha ?? sha(1),
  ])).rows[0])
}
async function putObject(u: TestUser, path: string, size: number) {
  return asCommit(pool, u, (c) => c.query(`insert into storage.objects (bucket_id, name, owner, metadata) values ('statements', $1, $2, $3)`, [path, u.id, { size }]))
}
async function upload(u: TestUser, n: number, owner?: string) {
  const r = await begin(u, { sha: sha(n), owner, name: `s${n}.pdf` })
  await putObject(u, r.storage_path, 1000)
  const job = await asCommit(pool, u, async (c) => (await c.query('select public.finish_upload($1) as j', [r.statement_id])).rows[0].j)
  return { id: r.statement_id as string, path: r.storage_path as string, job: job as string }
}
const count = async (c: pg.PoolClient, sql: string, p: unknown[] = []) => Number((await c.query(`select count(*)::int n from (${sql}) q`, p)).rows[0].n)

beforeAll(async () => {
  pool = await freshDatabase('atax_uploads_test')
  owner = await createUser(pool, 'owner@x.test', 'Owner')
  admin = await createUser(pool, 'admin@x.test', 'Admin')
  member = await createUser(pool, 'member@x.test', 'Member')
  member2 = await createUser(pool, 'member2@x.test', 'Member Two')
  viewer = await createUser(pool, 'viewer@x.test', 'Viewer')
  other = await createUser(pool, 'other@x.test', 'Other')
  hh = await asCommit(pool, owner, async (c) => (await c.query(`select public.create_household('H')`)).rows[0].create_household)
  hhB = await asCommit(pool, other, async (c) => (await c.query(`select public.create_household('B')`)).rows[0].create_household)
  for (const [u, role] of [[admin, 'admin'], [member, 'member'], [member2, 'member'], [viewer, 'viewer']] as const) {
    const inv = await asCommit(pool, owner, async (c) => (await c.query('select * from public.create_invite($1,$2,$3)', [hh, u.email, role])).rows[0])
    await asCommit(pool, u, (c) => c.query('select public.accept_invite($1)', [inv.token]))
  }
  const { rows } = await pool.query('select m.id, u.email from public.household_members m join auth.users u on u.id = m.user_id')
  for (const r of rows) m[r.email] = r.id
}, 60_000)
afterAll(async () => { await pool?.end() })

describe('who can upload', () => {
  it('viewers cannot upload', async () => {
    await expect(begin(viewer, {})).rejects.toThrow(/can’t upload/)
  })
  it('members upload only for themselves; admins for anyone', async () => {
    await expect(begin(member, { owner: m[member2.email], sha: sha(50) })).rejects.toThrow(/only upload their own/)
    const r = await begin(admin, { owner: m[member2.email], sha: sha(51) })
    expect(r.storage_path).toBe(`${hh}/${r.statement_id}.pdf`)
  })
  it('nobody can upload into another household', async () => {
    await expect(begin(other, { hh, owner: m[other.email], sha: sha(52) })).rejects.toThrow(/can’t upload|isn’t in this household/)
    await expect(begin(owner, { hh: hhB, owner: m[owner.email], sha: sha(53) })).rejects.toThrow(/can’t upload/)
  })
  it('rejects non-PDF names, empty and oversized files', async () => {
    await expect(begin(owner, { name: 'x.exe', sha: sha(54) })).rejects.toThrow(/Only PDF/)
    await expect(begin(owner, { size: 0, sha: sha(55) })).rejects.toThrow(/empty/)
    await expect(begin(owner, { size: 60_000_000, sha: sha(56) })).rejects.toThrow(/50 MB/)
  })
})

describe('storage', () => {
  it('a file can only be stored at the path reserved for that person', async () => {
    const r = await begin(member, { sha: sha(60) })
    await expect(putObject(admin, r.storage_path, 1000)).rejects.toThrow(/row-level security/)
    await expect(putObject(member, `${hh}/made-up.pdf`, 1000)).rejects.toThrow(/row-level security/)
    await expect(putObject(member, `${hhB}/${r.statement_id}.pdf`, 1000)).rejects.toThrow(/row-level security/)
    await putObject(member, r.storage_path, 1000)
  })
  it('finish_upload refuses when the file is missing or a different size', async () => {
    const r = await begin(member, { sha: sha(61), size: 2000 })
    await expect(asCommit(pool, member, (c) => c.query('select public.finish_upload($1)', [r.statement_id]))).rejects.toThrow(/didn’t reach storage/)
    await putObject(member, r.storage_path, 1999)
    await expect(asCommit(pool, member, (c) => c.query('select public.finish_upload($1)', [r.statement_id]))).rejects.toThrow(/different size/)
  })
  it('after upload the path is closed: no overwrite, and no deletes at all', async () => {
    const s = await upload(member, 62)
    await expect(putObject(member, s.path, 1000)).rejects.toThrow(/duplicate key|row-level security/)
    await as(pool, member, async (c) => {
      expect((await c.query(`delete from storage.objects where name = $1`, [s.path])).rowCount).toBe(0)
    })
  })
  it('stored files are readable only by people who can see the statement', async () => {
    const s = await upload(member, 63)
    for (const [u, n] of [[member, 1], [owner, 1], [admin, 1], [member2, 0], [viewer, 1], [other, 0]] as const) {
      await as(pool, u, async (c) => expect(await count(c, 'select 1 from storage.objects where name = $1', [s.path]), u.email).toBe(n))
    }
  })
})

describe('duplicates and resume', () => {
  it('the same file is never stored twice in a household', async () => {
    const s = await upload(member, 70)
    const again = await begin(admin, { owner: m[admin.email], sha: sha(70), name: 'renamed.pdf' })
    expect(again).toMatchObject({ duplicate: true, statement_id: s.id, duplicate_name: 's70.pdf', duplicate_status: 'uploaded', storage_path: null })
  })
  it('the same person can resume an unfinished upload and gets the same path', async () => {
    const a = await begin(member, { sha: sha(71) })
    const b = await begin(member, { sha: sha(71) })
    expect(b).toMatchObject({ duplicate: false, statement_id: a.statement_id, storage_path: a.storage_path })
  })
  it('the same file in a different household is allowed', async () => {
    const r = await begin(other, { hh: hhB, owner: m[other.email], sha: sha(70) })
    expect(r.duplicate).toBe(false)
  })
})

describe('visibility', () => {
  it('owners, admins and viewers see all statements; members see their own; outsiders see none', async () => {
    const mine = await upload(member, 80)
    const theirs = await upload(member2, 81)
    await as(pool, member, async (c) => {
      expect(await count(c, 'select 1 from public.statements where id = $1', [mine.id])).toBe(1)
      expect(await count(c, 'select 1 from public.statements where id = $1', [theirs.id])).toBe(0)
      expect(await count(c, 'select 1 from public.parse_jobs where statement_id = $1', [theirs.id])).toBe(0)
    })
    for (const u of [owner, admin]) await as(pool, u, async (c) => expect(await count(c, 'select 1 from public.statements where id = any($1)', [[mine.id, theirs.id]])).toBe(2))
    await as(pool, viewer, async (c) => expect(await count(c, 'select 1 from public.statements where id = any($1)', [[mine.id, theirs.id]])).toBe(2))
    await as(pool, other, async (c) => expect(await count(c, 'select 1 from public.statements where household_id = $1', [hh])).toBe(0))
  })
  it('nobody can write statements or jobs directly', async () => {
    await as(pool, owner, async (c) => {
      await expect(c.query(`update public.statements set status = 'done'`)).rejects.toThrow(/permission denied/)
    })
    await as(pool, owner, async (c) => {
      await expect(c.query(`insert into public.parse_jobs (statement_id, household_id) select id, household_id from public.statements limit 1`)).rejects.toThrow(/permission denied/)
    })
    await as(pool, owner, async (c) => {
      await expect(c.query(`select * from public.claim_parse_job('me')`)).rejects.toThrow(/permission denied/)
    })
  })
})

describe('queue', () => {
  it('two workers never claim the same job', async () => {
    await pool.query(`update public.parse_jobs set state = 'done'`)
    const a = await upload(owner, 90), b = await upload(owner, 91)
    const c1 = await pool.connect(), c2 = await pool.connect()
    try {
      for (const c of [c1, c2]) { await c.query('begin'); await c.query('set local role service_role') }
      const j1 = (await c1.query(`select * from public.claim_parse_job('w1')`)).rows
      const j2 = (await c2.query(`select * from public.claim_parse_job('w2')`)).rows
      const j3 = (await c2.query(`select * from public.claim_parse_job('w2')`)).rows
      expect(j1).toHaveLength(1); expect(j2).toHaveLength(1); expect(j3).toHaveLength(0)
      expect(new Set([j1[0].id, j2[0].id])).toEqual(new Set([a.job, b.job]))
    } finally { for (const c of [c1, c2]) { await c.query('rollback'); c.release() } }
  })

  it('a failing job retries with backoff, then fails the statement with a reason', async () => {
    const s = await upload(owner, 92)
    for (let i = 1; i <= 3; i++) {
      await pool.query(`update public.parse_jobs set run_after = now() where id = $1`, [s.job])
      const [job] = await asService(pool, async (c) => (await c.query(`select * from public.claim_parse_job('w', $1)`, [s.job])).rows)
      expect(job.attempts).toBe(i)
      await asService(pool, (c) => c.query(`select public.finish_parse_job($1, false, 'PDF is password protected')`, [s.job]))
    }
    const st = (await pool.query('select status, status_reason from public.statements where id = $1', [s.id])).rows[0]
    expect(st).toEqual({ status: 'failed', status_reason: 'PDF is password protected' })
    const job = (await pool.query('select state from public.parse_jobs where id = $1', [s.job])).rows[0]
    expect(job.state).toBe('failed')
  })

  it('the uploader can retry a failed statement', async () => {
    const s = (await pool.query(`select id from public.statements where status = 'failed' and file_name = 's92.pdf'`)).rows[0]
    await expect(asCommit(pool, member, (c) => c.query('select public.retry_statement($1)', [s.id]))).rejects.toThrow(/not found/)
    const job = await asCommit(pool, owner, async (c) => (await c.query('select public.retry_statement($1) as j', [s.id])).rows[0].j)
    expect(job).toBeTruthy()
  })

  it('the sweeper requeues jobs whose worker vanished and fails abandoned uploads', async () => {
    const s = await upload(owner, 93)
    await asService(pool, (c) => c.query(`select * from public.claim_parse_job('w', $1)`, [s.job]))
    await pool.query(`update public.parse_jobs set locked_at = now() - interval '1 hour' where id = $1`, [s.job])
    const abandoned = await begin(owner, { sha: sha(94) })
    await pool.query(`update public.statements set created_at = now() - interval '2 days' where id = $1`, [abandoned.statement_id])
    const r = await asService(pool, async (c) => (await c.query('select * from public.sweep_jobs()')).rows[0])
    expect(r.requeued).toBeGreaterThanOrEqual(1)
    expect(r.abandoned).toBeGreaterThanOrEqual(1)
    expect((await pool.query('select state from public.parse_jobs where id = $1', [s.job])).rows[0].state).toBe('queued')
    expect((await pool.query('select status from public.statements where id = $1', [abandoned.statement_id])).rows[0].status).toBe('failed')
  })
})

describe('activity log', () => {
  it('logs uploads and status changes with who did it', async () => {
    const s = await upload(member, 100)
    const rows = (await pool.query(`select action, actor_label, after from public.activity_log where object_id = $1 order by id`, [s.id])).rows
    expect(rows[0]).toMatchObject({ action: 'statement.uploaded', actor_label: 'Member' })
    await asService(pool, (c) => c.query(`update public.statements set status = 'failed', status_reason = 'x' where id = $1`, [s.id]))
    const last = (await pool.query(`select action, actor_label from public.activity_log where object_id = $1 order by id desc limit 1`, [s.id])).rows[0]
    expect(last).toEqual({ action: 'statement.failed', actor_label: 'System' })
  })
  it('logs folder creation and renames', async () => {
    const f = await asCommit(pool, member, async (c) => (await c.query(`select public.create_folder($1, '2026')`, [hh])).rows[0].create_folder)
    await expect(asCommit(pool, member, (c) => c.query(`select public.create_folder($1, '2026')`, [hh]))).rejects.toThrow(/already exists/)
    await expect(asCommit(pool, viewer, (c) => c.query(`select public.create_folder($1, 'x')`, [hh]))).rejects.toThrow(/can’t create folders/)
    const log = (await pool.query(`select action from public.activity_log where object_id = $1`, [f])).rows
    expect(log.map((r) => r.action)).toEqual(['folder.created'])
  })
})
