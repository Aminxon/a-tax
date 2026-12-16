# Deploying A Tax

About 15 minutes. You need a free [Supabase](https://supabase.com) account and a free [Netlify](https://netlify.com) account.

## 1. Create the database (Supabase)

1. In Supabase, click **New project**. Pick a strong database password and the region closest to you.
2. When it's ready, open **SQL Editor → New query**, paste the whole of `supabase/setup.sql`, and click **Run**. It should finish with "Success. No rows returned." It is safe to run again.
3. Open **Authentication → URL Configuration**:
   - **Site URL**: your Netlify address, e.g. `https://a-tax-test.netlify.app` (update this after step 2 if you don't know it yet).
   - **Redirect URLs**: add `https://a-tax-test.netlify.app/auth/callback` (and `http://localhost:5173/auth/callback` for local development).
4. Open **Authentication → Sign In / Providers → Email** and make sure **Confirm email** is on.
5. **Two-step verification** (TOTP) is on by default under **Authentication → Multi-Factor**. Leave it on; owners are required to use it.
6. Optional, **Google sign-in**: **Authentication → Sign In / Providers → Google**, paste a Google OAuth client ID and secret. Until you do, the Google button shows "Google sign-in is not turned on for this site yet."
7. Recommended, **email delivery**: Supabase's built-in email sender only sends a few emails per hour, which is fine for a test but not for real use. Under **Authentication → Emails → SMTP Settings**, plug in [Resend](https://resend.com) (host `smtp.resend.com`, port 465, user `resend`, password = your Resend API key).
8. **Harden sign-in** (recommended before inviting family):
   - **Authentication → Sign In / Providers → Email**: minimum password length **10**, require lowercase, uppercase and digits (the app asks for the same), and turn on **Leaked password protection** if your plan has it.
   - **Authentication → Rate Limits**: keep the defaults or lower them; they limit sign-in, sign-up and email attempts per IP.
   - **Authentication → Sessions**: optionally set an inactivity timeout (for example 7 days).
9. **Backups**: on the free plan Supabase keeps daily backups for a short time only. For real family data, upgrade to a plan with point-in-time recovery, or use the owner's **Settings → Household → Download everything** regularly.
10. Open **Project Settings → API** and copy the **Project URL** and the **anon / publishable** key. Both are safe to put in the browser; Row Level Security protects the data.

## 2. Put the site on Netlify

Pick one.

### Option A: Netlify CLI (full app, including invite emails)

From the unzipped `a-tax` folder, with Node 22 installed:

```bash
npm install -g netlify-cli pnpm
netlify login
netlify init            # "Create & configure a new project", no Git needed
netlify env:set VITE_SUPABASE_URL "https://YOUR-PROJECT.supabase.co"
netlify env:set VITE_SUPABASE_ANON_KEY "your-anon-key"
netlify env:set VITE_APP_URL "https://YOUR-SITE.netlify.app"
netlify deploy --build --prod
```

### Option B: Drag and drop (quickest; no background processing)

Netlify Drop only hosts static files, so no functions run: no invite emails (the app shows a link to copy instead) and, from Phase 2 on, **no processing of uploaded statements**. Uploads still land safely in storage and wait in the queue; they're processed as soon as the site is deployed with Option A or C.

1. Build once with your values: `VITE_SUPABASE_URL=… VITE_SUPABASE_ANON_KEY=… pnpm install && pnpm build`
2. Drag `apps/web/dist` onto <https://app.netlify.com/drop>.

### Option C: Git (recommended now that the code is on GitHub)

In Netlify: **Add new project → Import an existing project → GitHub → `a-tax`**. Leave the build settings as they are; `netlify.toml` already holds the build command, publish folder, functions folder, SPA redirect and security headers. Add the environment variables below in **Site configuration → Environment variables**, then **Deploys → Trigger deploy**. From then on every push to `main` deploys by itself, and every pull request gets its own preview address.

## 3. Environment variables

| Name | Where it's used | Secret? |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | Browser and functions | No |
| `VITE_SUPABASE_ANON_KEY` | Browser and functions | No (RLS protects data) |
| `VITE_APP_URL` | Links in invites | No |
| `RESEND_API_KEY` | `send-invite` and monthly report emails (`report-email-background`) | **Yes**, Netlify only |
| `EMAIL_FROM` | Invites and report emails, e.g. `A Tax <reports@yourdomain.com>` | No |
| `SUPABASE_SERVICE_ROLE_KEY` | Background worker (reads uploaded PDFs), daily trash purge (deletes files older than 30 days, and households 30 days after their owner deleted them) and account deletion. Supabase → Project Settings → API Keys → **secret / service_role** | **Yes**, Netlify only, never `VITE_` |
| `ANTHROPIC_API_KEY` | Background worker's AI reader, used only for layouts no built-in reader knows. Optional: without it those statements stop at Needs review with their pages stored. Create one at console.anthropic.com → API Keys | **Yes**, Netlify only |
| `SUPABASE_DB_URL` | Background worker, sweeper, daily trash purge, account deletion, read-only report links and monthly report emails. Supabase → **Connect** → Transaction pooler URI (port 6543, user `postgres.<project-ref>`, host `…pooler.supabase.com`), with your database password filled in. Use a password of letters and digits only; symbols must otherwise be URL-encoded. A wrong value shows as "password authentication failed" in the sweep-jobs log | **Yes**, Netlify only |

Anything starting with `VITE_` ends up in the browser. Never put a secret in a `VITE_` variable.

`VITE_` values are copied into the site when it's built, so after adding or changing one, the site must be built again: push a commit, or in Netlify use **Deploys → Trigger deploy → Clear cache and deploy site**. Until then the site shows "This site isn't connected to its database yet". (In Netlify's newer layout, variables live under **Manage → Keys and secrets**.)

## Updating the database after a new release

Run the newest `supabase/setup.sql` in the SQL Editor again. It's written to be safe to re-run: it only adds what's missing and replaces functions and policies with their new versions. Your data is untouched.

If the SQL Editor says the snippet is too large to save, run only the newest files from `supabase/migrations/` (the ones added since your last update), oldest first. Each is small and also safe to re-run.

## 4. Custom domain

Netlify → **Domain management → Add a domain**, follow the DNS steps; HTTPS is automatic. Then update `VITE_APP_URL`, the Supabase **Site URL** and **Redirect URLs** to the new domain, and redeploy.

## 5. Automatic checks on GitHub

Every push runs `.github/workflows/ci.yml`: the database and permission tests against a real Postgres, every parser fixture, the worker, the report exports, the web app tests, type checks, a production build and a dependency audit. A red ✗ on a commit means don't deploy it.

The full browser journey (sign up → invite → upload → review → export) is `.github/workflows/e2e.yml`. It runs by hand against a deployed site, because it needs real email confirmation and two-step sign-in:

1. GitHub → the repository → **Settings → Secrets and variables → Actions → New repository secret**. Add `E2E_BASE_URL` (the site address), `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
2. **Actions → End-to-end → Run workflow.**

It creates two throwaway accounts (`e2e-…@example.com`) and deletes them, with their household and files, at the end. Point it at a test copy of the site and database rather than the one with your family's data.

## 6. Check it works

1. Open the site, create an account, click the link in the verification email.
2. Fill in your profile, create a household. You'll be asked to set up an authenticator app (owners must).
3. Invite someone from **Members**. The activity panel on the right should show the invite immediately.
4. Upload a statement on **Upload**. Within a minute or two it shows **Verified** (or **Needs review** with the reason) on **Statements**. Open it to see the PDF beside every parsed row, then **Approve**.
5. Open **Reports → Monthly expense summary**, then **Export** to Excel, PDF or CSV. The dashboard shows this month's totals.
6. As the owner, **Settings → Household → Download everything** gives you a zip of all your data. Keep one somewhere safe.
