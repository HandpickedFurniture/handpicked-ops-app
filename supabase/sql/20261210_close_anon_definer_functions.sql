-- 10 Dec 2026: close SECURITY DEFINER functions that the anon role could still run.
-- Cause: a function created without an explicit REVOKE carries "=X" (PUBLIC execute), and anon inherits PUBLIC.
-- The 18 Sep 2026 fix revoked anon's own grants only, so every function created afterwards re-opened the door.
-- Anyone holding the (public) publishable key could call them through /rest/v1/rpc/.
-- Kept open on purpose: fn_api_gate (PostgREST pre-request hook, runs as the caller) and the four "who am I" helpers
-- fn_is_outside_ops / fn_oms_caller / fn_oms_is_user / fn_oms_me (read-only, return false for anon).
-- Applied live on 10 Dec 2026. Re-run after any migration that creates functions; the count must be 5.
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as f
    from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
    where ns.nspname in ('public','hf') and p.prokind = 'f' and p.prosecdef
      and has_function_privilege('anon', p.oid, 'execute')
      and p.proowner <> (select oid from pg_roles where rolname = 'supabase_admin')
      and p.proname not in ('fn_api_gate','fn_is_outside_ops','fn_oms_caller','fn_oms_is_user','fn_oms_me')
  loop
    execute format('revoke execute on function %s from public, anon', r.f);
    execute format('grant execute on function %s to authenticated, service_role', r.f);
  end loop;
end $$;

-- From now on a function created by postgres is NOT executable by PUBLIC. Supabase's default privileges still give
-- authenticated + service_role in schema public; a new function in schema hf needs an explicit grant.
alter default privileges for role postgres revoke execute on functions from public;

-- Check (expect 5 rows: the five kept open above):
--   select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
--   where n.nspname in ('public','hf') and p.prokind='f' and p.prosecdef and has_function_privilege('anon',p.oid,'execute')
--     and p.proowner <> (select oid from pg_roles where rolname='supabase_admin');
