import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { as, asCommit, asService, createUser, freshDatabase, type TestUser } from './db'

// Folder passwords, the Documents library, the duplicate re-check and reports across households.
let pool: pg.Pool
let owner: TestUser, admin: TestUser, member: TestUser, viewer: TestUser, other: TestUser, outsider: TestUser
let hh: string, hhB: string
const m: Record<string, string> = {}
const sha = (n: number) => n.toString(16).padStart(64, '0')

const q = <T = Record<string, unknown>>(u: TestUser, sql: string, args: unknown[] = []) => as(pool, u, async (c) => (await c.query(sql, args)).rows as T[])
const run = (u: TestUser, sql: string, args: unknown[] = [], aal: 'aal1' | 'aal2' = 'aal1') => asCommit(pool, u, async (c) => (await c.query(sql, args)).rows, aal)
const folder = (u: TestUser, name: string) => run(u, 'select public.create_folder($1,$2,null) id', [hh, name]).then((r) => r[0].id as string)

async function upload(u: TestUser, n: number, folderId: string | null, last4: string, desc: string, house = hh) {
  const r = (await run(u, 'select * from public.begin_upload($1,$2,$3,$4,1000,$5)', [house, m[`${house}:${u.email}`], folderId, `s${n}.pdf`, sha(n)]))[0]
  await run(u, `insert into storage.objects (bucket_id, name, owner, metadata) values ('statements', $1, $2, $3)`, [r.storage_path, u.id, { size: 1000 }])
  await run(u, 'select public.finish_upload($1)', [r.statement_id])
  await asService(pool, (c) => c.query('select * from public.save_parse_result($1, $2)', [r.statement_id, {
    bank: 'bofa', accountType: 'checking', last4, periodStart: '2026-03-01', periodEnd: '2026-03-31', parser: 'bofa-v1',
    printed: { openingCents: 0, closingCents: -500 }, leftovers: [], complete: true, checks: [],
    transactions: [{ date: '2026-03-02', postedDate: '2026-03-02', amountCents: -500, type: 'debit', descriptionRaw: desc, description: desc,
      merchant: null, mcc: null, section: 'S', group: null, sourcePage: 1, lineIds: ['1:0'], confidence: 1, checkNumber: null }],
  }]))
  return r.statement_id as string
}

async function household(o: TestUser, name: string, people: [TestUser, string][]) {
  const id = (await run(o, 'select public.create_household($1) id', [name]))[0].id as string
  for (const [u, role] of people) {
    const inv = (await run(o, 'select * from public.create_invite($1,$2,$3)', [id, u.email, role]))[0]
    await run(u, 'select public.accept_invite($1)', [inv.token])
  }
  const { rows } = await pool.query('select m.id, u.email from public.household_members m join auth.users u on u.id = m.user_id where m.household_id = $1', [id])
  for (const r of rows) m[`${id}:${r.email}`] = r.id
  return id
}

let locked: string, open: string, sLocked: string, sOpen: string

beforeAll(async () => {
  pool = await freshDatabase('atax_round4_test')
  owner = await createUser(pool, 'owner@x.test', 'Owner')
  admin = await createUser(pool, 'admin@x.test', 'Admin')
  member = await createUser(pool, 'member@x.test', 'Member')
  viewer = await createUser(pool, 'viewer@x.test', 'Viewer')
  other = await createUser(pool, 'other@x.test', 'Other')
  outsider = await createUser(pool, 'outsider@x.test', 'Outsider')
  hh = await household(owner, 'H', [[admin, 'admin'], [member, 'member'], [viewer, 'viewer']])
  hhB = await household(other, 'B', [])
  locked = await folder(owner, 'Private')
  open = await folder(owner, 'Open')
  sLocked = await upload(owner, 1, locked, '1111', 'SECRET')
  sOpen = await upload(owner, 2, open, '2222', 'PUBLIC')
}, 120_000)
afterAll(async () => { await pool?.end() })

describe('folder passwords', () => {
  it('only owners and admins can lock, and the password must be 6+ characters', async () => {
    await expect(run(member, 'select public.lock_folder($1,$2,null)', [locked, 'secret1'])).rejects.toThrow(/owners and admins/)
    await expect(run(viewer, 'select public.lock_folder($1,$2,null)', [locked, 'secret1'])).rejects.toThrow(/owners and admins/)
    await expect(run(owner, 'select public.lock_folder($1,$2,null)', [locked, 'abc'])).rejects.toThrow(/at least 6/)
    await run(owner, 'select public.lock_folder($1,$2,$3)', [locked, 'secret1', 'pet name'])
    await expect(run(admin, 'select public.lock_folder($1,$2,null)', [locked, 'other1'])).rejects.toThrow(/already locked/)
  })

  it('the hash can never be read, only the hint', async () => {
    await expect(q(owner, 'select pass_hash from public.folder_locks')).rejects.toThrow(/permission denied/)
    expect(await q(viewer, 'select hint from public.folder_locks')).toEqual([{ hint: 'pet name' }])
    expect(await q(outsider, 'select hint from public.folder_locks')).toEqual([])
  })

  it('hides statements and rows inside the folder from everyone until they unlock (the locker stays in)', async () => {
    expect((await q(owner, 'select id from public.statements where id = $1', [sLocked])).length).toBe(1)
    for (const u of [admin, viewer]) {
      expect(await q(u, 'select id from public.statements where id = $1', [sLocked])).toEqual([])
      expect(await q(u, 'select id from public.transactions where statement_id = $1', [sLocked])).toEqual([])
      expect((await q(u, 'select id from public.statements where id = $1', [sOpen])).length).toBe(1)
    }
    // the folder itself still shows, so people know it's there
    expect((await q(viewer, 'select id from public.folders where id = $1', [locked])).length).toBe(1)
  })

  it('a wrong password returns false and is logged; the right one opens it for that person only', async () => {
    expect((await run(admin, 'select public.unlock_folder($1,$2) ok', [locked, 'nope']))[0].ok).toBe(false)
    expect((await run(admin, 'select public.unlock_folder($1,$2) ok', [locked, 'secret1']))[0].ok).toBe(true)
    expect((await q(admin, 'select id from public.transactions where statement_id = $1', [sLocked])).length).toBe(1)
    expect(await q(viewer, 'select id from public.transactions where statement_id = $1', [sLocked])).toEqual([])
    const acts = await q<{ action: string }>(owner, `select action from public.activity_log where action like 'folder.%lock%' order by id`)
    expect(acts.map((a) => a.action)).toEqual(['folder.locked', 'folder.unlock_failed', 'folder.unlocked'])
    await run(admin, 'select public.relock_folder($1)', [locked])
    expect(await q(admin, 'select id from public.transactions where statement_id = $1', [sLocked])).toEqual([])
  })

  it('five wrong tries in 15 minutes blocks further tries', async () => {
    for (let i = 0; i < 5; i++) await run(viewer, 'select public.unlock_folder($1,$2)', [locked, 'bad' + i])
    await expect(run(viewer, 'select public.unlock_folder($1,$2)', [locked, 'secret1'])).rejects.toThrow(/Too many wrong passwords/)
  })

  it('a row moved into a locked folder is hidden too', async () => {
    const [row] = await q<{ id: string }>(owner, 'select id from public.transactions where statement_id = $1', [sOpen])
    await run(owner, `select public.set_transactions_folder($1, $2, 'move')`, [[row.id], locked])
    expect(await q(viewer, 'select id from public.transactions where id = $1', [row.id])).toEqual([])
    await run(owner, `select public.set_transactions_folder($1, null, 'statement')`, [[row.id]])
    expect((await q(viewer, 'select id from public.transactions where id = $1', [row.id])).length).toBe(1)
  })

  it('removing the lock needs the password, or the owner with two-step sign-in', async () => {
    await expect(run(admin, 'select public.remove_folder_lock($1, null)', [locked])).rejects.toThrow(/Enter the password/)
    await expect(run(owner, 'select public.remove_folder_lock($1, null)', [locked])).rejects.toThrow(/Enter the password/)
    await expect(run(admin, 'select public.remove_folder_lock($1, $2)', [locked, 'wrong1'])).rejects.toThrow(/Wrong password/)
    await run(owner, 'select public.remove_folder_lock($1, null)', [locked], 'aal2')
    expect((await q(viewer, 'select id from public.transactions where statement_id = $1', [sLocked])).length).toBe(1)
  })
})

describe('documents', () => {
  let docId: string, path: string
  it('viewers can’t upload; members can, and the file must arrive first', async () => {
    await expect(run(viewer, 'select * from public.begin_document($1,$2,100,$3,$4)', [hh, 'w2.pdf', 'application/pdf', sha(500)])).rejects.toThrow(/Viewers/)
    const r = (await run(member, `select * from public.begin_document($1,$2,100,$3,$4,'w2',2025,null)`, [hh, 'W-2 2025.pdf', 'application/pdf', sha(500)]))[0]
    docId = r.document_id; path = r.storage_path
    expect(path.startsWith(`${hh}/${docId}/`)).toBe(true)
    await expect(run(member, 'select public.finish_document($1)', [docId])).rejects.toThrow(/didn’t arrive/)
    await run(member, `insert into storage.objects (bucket_id, name, owner, metadata) values ('documents', $1, $2, '{}')`, [path, member.id])
    await run(member, 'select public.finish_document($1)', [docId])
  })

  it('nobody can upload a file to a path they did not reserve', async () => {
    await expect(run(member, `insert into storage.objects (bucket_id, name, owner, metadata) values ('documents', $1, $2, '{}')`, [`${hh}/x/evil.pdf`, member.id])).rejects.toThrow(/row-level security/)
  })

  it('the same file can’t be saved twice', async () => {
    await expect(run(owner, 'select * from public.begin_document($1,$2,100,$3,$4)', [hh, 'copy.pdf', 'application/pdf', sha(500)])).rejects.toThrow(/already saved as “W-2 2025.pdf”/)
  })

  it('owners, admins, viewers and the uploader can read it; another household can’t', async () => {
    for (const u of [owner, admin, viewer, member]) expect((await q(u, 'select id from public.documents')).length).toBe(1)
    expect(await q(other, 'select id from public.documents')).toEqual([])
    expect((await q(viewer, `select name from storage.objects where bucket_id = 'documents'`)).length).toBe(1)
    expect(await q(other, `select name from storage.objects where bucket_id = 'documents'`)).toEqual([])
  })

  it('a viewer can’t edit or delete; the uploader can, and delete can be undone', async () => {
    await expect(run(viewer, `select public.update_document($1, '{"tax_year": 2024}')`, [docId])).rejects.toThrow(/not found/)
    await expect(run(viewer, 'select public.delete_document($1)', [docId])).rejects.toThrow(/not found/)
    await expect(run(member, `select public.update_document($1, '{"uploaded_by": null}')`, [docId])).rejects.toThrow(/Can’t change/)
    await run(member, `select public.update_document($1, '{"tax_year": 2024, "notes": "for the accountant"}')`, [docId])
    await run(member, 'select public.delete_document($1)', [docId])
    expect(await q(viewer, 'select id from public.documents where deleted_at is null')).toEqual([])
    expect((await q(owner, 'select id from public.deleted_documents($1)', [hh])).length).toBe(1)
    await run(owner, 'select public.delete_document($1, true)', [docId])
    expect((await q(viewer, 'select tax_year from public.documents where deleted_at is null'))[0]).toEqual({ tax_year: 2024 })
  })

  it('a document in a locked folder is hidden until unlocked', async () => {
    await run(owner, 'select public.update_document($1, $2)', [docId, { folder_id: open }])
    await run(owner, 'select public.lock_folder($1,$2,null)', [open, 'secret2'])
    expect(await q(viewer, 'select id from public.documents')).toEqual([])
    expect(await q(viewer, `select name from storage.objects where bucket_id = 'documents'`)).toEqual([])
    await run(owner, 'select public.remove_folder_lock($1, $2)', [open, 'secret2'])
  })

  it('the daily cleanup erases documents deleted over 30 days ago', async () => {
    await run(owner, 'select public.delete_document($1)', [docId])
    await pool.query(`update public.documents set deleted_at = now() - interval '31 days' where id = $1`, [docId])
    const gone = await asService(pool, async (c) => (await c.query('select * from public.purge_trash()')).rows)
    expect(gone).toContainEqual({ bucket: 'documents', storage_path: path })
    expect((await pool.query('select id from public.documents where id = $1', [docId])).rows).toEqual([])
  })
})

describe('duplicate re-check', () => {
  let first: string, second: string, dupRow: string
  beforeAll(async () => {
    first = await upload(owner, 10, null, '7777', 'COFFEE SHOP')
    second = await upload(owner, 11, null, '7777', 'COFFEE SHOP')
    dupRow = (await q<{ id: string }>(owner, 'select id from public.transactions where statement_id = $1', [second]))[0].id
  })

  it('only owners and admins can run it', async () => {
    await expect(run(member, 'select * from public.duplicate_sweep($1)', [hh])).rejects.toThrow(/owners and admins/)
    await expect(run(viewer, 'select * from public.duplicate_sweep($1)', [hh])).rejects.toThrow(/owners and admins/)
  })

  it('confirms a real duplicate and logs a summary', async () => {
    const r = await run(admin, 'select kind, txn_id from public.duplicate_sweep($1)', [hh])
    expect(r).toEqual([{ kind: 'confirmed', txn_id: dupRow }])
    const [log] = await q<{ after: Record<string, number> }>(owner, `select after from public.activity_log where action = 'duplicates.checked' order by id desc limit 1`)
    expect(log.after).toEqual({ confirmed: 1, no_longer_duplicates: 0, new: 0 })
  })

  it('after the label is removed it shows as new, and can be marked again', async () => {
    expect((await run(owner, 'select public.clear_duplicate_marks($1,$2) n', [hh, [dupRow]]))[0].n).toBe(1)
    expect(await run(owner, 'select kind, txn_id from public.duplicate_sweep($1)', [hh])).toEqual([{ kind: 'new', txn_id: dupRow }])
    expect((await run(owner, 'select public.mark_duplicates($1,$2) n', [hh, [dupRow]]))[0].n).toBe(1)
    expect((await q(owner, 'select duplicate_of from public.transactions where id = $1', [dupRow]))[0].duplicate_of).not.toBeNull()
  })

  it('when the twin is gone, the row is reported as no longer a duplicate', async () => {
    await pool.query('update public.statements set deleted_at = now() where id = $1', [first])
    expect(await run(owner, 'select kind, txn_id from public.duplicate_sweep($1)', [hh])).toEqual([{ kind: 'cleared_needed', txn_id: dupRow }])
    await run(owner, 'select public.clear_duplicate_marks($1,$2)', [hh, [dupRow]])
    expect(await run(owner, 'select kind from public.duplicate_sweep($1)', [hh])).toEqual([])
    await pool.query('update public.statements set deleted_at = null where id = $1', [first])
  })

  it('can’t touch another household’s rows', async () => {
    await expect(run(other, 'select public.clear_duplicate_marks($1,$2)', [hh, [dupRow]])).rejects.toThrow(/owners and admins/)
  })
})

describe('reports across households', () => {
  let shareId: string, sB: string
  beforeAll(async () => {
    m[`${hhB}:${other.email}`] = (await pool.query('select id from public.household_members where household_id = $1', [hhB])).rows[0].id
    sB = await upload(other, 20, null, '9999', 'B ROW', hhB)
  })

  it('only the data owner can offer; admins can’t', async () => {
    await expect(run(admin, 'select public.offer_household_share($1,$2)', [hh, other.email])).rejects.toThrow(/Only the household owner/)
    shareId = (await run(other, 'select public.offer_household_share($1,$2) id', [hhB, owner.email]))[0].id
  })

  it('nothing is shared until the invited person accepts, into a household they own', async () => {
    expect(await q(owner, 'select id from public.transactions where statement_id = $1', [sB])).toEqual([])
    await expect(run(admin, 'select public.accept_household_share($1,$2)', [shareId, hh])).rejects.toThrow(/Offer not found/)
    expect((await q(owner, 'select household_name from public.my_share_offers()'))[0]).toEqual({ household_name: 'B' })
    await run(owner, 'select public.accept_household_share($1,$2)', [shareId, hh])
  })

  it('owners, admins and viewers of the receiving household can read the rows; members can’t; PDFs stay private', async () => {
    for (const u of [owner, admin, viewer]) expect((await q(u, 'select id from public.transactions where statement_id = $1', [sB])).length).toBe(1)
    expect(await q(member, 'select id from public.transactions where statement_id = $1', [sB])).toEqual([])
    expect(await q(owner, `select name from storage.objects where bucket_id = 'statements' and name like $1`, [`${hhB}/%`])).toEqual([])
    expect((await q(viewer, 'select name from public.incoming_shares($1)', [hh]))).toEqual([{ name: 'B' }])
    expect((await q(owner, 'select public.shared_household_lookups($1) l', [hhB]))[0].l).toBeTruthy()
    await expect(q(member, 'select public.shared_household_lookups($1)', [hhB])).rejects.toThrow(/not shared/)
  })

  it('it is read-only: the receiving side can’t change the rows', async () => {
    const [row] = await q<{ id: string }>(owner, 'select id from public.transactions where statement_id = $1', [sB])
    await expect(run(owner, `select public.update_transaction($1, '{"notes": "x"}')`, [row.id])).rejects.toThrow()
  })

  it('statements in a locked folder are never shared', async () => {
    const f = (await run(other, 'select public.create_folder($1,$2,null) id', [hhB, 'Hidden']))[0].id
    const sHidden = await upload(other, 21, f, '9999', 'HIDDEN ROW', hhB)
    await run(other, 'select public.lock_folder($1,$2,null)', [f, 'secret3'])
    expect(await q(owner, 'select id from public.transactions where statement_id = $1', [sHidden])).toEqual([])
  })

  it('the data owner can stop sharing at any time, and it stops at once; both sides see it in Activity', async () => {
    await run(other, 'select public.end_household_share($1)', [shareId])
    expect(await q(owner, 'select id from public.transactions where statement_id = $1', [sB])).toEqual([])
    await expect(q(owner, 'select public.shared_household_lookups($1)', [hhB])).rejects.toThrow(/not shared/)
    expect((await q(owner, `select action from public.activity_log where household_id = $1 and action like 'household_share.%' order by id`, [hh])).map((r) => r.action))
      .toEqual(['household_share.received', 'household_share.ended'])
  })

  it('the receiving owner can end it too, and outsiders can’t', async () => {
    const id = (await run(other, 'select public.offer_household_share($1,$2) id', [hhB, owner.email]))[0].id
    await run(owner, 'select public.accept_household_share($1,$2)', [id, hh])
    await expect(run(outsider, 'select public.end_household_share($1)', [id])).rejects.toThrow(/not found/)
    await expect(run(admin, 'select public.end_household_share($1)', [id])).rejects.toThrow(/not found/)
    await run(owner, 'select public.end_household_share($1)', [id])
    expect(await q(viewer, 'select id from public.transactions where statement_id = $1', [sB])).toEqual([])
  })
})

describe('document activity', () => {
  it('logs only the fields that changed', async () => {
    const r = (await run(owner, `select * from public.begin_document($1,'Letter.pdf',100,'application/pdf',$2,'bank_letter',2024,null)`, [hh, sha(777)]))[0]
    await run(owner, `insert into storage.objects (bucket_id, name, owner, metadata) values ('documents', $1, $2, '{}')`, [r.storage_path, owner.id])
    await run(owner, 'select public.finish_document($1)', [r.document_id])
    await run(owner, 'select public.update_document($1, $2)', [r.document_id, { file_name: 'Letter.pdf', doc_type: 'bank_letter', tax_year: 2025, notes: '' }])
    const [log] = await q<{ before: unknown; after: unknown }>(owner, `select before, after from public.activity_log where action = 'document.updated' and object_id = $1`, [r.document_id])
    expect(log).toEqual({ before: { tax_year: 2024 }, after: { tax_year: 2025 } })
    await run(owner, 'select public.update_document($1, $2)', [r.document_id, { tax_year: 2025 }])
    expect((await q(owner, `select id from public.activity_log where action = 'document.updated' and object_id = $1`, [r.document_id])).length).toBe(1)
  })
})

describe('custom document types and names', () => {
  it('saves a custom type and name, lists the household’s types, and logs a change', async () => {
    const r = (await run(member, `select * from public.begin_document($1,'My K-1 for 2025.pdf',100,'application/pdf',$2,'other',2025,null,'K-1 partnership')`, [hh, sha(888)]))[0]
    await run(member, `insert into storage.objects (bucket_id, name, owner, metadata) values ('documents', $1, $2, '{}')`, [r.storage_path, member.id])
    await run(member, 'select public.finish_document($1)', [r.document_id])
    expect((await q(viewer, 'select file_name, type_label from public.documents where id = $1', [r.document_id]))[0]).toEqual({ file_name: 'My K-1 for 2025.pdf', type_label: 'K-1 partnership' })
    expect(await q(viewer, 'select label from public.document_type_labels($1)', [hh])).toEqual([{ label: 'K-1 partnership' }])
    expect(await q(other, 'select label from public.document_type_labels($1)', [hh])).toEqual([])
    await run(member, `select public.update_document($1, '{"type_label": "Schedule K-1"}')`, [r.document_id])
    const [log] = await q<{ before: unknown; after: unknown }>(owner, `select before, after from public.activity_log where action = 'document.updated' and object_id = $1`, [r.document_id])
    expect(log).toEqual({ before: { type_label: 'K-1 partnership' }, after: { type_label: 'Schedule K-1' } })
  })
})
