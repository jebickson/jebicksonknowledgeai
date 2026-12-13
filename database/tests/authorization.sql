begin;
set local search_path = knowledge, extensions, pg_catalog;

do $$
begin
  if to_regclass('knowledge.profiles') is null or to_regclass('public.profiles') is not null then
    raise exception 'The initial migration must create profiles in the knowledge schema';
  end if;
  if exists (
    select 1 from pg_catalog.pg_tables
    where schemaname = 'knowledge' and not rowsecurity
  ) or exists (
    select 1 from pg_catalog.pg_tables t
    where t.schemaname = 'knowledge' and not exists (
      select 1 from pg_catalog.pg_policies p
      where p.schemaname = t.schemaname and p.tablename = t.tablename
    )
  ) then
    raise exception 'Every knowledge table must have RLS and an authorization policy';
  end if;
end;
$$;

insert into auth.users (id, email, raw_user_meta_data) values
  ('01000000-0000-4000-8000-000000000001', 'owner@example.invalid', '{"display_name":"Owner"}'),
  ('01000000-0000-4000-8000-000000000002', 'viewer@example.invalid', '{}'),
  ('01000000-0000-4000-8000-000000000003', 'stranger@example.invalid', '{}');

insert into workspaces (id, name, created_by) values
  ('02000000-0000-4000-8000-000000000001', 'Private workspace', '01000000-0000-4000-8000-000000000001'),
  ('02000000-0000-4000-8000-000000000002', 'Other workspace', '01000000-0000-4000-8000-000000000003');

insert into workspace_members (workspace_id, user_id, role) values
  ('02000000-0000-4000-8000-000000000001', '01000000-0000-4000-8000-000000000001', 'owner'),
  ('02000000-0000-4000-8000-000000000001', '01000000-0000-4000-8000-000000000002', 'viewer'),
  ('02000000-0000-4000-8000-000000000002', '01000000-0000-4000-8000-000000000003', 'owner');

insert into knowledge_bases (id, workspace_id, name) values
  ('03000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001', 'Private base'),
  ('03000000-0000-4000-8000-000000000002', '02000000-0000-4000-8000-000000000002', 'Other base');

insert into documents (id, workspace_id, knowledge_base_id, title, filename, created_by) values
  ('04000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001', '03000000-0000-4000-8000-000000000001',
   'Private document', 'private.txt', '01000000-0000-4000-8000-000000000001');

insert into document_versions (id, workspace_id, document_id, storage_path, sha256, size_bytes, content_type) values
  ('07000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001', '04000000-0000-4000-8000-000000000001',
   'fixture/private.txt', repeat('a', 64), 100, 'text/plain');
insert into document_chunks (workspace_id, document_id, version_id, ordinal, page, content, embedding_model) values
  ('02000000-0000-4000-8000-000000000001', '04000000-0000-4000-8000-000000000001', '07000000-0000-4000-8000-000000000001',
   0, 1, 'Employees complete privacy training during onboarding.', 'test');

insert into conversations (id, workspace_id, user_id, title) values
  ('05000000-0000-4000-8000-000000000001', '02000000-0000-4000-8000-000000000001', '01000000-0000-4000-8000-000000000001', 'Owner chat');
insert into messages (workspace_id, conversation_id, role, content) values
  ('02000000-0000-4000-8000-000000000001', '05000000-0000-4000-8000-000000000001', 'user', 'Private question');
insert into storage.objects (id, bucket_id) values
  ('06000000-0000-4000-8000-000000000001', 'knowledge-documents');

do $$
begin
  begin
    insert into knowledge.documents (workspace_id, knowledge_base_id, title, filename) values
      ('02000000-0000-4000-8000-000000000002', '03000000-0000-4000-8000-000000000001', 'Invalid', 'invalid.txt');
    raise exception 'Cross-workspace foreign key did not reject the row';
  exception when foreign_key_violation then null;
  end;
end;
$$;

do $$
begin
  if exists (select 1 from pg_catalog.pg_extension where extname = 'vector') then
    execute 'update knowledge.document_chunks set embedding = array_prepend(1::real, array_fill(0::real, array[767]))::extensions.vector';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"01000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

do $$
declare
  new_workspace uuid;
  similarity double precision;
begin
  if (select count(*) from knowledge.documents) <> 1 or (select count(*) from knowledge.messages) <> 1 then
    raise exception 'The workspace owner could not access their own rows';
  end if;
  if (select count(*) from knowledge.document_chunks where search_vector @@ websearch_to_tsquery('english', 'privacy training')) <> 1 then
    raise exception 'Authorized indexed document text was not found';
  end if;
  if exists (select 1 from pg_catalog.pg_extension where extname = 'vector') then
    execute 'select 1 - (embedding <=> array_prepend(1::real, array_fill(0::real, array[767]))::extensions.vector)
             from knowledge.document_chunks where embedding is not null' into similarity;
    if similarity is distinct from 1.0 then
      raise exception 'Expected an exact cosine match for the authorized chunk';
    end if;
  end if;
  if (select display_name from knowledge.profiles where id = auth.uid()) <> 'Owner' then
    raise exception 'The profile trigger did not import the display name';
  end if;
  new_workspace := knowledge.create_workspace('New test workspace');
  if knowledge.workspace_role(new_workspace) <> 'owner' or not exists (
    select 1 from knowledge.knowledge_bases where workspace_id = new_workspace and name = 'General'
  ) then
    raise exception 'Workspace initialization failed';
  end if;
  if exists(select 1 from storage.objects where bucket_id = 'knowledge-documents') then
    raise exception 'Direct Storage access leaked a private object';
  end if;
end;
$$;

select set_config('request.jwt.claims', '{"sub":"01000000-0000-4000-8000-000000000002","role":"authenticated"}', true);

do $$
begin
  if not exists (select 1 from knowledge.documents) or exists (select 1 from knowledge.messages) then
    raise exception 'Viewer visibility did not distinguish documents and personal conversations';
  end if;
  update knowledge.documents set title = 'Viewer altered' where title = 'Private document';
  if found then
    raise exception 'A viewer was able to edit a document';
  end if;
  begin
    update knowledge.profiles set is_admin = true where id = auth.uid();
    raise exception 'A viewer gained platform admin privileges';
  exception when insufficient_privilege then null;
  end;
end;
$$;

select set_config('request.jwt.claims', '{"sub":"01000000-0000-4000-8000-000000000003","role":"authenticated"}', true);

do $$
begin
  if exists (select 1 from knowledge.documents) or exists (select 1 from knowledge.conversations)
    or exists (select 1 from knowledge.document_chunks where search_vector @@ websearch_to_tsquery('english', 'privacy training')) then
    raise exception 'Cross-workspace rows were visible';
  end if;
  if exists (select 1 from knowledge.workspaces where name = 'Private workspace') then
    raise exception 'Cross-workspace metadata was visible';
  end if;
end;
$$;

rollback;
