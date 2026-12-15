# A Tax

Drop in bank statement PDFs; get every transaction stored, organized and ready for your accountant. Built for families: one shared household, a role for each person.

**Status: Phase 5 of 6 complete.** Accounts, households, roles and activity log; bulk upload and processing queue; parsing with completeness checks (Bank of America checking and Chase credit cards proven to the cent, general and AI readers for other banks, always reviewed); transactions grid with saved views, selection totals, inline and bulk edits, receipts; nested folders with sharing and a 30-day trash; reports with 6 templates, charts, Excel/PDF/CSV exports, household sharing, revocable read-only links and monthly emails. Accuracy per bank: [fixtures/ACCURACY.md](fixtures/ACCURACY.md). See [Roadmap](#roadmap).

## Architecture

```
 Browser (React SPA on Netlify CDN)
   │  supabase-js: auth, queries (RLS), Realtime feed
   │  PDFs ──── resumable upload (TUS, signed token) ────────────┐   (Phase 2)
   ▼                                                              ▼
 Netlify Functions                                        Supabase
   /api/send-invite   (sync)  ── checks invite via RLS ──▶  Postgres + RLS on every table
   parse-statement    (background, Phase 2–3) ───────────▶   append-only activity_log (triggers)
   sweep-jobs         (scheduled, Phase 2)                  Auth (password, magic link, Google, TOTP MFA)
                                                            Storage (private bucket, Phase 2)
                                                            Realtime (activity feed)
```

Files never pass through a function. The parser is a plain TypeScript package so tests and production run the same code. The full design, schema and parsing pipeline are in the design doc.

## Repository layout

```
apps/web/              React 19 + Vite + Tailwind 4 + shadcn/ui + TanStack Query
  src/app/             providers, router and guards, layout
  src/features/        auth, onboarding, invite, members, settings, activity, dashboard
  src/components/ui/   shadcn components
netlify/functions/     send-invite (sync), parse-statement-background (15 min), sweep-jobs (every minute), purge-trash (daily),
                       share-report (sync, read-only links), due-reports (hourly) + report-email-background
packages/parser/       PDF text extraction with positions, account-number masking, bank detection
packages/worker/       the job runner the background function uses (tested against real Postgres)
supabase/migrations/   schema, RLS, triggers, functions (source of truth)
supabase/setup.sql     all migrations in one file, for the SQL editor (generated)
supabase/tests/        RLS and permission tests against real Postgres
fixtures/              redacted real statements for parser tests
scripts/               SQL bundler, PDF redaction
```

## Data model

| Table | Purpose |
| --- | --- |
| `profiles` | One per user: name, phone, time zone, currency |
| `households` | The shared workspace; soft-deleted |
| `household_members` | User + household + role (`owner`, `admin`, `member`, `viewer`); exactly one owner |
| `invites` | Email, role, SHA-256 of the token, expiry, accepted / revoked |
| `activity_log` | Append-only: who, action, object, before → after, when |
| `folders` | Nested folders (parent_id) |
| `statements` | One per uploaded PDF: owner member, folder, SHA-256, storage path, status and reason |
| `statement_pages` | Extracted text and positioned text items per page (account numbers masked) |
| `parse_jobs` | The processing queue: state, attempts, backoff, lock |

Later phases add `accounts`, `statements`, `parse_jobs`, `transactions`, `categories`, `category_rules`, `folders`, `saved_views`, `reports` and more, all carrying `household_id` and RLS.

## Roles

| | Owner | Admin | Member | Viewer / Accountant |
| --- | --- | --- | --- | --- |
| Invite people, resend, revoke | ✓ | ✓ | | |
| Change roles, remove people | ✓ | ✓ except other admins | | |
| Transfer ownership, delete household | ✓ with MFA | | | |
| Rename household | ✓ | ✓ | | |
| See the whole activity log | ✓ | ✓ | own entries | own entries |

Owners must set up an authenticator app before they can use the app.

## Develop

```bash
pnpm install
cp .env.example apps/web/.env.local      # fill in your Supabase URL and anon key
pnpm dev                                  # http://localhost:5173
```

## Test

```bash
pnpm --filter @a-tax/web test             # UI logic
pnpm test:db                              # RLS + permissions; needs Postgres 15+ (TEST_DATABASE_URL)
pnpm --filter @a-tax/parser test          # extraction + masking on the real redacted statements
pnpm --filter @a-tax/worker test          # queue worker end to end against Postgres
```

The database tests load `supabase/tests/shim.sql` (Supabase's `auth.uid()`, roles and `auth.users`) and every migration into a fresh database, then act as real users exactly the way Supabase's API does (`set role authenticated` + JWT claims).

## Deploy

See [DEPLOY.md](DEPLOY.md).

## Adding a bank parser

One file per bank in `packages/parser/src/banks/`, a redacted statement and its expected JSON in `fixtures/<bank>/`, and an entry in `packages/parser/test/accuracy.test.ts`, which fails the build below 99% per bank.

## Roadmap

1. **Accounts, households, roles, invites, activity log** · done
2. **Storage, bulk upload (50+ PDFs, folders, ZIP), processing queue** · done
3. **Parsing engine, completeness checks, review screen** · done for Bank of America checking and Chase cards; other banks as statements arrive
4. **Transactions grid, saved views, selection stats, folders** · done
5. **Reports, exports, sharing, scheduled emails** · done
6. Hardening, performance, full Playwright suite, deploy polish
