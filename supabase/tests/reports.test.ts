import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { as, asCommit, asService, createUser, freshDatabase, type TestUser } from './db'

let pool: pg.Pool
let owner: TestUser, admin: TestUser, member: TestUser, viewer: TestUser, other: TestUser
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
    { date: '2026-03-20', amountCents: -30000, type: 'transfer', descriptionRaw: `TRANSFER ${n} TO SAV`, description: `Transfer ${n}`, merchant: null, mcc: null },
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
const page = (u: TestUser, def: object, from: string | null = null, to: string | null = null) =>
  q<{ amount_cents: string; statement_id: string; type: string }>(u, 'select * from public.report_page($1, $2, $3, $4, 0, 1000)', [hh, def, from, to])
const newReport = (u: TestUser, name: string, def: object = {}, shared = false, folderId: string | null = null) =>
  asCommit(pool, u, async (c) => (await c.query('insert into public.reports (household_id, name, definition, shared, folder_id) values ($1,$2,$3,$4,$5) returning id', [hh, name, def, shared, folderId])).rows[0].id as string)

let year: string, taxes: string, sOwner: string, sMember: string, sOther: string

beforeAll(async () => {
  pool = await freshDatabase('atax_reports_test')
  owner = await createUser(pool, 'owner@r.test', 'Owner')
  admin = await createUser(pool, 'admin@r.test', 'Admin')
  member = await createUser(pool, 'member@r.test', 'Member')
  viewer = await createUser(pool, 'viewer@r.test', 'Viewer')
  other = await createUser(pool, 'other@r.test', 'Other')
  hh = await asCommit(pool, owner, async (c) => (await c.query(`select public.create_household('H')`)).rows[0].create_household)
  hhB = await asCommit(pool, other, async (c) => (await c.query(`select public.create_household('B')`)).rows[0].create_household)
  for (const [u, role] of [[admin, 'admin'], [member, 'member'], [viewer, 'viewer']] as const) {
    const inv = await asCommit(pool, owner, async (c) => (await c.query('select * from public.create_invite($1,$2,$3)', [hh, u.email, role])).rows[0])
    await asCommit(pool, u, (c) => c.query('select public.accept_invite($1)', [inv.token]))
  }
  const { rows } = await pool.query('select m.id, u.email from public.household_members m join auth.users u on u.id = m.user_id')
  for (const r of rows) m[r.email] = r.id
  year = await folder(owner, '2026')
  taxes = await folder(owner, 'Taxes', year)
  sOwner = await upload(owner, 1, taxes)
  sMember = await upload(member, 2)
  sOther = await upload(other, 3, null, hhB)
}, 120_000)
afterAll(async () => { await pool?.end() })

describe('report filters', () => {
  it('counts every matching row, leaves out transfers by default, and keeps them when asked', async () => {
    expect(await page(owner, {})).toHaveLength(6)
    expect(await page(owner, { includeTransfers: true })).toHaveLength(8)
    const [c] = await q<{ rows: string; total_cents: string }>(owner, 'select * from public.report_count($1, $2, null, null)', [hh, {}])
    expect(Number(c.rows)).toBe(6)
    expect(Number(c.total_cents)).toBe(2 * (50000 - 2611 - 12000))
  })

  it('filters by dates, money in or out, member, folder (with subfolders) and flags', async () => {
    expect(await page(owner, {}, '2026-03-01', '2026-03-31')).toHaveLength(4)
    expect((await page(owner, { flow: 'expenses' })).every((r) => Number(r.amount_cents) < 0)).toBe(true)
    expect(await page(owner, { flow: 'income' })).toHaveLength(2)
    expect((await page(owner, { members: [m[member.email]] })).every((r) => r.statement_id === sMember)).toBe(true)
    expect((await page(owner, { folders: [year] })).map((r) => r.statement_id)).toEqual([sOwner, sOwner, sOwner])
    expect(await page(owner, { folders: [year], subfolders: false })).toHaveLength(0)
    expect(await page(owner, { taxDeductible: true })).toHaveLength(0)
    expect(await page(owner, { folders: ['00000000-0000-0000-0000-00000000dead'] })).toHaveLength(0)
  })

  it('never shows rows the person can’t see, and never another household', async () => {
    expect((await page(member, {})).every((r) => r.statement_id === sMember)).toBe(true)
    expect((await page(viewer, {})).length).toBe((await page(owner, {})).length)
    expect((await q(owner, 'select * from public.report_page($1, $2, null, null, 0, 1000)', [hhB, {}]))).toHaveLength(0)
    expect((await page(owner, {})).some((r) => r.statement_id === sOther)).toBe(false)
  })

  it('leaves out duplicates from overlapping statements', async () => {
    const [t] = await q<{ id: string }>(owner, 'select id from public.transactions where statement_id = $1 order by seq limit 1', [sOwner])
    const [d] = await q<{ id: string }>(owner, 'select id from public.transactions where statement_id = $1 order by seq limit 1', [sMember])
    await pool.query('update public.transactions set duplicate_of = $1 where id = $2', [t.id, d.id])
    expect(await page(owner, {})).toHaveLength(5)
    await pool.query('update public.transactions set duplicate_of = null where id = $1', [d.id])
  })

  it('treats odd filter values as data, never as SQL', async () => {
    expect(await page(owner, { members: ["x'); drop table public.reports; --"], tags: ["a'b"], categories: ['{"x"}'] })).toHaveLength(0)
    await expect(page(owner, { flow: "x'; --" })).rejects.toThrow(/Unknown flow/)
    expect((await pool.query('select count(*) from public.reports')).rows[0].count).toBeDefined()
  })
})

describe('saved and shared reports', () => {
  it('members save their own reports but can’t share them; viewers open them but can’t save', async () => {
    const id = await newReport(member, 'My spending', { flow: 'expenses' })
    expect(await q(owner, 'select id from public.reports where id = $1', [id])).toHaveLength(1)
    expect(await q(admin, 'select id from public.reports where id = $1', [id])).toHaveLength(1)
    expect(await q(viewer, 'select id from public.reports where id = $1', [id])).toHaveLength(1)
    await expect(newReport(viewer, 'Viewer try', {})).rejects.toThrow(/row-level security/)
    await expect(run(viewer, 'update public.reports set name = $2 where id = $1 returning id', [id, 'x'])).resolves.toHaveLength(0)
    await expect(newReport(member, 'Shared try', {}, true)).rejects.toThrow(/row-level security/)
    await expect(run(member, 'update public.reports set shared = true where id = $1', [id])).rejects.toThrow(/row-level security/)
    await expect(newReport(viewer, 'Viewer report')).rejects.toThrow(/row-level security/)
    await expect(newReport(member, 'In owner folder', {}, false, taxes)).rejects.toThrow(/row-level security/)
  })

  it('a report an admin shares is visible to everyone in the household and runs with its saved filters', async () => {
    const id = await newReport(admin, 'Accountant view', { flow: 'expenses' }, true)
    expect(await q(viewer, 'select id from public.reports where id = $1', [id])).toHaveLength(1)
    expect(await q(other, 'select id from public.reports where id = $1', [id])).toHaveLength(0)
    const rows = await q<{ amount_cents: string }>(viewer, 'select * from public.shared_report_page($1, null, null, 0, 1000)', [id])
    expect(rows).toHaveLength(4)
    expect(rows.every((r) => Number(r.amount_cents) < 0)).toBe(true)
    const marchOnly = await q(viewer, `select * from public.shared_report_page($1, '2026-03-01', '2026-03-03', 0, 1000)`, [id])
    expect(marchOnly).toHaveLength(2)
    const [lk] = await q<{ shared_report_lookups: { household: string; members: unknown[] } }>(viewer, 'select public.shared_report_lookups($1)', [id])
    expect(lk.shared_report_lookups.household).toBe('H')
    await expect(q(other, 'select * from public.shared_report_page($1, null, null, 0, 10)', [id])).rejects.toThrow(/not found/)
    await expect(q(viewer, 'select public.report_lookups($1)', [hh])).rejects.toThrow(/permission denied/)
    // a viewer can't change what a shared report covers
    expect(await run(viewer, `update public.reports set definition = '{}' where id = $1 returning id`, [id])).toEqual([])
    expect(await run(member, `update public.reports set name = 'x' where id = $1 returning id`, [id])).toEqual([])
    expect((await q<{ definition: object }>(owner, 'select definition from public.reports where id = $1', [id]))[0].definition).toEqual({ flow: 'expenses' })
  })

  it('a shared report stops being shared when its creator is no longer an owner or admin', async () => {
    const id = await newReport(admin, 'Temp shared', {}, true)
    await pool.query(`update public.household_members set role = 'member' where id = $1`, [m[admin.email]])
    expect(await q(member, 'select id from public.reports where id = $1', [id])).toHaveLength(0)
    await expect(q(member, 'select * from public.shared_report_page($1, null, null, 0, 10)', [id])).rejects.toThrow(/not found/)
    await pool.query(`update public.household_members set role = 'admin' where id = $1`, [m[admin.email]])
  })

  it('runs and exports are logged, including who and in what format', async () => {
    const id = await newReport(owner, 'Year end', {})
    await run(owner, 'update public.reports set shared = true where id = $1', [id])
    await run(member, `select public.log_report_run($1, null, 'Quick look', 'csv', 4, '{"from":"2026-01-01"}')`, [hh])
    await run(owner, `select public.log_report_run($1, $2, 'Year end', 'xlsx', 6, '{}')`, [hh, id])
    await expect(run(other, `select public.log_report_run($1, null, 'x', 'csv', 1, '{}')`, [hh])).rejects.toThrow(/Not a member/)
    await expect(run(owner, `select public.log_report_run($1, null, 'x', 'email', 1, '{}')`, [hh])).rejects.toThrow(/Unknown format/)
    const log = await q<{ action: string; actor_label: string; after: { format: string } }>(owner, `select action, actor_label, after from public.activity_log where action like 'report.%' order by id`)
    expect(log.filter((l) => l.action === 'report.exported').map((l) => l.after.format)).toEqual(['csv', 'xlsx'])
    expect(log.map((l) => l.action)).toContain('report.created')
    expect(log.map((l) => l.action)).toContain('report.shared')
    // members see their own runs, not other people's
    expect((await q<{ report_name: string }>(member, 'select report_name from public.report_runs')).map((r) => r.report_name)).toEqual(['Quick look'])
  })
})

describe('monthly email schedules', () => {
  let rep: string
  it('only owners and admins schedule; addresses are checked; the next send date is set', async () => {
    rep = await newReport(admin, 'Monthly summary', { flow: 'expenses' })
    await expect(run(member, `insert into public.report_schedules (household_id, report_id, recipients) values ($1, $2, '{a@b.co}')`, [hh, rep])).rejects.toThrow(/row-level security/)
    await expect(run(admin, `insert into public.report_schedules (household_id, report_id, recipients) values ($1, $2, '{not-an-email}')`, [hh, rep])).rejects.toThrow(/isn’t a valid email/)
    await expect(run(admin, `insert into public.report_schedules (household_id, report_id, recipients) values ($1, $2, '{a@b.co}')`, [hhB, rep])).rejects.toThrow()
    const [s] = await run(admin, `insert into public.report_schedules (household_id, report_id, day_of_month, recipients) values ($1, $2, 3, '{CPA@Firm.com, cpa@firm.com }') returning *`, [hh, rep])
    expect(s.recipients).toEqual(['cpa@firm.com'])
    const next = new Date(s.next_run_at)
    expect(next.getUTCDate()).toBe(3)
    expect(next.getUTCHours()).toBe(13)
    expect(next.getTime()).toBeGreaterThan(Date.now())
    expect(await q(member, 'select * from public.report_schedules')).toHaveLength(0)
  })

  it('a due schedule is claimed once, moved to next month, and the send is logged', async () => {
    await pool.query(`update public.report_schedules set next_run_at = now() - interval '1 minute' where report_id = $1`, [rep])
    const claimed = await asService(pool, async (c) => (await c.query('select * from public.claim_due_schedules(10)')).rows)
    expect(claimed).toHaveLength(1)
    expect(new Date(claimed[0].next_run_at).getTime()).toBeGreaterThan(Date.now())
    expect(await asService(pool, async (c) => (await c.query('select * from public.claim_due_schedules(10)')).rows)).toHaveLength(0)
    await asService(pool, (c) => c.query(`select public.finish_schedule($1, true, null, 4, '2026-03-01', '2026-03-31')`, [claimed[0].id]))
    const [log] = await q<{ action: string; actor_label: string }>(owner, `select action, actor_label from public.activity_log where action = 'report.emailed'`)
    expect(log.actor_label).toBe('System')
    await expect(run(admin, 'select * from public.claim_due_schedules(10)')).rejects.toThrow(/permission denied/)
  })

  it('the email sender (service role) can read the report and all its rows', async () => {
    const rows = await asService(pool, async (c) => (await c.query(`select count(*) from public.grid_page($1, public.report_spec($1, (select definition from public.reports where id = $2), null, null), 0, 1000)`, [hh, rep])).rows)
    expect(Number(rows[0].count)).toBe(4)
  })

  it('the next send date rolls over months and years correctly', async () => {
    const [r] = (await pool.query(`select public.next_report_run(1, '2026-12-15T00:00Z') a, public.next_report_run(28, '2026-12-15T00:00Z') b, public.next_report_run(15, '2026-12-15T12:59Z') c`)).rows
    expect(new Date(r.a).toISOString()).toBe('2027-01-01T13:00:00.000Z')
    expect(new Date(r.b).toISOString()).toBe('2026-12-28T13:00:00.000Z')
    expect(new Date(r.c).toISOString()).toBe('2026-12-15T13:00:00.000Z')
  })
})

describe('read-only links', () => {
  let rep: string, token: string, linkId: string
  it('only owners and admins create links; the token is stored only as a hash', async () => {
    rep = await newReport(owner, 'For the accountant', { flow: 'expenses' })
    await expect(run(member, `select * from public.create_share_link($1, null, null, 7)`, [rep])).rejects.toThrow(/Only owners and admins/)
    await expect(run(owner, `select * from public.create_share_link($1, null, null, 400)`, [rep])).rejects.toThrow(/1 to 90 days/)
    const [l] = await run(owner, `select * from public.create_share_link($1, '2026-03-01', '2026-03-31', 7)`, [rep])
    token = l.token; linkId = l.link_id
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    const [stored] = (await pool.query('select token_hash from public.share_links where id = $1', [linkId])).rows
    expect(stored.token_hash).not.toBe(token)
  })

  it('the link shows the report’s rows for its dates, counts views, and can’t be used by the app’s users directly', async () => {
    const rows = await asService(pool, async (c) => (await c.query('select * from public.share_link_page($1, 0, 1000)', [token])).rows)
    expect(rows).toHaveLength(4)
    const [meta] = await asService(pool, async (c) => (await c.query('select * from public.resolve_share_link($1, true)', [token])).rows)
    expect(meta.report_name).toBe('For the accountant')
    expect((await pool.query('select view_count from public.share_links where id = $1', [linkId])).rows[0].view_count).toBe(1)
    await expect(q(owner, 'select * from public.share_link_page($1, 0, 10)', [token])).rejects.toThrow(/permission denied/)
    await expect(as(pool, null, (c) => c.query('select * from public.resolve_share_link($1, false)', [token]))).rejects.toThrow(/permission denied/)
    expect(await asService(pool, async (c) => (await c.query('select * from public.resolve_share_link($1, false)', ['0'.repeat(64)])).rows)).toHaveLength(0)
  })

  it('a revoked or expired link stops working at once', async () => {
    await expect(run(member, 'select public.revoke_share_link($1)', [linkId])).rejects.toThrow(/not found/)
    await run(admin, 'select public.revoke_share_link($1)', [linkId])
    await expect(asService(pool, (c) => c.query('select * from public.share_link_page($1, 0, 10)', [token]))).rejects.toThrow(/Link not found/)
    const [l2] = await run(owner, `select * from public.create_share_link($1, null, null, 1)`, [rep])
    await pool.query(`update public.share_links set expires_at = now() - interval '1 second' where id = $1`, [l2.link_id])
    expect(await asService(pool, async (c) => (await c.query('select * from public.resolve_share_link($1, false)', [l2.token])).rows)).toHaveLength(0)
    const acts = await q<{ action: string }>(owner, `select action from public.activity_log where action like 'report.link%' order by id`)
    expect(acts.map((a) => a.action)).toEqual(['report.link_created', 'report.link_viewed', 'report.link_revoked', 'report.link_created'])
  })
})

describe('reports in the trash', () => {
  it('deleting a report or its folder sends it to the trash, and it can be restored', async () => {
    const f = await folder(owner, 'Reports')
    const inFolder = await newReport(owner, 'Filed report', {}, false, f)
    const loose = await newReport(member, 'Loose report')
    await expect(run(viewer, 'select public.delete_report($1)', [loose])).rejects.toThrow(/not found/)
    await run(member, 'select public.delete_report($1)', [loose])
    expect(await q(member, 'select id from public.reports where id = $1', [loose])).toHaveLength(0)
    const trash = await q<{ kind: string; id: string; batch: string }>(member, 'select * from public.trash($1)', [hh])
    expect(trash.map((t) => t.kind)).toEqual(['report'])
    await run(member, 'select public.restore_from_trash($1, $2)', [hh, trash[0].batch])
    expect(await q(member, 'select id from public.reports where id = $1', [loose])).toHaveLength(1)

    await run(owner, 'select public.delete_folder($1)', [f])
    expect(await q(owner, 'select id from public.reports where id = $1', [inFolder])).toHaveLength(0)
    const [t] = (await q<{ kind: string; batch: string }>(owner, 'select * from public.trash($1)', [hh])).filter((x) => x.kind === 'folder')
    await run(owner, 'select public.restore_from_trash($1, $2)', [hh, t.batch])
    expect(await q(owner, 'select folder_id from public.reports where id = $1', [inFolder])).toEqual([{ folder_id: f }])
  })

  it('the daily purge removes reports trashed more than 30 days ago', async () => {
    const id = await newReport(owner, 'Old report')
    await run(owner, 'select public.delete_report($1)', [id])
    await pool.query(`update public.reports set deleted_at = now() - interval '31 days' where id = $1`, [id])
    await asService(pool, (c) => c.query('select * from public.purge_trash()'))
    expect((await pool.query('select id from public.reports where id = $1', [id])).rows).toHaveLength(0)
  })
})
