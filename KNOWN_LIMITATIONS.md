# Known limitations (after Phase 4)

- **End-to-end browser tests are not written yet.** They need a live Supabase project (email links, MFA). The database rules are fully tested against real Postgres; the Playwright suite (sign up → invite → upload → review → export) lands in Phase 6.
- **Supabase's built-in email sends only a few messages per hour.** Fine for a test with 2–3 people. Set up custom SMTP (DEPLOY.md step 1.7) before inviting the family.
- **Invite emails need the Netlify function.** A drag-and-drop deploy can't run it; the app then shows a link to copy instead.
- **Changing your sign-in email** isn't in the UI yet.
- **Activity for members/viewers** shows their own actions, changes made to them, and changes to folders, statements and transactions they can see.
- **The app bundle is 620 KB** (180 KB gzipped). Code splitting is part of Phase 6 performance work.
- **Undo** covers profile edits, household renames and role changes made in the last 7 days. More object types follow as they're built.
- **Banks read automatically so far: Bank of America (checking) and Chase (credit cards).** Chase checking and the other 8 banks follow; each needs a real (redacted) statement to prove it. Statements from other banks are read by the general reader, then by the AI reader if that can't prove them; either way they always go to review.
- **The Chase credit card parser has been proven on one real statement that had only a payment and interest.** Purchases, refunds and fees are covered by a layout test built from Chase's format; a real statement with purchases will confirm them.
- **The AI reader needs `ANTHROPIC_API_KEY`** and costs a few cents per statement. It sees masked text only (no account numbers, no PDF, no images), and every amount it reports must appear on the line it cites. It has been tested with a stand-in model against real statements; real-model accuracy is measured once a key is set.
- **Re-processing a statement replaces hand-edited parsed rows** (rows added by hand stay). Retry is only offered for failed or flagged statements.
- **Scanned statements take about 6 seconds a page** to read, and always go to review. A background run has 15 minutes, so one scanned statement can be up to about 100 pages.
- **Processing needs Netlify Functions.** On a drag-and-drop deploy, uploads wait in the queue until the site is deployed with the CLI or from Git.
- **Filtering by a folder shows that folder's statements only**, not its subfolders'. Open each subfolder, or group by folder.
- **Above 20,000 rows, grouping shows one line per group** (count and total); click a group to see its rows. Below 20,000, groups expand inline.
- **The grid doesn't update live** when someone else edits; it refreshes when you come back to the page or press refresh.
- **Bulk edit changes up to 5,000 rows per save**; larger selections are saved in batches of 5,000, each all-or-nothing.
