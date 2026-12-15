/** "-$1,234.56", "1,234.56-", "(12.00)", "12.00 CR" → integer cents. Returns null if not an amount. */
export function toCents(raw: string): number | null {
  let s = raw.trim()
  if (!s) return null
  let neg = false
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1) }
  if (/\s*CR$/i.test(s)) s = s.replace(/\s*CR$/i, '')
  if (/-$/.test(s)) { neg = true; s = s.slice(0, -1) }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1) }
  s = s.replace(/^\$/, '').replace(/^-\$/, () => { neg = !neg; return '' })
  if (!/^\d{1,3}(,\d{3})*\.\d{2}$|^\d+\.\d{2}$/.test(s)) return null
  const [whole, frac] = s.replace(/,/g, '').split('.')
  const cents = Number(whole) * 100 + Number(frac)
  return neg ? -cents : cents
}

export const AMOUNT_AT_END = /(-?\$?\(?-?\$?\d{1,3}(?:,\d{3})*\.\d{2}\)?-?)\s*$/

export const fmt = (c: number) => `${c < 0 ? '-' : ''}$${(Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
/** "January 31, 2026" → "2026-01-31" */
export function longDate(s: string): string | null {
  const m = s.match(/([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})/)
  if (!m) return null
  const mi = MONTHS.indexOf(m[1].toLowerCase())
  if (mi < 0) return null
  return `${m[3]}-${String(mi + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`
}

/** "01/31/26" → "2026-01-31"; "01/31" with a period → year inferred (handles Dec→Jan statements). */
export function shortDate(s: string, period?: { start: string | null; end: string | null }): string | null {
  const m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/)
  if (!m) return null
  const mm = m[1].padStart(2, '0'), dd = m[2].padStart(2, '0')
  let yyyy: string
  if (m[3]) yyyy = m[3].length === 2 ? `20${m[3]}` : m[3]
  else {
    const end = period?.end ?? period?.start
    if (!end) return null
    const endYear = Number(end.slice(0, 4)), endMonth = Number(end.slice(5, 7))
    yyyy = String(Number(mm) > endMonth ? endYear - 1 : endYear)
  }
  return `${yyyy}-${mm}-${dd}`
}
