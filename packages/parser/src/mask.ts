/**
 * Masks anything that looks like a full account or card number, keeping only the
 * last 4 digits. Runs before extracted text is stored or sent anywhere.
 *
 * Matches 8–19 digits, optionally grouped by single spaces or dashes, that are not
 * part of an amount (no adjacent "." or ","), a date, or a longer reference number.
 * US phone numbers (555-555-5555) are left alone.
 */
const CANDIDATE = /(?<![\d.,/#])\d(?:[ -]?\d){7,18}(?![\d.,/]|[ -]\d)/g
const PHONE = /^\(?\d{3}\)?[ -]\d{3}-\d{4}$/
const ZIP4 = /^\d{5}-\d{4}$/
/** 8-digit runs are store numbers far more often than accounts; mask them only next to an account word. */
const ACCOUNT_WORD = /(account|acct|card|a\/c)\b[^\n]{0,20}$/i

export interface MaskRange { start: number; end: number }

/** Character positions to replace with "•" (every digit of a match except its last 4). */
export function maskRanges(text: string): MaskRange[] {
  const out: MaskRange[] = []
  for (const m of text.matchAll(CANDIDATE)) {
    const s = m[0]
    if (PHONE.test(s) || ZIP4.test(s)) continue
    const digits = s.replace(/\D/g, '')
    if (digits.length < 8 || digits.length > 19) continue
    if (digits.length === 8 && !ACCOUNT_WORD.test(text.slice(Math.max(0, m.index! - 40), m.index))) continue
    // keep the last 4 digits; mask every digit before them
    let seen = 0
    for (let i = s.length - 1; i >= 0; i--) {
      if (/\d/.test(s[i])) seen++
      if (seen === 4) { out.push({ start: m.index!, end: m.index! + i }); break }
    }
  }
  return out
}

export function maskAccountNumbers(text: string): string {
  const ranges = maskRanges(text)
  if (!ranges.length) return text
  const chars = [...text]
  for (const r of ranges) for (let i = r.start; i < r.end; i++) if (/\d/.test(chars[i])) chars[i] = '•'
  // collapse "•••• •••• ••••1234" into "••••1234"
  return chars.join('').replace(/•[•\s-]*(?=\d{4}(?!\d))/g, '••••')
}

export function lastFour(text: string): string | null {
  const d = text.replace(/\D/g, '')
  return d.length >= 4 ? d.slice(-4) : null
}
