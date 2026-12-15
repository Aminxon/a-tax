import { fmt } from './money'
import type { CheckResult, ParsedStatement, ParseResult } from './types'

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

/**
 * Proves a parse is complete using only figures the bank itself printed. A statement is
 * "complete" only when the balance equation holds and no other check fails.
 */
export function reconcile(st: ParsedStatement): ParseResult {
  const t = st.transactions
  const p = st.printed
  const checks: CheckResult[] = []
  const total = sum(t.map((x) => x.amountCents))

  // 1. Opening + every transaction = closing
  if (p.openingCents === null || p.closingCents === null) {
    checks.push({ id: 'balance', label: 'Opening + transactions = closing', ok: false, skipped: true, detail: 'The statement’s opening or closing balance wasn’t found, so completeness can’t be proven.', suspects: [] })
  } else {
    const expected = p.closingCents - p.openingCents
    const diff = total - expected
    checks.push({
      id: 'balance', label: 'Opening + transactions = closing', ok: diff === 0,
      detail: diff === 0
        ? `${fmt(p.openingCents)} + ${fmt(total)} = ${fmt(p.closingCents)}`
        : `Off by ${fmt(diff)}: transactions add up to ${fmt(total)}, but the statement moves ${fmt(expected)} from ${fmt(p.openingCents)} to ${fmt(p.closingCents)}.${Math.abs(diff) > 0 ? ` A missing or misread row of ${fmt(-diff)} would explain it.` : ''}`,
      suspects: diff === 0 ? [] : t.map((x, i) => (x.amountCents === diff || x.amountCents === -diff ? i : -1)).filter((i) => i >= 0),
    })
  }

  // 2. The bank's own summary is internally consistent (catches misread summary figures)
  if (p.openingCents !== null && p.closingCents !== null && p.creditsCents !== null && p.debitsCents !== null) {
    const calc = p.openingCents + p.creditsCents - p.debitsCents - (p.checksCents ?? 0) - (p.feesCents ?? 0)
    checks.push({ id: 'summary', label: 'Printed summary adds up', ok: calc === p.closingCents,
      detail: calc === p.closingCents ? 'Opening + credits − debits − checks − fees = closing' : `Summary gives ${fmt(calc)}, statement says ${fmt(p.closingCents)}`, suspects: [] })
  }

  // 3. Each section's rows add up to its printed total
  if (p.sectionTotals.length) {
    const bad: string[] = []; const suspects = new Set<number>()
    for (const s of p.sectionTotals) {
      const rows = t.map((x, i) => [x, i] as const).filter(([x]) => x.section === s.section)
      const got = sum(rows.map(([x]) => x.amountCents)) * s.sign
      if (got !== s.cents) { bad.push(`${s.section}: rows add up to ${fmt(got)}, printed ${fmt(s.cents)}`); rows.forEach(([, i]) => suspects.add(i)) }
    }
    checks.push({ id: 'section_totals', label: 'Section totals match', ok: !bad.length, detail: bad.length ? bad.join('; ') : `${p.sectionTotals.length} section total${p.sectionTotals.length > 1 ? 's' : ''} match`, suspects: [...suspects] })
  }

  // 4. Printed subtotals (e.g. per card)
  if (p.subtotals.length) {
    const bad: string[] = []; const suspects = new Set<number>()
    for (const s of p.subtotals) {
      const rows = t.map((x, i) => [x, i] as const).filter(([x]) => x.group === s.group)
      const got = sum(rows.map(([x]) => x.amountCents))
      if (got !== s.cents) { bad.push(`${s.label}: rows add up to ${fmt(got)}, printed ${fmt(s.cents)}`); rows.forEach(([, i]) => suspects.add(i)) }
    }
    checks.push({ id: 'subtotals', label: 'Subtotals match', ok: !bad.length, detail: bad.length ? bad.join('; ') : `${p.subtotals.length} subtotal${p.subtotals.length > 1 ? 's' : ''} match`, suspects: [...suspects] })
  }

  // 5. Row counts the bank printed
  if (p.creditCount !== null || p.debitCount !== null) {
    const credits = t.filter((x) => x.amountCents > 0).length
    const debits = t.filter((x) => x.amountCents < 0).length
    const parts: string[] = []; let ok = true
    if (p.creditCount !== null) { ok &&= credits === p.creditCount; parts.push(`credits ${credits} of ${p.creditCount}`) }
    if (p.debitCount !== null) { ok &&= debits === p.debitCount; parts.push(`debits ${debits} of ${p.debitCount}`) }
    checks.push({ id: 'counts', label: 'Row counts match', ok, detail: `Found ${parts.join(', ')}`, suspects: [] })
  }

  // 6. Running balance matches every printed daily balance; pinpoints the day a row is missing
  if (p.dailyBalances.length && p.openingCents !== null) {
    const days = [...p.dailyBalances].sort((a, b) => a.date.localeCompare(b.date))
    let failure: CheckResult | null = null
    let prev = ''
    for (const d of days) {
      const running = p.openingCents + sum(t.filter((x) => x.date <= d.date).map((x) => x.amountCents))
      if (running !== d.cents) {
        const suspects = t.map((x, i) => [x, i] as const).filter(([x]) => x.date > prev && x.date <= d.date).map(([, i]) => i)
        failure = { id: 'daily_balances', label: 'Daily balances match', ok: false, detail: `First mismatch on ${d.date}: running balance ${fmt(running)}, statement shows ${fmt(d.cents)} (off by ${fmt(running - d.cents)}).`, suspects }
        break
      }
      prev = d.date
    }
    checks.push(failure ?? { id: 'daily_balances', label: 'Daily balances match', ok: true, detail: `All ${days.length} daily balances match`, suspects: [] })
  }

  // 7. Nothing that looks like a transaction was left behind
  checks.push({ id: 'leftovers', label: 'No unread transaction lines', ok: st.leftovers.length === 0,
    detail: st.leftovers.length ? `${st.leftovers.length} line${st.leftovers.length > 1 ? 's' : ''} with a date and amount weren’t read: ${st.leftovers.slice(0, 3).map((l) => `p${l.page} “${l.text.slice(0, 60)}”`).join('; ')}` : 'Every dated line with an amount was read', suspects: [] })

  // 8. Signs agree with the section they came from
  const wrong = t.map((x, i) => [x, i] as const).filter(([x]) => (x.type === 'credit' || x.type === 'interest') ? x.amountCents < 0 : (x.type === 'debit' || x.type === 'fee') ? x.amountCents > 0 : false).map(([, i]) => i)
  checks.push({ id: 'signs', label: 'Debits negative, credits positive', ok: !wrong.length, detail: wrong.length ? `${wrong.length} row${wrong.length > 1 ? 's have' : ' has'} a sign that doesn’t match its section` : 'All signs agree with their sections', suspects: wrong })

  const complete = checks.every((c) => c.ok && !c.skipped) || checks.every((c) => c.ok || (c.skipped && c.id !== 'balance'))
  return { statement: st, checks, complete: complete && checks.find((c) => c.id === 'balance')?.ok === true }
}
