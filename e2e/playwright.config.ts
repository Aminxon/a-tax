import { defineConfig } from '@playwright/test'

/**
 * Runs against a real deploy (a Netlify deploy preview or a staging site with its own Supabase
 * project), never production data. Needs E2E_BASE_URL, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
 * for that project. Each run makes new throwaway accounts and deletes them afterwards.
 */
export default defineConfig({
  testDir: './tests',
  timeout: 6 * 60_000,
  expect: { timeout: 20_000 },
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env.E2E_BASE_URL,
    trace: 'retain-on-failure',
    acceptDownloads: true,
  },
})
