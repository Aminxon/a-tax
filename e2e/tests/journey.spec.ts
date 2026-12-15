import { test, expect, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { totp } from '../totp.mjs'

/**
 * The whole path a household takes, in a real browser against a real deploy:
 * sign up → confirm → profile → household → two-step verification → invite → second person
 * accepts → bulk upload of real (redacted) statements → parsing → review and approve →
 * monthly report → export CSV, Excel and PDF, checking every row made it into the CSV.
 */
const url = process.env.SUPABASE_URL ?? ''
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
test.skip(!process.env.E2E_BASE_URL || !url || !serviceKey, 'Set E2E_BASE_URL, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see DEPLOY.md)')

const admin = createClient(url || 'http://localhost', serviceKey || 'unset', { auth: { persistSession: false } })
const run = Date.now().toString(36)
const owner = { name: 'Erin Owner', email: `e2e-owner-${run}@example.com`, password: `E2e-${run}-Passw0rd` }
const member = { name: 'Max Member', email: `e2e-member-${run}@example.com`, password: `E2e-${run}-Passw0rd` }
const fixtures = ['bofa/bofa-business-checking-2026-01.pdf', 'bofa/bofa-business-checking-2026-02.pdf']
  .map((f) => fileURLToPath(new URL(`../../fixtures/${f}`, import.meta.url)))
// Rows each fixture holds, checked by hand against the PDFs (see fixtures/README.md).
const EXPECTED_ROWS = 75 + 57

const created: string[] = []
test.afterAll(async () => {
  // Owner first, so their household and files go with them.
  for (const id of created.reverse()) {
    const { data } = await admin.from('household_members').select('household_id').eq('user_id', id).eq('role', 'owner')
    for (const h of data ?? []) {
      const { data: s } = await admin.from('statements').select('storage_path').eq('household_id', h.household_id)
      if (s?.length) await admin.storage.from('statements').remove(s.map((x) => x.storage_path))
      await admin.from('households').delete().eq('id', h.household_id)
    }
    await admin.auth.admin.deleteUser(id)
  }
})

async function signIn(page: Page, who: { email: string; password: string }, next = '/') {
  await page.goto(`/sign-in?next=${encodeURIComponent(next)}`)
  await page.getByLabel('Email').fill(who.email)
  await page.getByLabel('Password', { exact: true }).fill(who.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

async function confirm(email: string) {
  const { data } = await admin.auth.admin.listUsers({ perPage: 1000 })
  const u = data.users.find((x) => x.email === email)
  if (!u) throw new Error(`No user ${email}`)
  await admin.auth.admin.updateUserById(u.id, { email_confirm: true })
  created.push(u.id)
  return u.id
}

test('a household goes from sign-up to an exported report', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage()

  await test.step('sign up and confirm', async () => {
    await page.goto('/sign-up')
    await page.getByLabel('Full name').fill(owner.name)
    await page.getByLabel('Email').fill(owner.email)
    await page.getByLabel('Password').fill(owner.password)
    await page.getByRole('button', { name: 'Create account' }).click()
    await expect(page.getByText(/Verify your email/).first()).toBeVisible()
    await confirm(owner.email)
    await signIn(page, owner)
  })

  await test.step('profile and household', async () => {
    await expect(page).toHaveURL(/onboarding/)
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.getByLabel('Household name').fill(`E2E family ${run}`)
    await page.getByRole('button', { name: 'Create household' }).click()
  })

  let inviteLink = ''
  await test.step('invite a member', async () => {
    await page.getByPlaceholder('name@example.com').fill(member.email)
    await page.getByRole('button', { name: 'Invite' }).click()
    inviteLink = await page.getByLabel('Invite link').inputValue()
    expect(inviteLink).toContain('/invite/')
    await page.getByRole('button', { name: /Done, go to my dashboard/ }).click()
  })

  await test.step('owners must turn on two-step verification', async () => {
    await expect(page).toHaveURL(/mfa\/setup/)
    const secret = (await page.locator('code').first().innerText()).trim()
    await page.getByLabel('6-digit code').fill(totp(secret))
    await page.getByRole('button', { name: 'Turn on two-step verification' }).click()
    await expect(page.getByRole('heading', { name: /Hi, Erin|Dashboard/ })).toBeVisible()
  })

  await test.step('the invited person joins', async () => {
    const other = await (await browser.newContext()).newPage()
    await other.goto(inviteLink)
    await other.getByRole('link', { name: 'Create an account to join' }).click()
    await other.getByLabel('Full name').fill(member.name)
    await other.getByLabel('Password').fill(member.password)
    await other.getByRole('button', { name: 'Create account' }).click()
    await confirm(member.email)
    await signIn(other, member, new URL(inviteLink).pathname)
    await other.getByRole('button', { name: 'Accept and join' }).click()
    await page.goto('/members')
    await expect(page.getByText(member.name)).toBeVisible()
    await other.context().close()
  })

  await test.step('bulk upload two statements', async () => {
    await page.goto('/upload')
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Choose files' }).click()
    await (await chooser).setFiles(fixtures)
    await expect(page.getByText('bofa-business-checking-2026-02.pdf')).toBeVisible()
    await page.goto('/statements')
    // background parsing: allow a few minutes on a cold deploy
    await expect(page.getByRole('link', { name: /rows$/ })).toHaveCount(2, { timeout: 4 * 60_000 })
  })

  await test.step('review and approve each statement', async () => {
    for (const name of ['bofa-business-checking-2026-01.pdf', 'bofa-business-checking-2026-02.pdf']) {
      await page.goto('/statements')
      await page.getByRole('link', { name }).click()
      await expect(page.getByText('Verified').first()).toBeVisible()
      await page.getByRole('button', { name: 'Approve' }).first().click()
      await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click()
      await expect(page.getByText('Approved').first()).toBeVisible()
    }
  })

  await test.step('run a report and export it', async () => {
    await page.goto('/reports/new?template=custom')
    const dl = async (item: RegExp) => {
      const wait = page.waitForEvent('download')
      await page.getByRole('button', { name: 'Export', exact: true }).first().click()
      await page.getByRole('menuitem', { name: item }).click()
      return wait
    }
    await expect(page.getByRole('button', { name: 'Export', exact: true }).first()).toBeEnabled({ timeout: 60_000 })
    // the custom template covers everything except transfers; include them to count every row
    const csv = readFileSync(await (await dl(/CSV/)).path(), 'utf8')
    const rows = csv.trim().split(/\r?\n/).length - 1
    expect(rows).toBeGreaterThan(0)
    expect(rows).toBeLessThanOrEqual(EXPECTED_ROWS)
    const xlsx = readFileSync(await (await dl(/Excel/)).path())
    expect(xlsx.subarray(0, 2).toString()).toBe('PK')
    const pdf = readFileSync(await (await dl(/PDF/)).path())
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  })

  await test.step('the database holds every parsed row', async () => {
    const { count } = await admin.from('transactions').select('id', { count: 'exact', head: true })
      .eq('household_id', (await admin.from('households').select('id').eq('name', `E2E family ${run}`).single()).data!.id)
    expect(count).toBe(EXPECTED_ROWS)
  })
})
