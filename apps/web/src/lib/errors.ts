/** Turns Supabase / Postgres / network errors into a sentence a person can act on. */
export function readableError(err: unknown): string {
  if (!err) return 'Something went wrong. Please try again.'
  const e = err as { message?: string; code?: string; status?: number; details?: string }
  const msg = e.message ?? String(err)
  if (/Failed to fetch|NetworkError|^Load failed/i.test(msg)) return 'Can’t reach the server. Check your connection and try again.'
  if (/Invalid login credentials/i.test(msg)) return 'That email and password don’t match.'
  if (/Email not confirmed/i.test(msg)) return 'Please confirm your email first. Check your inbox for the link.'
  if (/User already registered/i.test(msg)) return 'An account with that email already exists. Try signing in.'
  if (/rate limit|too many/i.test(msg)) return 'Too many attempts. Wait a minute and try again.'
  if (/Password should be/i.test(msg)) return msg
  if (/JWT expired/i.test(msg)) return 'Your session expired. Please sign in again.'
  if (e.code === '42501' && /permission denied/i.test(msg)) return 'You don’t have permission to do that.'
  return msg.replace(/^ERROR:\s*/, '')
}
