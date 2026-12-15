import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { as, asCommit, createUser, freshDatabase, type TestUser } from './db'

let pool: pg.Pool
let ownerA: TestUser, adminA: TestUser, memberA: TestUser, viewerA: TestUser, ownerB: TestUser, outsider: TestUser
let hhA: string, hhB: string
const ids: Record<string, string> = {}

async function invite(by: TestUser, hh: string, email: string, role: string) {
  return asCommit(pool, by, async (c) => {
    const { rows } = await c.query('select * from public.create_invite($1, $2, $3)', [hh, email, role])
    return rows[0] as { invite_id: string; token: string }
  })
}
async function accept(user: TestUser, token: string) {
  return asCommit(pool, user, (c) => c.query('select public.accept_invite($1)', [token]))
}
const count = async (c: pg.PoolClient, sql: string, params: unknown[] = []) =>
  Number((await c.query(`select count(*)::int as n from (${sql}) q`, params)).rows[0].n)

beforeAll(async () => {
  pool = await freshDatabase('atax_rls_test')
  ownerA = await createUser(pool, 'owner.a@example.test', 'Olivia Owner')
  adminA = await createUser(pool, 'admin.a@example.test', 'Adam Admin')
  memberA = await createUser(pool, 'member.a@example.test', 'Mia Member')
  viewerA = await createUser(pool, 'viewer.a@example.test', 'Victor Accountant')
  ownerB = await createUser(pool, 'owner.b@example.test', 'Bob Other')
  outsider = await createUser(pool, 'outsider@example.test', 'Nobody')

  hhA = await asCommit(pool, ownerA, async (c) => (await c.query(`select public.create_household('Household A')`)).rows[0].create_household)
  hhB = await asCommit(pool, ownerB, async (c) => (await c.query(`select public.create_household('Household B')`)).rows[0].create_household)

  for (const [u, role] of [[adminA, 'admin'], [memberA, 'member'], [viewerA, 'viewer']] as const) {
    const inv = await invite(ownerA, hhA, u.email, role)
    await accept(u, inv.token)
  }
  // an open invite in B, to prove A cannot see it
  ids.inviteB = (await invite(ownerB, hhB, 'someone@example.test', 'member')).invite_id
  const { rows } = await pool.query('select id, user_id from public.household_members')
  for (const r of rows) ids[`m_${r.user_id}`] = r.id
}, 60_000)

afterAll(async () => { await pool?.end() })

describe('household isolation', () => {
  const tables = ['households', 'household_members', 'invites', 'activity_log']

  it('no role in household A can read any row of household B', async () => {
    for (const u of [ownerA, adminA, memberA, viewerA]) {
      await as(pool, u, async (c) => {
        expect(await count(c, 'select 1 from public.households where id = $1', [hhB])).toBe(0)
        for (const t of tables.slice(1)) {
          expect(await count(c, `select 1 from public.${t} where household_id = $1`, [hhB]), `${u.email} reading ${t}`).toBe(0)
        }
        expect(await count(c, 'select 1 from public.profiles where id = $1', [ownerB.id])).toBe(0)
      })
    }
  })

  it('household B cannot read household A', async () => {
    await as(pool, ownerB, async (c) => {
      for (const t of tables.slice(1)) expect(await count(c, `select 1 from public.${t} where household_id = $1`, [hhA])).toBe(0)
      expect(await count(c, 'select 1 from public.households')).toBe(1)
    })
  })

  it('a signed-in user with no household sees nothing', async () => {
    await as(pool, outsider, async (c) => {
      for (const t of [...tables, 'profiles']) {
        const expected = t === 'profiles' ? 1 : 0 // only their own profile
        expect(await count(c, `select 1 from public.${t}`)).toBe(expected)
      }
    })
  })

  it('anonymous visitors cannot read any table', async () => {
    for (const t of [...tables, 'profiles']) {
      await as(pool, null, async (c) => {
        await expect(c.query(`select * from public.${t}`)).rejects.toThrow(/permission denied/)
      })
    }
  })

  it('B cannot act on A through functions', async () => {
    await as(pool, ownerB, async (c) => {
      await expect(c.query('select * from public.create_invite($1, $2, $3)', [hhA, 'x@example.test', 'member'])).rejects.toThrow(/Only owners and admins/)
    })
    await as(pool, ownerB, async (c) => {
      await expect(c.query('select public.remove_member($1)', [ids[`m_${memberA.id}`]])).rejects.toThrow(/not found/)
    })
    await as(pool, ownerB, async (c) => {
      await expect(c.query('select public.change_member_role($1, $2)', [ids[`m_${memberA.id}`], 'viewer'])).rejects.toThrow(/Only owners and admins/)
    })
    await as(pool, ownerA, async (c) => {
      await expect(c.query('select public.revoke_invite($1)', [ids.inviteB])).rejects.toThrow(/not found/)
    })
  })
})

describe('direct writes are blocked', () => {
  it('no one can insert members or households directly', async () => {
    for (const u of [ownerA, adminA, memberA]) {
      await as(pool, u, async (c) => {
        await expect(c.query(`insert into public.household_members (household_id, user_id, role) values ($1, $2, 'owner')`, [hhB, u.id]))
          .rejects.toThrow(/permission denied/)
      })
      await as(pool, u, async (c) => {
        await expect(c.query(`insert into public.households (name) values ('x')`)).rejects.toThrow(/permission denied/)
      })
    }
  })

  it('a member cannot raise their own role', async () => {
    await as(pool, memberA, async (c) => {
      await expect(c.query(`update public.household_members set role = 'owner' where user_id = $1`, [memberA.id])).rejects.toThrow(/permission denied/)
    })
  })

  it('members and viewers cannot rename the household', async () => {
    for (const u of [memberA, viewerA]) {
      await as(pool, u, async (c) => {
        const r = await c.query(`update public.households set name = 'hacked' where id = $1`, [hhA])
        expect(r.rowCount).toBe(0)
      })
    }
    await asCommit(pool, adminA, async (c) => {
      const r = await c.query(`update public.households set name = 'Household A2' where id = $1`, [hhA])
      expect(r.rowCount).toBe(1)
    })
  })

  it('users can edit only their own profile', async () => {
    await as(pool, memberA, async (c) => {
      expect((await c.query(`update public.profiles set full_name = 'x' where id = $1`, [ownerA.id])).rowCount).toBe(0)
      expect((await c.query(`update public.profiles set full_name = 'Mia M.' where id = $1`, [memberA.id])).rowCount).toBe(1)
    })
  })
})

describe('roles', () => {
  it('only owner and admin can see invites', async () => {
    for (const [u, n] of [[ownerA, 3], [adminA, 3], [memberA, 0], [viewerA, 0]] as const) {
      await as(pool, u, async (c) => expect(await count(c, 'select 1 from public.invites')).toBe(n))
    }
  })

  it('members and viewers cannot invite', async () => {
    for (const u of [memberA, viewerA]) {
      await as(pool, u, async (c) => {
        await expect(c.query('select * from public.create_invite($1, $2, $3)', [hhA, 'new@example.test', 'member'])).rejects.toThrow(/Only owners and admins/)
      })
    }
  })

  it('nobody can invite someone as owner', async () => {
    await as(pool, ownerA, async (c) => {
      await expect(c.query('select * from public.create_invite($1, $2, $3)', [hhA, 'new@example.test', 'owner'])).rejects.toThrow(/transfer ownership/)
    })
  })

  it('admins cannot change other admins or the owner', async () => {
    const other = await createUser(pool, 'admin2.a@example.test', 'Second Admin')
    const inv = await invite(ownerA, hhA, other.email, 'admin')
    await accept(other, inv.token)
    const otherMember = (await pool.query('select id from public.household_members where user_id = $1', [other.id])).rows[0].id
    await as(pool, adminA, async (c) => {
      await expect(c.query('select public.change_member_role($1, $2)', [otherMember, 'viewer'])).rejects.toThrow(/another admin/)
    })
    await as(pool, adminA, async (c) => {
      await expect(c.query('select public.change_member_role($1, $2)', [ids[`m_${ownerA.id}`], 'viewer'])).rejects.toThrow(/transfer ownership/)
    })
    await as(pool, adminA, async (c) => {
      await expect(c.query('select public.remove_member($1)', [ids[`m_${ownerA.id}`]])).rejects.toThrow(/owner cannot be removed/)
    })
    await asCommit(pool, adminA, async (c) => {
      await c.query('select public.change_member_role($1, $2)', [ids[`m_${memberA.id}`], 'viewer'])
      expect((await c.query('select role from public.household_members where user_id = $1', [memberA.id])).rows[0].role).toBe('viewer')
    })
    await asCommit(pool, adminA, (c) => c.query('select public.change_member_role($1, $2)', [ids[`m_${memberA.id}`], 'member']))
    await asCommit(pool, ownerA, (c) => c.query('select public.remove_member($1)', [otherMember]))
  })

  it('members cannot change roles or remove others, but can leave', async () => {
    await as(pool, memberA, async (c) => {
      await expect(c.query('select public.change_member_role($1, $2)', [ids[`m_${viewerA.id}`], 'admin'])).rejects.toThrow(/Only owners and admins/)
    })
    await as(pool, memberA, async (c) => {
      await expect(c.query('select public.remove_member($1)', [ids[`m_${viewerA.id}`]])).rejects.toThrow(/Only owners and admins/)
    })
    await as(pool, memberA, async (c) => {
      await c.query('select public.remove_member($1)', [ids[`m_${memberA.id}`]])
      expect(await count(c, 'select 1 from public.households')).toBe(0)
    })
  })

  it('transferring ownership and deleting the household need MFA (aal2)', async () => {
    await as(pool, ownerA, async (c) => {
      await expect(c.query('select public.transfer_ownership($1, $2)', [hhA, ids[`m_${adminA.id}`]])).rejects.toThrow(/authenticator/)
    })
    await as(pool, ownerA, async (c) => {
      await expect(c.query('select public.delete_household($1, $2)', [hhA, 'Household A'])).rejects.toThrow(/authenticator/)
    })
    await as(pool, adminA, async (c) => {
      await expect(c.query('select public.transfer_ownership($1, $2)', [hhA, ids[`m_${adminA.id}`]])).rejects.toThrow(/Only the owner/)
    }, 'aal2')
    await as(pool, ownerA, async (c) => {
      await c.query('select public.transfer_ownership($1, $2)', [hhA, ids[`m_${adminA.id}`]])
      const { rows } = await c.query('select user_id, role from public.household_members where household_id = $1 and role in ($2, $3)', [hhA, 'owner', 'admin'])
      expect(rows.find((r) => r.role === 'owner')?.user_id).toBe(adminA.id)
      expect(rows.find((r) => r.user_id === ownerA.id)?.role).toBe('admin')
    }, 'aal2')
  })

  it('a deleted household disappears for its members', async () => {
    const tmpOwner = await createUser(pool, 'tmp@example.test', 'Tmp')
    const hh = await asCommit(pool, tmpOwner, async (c) => (await c.query(`select public.create_household('Temp')`)).rows[0].create_household)
    await as(pool, tmpOwner, async (c) => {
      await expect(c.query('select public.delete_household($1, $2)', [hh, 'wrong'])).rejects.toThrow(/Type the household name/)
    }, 'aal2')
    await as(pool, tmpOwner, async (c) => {
      await c.query('select public.delete_household($1, $2)', [hh, 'Temp'])
      expect(await count(c, 'select 1 from public.households')).toBe(0)
      expect(await count(c, 'select 1 from public.household_members')).toBe(0)
    }, 'aal2')
  })
})

describe('invites', () => {
  it('only the invited email can accept, and only once', async () => {
    const inv = await invite(ownerA, hhA, 'invited@example.test', 'member')
    await as(pool, outsider, async (c) => {
      await expect(c.query('select public.accept_invite($1)', [inv.token])).rejects.toThrow(/different email/)
    })
    const invited = await createUser(pool, 'invited@example.test', 'Invited Person')
    await accept(invited, inv.token)
    await as(pool, invited, async (c) => {
      await expect(c.query('select public.accept_invite($1)', [inv.token])).rejects.toThrow(/already used/)
    })
  })

  it('unverified emails cannot accept', async () => {
    const inv = await invite(ownerA, hhA, 'unverified@example.test', 'viewer')
    const u = await createUser(pool, 'unverified@example.test', 'Unverified', false)
    await as(pool, u, async (c) => {
      await expect(c.query('select public.accept_invite($1)', [inv.token])).rejects.toThrow(/Verify your email/)
    })
  })

  it('revoked and expired invites cannot be used', async () => {
    const inv = await invite(ownerA, hhA, 'revoked@example.test', 'member')
    await asCommit(pool, ownerA, (c) => c.query('select public.revoke_invite($1)', [inv.invite_id]))
    const u = await createUser(pool, 'revoked@example.test', 'Revoked')
    await as(pool, u, async (c) => {
      await expect(c.query('select public.accept_invite($1)', [inv.token])).rejects.toThrow(/cancelled/)
    })
    const inv2 = await invite(ownerA, hhA, 'expired@example.test', 'member')
    await pool.query(`update public.invites set expires_at = now() - interval '1 minute' where id = $1`, [inv2.invite_id])
    const u2 = await createUser(pool, 'expired@example.test', 'Expired')
    await as(pool, u2, async (c) => {
      await expect(c.query('select public.accept_invite($1)', [inv2.token])).rejects.toThrow(/expired/)
    })
  })

  it('resending rotates the token so the old link stops working', async () => {
    const inv = await invite(ownerA, hhA, 'resend@example.test', 'member')
    await pool.query(`update public.invites set last_sent_at = now() - interval '5 minutes' where id = $1`, [inv.invite_id])
    const newToken = await asCommit(pool, ownerA, async (c) => (await c.query('select public.resend_invite($1) as t', [inv.invite_id])).rows[0].t)
    expect(newToken).not.toBe(inv.token)
    await as(pool, null, async (c) => {
      expect((await c.query('select * from public.get_invite($1)', [inv.token])).rowCount).toBe(0)
      expect((await c.query('select status from public.get_invite($1)', [newToken])).rows[0].status).toBe('open')
    })
  })

  it('the token itself is never stored', async () => {
    const inv = await invite(ownerA, hhA, 'hash@example.test', 'member')
    const { rows } = await pool.query('select token_hash from public.invites where id = $1', [inv.invite_id])
    expect(rows[0].token_hash).not.toContain(inv.token)
    expect(rows[0].token_hash).toHaveLength(64)
    const log = await pool.query(`select after from public.activity_log where object_id = $1`, [inv.invite_id])
    expect(JSON.stringify(log.rows)).not.toContain('token_hash')
  })
})

describe('activity log', () => {
  it('records invites, joins, role changes and logins with who and before/after', async () => {
    const { rows } = await pool.query(`select action from public.activity_log where household_id = $1`, [hhA])
    const actions = new Set(rows.map((r) => r.action))
    for (const a of ['household.created', 'member.joined', 'invite.created', 'invite.accepted', 'invite.revoked', 'invite.resent', 'member.role_changed', 'member.removed', 'household.updated']) {
      expect(actions, a).toContain(a)
    }
    const change = (await pool.query(`select before, after, actor_label from public.activity_log where action = 'member.role_changed' and household_id = $1 order by id limit 1`, [hhA])).rows[0]
    expect(change.before).toEqual({ role: 'member' })
    expect(change.after).toEqual({ role: 'viewer' })
    expect(change.actor_label).toBe('Adam Admin')

    await pool.query('update auth.users set last_sign_in_at = now() where id = $1', [viewerA.id])
    const login = await pool.query(`select 1 from public.activity_log where action = 'auth.login' and actor_user_id = $1`, [viewerA.id])
    expect(login.rowCount).toBe(1)
  })

  it('cannot be edited or deleted by anyone, including the database owner', async () => {
    await expect(pool.query(`update public.activity_log set action = 'x'`)).rejects.toThrow(/append-only/)
    await expect(pool.query(`delete from public.activity_log`)).rejects.toThrow(/append-only/)
    await expect(pool.query(`truncate public.activity_log`)).rejects.toThrow(/append-only/)
    for (const u of [ownerA, adminA]) {
      await as(pool, u, async (c) => {
        await expect(c.query(`insert into public.activity_log (action, object_type) values ('fake', 'x')`)).rejects.toThrow(/permission denied/)
      })
    }
    const c = await pool.connect()
    try {
      await c.query('begin; set local role service_role')
      await expect(c.query(`update public.activity_log set action = 'x'`)).rejects.toThrow(/permission denied|append-only/)
    } finally { await c.query('rollback'); c.release() }
  })

  it('owners and admins see the whole household; others see only their own entries', async () => {
    const total = Number((await pool.query('select count(*) from public.activity_log where household_id = $1', [hhA])).rows[0].count)
    await as(pool, adminA, async (c) => expect(await count(c, 'select 1 from public.activity_log where household_id = $1', [hhA])).toBe(total))
    await as(pool, viewerA, async (c) => {
      const { rows } = await c.query('select actor_user_id, object_type, object_id from public.activity_log')
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.length).toBeLessThan(total)
      for (const r of rows) {
        const aboutMe = r.actor_user_id === viewerA.id || r.object_id === viewerA.id || r.object_id === ids[`m_${viewerA.id}`]
        expect(aboutMe).toBe(true)
      }
    })
  })
})
