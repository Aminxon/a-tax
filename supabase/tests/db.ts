import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/postgres'

export async function freshDatabase(name: string): Promise<pg.Pool> {
  const admin = new pg.Client({ connectionString: ADMIN_URL })
  await admin.connect()
  await admin.query(`drop database if exists ${name} with (force)`)
  await admin.query(`create database ${name}`)
  await admin.end()
  const url = new URL(ADMIN_URL)
  url.pathname = `/${name}`
  const pool = new pg.Pool({ connectionString: url.toString(), max: 4 })
  const root = join(import.meta.dirname, '..')
  await pool.query(readFileSync(join(root, 'tests', 'shim.sql'), 'utf8'))
  for (const f of readdirSync(join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    await pool.query(readFileSync(join(root, 'migrations', f), 'utf8'))
  }
  return pool
}

export interface TestUser { id: string; email: string }

export async function createUser(pool: pg.Pool, email: string, fullName: string, confirmed = true): Promise<TestUser> {
  const { rows } = await pool.query(
    `insert into auth.users (email, email_confirmed_at, raw_user_meta_data) values ($1, $2, $3) returning id`,
    [email, confirmed ? new Date() : null, { full_name: fullName }],
  )
  return { id: rows[0].id, email }
}

/** Runs fn inside a transaction as the given user, exactly as PostgREST does. Rolls back afterwards. */
export async function as<T>(pool: pg.Pool, user: TestUser | null, fn: (c: pg.PoolClient) => Promise<T>, aal: 'aal1' | 'aal2' = 'aal1'): Promise<T> {
  const c = await pool.connect()
  try {
    await c.query('begin')
    const claims = user ? { sub: user.id, email: user.email, role: 'authenticated', aal } : { role: 'anon' }
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)])
    await c.query(`set local role ${user ? 'authenticated' : 'anon'}`)
    return await fn(c)
  } finally {
    await c.query('rollback').catch(() => {})
    c.release()
  }
}

/** Same as `as`, but commits so later steps see the change. */
export async function asCommit<T>(pool: pg.Pool, user: TestUser | null, fn: (c: pg.PoolClient) => Promise<T>, aal: 'aal1' | 'aal2' = 'aal1'): Promise<T> {
  const c = await pool.connect()
  try {
    await c.query('begin')
    const claims = user ? { sub: user.id, email: user.email, role: 'authenticated', aal } : { role: 'anon' }
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)])
    await c.query(`set local role ${user ? 'authenticated' : 'anon'}`)
    const out = await fn(c)
    await c.query('commit')
    return out
  } catch (e) {
    await c.query('rollback').catch(() => {})
    throw e
  } finally {
    c.release()
  }
}

/** Runs fn as the service role (the background worker), committing the result. */
export async function asService<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect()
  try {
    await c.query('begin')
    await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
    await c.query('set local role service_role')
    const out = await fn(c)
    await c.query('commit')
    return out
  } catch (e) {
    await c.query('rollback').catch(() => {})
    throw e
  } finally {
    c.release()
  }
}
