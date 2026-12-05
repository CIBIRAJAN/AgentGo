-- AgentGo security hardening
-- NOT YET APPLIED. Review, then run Part A in the Supabase SQL editor (or as a migration).
-- Part A shouldn't break the current app. Part B needs app changes first (see notes).

begin;

-- =====================================================================
-- PART A.1  Stop anyone from making themselves admin  (CRITICAL)
-- is_admin() trusted user_metadata.role, which any user can set with
-- supabase.auth.updateUser({ data: { role: 'admin' } }) or at sign-up.
-- =====================================================================

-- Keep today's real admin(s): copy current metadata admins into user_roles.
-- !! Check this list first:  select id, email from auth.users where raw_user_meta_data->>'role' = 'admin';
insert into public.user_roles (user_id, role)
select id, 'admin'::public.user_role
from auth.users
where raw_user_meta_data->>'role' = 'admin'
on conflict (user_id) do update set role = 'admin';

-- Admin = row in user_roles only (app_metadata can't be edited by users).
create or replace function public.is_admin()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from public.user_roles where user_id = auth.uid() and role = 'admin');
$$;

-- New sign-ups are always agents, whatever they put in their metadata.
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  insert into public.user_roles (user_id, role) values (new.id, 'agent')
  on conflict (user_id) do nothing;
  insert into public.user (id, name, email)
  values (new.id, new.raw_user_meta_data->>'full_name', new.email)
  on conflict (id) do nothing;
  return new;
end;
$$;

-- Mirror the role into app_metadata (server-controlled) instead of user_metadata.
create or replace function public.sync_user_role_to_metadata()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  update auth.users
     set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', new.role)
   where id = new.user_id;
  return new;
end;
$$;

-- Backfill app_metadata.role for everyone who has a user_roles row.
update auth.users u
   set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', r.role)
  from public.user_roles r
 where r.user_id = u.id;

-- =====================================================================
-- PART A.2  agent_connections: no self-approved "manager" links  (CRITICAL)
-- The ALL policy let a user insert {manager_id: me, owner_id: victim,
-- status: 'accepted'} and then read the victim's clients and dues.
-- Requests go through send_connection_request / respond_connection_request.
-- =====================================================================
drop policy if exists users_can_manage_connections on public.agent_connections;

create policy "Parties can view their connections" on public.agent_connections
  for select to authenticated
  using (auth.uid() = manager_id or auth.uid() = owner_id);

create policy "Parties can remove their connections" on public.agent_connections
  for delete to authenticated
  using (auth.uid() = manager_id or auth.uid() = owner_id);

create policy "Admins can manage all connections" on public.agent_connections
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- =====================================================================
-- PART A.3  Lock billing/usage columns on public.user  (HIGH)
-- Users could set their own call_points_balance, free_calls_used_this_month,
-- status (un-block themselves), etc.
-- plan_tier / subscription_status are handled in PART B (the app writes them today).
-- =====================================================================
-- SECURITY INVOKER on purpose: current_user must be the caller's role.
create or replace function public.protect_user_billing_columns()
returns trigger
language plpgsql security invoker
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') and not public.is_admin() then
    new.call_points_balance        := old.call_points_balance;
    new.free_calls_used_this_month := old.free_calls_used_this_month;
    new.is_wallet_blocked          := old.is_wallet_blocked;
    new.status                     := old.status;
    new.stripe_customer_id         := old.stripe_customer_id;
  end if;
  return new;
end;
$$;

drop trigger if exists protect_user_billing_columns on public."user";
create trigger protect_user_billing_columns
  before update on public."user"
  for each row execute function public.protect_user_billing_columns();

-- =====================================================================
-- PART A.4  RPC functions  (HIGH)
-- =====================================================================

-- get_aggregated_dues had no access check and anon could call it:
-- names, phones and emails of any agent's clients.
-- Keep the existing query body under a private name and wrap it with a check.
alter function public.get_aggregated_dues(uuid[], integer, integer) rename to _get_aggregated_dues_unchecked;
revoke execute on function public._get_aggregated_dues_unchecked(uuid[], integer, integer) from public, anon, authenticated;

create function public.get_aggregated_dues(p_user_ids uuid[], p_min_months integer default 2, p_max_months integer default 1000)
returns table(policy_number text, customer_name text, client_name text, client_id uuid, total_premium numeric, premium_amount numeric, unpaid_months_count bigint, unpaid_months_list text, mobile_number text, mobile_number_cc text, email text, status text)
language plpgsql security definer
set search_path = public
as $fn$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or exists (
    select 1 from unnest(p_user_ids) id
     where id <> v_uid and not public.check_is_manager_of(v_uid, id)
  ) then
    raise exception 'Access denied';
  end if;
  return query select * from public._get_aggregated_dues_unchecked(p_user_ids, p_min_months, p_max_months);
end;
$fn$;
grant execute on function public.get_aggregated_dues(uuid[], integer, integer) to authenticated;

-- get_managed_users / get_managed_agents_details accepted any uuid.
create or replace function public.get_managed_users(agent_id uuid)
returns setof uuid
language plpgsql security definer
set search_path = public
as $$
begin
  if agent_id is distinct from auth.uid() and not public.is_admin() then
    raise exception 'Access denied';
  end if;
  return query
    select owner_id from public.agent_connections where manager_id = agent_id and status = 'accepted'
    union select agent_id;
end;
$$;

create or replace function public.get_managed_agents_details(manager_uid uuid)
returns json
language plpgsql security definer
set search_path = public
as $$
declare result json;
begin
  if manager_uid is distinct from auth.uid() and not public.is_admin() then
    raise exception 'Access denied';
  end if;
  select json_agg(t) into result from (
    select u.id, coalesce(u.name, 'Agent ' || u.agent_code) as name, u.agent_code
      from public.user u
     where u.id = manager_uid
        or u.id in (select owner_id from public.agent_connections where manager_id = manager_uid and status = 'accepted')
     order by (u.id = manager_uid) desc, u.name asc
  ) t;
  return coalesce(result, '[]'::json);
end;
$$;

-- Nobody outside the database should call these directly.
revoke execute on function public.increment_free_calls(uuid) from public, anon, authenticated;
revoke execute on function public.log_auto_call_usage(uuid) from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.sync_user_role_to_metadata() from public, anon, authenticated;
revoke execute on function public.update_updated_at_column() from public, anon, authenticated;
revoke execute on function public.protect_user_billing_columns() from public, anon, authenticated;
revoke execute on function public.check_is_manager_of(uuid, uuid) from public, anon, authenticated;

-- Signed-out visitors don't need any RPC in this app.
revoke execute on all functions in schema public from anon;
alter default privileges in schema public revoke execute on functions from anon;
-- RLS policies for role "public" call these, so anon must keep them (they return false when signed out).
grant execute on function public.is_admin() to anon;
grant execute on function public.check_is_manager_of(uuid) to anon;

-- Fix "function search_path mutable" warnings.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind = 'f'
       and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
  loop
    execute format('alter function %s set search_path = public, extensions', f.sig);
  end loop;
end $$;

-- =====================================================================
-- PART A.5  Table policies that were wide open  (HIGH / MEDIUM)
-- =====================================================================

-- client_feedback: any signed-in user could edit/delete anyone's feedback.
drop policy if exists "Allow agents to manage their feedback" on public.client_feedback;
create policy "Agents manage own feedback" on public.client_feedback
  for all to authenticated
  using (agent_id = auth.uid()) with check (agent_id = auth.uid());

-- client: anon could read FULL client rows (phone, address, DOB, policy) for any client with feedback.
drop policy if exists "Allow public read-only of feedback client profiles" on public.client;
-- If a public page needs the client's name/photo, expose a view with only those columns.

-- appointments: anon could read every booking (name, phone, email).
drop policy if exists "Allow public select of appointments" on public.appointments;
create policy "Agents view own appointments" on public.appointments
  for select to authenticated using (agent_id = auth.uid());

-- notifications: anyone (even signed-out) could insert a notification for any user.
-- Server functions (security definer) still insert normally.
drop policy if exists "System can insert notifications" on public.notifications;

-- call_logs / notifications / user_devices UPDATE without WITH CHECK: pin user_id.
drop policy if exists "Users can update their own call logs" on public.call_logs;
create policy "Users can update their own call logs" on public.call_logs
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users can update their own notifications" on public.notifications;
create policy "Users can update their own notifications" on public.notifications
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users can manage their own devices" on public.user_devices;
create policy "Users can manage their own devices" on public.user_devices
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Storage: anyone (even signed-out) could upload to global-celebrations.
drop policy if exists "Public insert access" on storage.objects;
create policy "Admins upload celebration images" on storage.objects
  for insert to authenticated with check (bucket_id = 'global-celebrations' and public.is_admin());

commit;


-- =====================================================================
-- PART B  (needs app changes first, don't run yet)
-- =====================================================================

-- B.1 Payment bypass: subscription_screen.dart ignores RevenueCat errors and then
--     writes plan_tier='premium' itself. Fix: set plan_tier/subscription_status
--     only from a RevenueCat webhook (Edge Function with the service role), then add:
--
-- create or replace function public.protect_user_plan_columns() returns trigger
-- language plpgsql security definer set search_path = public as $$
-- begin
--   if current_user in ('authenticated','anon') and not public.is_admin() then
--     new.plan_tier := old.plan_tier;
--     new.subscription_status := old.subscription_status;
--   end if;
--   return new;
-- end $$;
-- create trigger protect_user_plan_columns before update on public."user"
--   for each row execute function public.protect_user_plan_columns();

-- B.2 Storage buckets holding client data are PUBLIC and readable/writable by every
--     signed-in user: client-profiles, commission-pdfs, client_imports (and feedback).
--     Switch the app from getPublicUrl() to createSignedUrl() and store files under
--     '<user_id>/...', then:
--
-- update storage.buckets set public = false where id in ('client-profiles','commission-pdfs','client_imports');
-- drop policy "Users can read client profiles"    on storage.objects;
-- drop policy "Users can update client profiles"  on storage.objects;
-- drop policy "Users can delete client profiles"  on storage.objects;
-- drop policy "Users can upload client profiles"  on storage.objects;
-- drop policy "Users can read commission profiles"   on storage.objects;
-- drop policy "Users can update commission profiles" on storage.objects;
-- drop policy "Users can delete commission profiles" on storage.objects;
-- drop policy "Users can upload commission profiles" on storage.objects;
-- drop policy "Users can read client imports"   on storage.objects;
-- drop policy "Users can update client imports" on storage.objects;
-- drop policy "Users can upload client imports" on storage.objects;
-- create policy "Own folder access" on storage.objects for all to authenticated
--   using  (bucket_id in ('client-profiles','commission-pdfs','client_imports')
--           and ((storage.foldername(name))[1] = auth.uid()::text
--                or public.check_is_manager_of(((storage.foldername(name))[1])::uuid)))
--   with check (bucket_id in ('client-profiles','commission-pdfs','client_imports')
--           and ((storage.foldername(name))[1] = auth.uid()::text
--                or public.check_is_manager_of(((storage.foldername(name))[1])::uuid)));

-- B.3 Leftover functions from another project that reference tables that don't exist here
--     (wallet, package_master, purchased_packages). Drop them:
-- drop function public.get_package_details(uuid);
-- drop function public.get_payment_history(uuid);
-- drop function public.get_related_offices_by_type(text, text);
