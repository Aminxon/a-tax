import pg from 'pg'
import { createClient } from '@supabase/supabase-js'
import type { FileStore } from '../../packages/worker/src/run'

export function env(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`Missing environment variable ${name}. See DEPLOY.md.`)
  return v
}

/** One direct Postgres connection (Supabase pooler URL). The worker switches to the service role inside it. */
export async function connect(): Promise<pg.Client> {
  const url = env('SUPABASE_DB_URL')
  // Supabase needs TLS; a local test database can opt out with sslmode=disable
  const client = new pg.Client({ connectionString: url, ssl: /sslmode=disable/.test(url) ? false : { rejectUnauthorized: false }, statement_timeout: 60_000 })
  await client.connect()
  return client
}

export function storage(): FileStore {
  const supabase = createClient(process.env.SUPABASE_URL ?? env('VITE_SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
  return {
    async download(path) {
      const { data, error } = await supabase.storage.from('statements').download(path)
      if (error) throw new Error(error.message)
      return new Uint8Array(await data.arrayBuffer())
    },
  }
}

export const siteUrl = () => (process.env.URL ?? process.env.APP_URL ?? '').replace(/\/$/, '')
