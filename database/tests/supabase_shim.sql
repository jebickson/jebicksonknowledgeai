-- Local/CI PostgreSQL fixture. Production receives these schemas and roles from Supabase.
create role anon nologin;
create role authenticated nologin;
create schema auth;
create schema storage;
grant usage on schema auth, storage to anon, authenticated;

create table auth.users (
  id uuid primary key,
  email text,
  raw_user_meta_data jsonb
);

create function auth.uid() returns uuid language sql stable as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$$;

create table storage.buckets (id text primary key, name text not null, public boolean not null default false);
create table storage.objects (id uuid primary key, bucket_id text not null references storage.buckets(id));
alter table storage.objects enable row level security;
grant select, insert on storage.objects to anon, authenticated;
create policy test_permissive_storage on storage.objects for all using (true) with check (true);
