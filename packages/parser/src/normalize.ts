import type { ParsedTxn } from './types'

export interface Normalized {
  description: string     // readable, without bank codes and reference numbers
  merchant: string | null // best guess at who was paid / who paid
  mcc: string | null      // card merchant category code when the bank prints one
}

const STATE = /\s+(?:A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])$/

function storeName(x: string): string | null {
  const w = x.replace(/\s+/g, ' ').trim()
    .replace(/\*.*$/, '')             // AMAZON MKTPL*IC6FT4DV3 → AMAZON MKTPL
    .replace(/\s+(?:#\s*)?[A-Z]?\d[\dA-Z]*(?:\s+Q\d+)?$/, '') // store numbers: #0262, F3922, 2977
    .replace(/\s*#\s*$/, '').replace(/,$/, '').trim()
  return w || null
}

/** Turns a raw bank line into something a person (and the categorizer) can read. Never changes amounts or dates. */
export function normalize(t: Pick<ParsedTxn, 'descriptionRaw'>): Normalized {
  let s = ` ${t.descriptionRaw} `
  const mcc = s.match(/\bCKCD\s+(\d{4})\b/)?.[1] ?? null

  // Card and account tails, references and network codes
  s = s.replace(/\s(?:X{4,}|•{2,})[\dX•]*\d{4}(?:\s+X{4}\s+X{4}\s+X{4}\s+\d{4})?/g, ' ')
  s = s.replace(/\bCKCD(?:\s+\d{4})?\b/g, ' ')
  s = s.replace(/\b\d{15,}\b/g, ' ')
  s = s.replace(/\s#0{2,}\d+\b/g, ' ')
  s = s.replace(/\bRECURRING\b/g, ' ')
  s = s.replace(/\b(?:INDN|ID):\s*\S*/g, ' ').replace(/\s(?:CO\s+)?(?:CCD|PPD|WEB|TEL|CTX)\s*$/g, ' ')
  s = s.replace(/\bCO\s+(?=\s|$)/g, ' ')
  s = s.replace(/\b(?:Conf|Confirmation)#\s*\S*/gi, ' ')

  let merchant: string | null = null
  let m: RegExpMatchArray | null
  const clean = (x: string) => x.replace(/\s+/g, ' ').trim()
  /** "ACME 2977 LEVITTOWN PA" → "ACME": drops state, city, phone, store numbers and order codes. */
  const place = (x: string) => {
    let w = clean(x).replace(/\s+\S*(?:\d{3}-\d{3}-\d{4}|•{3}-•{3,}).*$/, '')
    if (STATE.test(w)) { w = w.replace(STATE, ''); const parts = w.split(' '); if (parts.length > 1) w = parts.slice(0, -1).join(' ') }
    return storeName(w)
  }

  if (/^\s*BKOFAMERICA ATM\b/.test(s)) merchant = 'Bank of America ATM'
  else if ((m = s.match(/^\s*(?:CHECKCARD|MOBILE PURCHASE|PURCHASE(?: REFUND)?)\s+\d{4}\s+(.+)$/))) merchant = place(m[1])
  else if ((m = s.match(/^\s*(.+?)\s+\d{2}\/\d{2}\s+(?:MOBILE PURCHASE|PURCHASE|WITHDRWL)\s+(.+)$/))) merchant = /^EFT$/i.test(clean(m[1])) ? place(m[2]) : storeName(m[1])
  else if ((m = s.match(/^\s*(.+?)\s+DES:\s*(\S+)/))) merchant = clean(m[1])
  else if ((m = s.match(/^\s*Zelle payment (?:to|from)\s+(.*)$/i))) merchant = clean(m[1].replace(/\bfor\s+"[^"]*";?.*$/, '').replace(/"[^"]*";?/g, '').replace(/^for\b/, '')) || null
  else if ((m = s.match(/^\s*(?:Online|Mobile) Banking payment to CRD\s+(\d{4})/i))) merchant = `Credit card ••${m[1]}`
  // card lines elsewhere ("SHELL OIL 57444 LEVITTOWN PA"): a name, maybe a store number, city and state
  if (!merchant && STATE.test(clean(s)) && !/\b(FEE|INTEREST|PAYMENT|TRANSFER)\b/i.test(s)) merchant = place(s)
  if (merchant) merchant = merchant.replace(/\s*(?:\*|#)\s*[A-Z0-9]{6,}$/i, '').replace(/\s+#?\d{3,}$/, '').trim() || null

  const description = clean(s.replace(/\bDES:/g, ' · ').replace(/\s+·\s+$/, ''))
  return { description, merchant, mcc }
}
