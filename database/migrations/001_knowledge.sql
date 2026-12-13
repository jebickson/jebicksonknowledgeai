-- Run this entire file with Run in Supabase SQL Editor. Each table enables RLS below.
begin;

create schema if not exists extensions;
create extension if not exists vector with schema extensions;
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_extension e join pg_catalog.pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'vector' and n.nspname = 'extensions'
  ) then
    raise exception 'Install pgvector in the extensions schema before applying this migration';
  end if;
end;
$$;
create schema knowledge;
revoke all on schema knowledge from public;
grant usage on schema knowledge, extensions to authenticated;
-- Qualify app and extension objects so this migration works independently of the SQL Editor search path.
set local search_path = pg_catalog;

create table knowledge.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  email text not null default '',
  is_admin boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table knowledge.profiles enable row level security;

create table knowledge.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  created_by uuid not null references knowledge.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table knowledge.workspaces enable row level security;

create table knowledge.workspace_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references knowledge.workspaces(id) on delete cascade,
  user_id uuid not null references knowledge.profiles(id) on delete cascade,
  role text not null check (role in ('owner','administrator','member','viewer')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, user_id)
);
alter table knowledge.workspace_members enable row level security;

create unique index workspace_single_owner on knowledge.workspace_members (workspace_id) where role = 'owner';
create index workspace_members_by_user on knowledge.workspace_members (user_id, workspace_id);

create table knowledge.knowledge_bases (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references knowledge.workspaces(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  description text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, name)
);
alter table knowledge.knowledge_bases enable row level security;

create table knowledge.documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references knowledge.workspaces(id) on delete cascade,
  knowledge_base_id uuid not null,
  title text not null,
  filename text not null,
  category text not null default '',
  tags text[] not null default '{}',
  status text not null default 'queued',
  pages integer check (pages >= 0),
  error text,
  deleted_at timestamptz,
  created_by uuid references knowledge.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, knowledge_base_id) references knowledge.knowledge_bases(workspace_id, id) on delete cascade
);
alter table knowledge.documents enable row level security;
create index documents_by_workspace on knowledge.documents (workspace_id, created_at desc) where deleted_at is null;
create index documents_by_category on knowledge.documents (workspace_id, category) where deleted_at is null;
create index documents_by_knowledge_base on knowledge.documents (workspace_id, knowledge_base_id);
create index documents_by_tags on knowledge.documents using gin (tags) where deleted_at is null;

create table knowledge.document_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  document_id uuid not null,
  version integer not null default 1 check (version >= 1),
  storage_path text not null unique,
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  size_bytes bigint not null check (size_bytes > 0),
  content_type text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, document_id, id),
  unique (document_id, version),
  foreign key (workspace_id, document_id) references knowledge.documents(workspace_id, id) on delete cascade
);
alter table knowledge.document_versions enable row level security;
create index versions_by_checksum on knowledge.document_versions (workspace_id, sha256);

create table knowledge.document_chunks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  document_id uuid not null,
  version_id uuid not null,
  ordinal integer not null check (ordinal >= 0),
  page integer check (page >= 1),
  content text not null,
  embedding extensions.vector(768),
  embedding_model text not null,
  search_vector tsvector generated always as (to_tsvector('pg_catalog.english'::regconfig, content)) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, document_id, id),
  unique (version_id, ordinal),
  foreign key (workspace_id, document_id, version_id)
    references knowledge.document_versions(workspace_id, document_id, id) on delete cascade
);
alter table knowledge.document_chunks enable row level security;
create index chunks_by_document on knowledge.document_chunks (workspace_id, document_id, version_id);
create index chunks_by_embedding_model on knowledge.document_chunks (workspace_id, embedding_model);
create index chunks_by_text on knowledge.document_chunks using gin (search_vector);
create index chunks_by_embedding on knowledge.document_chunks using hnsw (embedding extensions.vector_cosine_ops);

create table knowledge.processing_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  document_id uuid not null,
  version_id uuid not null,
  status text not null default 'queued',
  progress integer not null default 0 check (progress between 0 and 100),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_until timestamptz,
  lease_token uuid,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, document_id, version_id)
    references knowledge.document_versions(workspace_id, document_id, id) on delete cascade
);
alter table knowledge.processing_jobs enable row level security;
create index processing_jobs_by_version on knowledge.processing_jobs (workspace_id, document_id, version_id, created_at desc);
create index processing_jobs_ready on knowledge.processing_jobs (status, available_at, lease_until);
create unique index processing_jobs_active_version on knowledge.processing_jobs (version_id) where status in ('queued', 'processing');

create table knowledge.conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references knowledge.workspaces(id) on delete cascade,
  user_id uuid not null references knowledge.profiles(id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id)
);
alter table knowledge.conversations enable row level security;
create index conversations_by_user on knowledge.conversations (workspace_id, user_id, updated_at desc);

create table knowledge.messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  conversation_id uuid not null,
  role text not null check (role in ('user','assistant')),
  content text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, conversation_id) references knowledge.conversations(workspace_id, id) on delete cascade
);
alter table knowledge.messages enable row level security;
create index messages_by_conversation on knowledge.messages (workspace_id, conversation_id, created_at);

create table knowledge.message_citations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  message_id uuid not null,
  document_id uuid,
  chunk_id uuid,
  label integer not null check (label >= 1),
  title text not null,
  page integer check (page >= 1),
  excerpt text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (message_id, label),
  foreign key (workspace_id, message_id) references knowledge.messages(workspace_id, id) on delete cascade,
  foreign key (workspace_id, document_id) references knowledge.documents(workspace_id, id) on delete set null (document_id),
  foreign key (workspace_id, document_id, chunk_id) references knowledge.document_chunks(workspace_id, document_id, id) on delete set null (chunk_id)
);
alter table knowledge.message_citations enable row level security;

create table knowledge.agents (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  description text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table knowledge.agents enable row level security;

create table knowledge.agent_executions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references knowledge.workspaces(id) on delete cascade,
  user_id uuid not null references knowledge.profiles(id) on delete cascade,
  conversation_id uuid,
  question text not null,
  mode text not null,
  status text not null default 'running',
  duration_ms integer check (duration_ms >= 0),
  tokens integer not null default 0 check (tokens >= 0),
  error text,
  request jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, conversation_id) references knowledge.conversations(workspace_id, id) on delete set null (conversation_id)
);
alter table knowledge.agent_executions enable row level security;
create index executions_by_user on knowledge.agent_executions (workspace_id, user_id, created_at desc);

create table knowledge.agent_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  execution_id uuid not null,
  agent text not null,
  status text not null,
  duration_ms integer not null default 0 check (duration_ms >= 0),
  tokens integer not null default 0 check (tokens >= 0),
  summary text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, execution_id) references knowledge.agent_executions(workspace_id, id) on delete cascade
);
alter table knowledge.agent_events enable row level security;
create index agent_events_by_execution on knowledge.agent_events (workspace_id, execution_id, created_at);

create table knowledge.reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references knowledge.workspaces(id) on delete cascade,
  user_id uuid not null references knowledge.profiles(id) on delete cascade,
  title text not null,
  kind text not null,
  content text not null,
  citations jsonb not null default '[]',
  tabular jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table knowledge.reports enable row level security;
create index reports_by_user on knowledge.reports (workspace_id, user_id, created_at desc);

create table knowledge.feedback (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  user_id uuid not null references knowledge.profiles(id) on delete cascade,
  message_id uuid not null,
  rating smallint not null check (rating in (-1, 1)),
  comment text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, message_id),
  foreign key (workspace_id, message_id) references knowledge.messages(workspace_id, id) on delete cascade
);
alter table knowledge.feedback enable row level security;

create table knowledge.usage_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references knowledge.workspaces(id) on delete cascade,
  user_id uuid references knowledge.profiles(id) on delete set null,
  execution_id uuid,
  tokens integer not null default 0 check (tokens >= 0),
  duration_ms integer not null default 0 check (duration_ms >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, execution_id) references knowledge.agent_executions(workspace_id, id) on delete set null (execution_id)
);
alter table knowledge.usage_logs enable row level security;
create index usage_logs_by_workspace on knowledge.usage_logs (workspace_id, created_at desc);

create table knowledge.audit_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references knowledge.workspaces(id) on delete cascade,
  user_id uuid references knowledge.profiles(id) on delete set null,
  action text not null,
  entity_id uuid,
  details jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table knowledge.audit_logs enable row level security;
create index audit_logs_by_workspace on knowledge.audit_logs (workspace_id, created_at desc);

create table knowledge.notifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references knowledge.workspaces(id) on delete cascade,
  user_id uuid not null references knowledge.profiles(id) on delete cascade,
  title text not null,
  body text not null default '',
  read_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table knowledge.notifications enable row level security;
create index notifications_by_user on knowledge.notifications (workspace_id, user_id, created_at desc);

create table knowledge.user_settings (
  id uuid primary key references knowledge.profiles(id) on delete cascade,
  preferences jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table knowledge.user_settings enable row level security;

create table knowledge.embedding_cache (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references knowledge.workspaces(id) on delete cascade,
  cache_key text not null,
  embedding extensions.vector(768) not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, cache_key)
);
alter table knowledge.embedding_cache enable row level security;

create table knowledge.rate_limits (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references knowledge.workspaces(id) on delete cascade,
  user_id uuid not null references knowledge.profiles(id) on delete cascade,
  window_start timestamptz not null,
  requests integer not null default 1 check (requests >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, user_id, window_start)
);
alter table knowledge.rate_limits enable row level security;

create function knowledge.sync_auth_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into knowledge.profiles (id, email, display_name)
  values (new.id, coalesce(new.email, ''), left(coalesce(new.raw_user_meta_data ->> 'display_name', ''), 120))
  on conflict (id) do update set email = excluded.email;
  return new;
end;
$$;
revoke all on function knowledge.sync_auth_profile() from public;
create trigger knowledge_auth_profile after insert or update of email on auth.users
for each row execute function knowledge.sync_auth_profile();

insert into knowledge.profiles (id, email, display_name)
select id, coalesce(email, ''), left(coalesce(raw_user_meta_data ->> 'display_name', ''), 120) from auth.users
on conflict (id) do nothing;

create function knowledge.touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$
declare table_name text;
begin
  for table_name in select tablename from pg_catalog.pg_tables where schemaname = 'knowledge' loop
    execute format('create trigger touch_updated_at before update on knowledge.%I for each row execute function knowledge.touch_updated_at()', table_name);
  end loop;
end;
$$;

insert into knowledge.agents (slug, name, description) values
  ('supervisor', 'Supervisor', 'Selects the workflow and coordinates its stages.'),
  ('retrieval', 'Retrieval', 'Finds authorized evidence in the knowledge base.'),
  ('research', 'Research', 'Organizes relevant evidence for deeper questions.'),
  ('analysis', 'Analysis', 'Examines structured evidence and calculations.'),
  ('summary', 'Summary', 'Condenses source material into key findings.'),
  ('verification', 'Verification', 'Checks support and citation validity.'),
  ('response', 'Response', 'Delivers a grounded answer with sources.'),
  ('report', 'Report', 'Creates structured research deliverables.');

commit;
