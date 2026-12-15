import type { Config, Context } from '@netlify/functions'
import { createHash } from 'node:crypto'

/**
 * Emails an invite link. The caller must be signed in, and the database (RLS) must
 * let them see the invite, which only owners and admins can. The token is checked
 * against the stored hash so this can't be used to email arbitrary links.
 * Never receives files. Returns 501 when email isn't configured; the app then shows the link.
 */
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

export default async (req: Request, _ctx: Context) => {
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' })
  const supabaseUrl = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
  const anonKey = process.env.SUPABASE_ANON_KEY ?? process.env.VITE_SUPABASE_ANON_KEY
  const resendKey = process.env.RESEND_API_KEY
  const from = process.env.EMAIL_FROM
  const appUrl = (process.env.APP_URL ?? process.env.URL ?? '').replace(/\/$/, '')
  if (!supabaseUrl || !anonKey) return json(500, { error: 'Server is missing Supabase settings' })
  if (!resendKey || !from) return json(501, { error: 'email sending is not set up yet' })

  const auth = req.headers.get('authorization') ?? ''
  if (!/^Bearer .+/.test(auth)) return json(401, { error: 'Sign in first' })
  let body: { inviteId?: string; token?: string }
  try { body = await req.json() } catch { return json(400, { error: 'Bad request' }) }
  const { inviteId, token } = body
  if (!inviteId || !/^[0-9a-f-]{36}$/i.test(inviteId) || !token || !/^[0-9a-f]{64}$/.test(token)) return json(400, { error: 'Bad request' })

  const headers = { apikey: anonKey, authorization: auth }
  const r = await fetch(`${supabaseUrl}/rest/v1/invites?id=eq.${inviteId}&select=email,role,token_hash,accepted_at,revoked_at,expires_at,household_id,invited_by`, { headers })
  if (!r.ok) return json(r.status === 401 ? 401 : 502, { error: 'Could not check the invite' })
  const [inv] = (await r.json()) as { email: string; role: string; token_hash: string; accepted_at: string | null; revoked_at: string | null; expires_at: string; household_id: string; invited_by: string }[]
  if (!inv) return json(404, { error: 'Invite not found' })
  if (createHash('sha256').update(token).digest('hex') !== inv.token_hash) return json(403, { error: 'Invite link does not match' })
  if (inv.accepted_at || inv.revoked_at || new Date(inv.expires_at) < new Date()) return json(409, { error: 'Invite is no longer open' })

  const [hh] = await (await fetch(`${supabaseUrl}/rest/v1/households?id=eq.${inv.household_id}&select=name`, { headers })).json() as { name: string }[]
  const [me] = await (await fetch(`${supabaseUrl}/rest/v1/profiles?id=eq.${inv.invited_by}&select=full_name,email`, { headers })).json() as { full_name: string | null; email: string }[]
  const inviter = me?.full_name || me?.email || 'Someone'
  const household = hh?.name ?? 'a household'
  const link = `${appUrl}/invite/${token}`
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

  const send = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${resendKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from, to: [inv.email],
      subject: `${inviter} invited you to ${household} on A Tax`,
      text: `${inviter} invited you to join ${household} on A Tax.\n\nAccept: ${link}\n\nThis link works once and expires in 7 days. If you didn't expect this, ignore it.`,
      html: `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;padding:24px;color:#18181b">
        <p style="font-size:16px"><b>${esc(inviter)}</b> invited you to join <b>${esc(household)}</b> on A Tax.</p>
        <p><a href="${link}" style="display:inline-block;background:#18181b;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Accept invite</a></p>
        <p style="color:#71717a;font-size:13px">This link works once and expires in 7 days. If you didn't expect this email, you can ignore it.</p></div>`,
    }),
  })
  if (!send.ok) return json(502, { error: 'the email service rejected the message' })
  return json(200, { ok: true })
}

export const config: Config = {
  path: '/api/send-invite',
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ['ip', 'domain'] },
}
