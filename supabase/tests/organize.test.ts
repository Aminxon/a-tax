import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { as, asCommit, asService, createUser, freshDatabase, type TestUser } from './db'

let pool: pg.Pool
let owner: TestUser, admin: TestUser, member: TestUser, member2: TestUser, viewer: TestUser, other: TestUser
let hh: string, hhB: string
const m: Record<string, string> = {}
const sha = (n: number) => n.toString(16).padStart(64, '0')

async function upload(u: TestUser, n: number, folder: string | null = null, house = hh) {
  const r = await asCommit(pool, u, async (c) => (await c.query('select * from public.begin_upload($1,$2,$3,$4,1000,$5)', [house, m[u.email], folder, `s${n}.pdf`, sha(n)])).rows[0])
  await asCommit(pool, u, (c) => c.query(`insert into storage.objects (bucket_id, name, owner, metadata) values ('statements', $1, $2, $3)`, [r.storage_path, u.id, { size: 1000 }]))
  await asCommit(pool, u, (c) => c.query('select public.finish_upload($1)', [r.statement_id]))
  const rows = [
    { date: '2026-03-02', amountCents: -2611, type: 'debit', descriptionRaw: `PIZZA ${n} CKCD 5812`, description: `Pizza ${n}`, merchant: 'JOHN LUCAS PIZZA', mcc: '5812' },
    { date: '2026-03-05', amountCents: -12000, type: 'debit', descriptionRaw: `OFFICE DEPOT ${n}`, description: `Office Depot ${n}`, merchant: 'OFFICE DEPOT', mcc: '5943' },
    { date: '2026-04-01', amountCents: 50000, type: 'credit', descriptionRaw: `PAYROLL ${n} DES:PAYROLL`, description: `Payroll ${n}`, merchant: null, mcc: null },
  ]
  const sum = rows.reduce((a, x) => a + x.amountCents, 0)
  await asService(pool, (c) => c.query('select * from public.save_parse_result($1, $2)', [r.statement_id, {
    bank: 'bofa', accountType: 'checking', last4: String(1000 + n), periodStart: '2026-03-01', periodEnd: '2026-04-30', parser: 'bofa-v1',
    printed: { openingCents: 0, closingCents: sum }, leftovers: [], complete: true, checks: [{ id: 'balance', label: 'b', ok: true, detail: '', suspects: [] }],
    transactions: rows.map((x, i) => ({ ...x, postedDate: x.date, section: 'S', group: null, sourcePage: 1, lineIds: [`1:${i}`], confidence: 1, checkNumber: null })),
  }]))
  return r.statement_id as string
}
const q = <T = Record<string, unknown>>(u: TestUser, sql: string, args: unknown[] = []) => as(pool, u, async (c) => (await c.query(sql, args)).rows as T[])
const run = (u: TestUser, sql: string, args: unknown[] = []) => asCommit(pool, u, async (c) => (await c.query(sql, args)).rows)
const folder = (u: TestUser, name: string, parent: string | null = null) =>
  asCommit(pool, u, async (c) => (await c.query('select public.create_folder($1,$2,$3) id', [hh, name, parent])).rows[0].id as string)
const txnIds = (u: TestUser, st: string) => q<{ id: string }>(u, 'select id from public.transactions where statement_id = $1 order by seq', [st]).then((r) => r.map((x) => x.id))

let taxes: string, business: string, receipts: string, privateF: string
let sOwner: string, sMember2: string, sPrivate: string

beforeAll(async () => {
  pool = await freshDatabase('atax_organize_test')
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
  // 2026 > Taxes > Business, made by the owner; Receipts made by member2; Private made by the owner
  const y = await folder(owner, '2026')
  taxes = await folder(owner, 'Taxes', y)
  business = await folder(owner, 'Business', taxes)
  privateF = await folder(owner, 'Private')
  receipts = await folder(member2, 'Receipts')
  sOwner = await upload(owner, 1, business)
  sMember2 = await upload(member2, 2, receipts)
  sPrivate = await upload(owner, 3, privateF)
}, 120_000)
afterAll(async () => { await pool?.end() })

describe('folder permissions', () => {
  it('without a grant, members see only their own statements and folders; viewers see everything', async () => {
    expect(await q(member, 'select id from public.statements')).toEqual([])
    expect((await q(viewer, 'select id from public.transactions')).length).toBe((await q(owner, 'select id from public.transactions')).length)
    expect((await q<{ name: string }>(member2, 'select name from public.folders')).map((f) => f.name)).toEqual(['Receipts'])
    expect((await q(viewer, 'select id from public.folders')).length).toBe((await q(owner, 'select id from public.folders')).length)
  })

  it('members can’t upload into, rename or share a folder they have no write access to', async () => {
    await expect(asCommit(pool, member, (c) => c.query('select * from public.begin_upload($1,$2,$3,$4,1000,$5)', [hh, m[member.email], taxes, 'x.pdf', sha(90)]))).rejects.toThrow(/can’t upload into that folder/)
    await expect(run(member, 'select public.rename_folder($1, $2)', [taxes, 'Mine'])).rejects.toThrow(/not found/i)
    await expect(run(member, `select public.share_folder($1, $2, null, 'read')`, [taxes, m[member.email]])).rejects.toThrow(/not found/i)
  })

  it('a read grant on a folder covers its subfolders, and shows the folders above by name only', async () => {
    await run(owner, `select public.share_folder($1, $2, null, 'read')`, [taxes, m[member.email]])
    expect((await q<{ id: string }>(member, 'select id from public.statements')).map((s) => s.id)).toEqual([sOwner])
    expect(await q(member, 'select id from public.transactions')).toHaveLength(3)
    expect((await q<{ name: string }>(member, 'select name from public.folders order by name')).map((f) => f.name)).toEqual(['2026', 'Business', 'Taxes'])
    // read means read: no edits, no uploads, no deletes
    const [t] = await txnIds(member, sOwner)
    await expect(run(member, `select public.update_transaction($1, '{"notes":"x"}')`, [t])).rejects.toThrow(/not found/i)
    await expect(run(member, 'select public.delete_statement($1)', [sOwner])).rejects.toThrow(/not found/i)
    await expect(run(member, 'select public.create_folder($1,$2,$3)', [hh, 'Sub', business])).rejects.toThrow(/can’t add folders/)
    expect(await q(member, 'select * from public.editable_statements($1)', [hh])).toEqual([])
  })

  it('a write grant lets a member edit rows and add subfolders; viewers can never get write', async () => {
    await run(owner, `select public.share_folder($1, $2, null, 'write')`, [taxes, m[member.email]])
    const [t] = await txnIds(member, sOwner)
    await run(member, `select public.update_transaction($1, '{"notes":"for the accountant"}')`, [t])
    await folder(member, 'Q1', business)
    expect((await q<{ editable_statements: string }>(member, 'select * from public.editable_statements($1)', [hh])).map((r) => r.editable_statements)).toEqual([sOwner])
    await expect(run(owner, `select public.share_folder($1, $2, null, 'write')`, [taxes, m[viewer.email]])).rejects.toThrow(/read-only/)
    await expect(run(owner, `select public.share_folder($1, null, 'viewer', 'write')`, [taxes])).rejects.toThrow(/read-only/)
  })

  it('a role grant reaches everyone with that role; viewers read and can’t change anything', async () => {
    await run(owner, `select public.share_folder($1, null, 'viewer', 'read')`, [taxes])
    expect((await q<{ id: string }>(viewer, 'select id from public.statements')).map((s) => s.id)).toContain(sOwner)
    const [t] = await txnIds(viewer, sOwner)
    await expect(run(viewer, `select public.update_transaction($1, '{"notes":"x"}')`, [t])).rejects.toThrow(/not found/i)
    await expect(run(viewer, 'select public.create_folder($1,$2,null)', [hh, 'V'])).rejects.toThrow(/can’t create folders/)
    expect(await q(viewer, 'select id from public.statements where id = $1', [sPrivate])).toHaveLength(1)
    await expect(run(viewer, `select public.update_transaction($1, '{"notes":"x"}')`, [(await txnIds(viewer, sPrivate))[0]])).rejects.toThrow(/not found/i)
  })

  it('members see the grants on folders they write to, and their own; not others', async () => {
    const forMember2 = await q(member2, 'select * from public.folder_grants')
    expect(forMember2).toEqual([])
    expect((await q(member, 'select * from public.folder_grants')).length).toBeGreaterThan(0)
  })

  it('sharing is logged, and members see activity on folders shared with them', async () => {
    const log = await q<{ action: string }>(owner, `select action from public.activity_log where action like 'folder.shar%' order by id`)
    expect(log.map((l) => l.action)).toContain('folder.shared')
    const seen = await q<{ object_label: string }>(member, `select object_label from public.activity_log where object_type = 'folder'`)
    expect(seen.map((x) => x.object_label)).toContain('Taxes')
    expect(seen.map((x) => x.object_label)).not.toContain('Private')
  })

  it('another household sees none of it', async () => {
    expect(await q(other, 'select id from public.folders where household_id = $1', [hh])).toEqual([])
    expect(await q(other, 'select id from public.folder_grants')).toEqual([])
    expect(await q(other, 'select id from public.transaction_rows where household_id = $1', [hh])).toEqual([])
    await expect(run(other, `select public.share_folder($1, $2, null, 'read')`, [taxes, m[other.email] ?? m[member.email]])).rejects.toThrow(/not found/i)
  })
})

describe('moving, renaming, copying', () => {
  it('renames and moves, but never into itself', async () => {
    const a = await folder(owner, 'A'); const b = await folder(owner, 'B', a)
    await run(owner, 'select public.rename_folder($1, $2)', [a, 'Alpha'])
    await expect(run(owner, 'select public.move_folder($1, $2)', [a, b])).rejects.toThrow(/inside itself/)
    await run(owner, 'select public.move_folder($1, null)', [b])
    expect((await q<{ parent_id: string | null }>(owner, 'select parent_id from public.folders where id = $1', [b]))[0].parent_id).toBeNull()
    const log = await q<{ action: string }>(owner, `select action from public.activity_log where object_id = any($1) order by id`, [[a, b]])
    expect(log.map((l) => l.action)).toEqual(expect.arrayContaining(['folder.renamed', 'folder.moved']))
  })

  it('copy brings the subfolders and sharing, not the statements', async () => {
    const copy = await asCommit(pool, owner, async (c) => (await c.query('select public.copy_folder($1, null, $2) id', [taxes, 'Taxes 2027'])).rows[0].id)
    const tree = await q<{ name: string }>(owner, `with recursive d as (select id, name from public.folders where id = $1 union all select f.id, f.name from public.folders f join d on f.parent_id = d.id) select name from d order by name`, [copy])
    expect(tree.map((x) => x.name)).toEqual(['Business', 'Q1', 'Taxes 2027'])
    expect(await q(owner, 'select id from public.statements where folder_id = any(select id from public.folders where id = $1)', [copy])).toEqual([])
    expect((await q(owner, 'select * from public.folder_grants where folder_id = $1', [copy])).length).toBe(2)
  })

  it('a statement moves only into a folder the person can write to', async () => {
    await expect(run(member2, 'select public.assign_statement($1, $2, $3)', [sMember2, m[member2.email], privateF])).rejects.toThrow(/can’t put statements/)
    await run(member, 'select public.assign_statement($1, $2, $3)', [sOwner, m[owner.email], taxes])
    expect((await q<{ folder_id: string }>(owner, 'select folder_id from public.statements where id = $1', [sOwner]))[0].folder_id).toBe(taxes)
  })
})

describe('trash', () => {
  it('deleting a folder trashes its subfolders and statements together, and restore brings back exactly those', async () => {
    const f = await folder(owner, 'Old'); const sub = await folder(owner, 'Older', f)
    const s = await upload(owner, 20, sub)
    await run(owner, 'select public.delete_folder($1)', [f])
    expect(await q(owner, 'select id from public.folders where id = any($1)', [[f, sub]])).toEqual([])
    expect(await q(owner, 'select id from public.transactions where statement_id = $1', [s])).toEqual([])
    const trash = await q<{ kind: string; name: string; items: number; batch: string }>(owner, 'select * from public.trash($1)', [hh])
    expect(trash).toEqual([expect.objectContaining({ kind: 'folder', name: 'Old', items: 1 })])
    await run(owner, 'select public.restore_from_trash($1, $2)', [hh, trash[0].batch])
    expect(await q(owner, 'select id from public.transactions where statement_id = $1', [s])).toHaveLength(3)
    expect(await q(owner, 'select * from public.trash($1)', [hh])).toEqual([])
  })

  it('members see and restore only what they deleted; they can’t delete what they can only read', async () => {
    const s = await upload(member2, 21)
    await run(member2, 'select public.delete_statement($1)', [s])
    expect((await q(member2, 'select * from public.trash($1)', [hh])).length).toBe(1)
    expect(await q(member, 'select * from public.trash($1)', [hh])).toEqual([])
    await expect(run(member, 'select public.restore_from_trash($1, $2)', [hh, (await q<{ batch: string }>(member2, 'select batch from public.trash($1)', [hh]))[0].batch])).rejects.toThrow(/Nothing to restore/)
    await expect(run(viewer, 'select public.delete_folder($1)', [taxes])).rejects.toThrow(/not found/i)
  })

  it('after 30 days the trash is purged for good, and the PDF paths come back for removal', async () => {
    const s = await upload(owner, 22)
    await run(owner, 'select public.delete_statement($1)', [s])
    await pool.query(`update public.statements set deleted_at = now() - interval '31 days' where id = $1`, [s])
    const paths = await asService(pool, async (c) => (await c.query('select * from public.purge_trash()')).rows)
    expect(paths).toEqual([{ bucket: 'statements', storage_path: `${hh}/${s}.pdf` }])
    expect((await pool.query('select count(*)::int n from public.transactions where statement_id = $1', [s])).rows[0].n).toBe(0)
    await expect(run(owner, 'select * from public.purge_trash()')).rejects.toThrow(/permission denied/)
  })
})

describe('editing rows', () => {
  it('tags, tax-deductible, business use and reimbursable are editable and logged', async () => {
    const [t] = await txnIds(owner, sPrivate)
    await run(owner, `select public.update_transaction($1, $2)`, [t, { tags: ['client A', ' client A ', 'travel'], tax_deductible: true, business_use: 'business', reimbursable: true }])
    const row = (await q<{ tags: string[]; tax_deductible: boolean; business_use: string }>(owner, 'select * from public.transactions where id = $1', [t]))[0]
    expect(row).toMatchObject({ tags: ['client A', 'travel'], tax_deductible: true, business_use: 'business' })
    const log = await q<{ after: Record<string, unknown> }>(owner, `select after from public.activity_log where object_id = $1 order by id desc limit 1`, [t])
    expect(log[0].after).toMatchObject({ tax_deductible: true, business_use: 'business', reimbursable: true })
    await expect(run(owner, `select public.update_transaction($1, '{"business_use":"fun"}')`, [t])).rejects.toThrow(/business or personal/)
  })

  it('bulk edit applies to every selected row or none', async () => {
    const ids = await txnIds(owner, sPrivate)
    const n = await asCommit(pool, owner, async (c) => (await c.query(`select public.bulk_update_transactions($1, $2) n`, [ids, { add_tags: ['2026'], reimbursable: false }])).rows[0].n)
    expect(n).toBe(3)
    const tags = await q<{ tags: string[] }>(owner, 'select tags from public.transactions where id = any($1) order by seq', [ids])
    expect(tags[0].tags).toEqual(['2026', 'client A', 'travel'])
    expect(tags[1].tags).toEqual(['2026'])
    // one row the person can't edit: nothing changes
    const [foreign] = await txnIds(owner, sMember2)
    await expect(run(member, `select public.bulk_update_transactions($1, '{"notes":"x"}')`, [[...ids.slice(0, 1), foreign]])).rejects.toThrow(/not found/i)
    await expect(run(owner, `select public.bulk_update_transactions($1, '{"amount_cents":5}')`, [ids])).rejects.toThrow(/Can’t bulk-change/)
  })

  it('a receipt can be attached only at its reserved path, by someone who can edit the row', async () => {
    const [t] = await txnIds(owner, sPrivate)
    const path = `${hh}/${t}/${crypto.randomUUID()}.jpg`
    await expect(asCommit(pool, member, (c) => c.query(`insert into storage.objects (bucket_id, name, owner) values ('receipts', $1, $2)`, [path, member.id]))).rejects.toThrow(/row-level security/)
    await asCommit(pool, owner, (c) => c.query(`insert into storage.objects (bucket_id, name, owner) values ('receipts', $1, $2)`, [path, owner.id]))
    await run(owner, 'select public.set_receipt($1, $2)', [t, path])
    expect((await q<{ action: string }>(owner, `select action from public.activity_log where object_id = $1 order by id desc limit 1`, [t]))[0].action).toBe('transaction.receipt_added')
    await expect(run(owner, 'select public.set_receipt($1, $2)', [t, `${hh}/${t}/${crypto.randomUUID()}.jpg`])).rejects.toThrow(/Upload the receipt first/)
    expect(await q(viewer, `select name from storage.objects where bucket_id = 'receipts'`)).toHaveLength(1)
    await expect(asCommit(pool, viewer, (c) => c.query(`insert into storage.objects (bucket_id, name, owner) values ('receipts', $1, $2)`, [`${hh}/${t}/${crypto.randomUUID()}.jpg`, viewer.id]))).rejects.toThrow(/row-level security/)
  })
})

describe('saved views', () => {
  it('private by default, shared with the household when asked, edited only by their creator', async () => {
    const [v] = await run(member, `insert into public.saved_views (household_id, user_id, name, layout) values ($1, $2, 'Meals', '{"filters":[]}') returning id`, [hh, member.id]) as { id: string }[]
    expect(await q(member2, 'select id from public.saved_views')).toEqual([])
    await run(member, 'update public.saved_views set shared = true where id = $1', [v.id])
    expect(await q(member2, 'select id from public.saved_views')).toHaveLength(1)
    expect(await q(other, 'select id from public.saved_views')).toEqual([])
    const upd = await run(member2, `update public.saved_views set name = 'Mine' where id = $1 returning id`, [v.id])
    expect(upd).toEqual([])
    await expect(run(member2, `insert into public.saved_views (household_id, user_id, name) values ($1, $2, 'x')`, [hh, member.id])).rejects.toThrow(/row-level security/)
  })

  it('anyone can pick a view they can see as their default, one per person', async () => {
    const [v] = await q<{ id: string }>(member2, 'select id from public.saved_views')
    await run(member2, 'select public.set_default_view($1, $2)', [hh, v.id])
    expect(await q(member2, 'select view_id from public.view_defaults')).toEqual([{ view_id: v.id }])
    expect(await q(member, 'select view_id from public.view_defaults')).toEqual([])
    await expect(run(viewer, 'select public.set_default_view($1, $2)', [hh, crypto.randomUUID()])).rejects.toThrow(/View not found/)
  })
})

describe('grid queries', () => {
  it('count, page, groups and stats run on the server and respect what each person may see', async () => {
    const all = await q<{ rows: string; total_cents: string }>(owner, `select * from public.grid_count($1, '{}')`, [hh])
    const mine = await q<{ rows: string }>(member2, `select * from public.grid_count($1, '{}')`, [hh])
    expect(Number(all[0].rows)).toBeGreaterThan(Number(mine[0].rows))
    expect(Number(mine[0].rows)).toBe(3)

    const spec = { filters: [{ col: 'amount', op: 'lte', value: 0 }], sort: [{ col: 'amount', desc: false }] }
    const page = await q<{ amount_cents: string }>(member2, 'select amount_cents from public.grid_page($1, $2, 0, 10)', [hh, spec])
    expect(page.map((r) => Number(r.amount_cents))).toEqual([-12000, -2611])

    const groups = await q<{ key: string; rows: string; total_cents: string }>(member2, `select * from public.grid_groups($1, '{}', 'month')`, [hh])
    expect(groups.map((g) => [g.key, Number(g.rows), Number(g.total_cents)])).toEqual([['2026-03', 2, -14611], ['2026-04', 1, 50000]])

    const stats = await q<Record<string, string>>(member2, `select * from public.grid_stats($1, '{}', array['amount','merchant','txn_date'])`, [hh])
    expect(stats[0]).toMatchObject({ col: 'amount', count: '3', sum: '35389', min: '-12000', max: '50000' })
    expect(stats[1]).toMatchObject({ col: 'merchant', filled: '2', distinct_count: '2' })
    expect(stats[2]).toMatchObject({ col: 'txn_date', min: '2026-03-02', max: '2026-04-01' })
  })

  it('search and filters can’t inject SQL', async () => {
    const r = await q(owner, `select * from public.grid_count($1, $2)`, [hh, { search: `'; drop table public.transactions; --` }])
    expect(Number((r[0] as { rows: string }).rows)).toBe(0)
    await expect(q(owner, `select * from public.grid_count($1, $2)`, [hh, { filters: [{ col: 'amount_cents; drop', op: 'eq', value: 1 }] }])).rejects.toThrow(/Unknown column/)
    await expect(q(owner, `select * from public.grid_page($1, $2, 0, 10)`, [hh, { sort: [{ col: '1; select 1', desc: true }] }])).rejects.toThrow(/Unknown column/)
    expect((await pool.query('select count(*)::int n from public.transactions')).rows[0].n).toBeGreaterThan(0)
  })

  it('another household’s id returns nothing, not an error that leaks', async () => {
    const r = await q<{ rows: string }>(owner, `select * from public.grid_count($1, '{}')`, [hhB])
    expect(Number(r[0].rows)).toBe(0)
  })
})

// The grid filters in the browser for smaller households and in the database for large ones.
// The same spec must give the same rows, order and totals either way.
import { columnStats, matches, sortRows, type GridRow, type GridSpec } from '../../apps/web/src/lib/grid'

describe('browser and database give the same answers', () => {
  const specs: GridSpec[] = [
    {},
    { search: 'pizza' },
    { filters: [{ col: 'amount', op: 'lte', value: -26.11 }], sort: [{ col: 'amount', desc: true }] },
    { filters: [{ col: 'month', op: 'eq', value: '2026-03' }, { col: 'merchant', op: 'contains', value: 'depot' }] },
    { filters: [{ col: 'tax_deductible', op: 'eq', value: true }] },
    { filters: [{ col: 'merchant', op: 'is_null' }], sort: [{ col: 'merchant', desc: false }] },
    { filters: [{ col: 'tags', op: 'has_tag', value: '2026' }] },
    { filters: [{ col: 'business_use', op: 'in', value: ['business'] }] },
    { filters: [{ col: 'category_id', op: 'not_in', value: ['00000000-0000-0000-0000-000000000000'] }], sort: [{ col: 'txn_date', desc: false }, { col: 'amount', desc: false }] },
    { filters: [{ col: 'txn_date', op: 'gte', value: '2026-03-05' }, { col: 'txn_date', op: 'lte', value: '2026-03-31' }] },
  ]
  it.each(specs.map((s) => [JSON.stringify(s), s] as const))('%s', async (_, spec) => {
    const all = (await q<GridRow>(owner, `select * from public.transaction_rows where household_id = $1`, [hh])).map((r) => ({ ...r, amount_cents: Number(r.amount_cents), txn_date: iso(r.txn_date), posted_date: r.posted_date && iso(r.posted_date) }))
    const browser = sortRows(all.filter((r) => matches(r, spec)), spec.sort)
    const db = await q<GridRow>(owner, 'select * from public.grid_page($1, $2, 0, 1000)', [hh, spec])
    expect(db.map((r) => r.id)).toEqual(browser.map((r) => r.id))
    const [s] = await q<Record<string, string>>(owner, `select * from public.grid_stats($1, $2, array['amount'])`, [hh, spec])
    const js = columnStats(browser, 'amount')
    expect([Number(s.count), Number(s.sum ?? 0), Number(s.distinct_count)]).toEqual([js.count, js.sum ?? 0, js.distinct])
  })
})
const iso = (d: unknown) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d))
