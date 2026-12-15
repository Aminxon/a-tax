# Known limitations (Phase 2)

- **End-to-end browser tests are not written yet.** They need a live Supabase project (email links, MFA). The database rules are fully tested against real Postgres; the Playwright suite (sign up → invite → upload → review → export) lands in Phase 6.
- **Supabase's built-in email sends only a few messages per hour.** Fine for a test with 2–3 people. Set up custom SMTP (DEPLOY.md step 1.7) before inviting the family.
- **Invite emails need the Netlify function.** A drag-and-drop deploy can't run it; the app then shows a link to copy instead.
- **Changing your sign-in email** isn't in the UI yet.
- **Activity for members/viewers** shows only their own actions and changes made to them. It widens to shared folders and items in Phase 4.
- **The app bundle is 620 KB** (180 KB gzipped). Code splitting is part of Phase 6 performance work.
- **Undo** covers profile edits, household renames and role changes made in the last 7 days. More object types follow as they're built.
- **Statements stop at Needs Review** until the bank parsers land in Phase 3. Text from every page is already extracted and stored (account numbers masked).
- **Scanned (image-only) pages** are detected and flagged; OCR runs from Phase 3.
- **A file uploaded for the wrong person or folder** can't be moved from the UI yet (the database function exists; the screen comes with folders in Phase 4).
- **Processing needs Netlify Functions.** On a drag-and-drop deploy, uploads wait in the queue until the site is deployed with the CLI or from Git.
- **Deleting a statement** isn't available yet; it arrives with the 30-day trash in Phase 4. Originals are kept permanently by design.
