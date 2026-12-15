import { lastFour } from './mask'

export type BankId = 'bofa' | 'chase' | 'wells' | 'citi' | 'capitalone' | 'usbank' | 'pnc' | 'td' | 'amex' | 'discover'
export type StatementType = 'checking' | 'savings' | 'credit_card' | 'unknown'

export const BANKS: Record<BankId, { name: string; markers: RegExp[] }> = {
  bofa: { name: 'Bank of America', markers: [/Bank of America/i, /bankofamerica\.com/i, /\bbofa\.com/i] },
  chase: { name: 'Chase', markers: [/JPMorgan Chase/i, /\bchase\.com/i, /Chase (Total|Sapphire|Freedom|Business Complete|Premier|Secure)/i] },
  wells: { name: 'Wells Fargo', markers: [/Wells Fargo/i, /wellsfargo\.com/i] },
  citi: { name: 'Citi', markers: [/Citibank/i, /\bciti\.com/i, /Citi(Business|\s?Card)/i] },
  capitalone: { name: 'Capital One', markers: [/Capital One/i, /capitalone\.com/i] },
  usbank: { name: 'U.S. Bank', markers: [/U\.S\. Bank/i, /usbank\.com/i] },
  pnc: { name: 'PNC', markers: [/PNC Bank/i, /pnc\.com/i] },
  td: { name: 'TD Bank', markers: [/TD Bank/i, /tdbank\.com/i] },
  amex: { name: 'American Express', markers: [/American Express/i, /americanexpress\.com/i] },
  discover: { name: 'Discover', markers: [/Discover Bank/i, /discover\.com/i, /Discover (it|Card)/i] },
}

export interface Detection { bank: BankId | null; bankName: string | null; score: number; type: StatementType; last4: string | null }

/** Fingerprints a statement from the text of its first pages. */
export function detectStatement(text: string): Detection {
  let best: BankId | null = null, bestScore = 0
  for (const [id, b] of Object.entries(BANKS) as [BankId, (typeof BANKS)[BankId]][]) {
    const score = b.markers.reduce((n, re) => n + (re.test(text) ? 1 : 0), 0)
    if (score > bestScore) { best = id; bestScore = score }
  }
  const type: StatementType =
    /New Balance|Minimum Payment Due|Credit (Limit|Line)|Payment Due Date/i.test(text) ? 'credit_card'
    : /Savings/i.test(text) && !/Checking/i.test(text) ? 'savings'
    : /Checking|Business Advantage|Deposits and (other )?(additions|credits)/i.test(text) ? 'checking' : 'unknown'
  const acct = text.match(/Account (?:number|#|No\.?)\s*:?\s*((?:[\dX•*]{2,}[ -]?){1,5})/i)
    ?? text.match(/(?:account|card) (?:number )?ending(?: in)?\s*:?\s*([\dX•*-]{4,})/i)
  return { bank: best, bankName: best ? BANKS[best].name : null, score: bestScore, type, last4: acct ? lastFour(acct[1]) : null }
}
