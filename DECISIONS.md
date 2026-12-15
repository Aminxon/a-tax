# Decisions

Choices made where the brief left room, newest last. Each one can be revisited.

| # | Date | Decision | Why |
| --- | --- | --- | --- |
| 1 | 2026-12-15 | Parse PDFs in Node with pdfjs-dist, no Python worker | Netlify Functions run JS/TS and Go only. pdfjs gives x/y positions for every text item. |
| 2 | 2026-12-15 | Browser uploads straight to Supabase Storage over TUS with a signed upload token | Netlify sync functions cap bodies at 6 MB; files must never pass through a function. |
| 3 | 2026-12-15 | Parse queue is a Postgres table; a scheduled sweep retries stuck jobs | Background function payloads cap at 256 KB and runs at 15 minutes; a crashed parse must never be lost. |
| 4 | 2026-12-15 | **No cap on transactions.** Every transaction on every page is parsed, and a statement is only marked Done when its rows prove complete | Approved by Anthony: one missing row hurts the people this app is for. See "Completeness checks" below. |
| 5 | 2026-12-15 | Billing is a placeholder ("Free test plan"); no payment provider | Approved by Anthony: nobody is charged yet. |
| 6 | 2026-12-15 | Real statements used as test fixtures are redacted with true redaction (text removed, not just covered) | Names, addresses, full account numbers, payee names, Zelle memos and customer reference IDs are removed. Amounts, dates and merchant names are kept so the parser is tested on real layouts. |
| 7 | 2026-12-15 | All membership changes go through database functions; tables have no direct write policies | Rules like "admins can't change other admins" and "one owner per household" are enforced in one place the UI can't bypass. |
| 8 | 2026-12-15 | Owner-only actions (transfer ownership, delete household) require an `aal2` session, checked in the database | MFA is enforced for owners server-side, not just in the UI. |
| 9 | 2026-12-15 | Activity log rows come only from triggers; UPDATE, DELETE and TRUNCATE raise an error for every role | Append-only even for the table owner and the service role. |
| 10 | 2026-12-15 | Logins are logged by a trigger on `auth.users.last_sign_in_at` | Fires on every successful sign-in without client cooperation. |
| 11 | 2026-12-15 | Invite tokens are 256-bit random, stored only as SHA-256; links expire after 7 days; resending rotates the token | A leaked database row can't be turned into a working invite. |
| 12 | 2026-12-15 | Admins can invite admins but can't change or remove another admin; only the owner can | Prevents admins removing each other. |
| 13 | 2026-12-15 | Dark/light theme follows the system by default with a manual override | |
| 14 | 2026-12-15 | Without email configured, invites show a copyable link instead of failing | "Never fail silently": the person always gets a working path. |
| 15 | 2026-12-15 | Uploads use the person's own session plus Storage RLS, not a signed-token function | Storage only accepts a file at the exact path `begin_upload()` reserved for that person, so the guarantee is the same, with one less server hop. It also keeps uploads working on a static-only deploy. |
| 16 | 2026-12-15 | Upload limits: 50 MB per PDF, 500 MB per ZIP, 1,000 files per person per hour, 4 uploads in parallel, 6 MB resumable chunks | Bank statements are rarely over 5 MB; the hourly cap stops runaway scripts without getting in the way of a 50+ file batch. |
| 17 | 2026-12-15 | The background worker connects to Postgres directly (Supabase transaction pooler) and switches to the service role | Lets the same worker code be tested against a real Postgres, and keeps all queue rules in SQL. |
| 18 | 2026-12-15 | Until bank parsers ship (Phase 3), processed statements stop at **Needs Review** with an explicit reason | No status claims more than was done. |
| 19 | 2026-12-15 | Numbers right after `#` (store and receipt numbers like `#000820319`) are not masked | They identify the store, not the customer, and masking them would change merchant descriptions. |
| 20 | 2026-12-15 | A file is identified by its SHA-256; the same file can't be stored twice in one household, even under another name | Overlapping downloads are common; this is the first of two duplicate guards (the second is per-transaction, Phase 3). |
| 21 | 2026-12-15 | Folders exist from Phase 2 so uploads can be filed; folder permissions, trash and copy arrive in Phase 4 | Members can create folders; viewers can't see folders until grants exist. |
| 22 | 2026-12-15 | A member can only upload statements as their own; owners and admins can upload for anyone | Matches "members track only their own spending". |
| 23 | 2026-12-15 | A statement is marked done automatically only when the bank's own figures prove every row | That means opening + rows = closing, plus every other check the bank's layout allows (section totals, subtotals, item counts, daily balances, no unread lines). Anything less goes to Needs review with the failed checks named. Rows seen on another statement of the same account also send it to review. |
| 24 | 2026-12-15 | Hand fixes keep the parser's original | `update_transaction` stores the first-read date, amount, type and description in `original`, and every change is in the activity log. Re-processing a statement replaces parsed rows but keeps rows people added by hand. |
| 25 | 2026-12-15 | Approval needs the rows to add up | If they don't, only an owner or admin can approve, and they must write why. The note is kept on the statement. |
| 26 | 2026-12-15 | Categories map to Schedule C lines | Built-in rules use the card's merchant category code (MCC) and common wording; a person's choice always wins, and "Always for this merchant" saves a household rule that also updates earlier rows not set by hand. |
| 27 | 2026-12-15 | Duplicates are marked, not deleted | Same account, date, amount and words on a different statement. A person removes the copy or clears the mark. |
| 28 | 2026-12-15 | The review screen draws the PDF itself (pdf.js on a canvas) | instead of embedding it, so the strict CSP stays and the exact lines a row came from can be highlighted. |
| 29 | 2026-12-15 | Scanned pages are read with OCR (Tesseract) inside our own background function, then go through the same bank parser and checks | No page image leaves our servers. OCR misreads are caught by the bank's own totals, the same way as any other error. |
| 30 | 2026-12-15 | A scanned statement always goes to review, even when every check passes | The amounts are proven, but names and descriptions were read from an image. A person glances over them. |
| 31 | 2026-12-15 | The OCR model and an engine build with its wasm embedded live in `packages/parser/ocr-data/`, loaded through a one-line patch to tesseract.js | Netlify's bundler drops files under `node_modules` from `included_files`, so the separate `.wasm` never reached the function. Tested by running the unzipped bundle. |
| 32 | 2026-12-15 | pnpm uses a flat `node_modules` (`node-linker=hoisted`) | Serverless bundling and native modules (`@napi-rs/canvas`) resolve reliably without pnpm's symlinked layout. |
| 33 | 2026-12-15 | Netlify functions import the worker and parser by relative path, not as workspace packages | As packages they were left out of the bundle as raw TypeScript and the function couldn't start. Found by loading the built bundle. |
| 34 | 2026-12-15 | General reader for unknown banks: reads date/description/amount rows by column position and running balance; its result always goes to review | Statements from banks without a parser still get checked rows instead of none. Proven on all three fixtures as if the bank were unknown. |
| 35 | 2026-12-15 | AI reader (Claude Opus 5.5, server-side refusal fallback on) as the last resort, only when no bank parser fits and the general reader can't prove its rows | Sends masked text only, 3 pages per request so there is no row limit. Every amount must appear on its cited line and balances it can't point to are discarded, so it can't fake completeness. Always goes to review. |
| 36 | 2026-12-15 | Folder sharing: grants per member or per role ("all members", "all viewers"), read or write, inherited by every subfolder | One share covers a whole year's tree. Viewers can never get write. Owners and admins already see everything, so they can't be granted. |
| 37 | 2026-12-15 | A member can always edit folders they created (and everything under them) | Members organise their own uploads without asking an admin. |
| 38 | 2026-12-15 | Copying a folder copies the folder tree and its shares, not the statements | Each statement stays in one place, so its rows are never counted twice in reports. |
| 39 | 2026-12-15 | Deleting goes to a 30-day trash, in batches: a folder, its subfolders and their statements restore together. A daily job (`purge-trash`) removes items older than 30 days, files included | Nothing is lost by a misclick, and "delete" really deletes after 30 days. |
| 40 | 2026-12-15 | Up to 20,000 visible rows the grid loads everything and works in the browser; above that, sorting, filters, groups and selection totals run in the database, 200 rows at a time | Instant interaction for typical households, and no limit for large ones. Tested at 120,000 rows: every query under 0.3 s. Browser and database give identical results (10 parity tests). |
| 41 | 2026-12-15 | Transaction visibility is checked once per query against the set of readable statements, not once per row | The per-row check took 10 s at 120,000 rows; the set check takes 0.05 s with the same rules. |
| 42 | 2026-12-15 | Uploading into a folder needs write access to it; the grid only shows editors on rows the person can actually change | People aren't offered edits that would fail. |
| 43 | 2026-12-15 | Saved views are personal, can be shared with the household (read-only for others), and each person picks one default | Everyone keeps their own layout; a shared "Accountant view" still can't be changed by others. |
| 44 | 2026-12-15 | Report filters are compiled by the database (`report_spec`) for every path: the builder, shared reports, links and emails | One definition always gives the same rows. Filters are data, never SQL. |
| 45 | 2026-12-15 | Reports always leave out duplicates from overlapping statements, and leave out transfers between accounts unless asked | Moving money between your own accounts isn't spending, and a duplicate would double-count. Both are stated on every report and export. |
| 46 | 2026-12-15 | Only owners and admins can share a report with the household, create links or schedule emails. A shared report shows everything its filters match; only the dates can be changed by others | A shared report is "what the admin sees", so it needs no extra folder grants for the accountant. It stops being shared if its creator stops being an owner or admin. |
| 47 | 2026-12-15 | Read-only links: random 256-bit token, only its SHA-256 stored, 1–90 days, revocable, frozen dates, rate-limited, 1,000 rows per response | Works without an account for an outside accountant, and stops at once when turned off. |
| 48 | 2026-12-15 | Exports are built in the browser (and by the email sender) from the same code: XLSX written directly (Summary, Details, Statements sheets), PDF with jsPDF, CSV with a BOM and formula-safe text | No file passes through a function from the browser; amounts are real numbers and dates real dates in Excel. |
| 49 | 2026-12-15 | Monthly emails cover the previous calendar month and go out on the chosen day (1–28) at 13:00 UTC; a schedule is moved to next month when claimed | A crash can't send twice; every send or failure is saved on the schedule and in the activity log. |
| 50 | 2026-12-15 | Reports load every row (1,000 per request) and check the count before showing anything | No cap and no silent truncation: if rows change mid-load, the report asks to be run again instead of showing partial totals. |

## Completeness checks (decision 4)

A statement is marked **Done** only when all of these agree. If any fails, it goes to **Needs Review** with the failing check and the suspect rows highlighted.

1. Opening balance + credits − debits − fees = closing balance, to the cent.
2. Each section's parsed rows sum to that section's printed total (e.g. "Total deposits and other credits").
3. Card subtotals match (Bank of America prints "Subtotal for card account").
4. Row counts match the printed counts where the bank prints them. Bank of America prints "# of deposits/credits" and "# of withdrawals/debits"; the debit count includes service fees (checked on both January and February 2026 fixtures: 63 + 3 = 66 and 47 + 3 = 50).
5. Where a daily balance table exists, the running balance after each day's rows equals that day's printed balance. This pinpoints the exact day a row is missing.
6. Every line on a transaction page that starts with a date and ends with an amount is consumed by exactly one parsed row; leftovers are reported, never dropped.
