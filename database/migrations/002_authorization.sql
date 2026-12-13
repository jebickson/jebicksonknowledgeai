begin;
set local search_path = pg_catalog;

do $$
begin
  if to_regclass('knowledge.profiles') is null then
    raise exception 'Apply 001_knowledge.sql before 002_authorization.sql';
  end if;

  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'knowledge' and c.relkind in ('r', 'p') and not c.relrowsecurity
  ) then
    raise exception 'Enable RLS on all knowledge tables before granting authenticated access';
  end if;

  -- Supabase provisions and enables RLS on this managed table.
  if not exists (
    select 1 from pg_class where oid = to_regclass('storage.objects') and relrowsecurity
  ) then
    raise exception 'Supabase Storage requires RLS on storage.objects';
  end if;
end;
$$;

create function knowledge.account_active() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.active from knowledge.profiles p where p.id = auth.uid()), false)
$$;

create function knowledge.platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.active and p.is_admin from knowledge.profiles p where p.id = auth.uid()), false)
$$;

create function knowledge.workspace_role(target_workspace uuid) returns text
language sql stable security definer set search_path = '' as $$
  select m.role from knowledge.workspace_members m
  join knowledge.profiles p on p.id = m.user_id and p.active
  where m.workspace_id = target_workspace and m.user_id = auth.uid()
$$;

create function knowledge.workspace_member(target_workspace uuid) returns boolean
language sql stable set search_path = '' as $$
  select knowledge.workspace_role(target_workspace) is not null
$$;

create function knowledge.workspace_writer(target_workspace uuid) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(knowledge.workspace_role(target_workspace) in ('owner','administrator','member'), false)
$$;

create function knowledge.workspace_manager(target_workspace uuid) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(knowledge.workspace_role(target_workspace) in ('owner','administrator'), false)
$$;

create function knowledge.can_read_profile(target_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select knowledge.platform_admin() or exists (
    select 1 from knowledge.workspace_members target
    join knowledge.workspace_members actor using (workspace_id)
    where target.user_id = target_user and actor.user_id = auth.uid()
      and actor.role in ('owner','administrator') and knowledge.account_active()
  )
$$;

create function knowledge.can_manage_role(target_workspace uuid, target_role text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(case knowledge.workspace_role(target_workspace)
    when 'owner' then target_role in ('administrator','member','viewer')
    when 'administrator' then target_role in ('member','viewer')
    else false end, false)
$$;

create function knowledge.create_workspace(name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  created knowledge.workspaces;
begin
  if not knowledge.account_active() then
    raise insufficient_privilege using message = 'An active account is required';
  end if;

  insert into knowledge.workspaces (name, created_by)
    values (btrim(name), auth.uid()) returning * into created;
  insert into knowledge.workspace_members (workspace_id, user_id, role)
    values (created.id, auth.uid(), 'owner');
  insert into knowledge.knowledge_bases (workspace_id, name)
    values (created.id, 'General');
  return created.id;
end;
$$;

create function knowledge.set_account_status(target_user uuid, is_active boolean) returns knowledge.profiles
language plpgsql security definer set search_path = '' as $$
declare
  changed knowledge.profiles;
begin
  if not knowledge.platform_admin() or target_user = auth.uid() then
    raise insufficient_privilege using message = 'An administrator must manage another account';
  end if;
  update knowledge.profiles set active = is_active where id = target_user returning * into changed;
  return changed;
end;
$$;

revoke execute on all functions in schema knowledge from public;
grant execute on function knowledge.account_active(), knowledge.platform_admin(), knowledge.workspace_role(uuid), knowledge.workspace_member(uuid),
  knowledge.workspace_writer(uuid), knowledge.workspace_manager(uuid), knowledge.can_read_profile(uuid), knowledge.can_manage_role(uuid,text),
  knowledge.create_workspace(text), knowledge.set_account_status(uuid,boolean) to authenticated;

grant select on all tables in schema knowledge to authenticated;
grant update (display_name) on knowledge.profiles to authenticated;
grant update (name) on knowledge.workspaces to authenticated;
grant insert, delete on knowledge.workspace_members to authenticated;
grant update (role) on knowledge.workspace_members to authenticated;
grant insert, delete on knowledge.knowledge_bases to authenticated;
grant update (name, description) on knowledge.knowledge_bases to authenticated;
grant insert, delete on knowledge.documents to authenticated;
grant update (knowledge_base_id, title, filename, category, tags, status, pages, error, deleted_at) on knowledge.documents to authenticated;
grant insert on knowledge.document_versions, knowledge.processing_jobs to authenticated;
grant update (status, progress, attempts, available_at, lease_until, lease_token, error) on knowledge.processing_jobs to authenticated;
grant insert, delete on knowledge.conversations to authenticated;
grant update (title, updated_at) on knowledge.conversations to authenticated;
grant insert, delete on knowledge.messages to authenticated;
grant insert on knowledge.message_citations to authenticated;
grant insert on knowledge.agent_executions, knowledge.agent_events, knowledge.reports, knowledge.feedback, knowledge.usage_logs, knowledge.audit_logs, knowledge.user_settings,
  knowledge.embedding_cache, knowledge.rate_limits to authenticated;
grant update (conversation_id, status, duration_ms, tokens, error) on knowledge.agent_executions to authenticated;
grant update (rating, comment) on knowledge.feedback to authenticated;
grant update (read_at) on knowledge.notifications to authenticated;
grant update (preferences) on knowledge.user_settings to authenticated;
grant update (embedding) on knowledge.embedding_cache to authenticated;
grant update (requests) on knowledge.rate_limits to authenticated;
grant delete on knowledge.reports to authenticated;

create policy profiles_read on knowledge.profiles for select to authenticated
  using (id = auth.uid() or knowledge.can_read_profile(id));
create policy profiles_update on knowledge.profiles for update to authenticated
  using (id = auth.uid() and knowledge.account_active()) with check (id = auth.uid() and knowledge.account_active());

create policy workspaces_read on knowledge.workspaces for select to authenticated using (knowledge.workspace_member(id));
create policy workspaces_update on knowledge.workspaces for update to authenticated
  using (knowledge.workspace_manager(id)) with check (knowledge.workspace_manager(id));

create policy members_read on knowledge.workspace_members for select to authenticated
  using (knowledge.workspace_member(workspace_id) and (user_id = auth.uid() or knowledge.workspace_manager(workspace_id)));
create policy members_insert on knowledge.workspace_members for insert to authenticated with check (knowledge.can_manage_role(workspace_id, role));
create policy members_update on knowledge.workspace_members for update to authenticated
  using (knowledge.can_manage_role(workspace_id, role)) with check (knowledge.can_manage_role(workspace_id, role));
create policy members_delete on knowledge.workspace_members for delete to authenticated using (knowledge.can_manage_role(workspace_id, role));

create policy knowledge_read on knowledge.knowledge_bases for select to authenticated using (knowledge.workspace_member(workspace_id));
create policy knowledge_insert on knowledge.knowledge_bases for insert to authenticated with check (knowledge.workspace_writer(workspace_id));
create policy knowledge_update on knowledge.knowledge_bases for update to authenticated
  using (knowledge.workspace_manager(workspace_id)) with check (knowledge.workspace_manager(workspace_id));
create policy knowledge_delete on knowledge.knowledge_bases for delete to authenticated using (knowledge.workspace_manager(workspace_id));

create policy documents_read on knowledge.documents for select to authenticated using (knowledge.workspace_member(workspace_id));
create policy documents_insert on knowledge.documents for insert to authenticated
  with check (knowledge.workspace_writer(workspace_id) and created_by = auth.uid());
create policy documents_update on knowledge.documents for update to authenticated
  using (knowledge.workspace_writer(workspace_id)) with check (knowledge.workspace_writer(workspace_id));
create policy documents_delete on knowledge.documents for delete to authenticated using (knowledge.workspace_writer(workspace_id));

create policy versions_read on knowledge.document_versions for select to authenticated using (knowledge.workspace_member(workspace_id));
create policy versions_insert on knowledge.document_versions for insert to authenticated with check (knowledge.workspace_writer(workspace_id));
create policy chunks_read on knowledge.document_chunks for select to authenticated using (
  knowledge.workspace_member(workspace_id) and exists (
    select 1 from knowledge.documents d where d.id = document_chunks.document_id and d.deleted_at is null
  )
);
create policy jobs_read on knowledge.processing_jobs for select to authenticated using (knowledge.workspace_member(workspace_id));
create policy jobs_insert on knowledge.processing_jobs for insert to authenticated with check (knowledge.workspace_writer(workspace_id));
create policy jobs_update on knowledge.processing_jobs for update to authenticated
  using (knowledge.workspace_writer(workspace_id)) with check (knowledge.workspace_writer(workspace_id));

create policy own_conversations on knowledge.conversations for all to authenticated
  using (knowledge.workspace_member(workspace_id) and user_id = auth.uid())
  with check (knowledge.workspace_member(workspace_id) and user_id = auth.uid());
create policy own_messages on knowledge.messages for all to authenticated
  using (exists (select 1 from knowledge.conversations c where c.id = conversation_id and c.user_id = auth.uid()))
  with check (exists (select 1 from knowledge.conversations c where c.id = conversation_id and c.user_id = auth.uid()));
create policy own_citations on knowledge.message_citations for all to authenticated
  using (exists (select 1 from knowledge.messages m where m.id = message_id))
  with check (exists (select 1 from knowledge.messages m where m.id = message_id));

create policy agents_read on knowledge.agents for select to authenticated using (knowledge.account_active());
create policy own_executions on knowledge.agent_executions for all to authenticated
  using (knowledge.workspace_member(workspace_id) and user_id = auth.uid())
  with check (
    knowledge.workspace_member(workspace_id) and user_id = auth.uid()
    and (conversation_id is null or exists (select 1 from knowledge.conversations c where c.id = conversation_id))
  );
create policy own_agent_events on knowledge.agent_events for all to authenticated
  using (exists (select 1 from knowledge.agent_executions e where e.id = execution_id))
  with check (exists (select 1 from knowledge.agent_executions e where e.id = execution_id));
create policy own_reports on knowledge.reports for all to authenticated
  using (knowledge.workspace_member(workspace_id) and user_id = auth.uid())
  with check (knowledge.workspace_member(workspace_id) and user_id = auth.uid());
create policy feedback_review on knowledge.feedback for select to authenticated
  using (knowledge.workspace_manager(workspace_id) or (knowledge.workspace_member(workspace_id) and user_id = auth.uid()));
create policy own_feedback on knowledge.feedback for all to authenticated
  using (knowledge.workspace_member(workspace_id) and user_id = auth.uid())
  with check (knowledge.workspace_member(workspace_id) and user_id = auth.uid()
    and exists (select 1 from knowledge.messages m where m.id = message_id and m.role = 'assistant'));

create policy workspace_usage on knowledge.usage_logs for select to authenticated using (knowledge.workspace_member(workspace_id));
create policy own_usage_insert on knowledge.usage_logs for insert to authenticated
  with check (knowledge.workspace_member(workspace_id) and user_id = auth.uid()
    and (execution_id is null or exists (select 1 from knowledge.agent_executions e where e.id = execution_id)));
create policy audit_read on knowledge.audit_logs for select to authenticated using (knowledge.workspace_manager(workspace_id));
create policy audit_append on knowledge.audit_logs for insert to authenticated
  with check (knowledge.workspace_member(workspace_id) and user_id = auth.uid());
create policy own_notifications on knowledge.notifications for all to authenticated
  using (knowledge.workspace_member(workspace_id) and user_id = auth.uid())
  with check (knowledge.workspace_member(workspace_id) and user_id = auth.uid());
create policy own_settings on knowledge.user_settings for all to authenticated
  using (id = auth.uid() and knowledge.account_active()) with check (id = auth.uid() and knowledge.account_active());
create policy workspace_embedding_cache on knowledge.embedding_cache for all to authenticated
  using (knowledge.workspace_member(workspace_id)) with check (knowledge.workspace_member(workspace_id));
create policy own_rate_limits on knowledge.rate_limits for all to authenticated
  using (knowledge.workspace_member(workspace_id) and user_id = auth.uid())
  with check (knowledge.workspace_member(workspace_id) and user_id = auth.uid());

insert into storage.buckets (id, name, public) values ('knowledge-documents', 'knowledge-documents', false)
on conflict (id) do update set public = false;

-- Original files are served only after the API has authorized the request and created a signed URL.
-- This restrictive rule also blocks generic storage policies added for other buckets.
create policy knowledge_private_bucket on storage.objects as restrictive for all to anon, authenticated
  using (bucket_id <> 'knowledge-documents') with check (bucket_id <> 'knowledge-documents');

commit;
