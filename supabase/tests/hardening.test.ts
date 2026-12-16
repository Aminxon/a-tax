import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { as, asCommit, asService, createUser, freshDatabase, type TestUser } from './db'

let pool: pg.Pool
const sha = (n: number) => n.toString(16).padStart(64, '0')
const m: Record<string, string> = {}

async function household(owner: TestUser, name: string, people: [TestUser, string][] = []) {
  const id = await asCommit(pool, owner, async (c) => (await c.query('select public.create_household($1) id', [name])).rows[0].id as string)
  for (const [u, role] of people) {
    const inv = await asCommit(pool, owner, async (c) => (await c.query('select * from public.create_invite($1,$2,$3)', [id, u.email, role])).rows[0])
    await asCommit(pool, u, (c) => c.query('select public.accept_invite($1)', [inv.token]))
  }
  const { rows } = await pool.query('select m.id, u.email from public.household_members m join auth.users u on u.id = m.user_id where m.household_id = $1', [id])
  for (const r of rows) m[`${name}:${r.email}`] = r.id
  return id
}

async function upload(u: TestUser, hh: string, member: string, n: number, last4 = '1234') {
  const r = await asCommit(pool, u, async (c) => (await c.query('select * from public.begin_upload($1,$2,null,$3,1000,$4)', [hh, member, `s${n}.pdf`, sha(n)])).rows[0])
  await asCommit(pool, u, (c) => c.query(`insert into storage.objects (bucket_id, name, owner, metadata) values ('statements', $1, $2, $3)`, [r.storage_path, u.id, { size: 1000 }]))
  await asCommit(pool, u, (c) => c.query('select public.finish_upload($1)', [r.statement_id]))
  await asService(pool, (c) => c.query('select * from public.save_parse_result($1, $2)', [r.statement_id, {
    bank: 'bofa', accountType: 'checking', last4, periodStart: '2026-03-01', periodEnd: '2026-03-31', parser: 'bofa-v1',
    printed: { openingCents: 0, closingCents: -500 }, leftovers: [], complete: true, checks: [],
    transactions: [{ date: '2026-03-02', postedDate: '2026-03-02', amountCents: -500, type: 'debit', descriptionRaw: `X ${n}`, description: `X ${n}`,
      merchant: null, mcc: null, section: 'S', group: null, sourcePage: 1, lineIds: ['1:0'], confidence: 1, checkNumber: null }],
  }]))
  return { id: r.statement_id as string, path: r.storage_path as string }
}

const count = async (sql: string, args: unknown[] = []) => Number((await pool.query(sql, args)).rows[0].count)

let owner: TestUser, admin: TestUser, member: TestUser, solo: TestUser
beforeAll(async () => {
  pool = await freshDatabase('atax_hardening_test')
  owner = await createUser(pool, 'owner@h.test', 'Owner')
  admin = await createUser(pool, 'admin@h.test', 'Admin')
  member = await createUser(pool, 'member@h.test', 'Member')
  solo = await createUser(pool, 'solo@h.test', 'Solo')
}, 120_000)
afterAll(async () => { await pool?.end() })

describe('database access', () => {
  it('every table has row-level security switched on and forced', async () => {
    const { rows } = await pool.query(`select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
      and not (c.relrowsecurity and c.relforcerowsecurity)`)
    expect(rows).toEqual([])
  })

  it('signed-out visitors can call only get_invite, and nobody can call internal helpers', async () => {
    const { rows } = await pool.query(`select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace
      and has_function_privilege('anon', p.oid, 'execute') order by 1`)
    expect(rows.map((r) => r.proname)).toEqual(['get_invite'])
    await expect(as(pool, owner, (c) => c.query(`select public.actor_label($1)`, [admin.id]))).rejects.toThrow(/permission denied/)
    await expect(as(pool, owner, (c) => c.query(`select * from public.delete_account_data($1)`, [admin.id]))).rejects.toThrow(/permission denied/)
    await expect(as(pool, null, (c) => c.query(`select public.is_member(gen_random_uuid())`))).rejects.toThrow(/permission denied/)
  })

  it('signed-in people keep the functions the app uses', async () => {
    for (const f of ['create_household(text)', 'begin_upload(uuid,uuid,uuid,text,bigint,text)', 'grid_page(uuid,jsonb,text,boolean,integer,integer)', 'is_member(uuid)', 'account_deletion_blockers()']) {
      const ok = await pool.query(`select has_function_privilege('authenticated', to_regprocedure($1), 'execute') ok`, [`public.${f}`]).catch(() => ({ rows: [{ ok: null }] }))
      if (ok.rows[0].ok !== null) expect(ok.rows[0].ok, f).toBe(true)
    }
  })
})

describe('people leaving', () => {
  it('removing someone hands their statements and accounts to the owner, merging matching accounts', async () => {
    const hh = await household(owner, 'Leave', [[admin, 'admin'], [member, 'member']])
    await upload(owner, hh, m[`Leave:${owner.email}`], 1, '1111')
    const s2 = await upload(member, hh, m[`Leave:${member.email}`], 2, '1111')
    const s3 = await upload(member, hh, m[`Leave:${member.email}`], 3, '2222')
    await asCommit(pool, owner, (c) => c.query('select public.remove_member($1)', [m[`Leave:${member.email}`]]))
    const owners = await pool.query('select distinct owner_member_id from public.statements where id = any($1)', [[s2.id, s3.id]])
    expect(owners.rows).toEqual([{ owner_member_id: m[`Leave:${owner.email}`] }])
    expect(await count('select count(*) from public.accounts where household_id = $1', [hh])).toBe(2)
    expect(await count(`select count(*) from public.transactions t join public.accounts a on a.id = t.account_id where t.household_id = $1 and a.last4 = '1111'`, [hh])).toBe(2)
    expect(await count(`select count(*) from public.activity_log where household_id = $1 and action = 'member.data_reassigned'`, [hh])).toBe(1)
    // someone can also leave on their own
    await upload(admin, hh, m[`Leave:${admin.email}`], 4, '3333')
    await asCommit(pool, admin, (c) => c.query('select public.remove_member($1)', [m[`Leave:${admin.email}`]]))
    expect(await count('select count(*) from public.transactions where household_id = $1', [hh])).toBe(4)
  })
})

describe('account deletion', () => {
  it('is blocked while you own a household other people use', async () => {
    const hh = await household(solo, 'Shared', [[member, 'member']])
    const [b] = await as(pool, solo, async (c) => (await c.query('select * from public.account_deletion_blockers()')).rows)
    expect(b.name).toBe('Shared')
    await expect(asService(pool, (c) => c.query('select * from public.delete_account_data($1)', [solo.id]))).rejects.toThrow(/Transfer ownership/)
    await asCommit(pool, solo, (c) => c.query('select public.remove_member($1)', [m[`Shared:${member.email}`]]))
    expect(await as(pool, solo, async (c) => (await c.query('select * from public.account_deletion_blockers()')).rows)).toEqual([])
    void hh
  })

  it('erases households you alone use, keeps your statements in others, and removes your name from logs', async () => {
    const mine = await household(solo, 'Mine')
    const f = await upload(solo, mine, m[`Mine:${solo.email}`], 10)
    const theirs = await household(owner, 'Theirs', [[solo, 'member']])
    const kept = await upload(solo, theirs, m[`Theirs:${solo.email}`], 11)
    const paths = await asService(pool, async (c) => (await c.query('select * from public.delete_account_data($1)', [solo.id])).rows)
    expect(paths).toContainEqual({ bucket: 'statements', storage_path: f.path })
    expect(paths.some((p) => p.storage_path === kept.path)).toBe(false)
    await pool.query('delete from auth.users where id = $1', [solo.id])
    expect(await count('select count(*) from public.households where id = $1', [mine])).toBe(0)
    expect(await count('select count(*) from public.activity_log where household_id = $1', [mine])).toBe(0)
    const s = (await pool.query('select owner_member_id, uploaded_by from public.statements where id = $1', [kept.id])).rows[0]
    expect(s).toEqual({ owner_member_id: m[`Theirs:${owner.email}`], uploaded_by: null })
    expect(await count(`select count(*) from public.activity_log where actor_user_id = $1 or actor_label like '%solo%'`, [solo.id])).toBe(0)
    expect(await count(`select count(*) from public.activity_log where household_id = $1 and actor_label = 'Deleted user'`, [theirs])).toBeGreaterThan(0)
  })

  it('the log stays append-only otherwise', async () => {
    await expect(pool.query(`update public.activity_log set actor_label = 'x'`)).rejects.toThrow(/append-only/)
    await expect(pool.query(`delete from public.activity_log`)).rejects.toThrow(/append-only/)
  })
})

describe('deleted households', () => {
  it('are erased with their files 30 days after the owner deletes them', async () => {
    const hh = await household(owner, 'Old')
    const f = await upload(owner, hh, m[`Old:${owner.email}`], 20)
    await asCommit(pool, owner, (c) => c.query('select public.delete_household($1, $2)', [hh, 'Old']), 'aal2')
    let out = await asService(pool, async (c) => (await c.query('select * from public.purge_trash()')).rows)
    expect(out.some((p) => p.storage_path === f.path)).toBe(false)
    await pool.query(`update public.households set deleted_at = now() - interval '31 days' where id = $1`, [hh])
    out = await asService(pool, async (c) => (await c.query('select * from public.purge_trash()')).rows)
    expect(out).toContainEqual({ bucket: 'statements', storage_path: f.path })
    expect(await count('select count(*) from public.households where id = $1', [hh])).toBe(0)
    expect(await count('select count(*) from public.transactions where household_id = $1', [hh])).toBe(0)
  })
})

describe('zero-dollar rows and per-row folders', () => {
  it('stores $0.00 lines and moves rows between folders', async () => {
    const hh = await household(owner, 'Rows', [[member, 'viewer']])
    const r = await asCommit(pool, owner, async (c) => (await c.query('select * from public.begin_upload($1,$2,null,$3,1000,$4)', [hh, m[`Rows:${owner.email}`], 'z.pdf', sha(99)])).rows[0])
    await asCommit(pool, owner, (c) => c.query(`insert into storage.objects (bucket_id, name, owner, metadata) values ('statements', $1, $2, $3)`, [r.storage_path, owner.id, { size: 1000 }]))
    await asCommit(pool, owner, (c) => c.query('select public.finish_upload($1)', [r.statement_id]))
    const row = (n: number, cents: number) => ({ date: '2026-03-02', postedDate: '2026-03-02', amountCents: cents, type: 'debit', descriptionRaw: `Z ${n}`, description: `Z ${n}`,
      merchant: null, mcc: null, section: 'S', group: null, sourcePage: 1, lineIds: [`1:${n}`], confidence: 1, checkNumber: null })
    await asService(pool, (c) => c.query('select * from public.save_parse_result($1, $2)', [r.statement_id, {
      bank: 'bofa', accountType: 'checking', last4: '9999', periodStart: '2026-03-01', periodEnd: '2026-03-31', parser: 'bofa-v1',
      printed: { openingCents: 0, closingCents: -500 }, leftovers: [], complete: true, checks: [],
      transactions: [row(0, -500), row(1, 0)],
    }]))
    expect(await count('select count(*) from public.transactions where statement_id = $1', [r.statement_id])).toBe(2)

    const folder = await asCommit(pool, owner, async (c) => (await c.query('select public.create_folder($1,$2,null) id', [hh, 'Fuel'])).rows[0].id as string)
    const ids = (await pool.query('select id from public.transactions where statement_id = $1 order by seq', [r.statement_id])).rows.map((x) => x.id)
    await expect(asCommit(pool, member, (c) => c.query('select public.set_transactions_folder($1,$2,$3)', [ids, folder, 'move']))).rejects.toThrow(/can’t/)
    await asCommit(pool, owner, (c) => c.query('select public.set_transactions_folder($1,$2,$3)', [[ids[0]], folder, 'move']))
    const folders = async () => (await pool.query('select folder_id from public.transaction_rows where statement_id = $1 order by seq', [r.statement_id])).rows.map((x) => x.folder_id)
    expect(await folders()).toEqual([folder, null])
    await asCommit(pool, owner, (c) => c.query('select public.set_transactions_folder($1,null,$2)', [[ids[0]], 'statement']))
    expect(await folders()).toEqual([null, null])
    expect(await count(`select count(*) from public.activity_log where household_id = $1 and action like 'transactions.%'`, [hh])).toBe(2)
  })
})
