begin;
set local search_path = knowledge, extensions, pg_catalog;

create function account_active() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.active from knowledge.profiles p where p.id = auth.uid()), false)
$$;

create function platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.active and p.is_admin from knowledge.profiles p where p.id = auth.uid()), false)
$$;

create function workspace_role(target_workspace uuid) returns text
language sql stable security definer set search_path = '' as $$
  select m.role from knowledge.workspace_members m
  join knowledge.profiles p on p.id = m.user_id and p.active
  where m.workspace_id = target_workspace and m.user_id = auth.uid()
$$;

create function workspace_member(target_workspace uuid) returns boolean
language sql stable set search_path = '' as $$
  select knowledge.workspace_role(target_workspace) is not null
$$;

create function workspace_writer(target_workspace uuid) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(knowledge.workspace_role(target_workspace) in ('owner','administrator','member'), false)
$$;

create function workspace_manager(target_workspace uuid) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(knowledge.workspace_role(target_workspace) in ('owner','administrator'), false)
$$;

create function can_read_profile(target_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select knowledge.platform_admin() or exists (
    select 1 from knowledge.workspace_members target
    join knowledge.workspace_members actor using (workspace_id)
    where target.user_id = target_user and actor.user_id = auth.uid()
      and actor.role in ('owner','administrator') and knowledge.account_active()
  )
$$;

create function can_manage_role(target_workspace uuid, target_role text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(case knowledge.workspace_role(target_workspace)
    when 'owner' then target_role in ('administrator','member','viewer')
    when 'administrator' then target_role in ('member','viewer')
    else false end, false)
$$;

create function create_workspace(name text) returns uuid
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

create function set_account_status(target_user uuid, is_active boolean) returns knowledge.profiles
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
grant execute on function account_active(), platform_admin(), workspace_role(uuid), workspace_member(uuid),
  workspace_writer(uuid), workspace_manager(uuid), can_read_profile(uuid), can_manage_role(uuid,text),
  create_workspace(text), set_account_status(uuid,boolean) to authenticated;

grant select on all tables in schema knowledge to authenticated;
grant update (display_name) on profiles to authenticated;
grant update (name) on workspaces to authenticated;
grant insert, delete on workspace_members to authenticated;
grant update (role) on workspace_members to authenticated;
grant insert, delete on knowledge_bases to authenticated;
grant update (name, description) on knowledge_bases to authenticated;
grant insert, delete on documents to authenticated;
grant update (knowledge_base_id, title, filename, category, tags, status, pages, error, deleted_at) on documents to authenticated;
grant insert on document_versions, processing_jobs to authenticated;
grant update (status, progress, attempts, available_at, lease_until, lease_token, error) on processing_jobs to authenticated;
grant insert, delete on conversations to authenticated;
grant update (title, updated_at) on conversations to authenticated;
grant insert, delete on messages to authenticated;
grant insert on message_citations to authenticated;
grant insert on agent_executions, agent_events, reports, feedback, usage_logs, audit_logs, user_settings,
  embedding_cache, rate_limits to authenticated;
grant update (conversation_id, status, duration_ms, tokens, error) on agent_executions to authenticated;
grant update (rating, comment) on feedback to authenticated;
grant update (read_at) on notifications to authenticated;
grant update (preferences) on user_settings to authenticated;
grant update (embedding) on embedding_cache to authenticated;
grant update (requests) on rate_limits to authenticated;
grant delete on reports to authenticated;

create policy profiles_read on profiles for select to authenticated
  using (id = auth.uid() or can_read_profile(id));
create policy profiles_update on profiles for update to authenticated
  using (id = auth.uid() and account_active()) with check (id = auth.uid() and account_active());

create policy workspaces_read on workspaces for select to authenticated using (workspace_member(id));
create policy workspaces_update on workspaces for update to authenticated
  using (workspace_manager(id)) with check (workspace_manager(id));

create policy members_read on workspace_members for select to authenticated
  using (workspace_member(workspace_id) and (user_id = auth.uid() or workspace_manager(workspace_id)));
create policy members_insert on workspace_members for insert to authenticated with check (can_manage_role(workspace_id, role));
create policy members_update on workspace_members for update to authenticated
  using (can_manage_role(workspace_id, role)) with check (can_manage_role(workspace_id, role));
create policy members_delete on workspace_members for delete to authenticated using (can_manage_role(workspace_id, role));

create policy knowledge_read on knowledge_bases for select to authenticated using (workspace_member(workspace_id));
create policy knowledge_insert on knowledge_bases for insert to authenticated with check (workspace_writer(workspace_id));
create policy knowledge_update on knowledge_bases for update to authenticated
  using (workspace_manager(workspace_id)) with check (workspace_manager(workspace_id));
create policy knowledge_delete on knowledge_bases for delete to authenticated using (workspace_manager(workspace_id));

create policy documents_read on documents for select to authenticated using (workspace_member(workspace_id));
create policy documents_insert on documents for insert to authenticated
  with check (workspace_writer(workspace_id) and created_by = auth.uid());
create policy documents_update on documents for update to authenticated
  using (workspace_writer(workspace_id)) with check (workspace_writer(workspace_id));
create policy documents_delete on documents for delete to authenticated using (workspace_writer(workspace_id));

create policy versions_read on document_versions for select to authenticated using (workspace_member(workspace_id));
create policy versions_insert on document_versions for insert to authenticated with check (workspace_writer(workspace_id));
create policy chunks_read on document_chunks for select to authenticated using (
  workspace_member(workspace_id) and exists (
    select 1 from knowledge.documents d where d.id = document_chunks.document_id and d.deleted_at is null
  )
);
create policy jobs_read on processing_jobs for select to authenticated using (workspace_member(workspace_id));
create policy jobs_insert on processing_jobs for insert to authenticated with check (workspace_writer(workspace_id));
create policy jobs_update on processing_jobs for update to authenticated
  using (workspace_writer(workspace_id)) with check (workspace_writer(workspace_id));

create policy own_conversations on conversations for all to authenticated
  using (workspace_member(workspace_id) and user_id = auth.uid())
  with check (workspace_member(workspace_id) and user_id = auth.uid());
create policy own_messages on messages for all to authenticated
  using (exists (select 1 from knowledge.conversations c where c.id = conversation_id and c.user_id = auth.uid()))
  with check (exists (select 1 from knowledge.conversations c where c.id = conversation_id and c.user_id = auth.uid()));
create policy own_citations on message_citations for all to authenticated
  using (exists (select 1 from knowledge.messages m where m.id = message_id))
  with check (exists (select 1 from knowledge.messages m where m.id = message_id));

create policy agents_read on agents for select to authenticated using (account_active());
create policy own_executions on agent_executions for all to authenticated
  using (workspace_member(workspace_id) and user_id = auth.uid())
  with check (
    workspace_member(workspace_id) and user_id = auth.uid()
    and (conversation_id is null or exists (select 1 from knowledge.conversations c where c.id = conversation_id))
  );
create policy own_agent_events on agent_events for all to authenticated
  using (exists (select 1 from knowledge.agent_executions e where e.id = execution_id))
  with check (exists (select 1 from knowledge.agent_executions e where e.id = execution_id));
create policy own_reports on reports for all to authenticated
  using (workspace_member(workspace_id) and user_id = auth.uid())
  with check (workspace_member(workspace_id) and user_id = auth.uid());
create policy feedback_review on feedback for select to authenticated
  using (workspace_manager(workspace_id) or (workspace_member(workspace_id) and user_id = auth.uid()));
create policy own_feedback on feedback for all to authenticated
  using (workspace_member(workspace_id) and user_id = auth.uid())
  with check (workspace_member(workspace_id) and user_id = auth.uid()
    and exists (select 1 from knowledge.messages m where m.id = message_id and m.role = 'assistant'));

create policy workspace_usage on usage_logs for select to authenticated using (workspace_member(workspace_id));
create policy own_usage_insert on usage_logs for insert to authenticated
  with check (workspace_member(workspace_id) and user_id = auth.uid()
    and (execution_id is null or exists (select 1 from knowledge.agent_executions e where e.id = execution_id)));
create policy audit_read on audit_logs for select to authenticated using (workspace_manager(workspace_id));
create policy audit_append on audit_logs for insert to authenticated
  with check (workspace_member(workspace_id) and user_id = auth.uid());
create policy own_notifications on notifications for all to authenticated
  using (workspace_member(workspace_id) and user_id = auth.uid())
  with check (workspace_member(workspace_id) and user_id = auth.uid());
create policy own_settings on user_settings for all to authenticated
  using (id = auth.uid() and account_active()) with check (id = auth.uid() and account_active());
create policy workspace_embedding_cache on embedding_cache for all to authenticated
  using (workspace_member(workspace_id)) with check (workspace_member(workspace_id));
create policy own_rate_limits on rate_limits for all to authenticated
  using (workspace_member(workspace_id) and user_id = auth.uid())
  with check (workspace_member(workspace_id) and user_id = auth.uid());

insert into storage.buckets (id, name, public) values ('knowledge-documents', 'knowledge-documents', false)
on conflict (id) do update set public = false;

-- Original files are served only after the API has authorized the request and created a signed URL.
-- This restrictive rule also blocks generic storage policies added for other buckets.
create policy knowledge_private_bucket on storage.objects as restrictive for all to anon, authenticated
  using (bucket_id <> 'knowledge-documents') with check (bucket_id <> 'knowledge-documents');

commit;
