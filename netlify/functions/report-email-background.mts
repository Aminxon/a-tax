import { buildReport, fileBase, money, normalizeDef, previousMonth, type BuiltReport } from '../../packages/reports/src/index.ts'
import { toCSV } from '../../packages/reports/src/csv.ts'
import { toXLSX } from '../../packages/reports/src/xlsx.ts'
import { toPDF } from '../../packages/reports/src/pdf.ts'
import { connect, env, siteUrl } from '../lib/shared.ts'
import { lookups, reportRows } from '../lib/reports.ts'

/**
 * Background (15 minutes): claims due monthly report emails and sends each one for the previous
 * calendar month, with the chosen files attached. A schedule is moved to next month when it is
 * claimed, so a crash can't send it twice; the outcome (sent or failed, with the reason) is saved
 * and logged either way. Takes no input: anyone calling it can only send what is already due.
 */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const b64 = (u: Uint8Array | string) => Buffer.from(typeof u === 'string' ? Buffer.from(u, 'utf8') : u).toString('base64')

function emailHtml(r: BuiltReport, link: string) {
  const rows = r.groups.slice(0, 15).map((g) => `<tr><td style="padding:6px 0;border-top:1px solid #e4e4e7">${esc(g.label)}</td><td style="padding:6px 0;border-top:1px solid #e4e4e7;text-align:right">${g.count}</td><td style="padding:6px 0;border-top:1px solid #e4e4e7;text-align:right">${esc(money(g.netCents))}</td></tr>`).join('')
  return `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:auto;padding:24px;color:#18181b">
  <p style="font-size:18px;font-weight:600;margin:0">${esc(r.title)}</p>
  <p style="color:#71717a;margin:4px 0 20px">${esc([r.household, r.periodLabel].filter(Boolean).join(' · '))}</p>
  <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:16px">
    <tr><td>Transactions</td><td style="text-align:right">${r.totals.count}</td></tr>
    <tr><td>Money in</td><td style="text-align:right">${esc(money(r.totals.inCents))}</td></tr>
    <tr><td>Money out</td><td style="text-align:right">${esc(money(-r.totals.outCents))}</td></tr>
    <tr><td><b>Net</b></td><td style="text-align:right"><b>${esc(money(r.totals.netCents))}</b></td></tr>
  </table>
  ${rows ? `<table style="width:100%;border-collapse:collapse;font-size:13px"><tr style="color:#71717a"><td>Group</td><td style="text-align:right">Rows</td><td style="text-align:right">Net</td></tr>${rows}</table>${r.groups.length > 15 ? `<p style="color:#71717a;font-size:12px">and ${r.groups.length - 15} more in the attachments.</p>` : ''}` : ''}
  <p style="font-size:13px;margin-top:20px">Every transaction is in the attached files.${link ? ` <a href="${link}">Open A Tax</a>` : ''}</p>
  <p style="color:#a1a1aa;font-size:12px">You get this because someone in ${esc(r.household ?? 'the household')} scheduled it in A Tax. An owner or admin can change or stop it on the report.</p></div>`
}

export default async () => {
  const resendKey = env('RESEND_API_KEY')
  const from = env('EMAIL_FROM')
  const started = Date.now()
  const db = await connect()
  let sent = 0, failed = 0
  try {
    while (Date.now() - started < 12 * 60_000) {
      await db.query('begin')
      await db.query('set local role service_role')
      const due = (await db.query('select * from public.claim_due_schedules(5)')).rows
      await db.query('commit')
      if (!due.length) break
      for (const s of due) {
        const { from: dFrom, to: dTo } = previousMonth(new Date().toISOString().slice(0, 10))
        let rows = 0
        try {
          await db.query('begin')
          await db.query('set local role service_role')
          const rep = (await db.query('select name, household_id, definition from public.reports where id = $1 and deleted_at is null', [s.report_id])).rows[0]
          if (!rep) throw new Error('The report was deleted')
          const def = normalizeDef(rep.definition)
          const data = await reportRows(db, rep.household_id, def, dFrom, dTo)
          const lk = await lookups(db, rep.household_id)
          await db.query('commit')
          rows = data.length
          const report = buildReport({ title: rep.name, def: { ...def, range: { preset: 'custom', from: dFrom, to: dTo } }, rows: data, lookups: lk, from: dFrom, to: dTo })
          const base = fileBase(report)
          const attachments = (s.formats as string[]).map((f) => f === 'csv' ? { filename: `${base}.csv`, content: b64(toCSV(report, lk)) }
            : f === 'xlsx' ? { filename: `${base}.xlsx`, content: b64(toXLSX(report, lk)) } : { filename: `${base}.pdf`, content: b64(toPDF(report, lk)) })
          const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { authorization: `Bearer ${resendKey}`, 'content-type': 'application/json' },
            body: JSON.stringify({ from, to: s.recipients, subject: `${rep.name}: ${report.periodLabel}`, html: emailHtml(report, siteUrl()), attachments }),
          })
          if (!res.ok) throw new Error(`The email service said ${res.status}: ${(await res.text()).slice(0, 200)}`)
          await db.query('begin'); await db.query('set local role service_role')
          await db.query('select public.finish_schedule($1, true, null, $2, $3, $4)', [s.id, rows, dFrom, dTo])
          await db.query('commit')
          sent++
        } catch (e) {
          await db.query('rollback').catch(() => {})
          failed++
          console.error('report email failed', s.id, e)
          await db.query('begin'); await db.query('set local role service_role')
          await db.query('select public.finish_schedule($1, false, $2, $3, $4, $5)', [s.id, (e as Error).message ?? String(e), rows, dFrom, dTo])
          await db.query('commit')
        }
      }
    }
  } finally {
    console.log(JSON.stringify({ sent, failed }))
    await db.end()
  }
}
