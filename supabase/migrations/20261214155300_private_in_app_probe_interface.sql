-- Internal read interface for the synthetic inbox probe.
-- The fixture identity is a reserved UUID, not an Auth or staff account.
create or replace function public.dfp_verify_in_app_probe_notification(p_notification_id uuid)
returns boolean
language sql
security invoker
set search_path = ''
as $function$
  select exists (
    select 1
    from public.notifications as n
    where n.id = p_notification_id
      and n.recipient_user_id = '02758775-0090-44cc-a035-959abf77a1d0'::uuid
      and n.event_type = 'system.in_app_health_probe'
      and n.source_system = 'dfp_in_app_health_probe'
      and n.delivery_state = 'not_requested'
      and n.dismissed_at is null
      and n.expires_at > pg_catalog.now()
  );
$function$;

revoke all on function public.dfp_verify_in_app_probe_notification(uuid)
  from public, anon, authenticated;
grant execute on function public.dfp_verify_in_app_probe_notification(uuid)
  to service_role;

do $verify_grants$
begin
  if pg_catalog.has_function_privilege('anon', 'public.dfp_verify_in_app_probe_notification(uuid)', 'EXECUTE')
     or pg_catalog.has_function_privilege('authenticated', 'public.dfp_verify_in_app_probe_notification(uuid)', 'EXECUTE')
     or not pg_catalog.has_function_privilege('service_role', 'public.dfp_verify_in_app_probe_notification(uuid)', 'EXECUTE') then
    raise exception 'Unexpected grants on the in-app probe interface';
  end if;
end;
$verify_grants$;
