import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { as, asCommit, asService, createUser, freshDatabase, type TestUser } from './db'

let pool: pg.Pool
let owner: TestUser, admin: TestUser, member: TestUser, member2: TestUser, viewer: TestUser, other: TestUser
let hh: string, hhB: string
const m: Record<string, string> = {}
const sha = (n: number) => n.toString(16).padStart(64, '0')

async function upload(u: TestUser, n: number, house = hh, ownerMember = m[u.email]) {
  const r = await asCommit(pool, u, async (c) => (await c.query('select * from public.begin_upload($1,$2,null,$3,1000,$4)', [house, ownerMember, `s${n}.pdf`, sha(n)])).rows[0])
  await asCommit(pool, u, (c) => c.query(`insert into storage.objects (bucket_id, name, owner, metadata) values ('statements', $1, $2, $3)`, [r.storage_path, u.id, { size: 1000 }]))
  await asCommit(pool, u, (c) => c.query('select public.finish_upload($1)', [r.statement_id]))
  return r.statement_id as string
}

const ROWS = [
  { date: '2026-01-02', amountCents: 175000, type: 'credit', descriptionRaw: 'United Silk Rd I DES:PAYROLL INDN: CO ID:9P70309385 CCD', description: 'United Silk Rd I · PAYROLL', merchant: 'United Silk Rd I', mcc: null },
  { date: '2026-01-05', amountCents: -2611, type: 'debit', descriptionRaw: 'CHECKCARD 0103 JOHN LUCAS PIZZA LEVITTOWN PA CKCD 5812', description: 'CHECKCARD 0103 JOHN LUCAS PIZZA LEVITTOWN PA', merchant: 'JOHN LUCAS PIZZA', mcc: '5812' },
  { date: '2026-01-06', amountCents: -2120, type: 'debit', descriptionRaw: 'CHECKCARD 0105 CURSOR, AI POWERED IDE CKCD 5734', description: 'CHECKCARD 0105 CURSOR', merchant: 'CURSOR, AI POWERED IDE', mcc: '5734' },
  { date: '2026-01-20', amountCents: -1000, type: 'fee', descriptionRaw: 'OVERDRAFT ITEM FEE FOR ACTIVITY OF 01-20', description: 'OVERDRAFT ITEM FEE FOR ACTIVITY OF 01-20', merchant: null, mcc: null },
  { date: '2026-01-21', amountCents: -3047, type: 'debit', descriptionRaw: 'CHECKCARD 0129 JOHN LUCAS PIZZA LEVITTOWN PA CKCD 5812', description: 'CHECKCARD 0129 JOHN LUCAS PIZZA', merchant: 'JOHN LUCAS PIZZA', mcc: '5812' },
]
const sum = ROWS.reduce((a, r) => a + r.amountCents, 0)
const result = (over: Record<string, unknown> = {}, rows = ROWS) => ({
  bank: 'bofa', accountType: 'checking', last4: '6998', periodStart: '2026-01-01', periodEnd: '2026-01-31', parser: 'bofa-v1',
  printed: { openingCents: 100000, closingCents: 100000 + sum }, leftovers: [], complete: true,
  checks: [{ id: 'balance', label: 'Opening + transactions = closing', ok: true, detail: '', suspects: [] }],
  transactions: rows.map((r, i) => ({ ...r, postedDate: r.date, section: 'S', group: null, sourcePage: 3, lineIds: [`3:${i}`], confidence: 1, checkNumber: null })),
  ...over,
})
const save = (st: string, r: unknown) => asService(pool, async (c) => (await c.query('select * from public.save_parse_result($1, $2)', [st, r])).rows[0])
const txns = (u: TestUser, st: string) => as(pool, u, async (c) => (await c.query('select t.*, c.key as cat from public.transactions t left join public.categories c on c.id = t.category_id where statement_id = $1 and deleted_at is null order by seq', [st])).rows)

beforeAll(async () => {
  pool = await freshDatabase('atax_txn_test')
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

describe('saving a parse', () => {
  it('a fully proven statement is done, with every row, an account and categories', async () => {
    const st = await upload(member, 1)
    const r = await save(st, result())
    expect(r).toMatchObject({ o_status: 'done', o_rows: 5, o_duplicates: 0 })
    const rows = await txns(member, st)
    expect(rows.map((x) => Number(x.amount_cents))).toEqual(ROWS.map((x) => x.amountCents))
    expect(rows.map((x) => x.cat)).toEqual(['income_wages', 'meals', 'software', 'bank_fees', 'meals'])
    expect(rows.map((x) => x.category_source)).toEqual(['default', 'mcc', 'mcc', 'default', 'mcc'])
    const s = (await pool.query('select * from public.statements where id = $1', [st])).rows[0]
    expect(s).toMatchObject({ status: 'done', txn_count: 5, complete: true, last4_hint: '6998' })
    const acct = (await pool.query('select * from public.accounts where id = $1', [s.account_id])).rows[0]
    expect(acct).toMatchObject({ bank: 'bofa', last4: '6998', kind: 'checking', owner_member_id: m[member.email] })
    const bal = await as(pool, member, async (c) => (await c.query('select * from public.statement_balance($1)', [st])).rows[0])
    expect(Number(bal.o_diff)).toBe(0)
  })

  it('a statement that isn’t fully proven goes to review and says which checks failed', async () => {
    const st = await upload(member, 2)
    const r = await save(st, result({ complete: false, checks: [{ id: 'daily_balances', label: 'Daily balances match', ok: false }] }, ROWS.slice(0, 4).map((x) => ({ ...x, date: x.date.replace('2026-01', '2026-02') }))))
    expect(r.o_status).toBe('needs_review')
    const s = (await pool.query('select status_reason from public.statements where id = $1', [st])).rows[0]
    expect(s.status_reason).toMatch(/Daily balances match/)
  })

  it('rows that already appear on another statement of the same account are marked as duplicates', async () => {
    const st = await upload(member, 3)
    const r = await save(st, result())
    expect(r).toMatchObject({ o_status: 'needs_review', o_duplicates: 5 })
    const rows = await txns(member, st)
    expect(rows.every((x) => x.duplicate_of)).toBe(true)
  })

  it('a statement read by the general reader always goes to review, even when it adds up', async () => {
    const st = await upload(member, 5)
    const r = await save(st, result({ parser: 'generic-v1', bank: 'unknown', last4: '5555' }))
    expect(r.o_status).toBe('needs_review')
    const s = (await pool.query('select status_reason from public.statements where id = $1', [st])).rows[0]
    expect(s.status_reason).toMatch(/general reader/)
  })

  it('a statement read by the AI reader always goes to review, even when it adds up', async () => {
    const st = await upload(member, 6)
    const r = await save(st, result({ parser: 'llm-v1', bank: 'unknown', last4: '6666' }))
    expect(r.o_status).toBe('needs_review')
    const s = (await pool.query('select status_reason from public.statements where id = $1', [st])).rows[0]
    expect(s.status_reason).toMatch(/AI reader.*add up/)
  })

  it('only the worker can save; people cannot write rows directly', async () => {
    const st = await upload(member, 4)
    await expect(asCommit(pool, owner, (c) => c.query('select public.save_parse_result($1, $2)', [st, result()]))).rejects.toThrow(/permission denied/)
    await expect(asCommit(pool, owner, (c) => c.query(`insert into public.transactions (household_id, statement_id, seq, txn_date, amount_cents, type, description_raw, description, fingerprint) values ($1,$2,1,'2026-01-01',1,'credit','x','x','x')`, [hh, st]))).rejects.toThrow(/permission denied/)
    await expect(asCommit(pool, owner, (c) => c.query(`update public.transactions set amount_cents = 1`))).rejects.toThrow(/permission denied/)
    await expect(asCommit(pool, owner, (c) => c.query(`delete from public.transactions`))).rejects.toThrow(/permission denied/)
  })
})

describe('who sees transactions', () => {
  let st: string
  beforeAll(async () => { st = await upload(member2, 10); await save(st, result({ last4: '1111' })) })
  it('the uploader, owners, admins and viewers see them; another member doesn’t (until folder sharing)', async () => {
    expect(await txns(member2, st)).toHaveLength(5)
    expect(await txns(owner, st)).toHaveLength(5)
    expect(await txns(admin, st)).toHaveLength(5)
    expect(await txns(member, st)).toHaveLength(0)
    expect(await txns(viewer, st)).toHaveLength(5)
  })
  it('another household sees nothing: rows, accounts, rules or custom categories', async () => {
    expect(await txns(other, st)).toHaveLength(0)
    const n = await as(pool, other, async (c) => ({
      t: (await c.query('select count(*)::int n from public.transactions')).rows[0].n,
      a: (await c.query('select count(*)::int n from public.accounts')).rows[0].n,
      r: (await c.query('select count(*)::int n from public.category_rules where household_id is not null')).rows[0].n,
    }))
    expect(n).toEqual({ t: 0, a: 0, r: 0 })
  })
  it('anonymous visitors see nothing at all', async () => {
    await expect(as(pool, null, (c) => c.query('select * from public.transactions'))).rejects.toThrow(/permission denied/)
  })
})

describe('fixing rows', () => {
  let st: string
  let ids: string[]
  beforeAll(async () => {
    st = await upload(member, 20)
    await save(st, result({ last4: '2222', complete: false }))
    ids = (await txns(member, st)).map((x) => x.id)
  })

  it('an edit keeps the parser’s original value and is logged', async () => {
    await asCommit(pool, member, (c) => c.query('select public.update_transaction($1, $2)', [ids[1], { amount_cents: -2600, description: 'Pizza' }]))
    const t = (await txns(member, st))[1]
    expect(Number(t.amount_cents)).toBe(-2600)
    expect(t.original).toMatchObject({ amount_cents: -2611, description: 'CHECKCARD 0103 JOHN LUCAS PIZZA LEVITTOWN PA' })
    const log = (await pool.query(`select * from public.activity_log where action = 'transaction.edited' and object_id = $1`, [ids[1]])).rows
    expect(log).toHaveLength(1)
    expect(log[0].before).toMatchObject({ amount_cents: -2611 })
    expect(log[0].after).toMatchObject({ amount_cents: -2600 })
  })

  it('rejects zero amounts, empty descriptions and unknown fields', async () => {
    await expect(asCommit(pool, member, (c) => c.query('select public.update_transaction($1, $2)', [ids[0], { amount_cents: 0 }]))).rejects.toThrow(/can’t be zero/)
    await expect(asCommit(pool, member, (c) => c.query('select public.update_transaction($1, $2)', [ids[0], { description: ' ' }]))).rejects.toThrow(/can’t be empty/)
    await expect(asCommit(pool, member, (c) => c.query('select public.update_transaction($1, $2)', [ids[0], { household_id: hhB }]))).rejects.toThrow(/Can’t change/)
  })

  it('viewers, other members and other households can’t edit', async () => {
    for (const u of [viewer, member2, other]) {
      await expect(asCommit(pool, u, (c) => c.query('select public.update_transaction($1, $2)', [ids[0], { notes: 'x' }]))).rejects.toThrow(/not found/)
      await expect(asCommit(pool, u, (c) => c.query(`select public.add_transaction($1, '2026-01-10', -100, 'x')`, [st]))).rejects.toThrow(/not found/)
    }
  })

  it('approval needs the rows to add up, or an owner/admin with a note', async () => {
    // the edit above left the statement 11 cents off
    await expect(asCommit(pool, member, (c) => c.query('select public.approve_statement($1)', [st]))).rejects.toThrow(/don’t add up/)
    await expect(asCommit(pool, admin, (c) => c.query('select public.approve_statement($1)', [st]))).rejects.toThrow(/Say why/)
    await asCommit(pool, member, (c) => c.query('select public.update_transaction($1, $2)', [ids[1], { amount_cents: -2611 }]))
    await asCommit(pool, member, (c) => c.query('select public.approve_statement($1)', [st]))
    const s = (await pool.query('select status, reviewed_by from public.statements where id = $1', [st])).rows[0]
    expect(s).toEqual({ status: 'done', reviewed_by: member.id })
  })

  it('a missed row can be added by hand, and removed again', async () => {
    const t = await asCommit(pool, member, async (c) => (await c.query(`select * from public.add_transaction($1, '2026-01-15', -999, 'Missed row')`, [st])).rows[0])
    expect(t).toMatchObject({ manual: true, type: 'debit', seq: 6 })
    const bal = await as(pool, member, async (c) => (await c.query('select * from public.statement_balance($1)', [st])).rows[0])
    expect(Number(bal.o_diff)).toBe(-999)
    await asCommit(pool, member, (c) => c.query('select public.remove_transaction($1)', [t.id]))
    expect(Number((await as(pool, member, async (c) => (await c.query('select * from public.statement_balance($1)', [st])).rows[0])).o_diff)).toBe(0)
    await expect(asCommit(pool, member, (c) => c.query(`select * from public.add_transaction($1, '2025-06-01', -1, 'x')`, [st]))).rejects.toThrow(/outside/)
  })

  it('a re-parse replaces parsed rows but keeps rows people added', async () => {
    await asCommit(pool, member, (c) => c.query(`select * from public.add_transaction($1, '2026-01-16', -500, 'Kept')`, [st]))
    await save(st, result({ last4: '2222' }))
    const rows = await as(pool, member, async (c) => (await c.query('select manual from public.transactions where statement_id = $1 and deleted_at is null', [st])).rows)
    expect(rows.filter((r) => r.manual)).toHaveLength(1)
    expect(rows.filter((r) => !r.manual)).toHaveLength(5)
  })
})

describe('categories and rules', () => {
  it('remembering a category applies it to every other row from that merchant, but never over a person’s choice', async () => {
    const st = await upload(owner, 30)
    await save(st, result({ last4: '3333' }))
    const rows = await txns(owner, st)
    const supplies = (await pool.query(`select id from public.categories where key = 'supplies'`)).rows[0].id
    const office = (await pool.query(`select id from public.categories where key = 'office'`)).rows[0].id
    const pizzaA = rows.find((r) => r.seq === 2)!, pizzaB = rows.find((r) => r.seq === 5)!
    await asCommit(pool, owner, (c) => c.query('select public.update_transaction($1, $2)', [pizzaB.id, { category_id: office }]))
    const n = await asCommit(pool, owner, async (c) => (await c.query('select public.categorize_transaction($1, $2, true) n', [pizzaA.id, supplies])).rows[0].n)
    const after = await txns(owner, st)
    expect(after.find((r) => r.seq === 2)).toMatchObject({ cat: 'supplies', category_source: 'user' })
    expect(after.find((r) => r.seq === 5)).toMatchObject({ cat: 'office', category_source: 'user' })
    expect(n).toBeGreaterThanOrEqual(0)
    // the rule now categorizes new statements too
    const st2 = await upload(owner, 31)
    await save(st2, result({ last4: '4444' }))
    expect((await txns(owner, st2)).filter((r) => r.merchant === 'JOHN LUCAS PIZZA').map((r) => [r.cat, r.category_source])).toEqual([['supplies', 'rule'], ['supplies', 'rule']])
    const log = (await pool.query(`select count(*)::int n from public.activity_log where object_type = 'category_rules' and household_id = $1`, [hh])).rows[0].n
    expect(log).toBe(1)
  })

  it('only owners and admins add categories; they stay inside the household', async () => {
    await expect(asCommit(pool, member, (c) => c.query(`select public.create_category($1, 'Mine', 'expense')`, [hh]))).rejects.toThrow(/Only owners and admins/)
    await asCommit(pool, admin, (c) => c.query(`select public.create_category($1, 'Truck parts', 'expense', '21')`, [hh]))
    expect(await as(pool, other, async (c) => (await c.query(`select count(*)::int n from public.categories where name = 'Truck parts'`)).rows[0].n)).toBe(0)
    expect(await as(pool, viewer, async (c) => (await c.query(`select count(*)::int n from public.categories where name = 'Truck parts'`)).rows[0].n)).toBe(1)
  })

  it('owners and admins rename and archive their own categories; built-in ones and viewers can’t', async () => {
    const id = (await pool.query(`select id from public.categories where household_id = $1 and name = 'Truck parts'`, [hh])).rows[0].id
    await expect(asCommit(pool, admin, (c) => c.query(`select public.create_category($1, 'truck PARTS', 'expense')`, [hh]))).rejects.toThrow(/already a category/)
    await expect(asCommit(pool, viewer, (c) => c.query(`select public.update_category($1, 'X', 'expense', null, false)`, [id]))).rejects.toThrow(/Only owners and admins/)
    const sys = (await pool.query(`select id from public.categories where household_id is null limit 1`)).rows[0].id
    await expect(asCommit(pool, owner, (c) => c.query(`select public.update_category($1, 'X', 'expense', null, false)`, [sys]))).rejects.toThrow(/Built-in/)
    await asCommit(pool, owner, (c) => c.query(`select public.update_category($1, 'Truck repairs', 'expense', '21', true)`, [id]))
    expect((await pool.query(`select name, archived from public.categories where id = $1`, [id])).rows[0]).toEqual({ name: 'Truck repairs', archived: true })
    // adding the same name again brings the archived one back instead of making a second
    const again = await asCommit(pool, admin, async (c) => (await c.query(`select public.create_category($1, 'Truck repairs', 'expense') id`, [hh])).rows[0].id)
    expect(again).toBe(id)
    expect((await pool.query(`select action from public.activity_log where object_id = $1 order by id`, [id])).rows.map((r) => r.action)).toEqual(['categories.created', 'categories.updated', 'categories.updated'])
  })
})
