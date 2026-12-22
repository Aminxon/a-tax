# A Tax

Drop in bank statement PDFs; get every transaction stored, organized and ready for your accountant. Built for families: one shared household, a role for each person.

**Status: all 6 phases complete.** Accounts, households, roles and an append-only activity log; bulk upload and a processing queue; parsing with completeness checks (Bank of America checking and Chase credit cards proven to the cent; general and AI readers for other banks, always reviewed); a transactions grid with saved views, selection totals, edits and receipts; nested folders with sharing and a 30-day trash; reports with 6 templates, charts, Excel/PDF/CSV exports, sharing, read-only links and monthly emails; a dashboard with this month's totals; full data export and account deletion. Accuracy per bank: [fixtures/ACCURACY.md](fixtures/ACCURACY.md). What's not done yet: [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).

## Architecture

```
                         ┌──────────────────────────── Browser (React SPA, Netlify CDN) ───────────────────────────┐
                         │ sign-in + MFA · upload (TUS, resumable) · grid · review · reports · exports built here  │
                         └───────┬──────────────────────────────┬──────────────────────────────┬───────────────────┘
                     supabase-js │ queries under RLS            │ PDFs straight to Storage     │ /api/*
                                 ▼                              ▼                              ▼
 ┌──────────────────────── Supabase ────────────────────────────────────┐   ┌──────── Netlify Functions ───────────┐
 │ Postgres: RLS forced on every table, security-definer functions only │   │ send-invite        invite emails     │
 │   for writes that need checks; triggers write activity_log           │◀──│ parse-statement-   reads PDF, parses,│
 │ Auth: password, magic link, Google, TOTP (owners must)               │   │   background       checks, saves     │
 │ Storage: private "statements" and "receipts" buckets, short-lived links│◀──│ sweep-jobs         every minute      │
 │ Realtime: live activity feed                                         │   │ purge-trash        daily, 30 days    │
 └──────────────────────────────────────────────────────────────────────┘   │ share-report       read-only links   │
                                                                            │ due-reports +      monthly emails    │
                                       Anthropic API (optional) ◀───────────│   report-email-bg  (Resend)          │
                                       masked text only, AI reader          │ delete-account     erase + logout    │
                                                                            └──────────────────────────────────────┘
```

Files never pass through a function on their way in: the browser uploads to Storage with the user's own token, and Storage policies check the household and role. The parser is a plain TypeScript package, so tests and production run the same code. Every write the app makes either goes through RLS as the signed-in user or through a database function that checks the role itself; the service role is used only by the background functions.

**Processing a statement:** upload → `statements` row (status *queued*) and a `parse_jobs` row → `sweep-jobs` starts `parse-statement-background` → text with positions from pdf.js (OCR for scanned pages) → account numbers masked → bank detected → that bank's reader, else the general reader, else the AI reader → completeness checks (balance equation, section totals, counts, daily balances, no leftover lines) → rows saved, duplicates across overlapping statements flagged → *Done* only if every check passes, otherwise *Needs review* with the failing check and suspect rows.

## Repository layout

```
apps/web/              React 19 + Vite + Tailwind 4 + shadcn/ui + TanStack Query
  src/app/             providers, router and guards, layout
  src/features/        auth, onboarding, invite, members, settings, activity, dashboard, upload,
                       statements, review, transactions, folders, reports
  src/components/ui/   shadcn components
netlify/functions/     send-invite, delete-account, share-report (sync); parse-statement-background (15 min);
                       sweep-jobs (every minute); purge-trash (daily); due-reports (hourly) + report-email-background
packages/parser/       PDF text extraction with positions, account-number masking, bank detection
packages/worker/       the job runner the background function uses (tested against real Postgres)
packages/reports/      report building and the Excel, PDF and CSV writers (browser and email sender share them)
e2e/                   Playwright journey: sign up → invite → upload → review → export, against a deployed site
.github/workflows/     ci.yml on every push; e2e.yml run by hand
supabase/migrations/   schema, RLS, triggers, functions (source of truth)
supabase/setup.sql     all migrations in one file, for the SQL editor (generated)
supabase/tests/        RLS and permission tests against real Postgres
fixtures/              redacted real statements for parser tests
scripts/               SQL bundler, PDF redaction
```

## Data model

Every table carries `household_id` and has row-level security forced on. Money is stored as whole cents (`bigint`), negative for money out.

| Table | Purpose |
| --- | --- |
| `profiles` | One per user: name, phone, time zone, currency |
| `households` | The shared workspace; soft-deleted, erased 30 days later |
| `household_members` | User + household + role (`owner`, `admin`, `member`, `viewer`); exactly one owner |
| `invites` | Email, role, SHA-256 of the token, expiry, accepted / revoked |
| `activity_log` | Append-only: who, action, object, before → after, when. Written by triggers only |
| `folders`, `folder_grants` | Nested folders; extra access per member (view or edit) |
| `statements` | One per uploaded PDF: owner member, folder, SHA-256, storage path, status, period, printed totals, check results |
| `statement_pages` | Extracted text and positioned items per page (account numbers masked), OCR flag |
| `parse_jobs` | The processing queue: state, attempts, backoff, lock |
| `accounts` | Bank, type and last 4 digits per member, found from statements |
| `transactions` | One per statement line: dates, amount, type, raw and clean description, merchant, category, tags, notes, tax / business / reimbursable flags, receipt, source page and line, duplicate link, the original parsed values once edited |
| `categories`, `category_rules` | Built-in and household categories (with Schedule C lines); rules that categorize by merchant or text |
| `saved_views`, `view_defaults` | Grid filters, columns, grouping and sorting per person |
| `reports`, `report_runs` | Saved report definitions (filters, grouping, columns, template); every run and export |
| `report_schedules`, `share_links` | Monthly emails; read-only links (token hash, date range, expiry) |
| `documents` | Any financial paper kept for the record (tax returns, W-2s, 1099s, letters): type, tax year, folder, notes; private `documents` bucket |
| `folder_locks`, `folder_unlocks`, `folder_unlock_attempts` | Folder passwords (bcrypt hash, never readable), each person's 30-minute unlocks, wrong-password counting |
| `household_shares` | One household's owner lets another household report on its data; pending → active → ended, either owner can end it |

`transaction_rows` is the view the grid and reports read: transactions with their statement's folder and owner, under the same RLS.

## Roles

| | Owner | Admin | Member | Viewer / Accountant |
| --- | --- | --- | --- | --- |
| Invite people, resend, revoke | ✓ | ✓ | | |
| Change roles, remove people | ✓ | ✓ except other admins | | |
| Transfer ownership, delete household | ✓ with MFA | | | |
| Rename household | ✓ | ✓ | | |
| See the whole activity log | ✓ | ✓ | own entries | own entries |
| See statements, transactions, folders and saved reports | ✓ all | ✓ all | own and shared folders | ✓ all, read-only |
| Export transactions and reports (Excel, CSV, PDF) | ✓ | ✓ | ✓ what they see | ✓ |
| Upload, edit and categorize transactions | ✓ | ✓ | ✓ own and shared folders | |
| Add, rename and archive categories | ✓ | ✓ | | |
| Upload statements and documents (Files page) | ✓ | ✓ | ✓ own and shared folders | view and download only |
| Lock a folder with a password, remove a lock | ✓ (remove without the password with MFA) | ✓ with the password | | |
| Re-check duplicates and fix duplicate labels | ✓ | ✓ | | |
| Offer this household's data for another household's reports | ✓ | | | |
| Include shared households in reports | ✓ | ✓ | | ✓ |
| Share reports with the household, make read-only links, schedule emails | ✓ | ✓ | | |
| Download everything (zip) | ✓ | | | |
| Delete their own account | ✓ after handing over ownership | ✓ | ✓ | ✓ |

Owners must set up an authenticator app before they can use the app.

A locked folder hides its statements, transactions and documents (and its subfolders') from everyone, owners included, until that person enters the password; each unlock lasts 30 minutes. Locked folders are never included in data shared with another household.

## Develop

```bash
pnpm install
cp .env.example apps/web/.env.local      # fill in your Supabase URL and anon key
pnpm dev                                  # http://localhost:5173
```

## Test

```bash
pnpm test:db                              # RLS, permissions, queue, reports, deletion: real Postgres 15+ (TEST_DATABASE_URL)
pnpm --filter @a-tax/parser test          # every bank reader on the real redacted statements; fails below 99% per bank
pnpm --filter @a-tax/worker test          # queue worker end to end against Postgres, OCR included
pnpm --filter @a-tax/reports test         # report totals and the Excel, PDF and CSV files (100,000-row check)
pnpm --filter @a-tax/web test             # UI logic
E2E_BASE_URL=… SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… pnpm --filter @a-tax/e2e test   # full browser journey
```

The database tests load `supabase/tests/shim.sql` (Supabase's `auth.uid()`, roles, `auth.users` and Storage tables) and every migration into a fresh database, then act as real users exactly the way Supabase's API does (`set role authenticated` + JWT claims). GitHub runs all of these except the browser journey on every push.

## Deploy

See [DEPLOY.md](DEPLOY.md).

## Adding a bank parser

Every bank needs at least one real statement, redacted, before its reader counts as done. Steps:

1. **Redact a real statement.** Put the names, address and account number to remove in the `PHRASES` list of `scripts/redact.py` (locally; don't commit them), then `python3 -I scripts/redact.py in.pdf fixtures/<bank>/<bank>-<type>-<yyyy-mm>.pdf "<Bank name>"` (needs `pip install pymupdf`). It deletes the text from the PDF rather than covering it. Check with `pdftotext` that nothing personal is left, then empty `PHRASES` again.
2. **Detection.** Add the bank's id and the words that identify its statements to `BANKS` in `packages/parser/src/detect.ts` (most banks are already there).
3. **The reader.** Copy `packages/parser/src/banks/chase.ts` to `src/banks/<bank>.ts`. A reader gets the pages as positioned lines (`ExtractedPage[]`) and returns a `ParsedStatement`, or `null` if the layout isn't its own. It must:
   - return every transaction line, with the page and line ids it came from (`sourcePage`, `lineIds`);
   - read the totals the bank prints (opening and closing balance, section totals, counts, daily balances) into `printed`, so the completeness checks in `reconcile.ts` can prove nothing is missing;
   - never guess: a line it can't read goes to `leftovers`, which sends the statement to review.
4. **Register it** in `PARSERS` in `src/banks/index.ts`.
5. **Write down the right answer.** Create `packages/parser/test/golden/<file>.json` with every row checked by hand against the PDF, add the file to `FIXTURES` in `test/accuracy.test.ts`, and add a row to `fixtures/README.md` with the printed totals.
6. **Run** `pnpm --filter @a-tax/parser test`. The accuracy test fails below 99% of rows exactly right and rewrites `fixtures/ACCURACY.md`. Add a `test/<bank>.test.ts` for anything special (checks, foreign currency, multi-account statements).

Until a bank has its own reader, its statements are still read by the general reader (and the AI reader if a key is set), and always go to review.

## Roadmap

1. **Accounts, households, roles, invites, activity log** · done
2. **Storage, bulk upload (50+ PDFs, folders, ZIP), processing queue** · done
3. **Parsing engine, completeness checks, review screen** · done for Bank of America checking and Chase cards; other banks as statements arrive
4. **Transactions grid, saved views, selection stats, folders** · done
5. **Reports, exports, sharing, scheduled emails** · done
6. **Hardening, performance, browser tests, deploy guide** · done

### Next steps

- A reader for each remaining bank (Chase checking, Wells Fargo, Citi, Capital One, U.S. Bank, PNC, TD, American Express, Discover) as soon as a redacted statement for each arrives.
- A Chase card statement with purchases, to prove purchases, refunds and fees on a real statement.
- Run the browser journey against a test copy of the site (see DEPLOY.md step 5).
- Billing with Stripe when you're ready to charge; it's a placeholder today.
- Custom email sender (Resend over SMTP) before inviting more than a few people.
