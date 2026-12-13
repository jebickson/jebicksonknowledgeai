# Deploy Jebi Knowledge AI

## Public portfolio demo

The public demo runs in the frontend with bundled fictional documents, deterministic answers, and sample usage data. It needs no database, login, worker, or AI keys.

1. Push the repository to GitHub and import it in Vercel as a Next.js project.
2. Set **Root Directory** to `frontend` and choose Node.js 22.x. The project uses `npm ci` and `npm run build`.
3. Set `NEXT_PUBLIC_DEMO_MODE=true` for Production and optionally set `NEXT_PUBLIC_GITHUB_URL` to the public GitHub repository URL.
4. Make the two `CI` jobs required checks for the production branch on GitHub. Deploy from that branch after CI passes. Open `/demo` on the assigned domain, ask a suggested question, and check that its source excerpt and sample-data labels render. Verify the landing page also links to the demo.

The Vercel Hobby plan can host a qualifying personal, non-commercial portfolio demo. Check the current usage policy and plan limits before offering a commercial service. [Vercel monorepo setup](https://vercel.com/docs/monorepos) · [Vercel Hobby plan](https://vercel.com/docs/plans/hobby)

## Live deployment

### 1. Supabase

1. Create a Supabase project in the region you will use for the API and worker. Open **SQL Editor** and apply [`001_knowledge.sql`](../database/migrations/001_knowledge.sql), then [`002_authorization.sql`](../database/migrations/002_authorization.sql). Apply each file once to a new project. The migrations enable vector support, create the private `knowledge` schema, install a profile creation trigger, set RLS policies, and create the private `knowledge-documents` bucket.
2. Confirm the `vector` extension is installed in the `extensions` schema and the `knowledge-documents` bucket is private. Keep `knowledge` out of the exposed Data API schemas. The backend uses PostgreSQL directly and runs user queries under Supabase's `authenticated` role.
3. Enable email/password authentication. Under **Authentication → URL Configuration**, set **Site URL** to the final HTTPS frontend origin. Allow `/auth/callback` and `/auth/callback?next=/reset-password` on that exact origin. For local development, also allow `http://localhost:3000/auth/callback` and `http://localhost:3000/auth/callback?next=/reset-password`. If you enable confirmation emails for real users, configure SMTP and verify both signup and recovery email delivery.
4. From **Connect**, choose the direct connection when IPv6 is available, or the **Session pooler** on port 5432 for IPv4. Include `sslmode=require` in the connection string and percent-encode special characters in URI credentials. The API uses transaction-local authorization, and the worker connects with the configured schema owner's access to claim jobs and store indexes. Treat the connection string as a backend-only secret.
5. Keep the project URL, publishable key, server-side Storage service role key, and connection string in the hosting platforms' environment settings. Bootstrap the first platform administrator only after they have registered, by setting `is_admin` for that exact user's UUID in SQL Editor. Workspace owners already have scoped administrative capabilities for their own workspace.

```sql
UPDATE knowledge.profiles
SET is_admin = TRUE
WHERE id = '<registered-user-uuid>'::uuid;
```

You can apply the SQL from a workstation with `psql` instead of SQL Editor. Enter the password through PostgreSQL's prompt or approved credential store.

```powershell
$env:PGHOST = '<database or session pooler host>'
$env:PGPORT = '5432'
$env:PGDATABASE = 'postgres'
$env:PGUSER = '<database or session pooler username>'
$env:PGSSLMODE = 'require'
./scripts/migrate.ps1
```

[Supabase database connections](https://supabase.com/docs/guides/database/connecting-to-postgres) · [Supabase Auth redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls) · [Private Storage](https://supabase.com/docs/guides/storage/buckets/fundamentals)

#### Production email links

In Vercel, set the frontend's Production `AUTH_ORIGIN` to `https://jebicksonknowledgeai.vercel.app`. In Supabase **Authentication → URL Configuration**, set these exact values.

| Setting | Value |
| --- | --- |
| Site URL | `https://jebicksonknowledgeai.vercel.app` |
| Redirect URL for signup and resend | `https://jebicksonknowledgeai.vercel.app/auth/callback` |
| Redirect URL for PKCE password recovery | `https://jebicksonknowledgeai.vercel.app/auth/callback?next=/reset-password` |

Keep **Confirm email** enabled. In Supabase **Authentication → Email Templates**, replace the link in **Confirm signup** with this link.

```html
<a href="{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&amp;type=email">Confirm email</a>
```

Replace the link in **Reset password** with this link.

```html
<a href="{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&amp;type=recovery">Reset password</a>
```

These templates use server-side token verification and support opening the email on another device. The callback asks the user to confirm before it consumes the token. Existing PKCE links use a code and require the verifier in the requesting browser. Previously expired or consumed links require a fresh resend or password reset request. Disable click tracking on these transactional links if the mail provider rewrites them. Use a separate Supabase project with its own Site URL to exercise email templates on localhost. [Supabase email templates](https://supabase.com/docs/guides/auth/auth-email-templates)

### 2. Render API and worker

1. In Render, create a Blueprint from the repository and inspect the proposed services in [`render.yaml`](../render.yaml). It declares a free Docker web service and a **paid** Docker background worker. Approve and apply the Blueprint only after reviewing the cost. The frontend-only demo remains an option without the worker.
2. Set both services' `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and the selected provider's API key. Set `FRONTEND_URL` to the exact deployed Vercel origin and use the same origin for `CORS_ORIGINS`. The worker and API must use matching embedding provider, model, and dimensions.
3. Set `GEMINI_API_KEY` for the default Gemini provider. Gemini defaults to `gemini-3.5-flash-lite` and `gemini-embedding-001`. To use OpenAI, set `AI_PROVIDER=openai` and `OPENAI_API_KEY` through Render's environment settings. OpenAI defaults to `gpt-5.4-mini` and `text-embedding-3-small`. Set `EMBEDDING_PROVIDER` only when the search index should use a different provider. Model overrides are `CHAT_MODEL` and `EMBEDDING_MODEL`. The embedding model must support 768 output dimensions. Re-index documents after changing the embedding provider or model.
4. The web service's Docker command binds Uvicorn to `0.0.0.0` on Render's injected `PORT`. The worker runs `python -m app.worker` in the same image. Both services rely on Supabase for persistence and need no disk attached to Render.
5. Visit `https://<api-service>.onrender.com/health`, `/ready`, and `/docs`. Inspect the worker logs for startup errors, then upload a sample document and confirm that its processing status reaches ready.

Render free web services can spin down during idle time, which makes the next request slower. The worker needs its own paid compute and can run with a free or paid web service. Supabase and model APIs have independent quotas and billing. [Render Blueprints](https://render.com/docs/blueprint-spec) · [Render free service limits](https://render.com/docs/free) · [Render compute plans](https://render.com/docs/compute-plans) · [Gemini model catalog](https://aistudio.google.com/docs/models) · [OpenAI model catalog](https://developers.openai.com/api/docs/models)

### 3. Connect Vercel to the live API

Set these variables in Vercel's Production environment and trigger a new deployment so the browser receives the new values.

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_API_URL` | Render API HTTPS origin, without `/api/v1` |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project HTTPS URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase publishable or legacy anon key |
| `NEXT_PUBLIC_DEMO_MODE` | `true` to keep the anonymous demo available |
| `NEXT_PUBLIC_GITHUB_URL` | Optional GitHub repository URL |
| `AUTH_ORIGIN` | Optional exact HTTPS frontend origin for auth forms and callbacks behind a proxy |

Keep database credentials, AI provider keys, and the Supabase Storage service role key in Render. Add Preview settings only when the Vercel preview has its own approved API, explicit CORS origin, and isolated Supabase environment. GitHub Actions runs verification without production credentials. [Vercel environment variables](https://vercel.com/docs/environment-variables) · [Vercel Git deployments](https://vercel.com/docs/git)

### 4. Release checks

1. Open the frontend on its production HTTPS origin. Register, confirm, sign in, and exercise password recovery with an authorized test mailbox.
2. Create a workspace, upload a file from [`database/seed/documents`](../database/seed/documents), wait for ready, search for a passage, and ask the assistant a grounded question. Open the citation excerpt and the authorized original download.
3. Verify a second, unrelated workspace cannot retrieve the first workspace's content. Test a viewer account against upload and role management endpoints.
4. Generate a report and verify Markdown, PDF, and any applicable CSV exports. Check that the demo still works in a signed-out session.

## Local Windows and Docker commands

Install Git, Node.js 22.x, PowerShell 7, and `uv`. Run these commands from the repository root.

```powershell
./scripts/dev.ps1 -Action install
./scripts/dev.ps1 -Action backend
```

In another PowerShell session, start the frontend. For a live database, fill `backend/.env` and `frontend/.env.local` first. Start the worker in a third session for document processing.

```powershell
./scripts/dev.ps1 -Action frontend
./scripts/dev.ps1 -Action worker
```

Local URLs are `http://localhost:3000` for the frontend, `http://localhost:3000/demo` for the public demo, `http://localhost:8000` for the API, and `http://localhost:8000/docs` for OpenAPI. Both services can be tested and built from the root.

```powershell
./scripts/dev.ps1 -Action test
./scripts/dev.ps1 -Action build
./scripts/dev.ps1 -Action e2e
```

With Docker, use `docker compose up --build` for the demo frontend and the API. For live services, fill the root `.env` from `.env.example`, apply the migrations to Supabase, and use `docker compose --profile live up --build`. Docker publishes both web services on loopback. Restart the frontend build when changing `NEXT_PUBLIC_*` values.
