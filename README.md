# Jebi Knowledge AI

Jebi Knowledge AI is a workspace-based knowledge platform that converts private documents into searchable evidence, cited answers, and downloadable reports. It includes a public portfolio demo with fictional sample data and deterministic answers. The demo runs in the frontend and uses no credentials or paid model calls.

**Developer** · Jebickson

[Landing page screenshot](docs/landing.png) · [Public demo dashboard screenshot](docs/demo.png)

## What you can do

- Organize workspace documents in knowledge bases. Upload PDF, DOCX, TXT, Markdown, CSV, and XLSX, track processing, retry, index new versions, and request signed original downloads.
- Search with PostgreSQL full-text indexing, vector similarity, or reciprocal rank fusion. Narrow results by document, knowledge base, category, and date.
- Ask questions in a private conversation, inspect cited excerpts, and follow agent statuses. Choose quick answers, research, document analysis, summarization, data analysis, or multi-agent mode.
- Profile CSV and XLSX datasets with bounded operations for missing values, descriptive statistics, groupings, trends, and correlations. Export reports and analytical results.
- Track workspace documents, own conversations and executions, usage, and job status. Owners and workspace administrators can manage memberships and review feedback and audit activity.
- Explore the public demo with a sample library, conversation and citations, agent workflows, and analytics.

## Architecture

```mermaid
flowchart LR
  Browser[Next.js workspace] -->|Verify session| Auth[Supabase Auth]
  Browser -->|Bearer JWT and NDJSON| API[FastAPI]
  API -->|Role and JWT claims per transaction| DB[(PostgreSQL and pgvector)]
  API -->|Private upload and signed download| Storage[Supabase Storage]
  Worker[Document worker] -->|Durable jobs and vector index| DB
  Worker -->|Original bytes| Storage
  Worker -->|Embeddings| Providers[Gemini or OpenAI]
  API --> Graph[LangGraph]
  Graph --> DB
  Graph --> Providers
  Browser --> Demo[Public fixtures and deterministic answers]
```

Uploads create a document version and a persistent job. Workers claim jobs with row locks, record leases and progress, and retry bounded failures. The index retains embedding model fingerprints so retrieval does not compare incompatible vectors. The database stores recent workflow events, elapsed times, citations, and model usage.

```mermaid
flowchart LR
  S[Supervisor] --> R[Retrieval]
  R -->|Quick| P[Response]
  R -->|Research| E[Research]
  R -->|Dataset or comparison| A[Analysis]
  R -->|Summary| M[Summary]
  R -->|Report| T[Report]
  E --> P
  A --> P
  M --> P
  T --> P
  P --> V[Verification]
  V -->|Bounded revision| P
  V -->|Checked response| C[Stream evidence and answer]
```

Source IDs and excerpts come from the retrieval results, and the workflow checks model claims against those results. A response without sufficient support says so. The transport sends safe workflow events while the graph runs and releases answer fragments after verification.

## Stack

| Area | Technologies |
| --- | --- |
| Frontend | Next.js App Router, TypeScript, Tailwind, shadcn/ui primitives, Lucide, Recharts, CSS animations, Marked tokens rendered as React elements |
| API and worker | Python, FastAPI, Uvicorn, Pydantic, SQLAlchemy, asyncpg |
| AI | LangGraph, LangChain, Gemini and optional OpenAI, configurable chat and embedding models |
| Persistence | Supabase Auth, private Supabase Storage, PostgreSQL full-text search and pgvector |
| Delivery | Vercel, Render Blueprint, Docker Compose, GitHub Actions |

```text
frontend/             Next.js app, UI, demo, component and browser tests
backend/app/          API, repositories, worker, ingestion, and agents
backend/tests/        API, processing, retrieval, citations, and routing tests
database/migrations/  Supabase schema, authorization, and storage policy
database/seed/        Fictional sample data and knowledge documents
database/tests/       PostgreSQL authorization regression checks
docs/                 Deployment and operations guides
scripts/              Windows setup, run, test, and migration commands
.github/workflows/    Continuous integration
```

## Local development on Windows

Use Git, Node.js 22.15 or newer, Python 3.11 or newer, PowerShell 7, and uv. Run from the repository root.

```powershell
./scripts/dev.ps1 -Action install
./scripts/dev.ps1 -Action backend
```

Start the frontend from a second PowerShell window.

```powershell
./scripts/dev.ps1 -Action frontend
```

- Frontend [http://localhost:3000](http://localhost:3000)
- Public demo [http://localhost:3000/demo](http://localhost:3000/demo)
- API and readiness [http://localhost:8000/health](http://localhost:8000/health), [http://localhost:8000/ready](http://localhost:8000/ready)
- Swagger UI [http://localhost:8000/docs](http://localhost:8000/docs)

For live mode, provision Supabase and apply both migrations, update `backend/.env` and `frontend/.env.local`, restart the API and frontend, and start the worker from a third window.

```powershell
./scripts/dev.ps1 -Action worker
```

### Configuration

| Location | Variables |
| --- | --- |
| Frontend | `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_DEMO_MODE`, optional `NEXT_PUBLIC_GITHUB_URL` |
| API and worker | `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `AI_PROVIDER`, and `GEMINI_API_KEY` or `OPENAI_API_KEY` |
| AI overrides | `CHAT_MODEL`, `CHAT_MODEL_OPTIONS`, `EMBEDDING_PROVIDER`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS=768` |
| Runtime | `APP_ENV`, `DEMO_MODE`, `FRONTEND_URL`, `CORS_ORIGINS`, `MAX_UPLOAD_MB`, `CHUNK_SIZE`, `CHUNK_OVERLAP`, `WORKER_CONCURRENCY`, `AI_TIMEOUT_SECONDS`, `TOKEN_BUDGET`, `AI_REQUESTS_PER_MINUTE`, `DAILY_TOKEN_LIMIT`, `VECTOR_MIN_SCORE` |

Provider defaults are Gemini `gemini-3.5-flash-lite` with `gemini-embedding-001`, and OpenAI `gpt-5.4-mini` with `text-embedding-3-small`. Re-index after changing the embedding model. Keep the Supabase service role key, database URL, and provider keys in backend-only environment variables. [Gemini models](https://aistudio.google.com/docs/models) · [OpenAI models](https://developers.openai.com/api/docs/models)

### Tests

```powershell
./scripts/dev.ps1 -Action test
./scripts/dev.ps1 -Action build
./scripts/dev.ps1 -Action e2e
```

Use a disposable database with both migrations applied when setting `TEST_DATABASE_URL`. CI starts pgvector PostgreSQL, applies the Supabase fixture and migrations, then runs the database and API suites. Tests replace external authentication, storage, and AI calls with fixtures. PostgreSQL integration tests must never point at a production database.

The frontend includes `package-lock.json`. The backend includes direct version pins. To resolve and pin the transitive graph with registry access, run the following from `backend`.

```powershell
uv pip compile requirements.in --python-version 3.11 --universal -o requirements.txt
uv pip compile requirements.dev.in --python-version 3.11 --universal -o requirements.dev.txt
```

## Deployment

Use the [deployment guide](docs/deployment.md) for the exact setup sequence, Supabase Auth redirects, environment values, Render worker costs, and release checks. The portfolio demo can deploy as a frontend-only Vercel project. The full live app requires the API, worker, Supabase, and a provider key. The workspace has deployment configuration and requires provisioned hosting projects for a public URL.

## Security and limits

The API delegates access token validation to Supabase Auth and executes tenant queries with local database claims and RLS. Conversations are owned by individual users. Storage is private, and original URLs expire shortly after authorization. Role maintenance and document changes are audited. The assistant treats retrieved documents as data and has no shell or SQL execution tool. Dataset queries use predefined Pandas operations.

Document text and excerpts sent to the configured AI provider are subject to that provider's data terms. Scanned PDFs require external OCR, spreadsheets are bounded in size, and citation verification is probabilistic. Reports and conversations can preserve prior model answers about a document after a source is deleted. Workspace member administration uses registered user UUIDs. Usage limits and the provider model allowlist are configured on the server. The assistant can select from the models exposed by that allowlist. The public demo uses local sample interactions. Prospective upgrades include OCR, invitation email, SSO, richer dataset visualization, and separate least-privilege API and worker database credentials for tightly controlled infrastructure.

## Resume description

Built a workspace-based RAG platform with a Next.js frontend, FastAPI, Supabase PostgreSQL and pgvector, asynchronous document ingestion, and LangGraph workflows that retrieve source passages, check citations, and stream results. Added a credential-free portfolio demo, dataset analytics, report exports, and CI and hosting configuration.
