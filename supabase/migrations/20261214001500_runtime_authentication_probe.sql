insert into public.ai_runtime_monitoring_rules (
  rule_key, name, system_slug, connection_key, environment, next_check_at
) values (
  'MON-AUTHENTICATION', 'Authentication', 'authentication', 'authentication',
  'production', now()
)
on conflict (rule_key) do nothing;
