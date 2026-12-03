-- ============================================================================
-- DFP COMMAND — QuickGuard (project 2) monitoring / integration link repair
-- ============================================================================
-- APPLIED to the DFP Command database (ref zjqftnkrmqhmbrtkvafy) on 2026-12-03.
-- This file records the exact, narrowly-scoped, idempotent statements that were
-- executed. It is safe to re-run: every write is guarded by an identity check
-- and by "only fill blank values".
--
-- Scope: DFP Command only (project 2). No QuickGuard application source, its
-- database, payments, accounts, DNS, credentials or scheduler secrets touched.
-- No monitoring schedule is created or duplicated here — the existing runners
-- (internal-monitoring-scheduled, quickguard-db-heartbeat) keep writing telemetry.
-- ============================================================================

-- 1. Canonical production hostname; clear only the known-wrong staging value.
UPDATE public.internal_projects
SET domain_live = 'quickguard.uk',
    domain_staging = CASE
      WHEN lower(regexp_replace(coalesce(domain_staging, ''), '^https?://', '')) = 'staging.quickguard.io' THEN NULL
      ELSE domain_staging
    END,
    updated_at = now()
WHERE id = 2
  AND project_slug = 'quickguard'
  AND lower(regexp_replace(coalesce(domain_live, ''), '^https?://', '')) IN ('quickguard.io', 'quickguard.uk');

-- 2. Attach the existing live website monitor (id 12, site_key quickguard).
--    Telemetry/history is preserved; a conflicting project_id is NOT overwritten.
UPDATE public.internal_monitored_websites
SET project_id = 2,
    updated_at = now()
WHERE id = 12
  AND site_key = 'quickguard'
  AND (project_id IS NULL OR project_id = 2);

-- 3. Create the missing integration record only when none exists.
INSERT INTO public.internal_project_integrations (
  project_id,
  github_repository, github_owner, github_url, github_default_branch,
  readdy_project_id, readdy_project_url,
  supabase_project_ref, supabase_project_name, supabase_region, supabase_dashboard_url,
  production_provider, production_url,
  monitoring_provider, monitoring_target
)
SELECT
  2,
  'DFPAtlas/readdy-484bac', 'DFPAtlas', 'https://github.com/DFPAtlas/readdy-484bac', 'main',
  '0de8e08a-1549-4fde-a095-32bc66c0db0b', 'https://readdy.ai/project/0de8e08a-1549-4fde-a095-32bc66c0db0b',
  'vnywjfpkepjgclkbcmsj', 'QuickGaurd', 'eu-west-2',
  'https://supabase.com/dashboard/project/vnywjfpkepjgclkbcmsj',
  'Readdy', 'https://quickguard.uk',
  'DFP Command', 'quickguard'
WHERE NOT EXISTS (
  SELECT 1 FROM public.internal_project_integrations WHERE project_id = 2
);

-- 4. Fill blank fields on an existing record without touching operator values.
--    Unverified values (DNS provider, staging) are intentionally left unknown.
UPDATE public.internal_project_integrations
SET github_owner          = coalesce(nullif(btrim(github_owner), ''), 'DFPAtlas'),
    github_repository     = coalesce(nullif(btrim(github_repository), ''), 'DFPAtlas/readdy-484bac'),
    github_url            = coalesce(nullif(btrim(github_url), ''), 'https://github.com/DFPAtlas/readdy-484bac'),
    github_default_branch = coalesce(nullif(btrim(github_default_branch), ''), 'main'),
    readdy_project_id     = coalesce(nullif(btrim(readdy_project_id), ''), '0de8e08a-1549-4fde-a095-32bc66c0db0b'),
    readdy_project_url    = coalesce(nullif(btrim(readdy_project_url), ''), 'https://readdy.ai/project/0de8e08a-1549-4fde-a095-32bc66c0db0b'),
    supabase_project_ref  = coalesce(nullif(btrim(supabase_project_ref), ''), 'vnywjfpkepjgclkbcmsj'),
    supabase_project_name = coalesce(nullif(btrim(supabase_project_name), ''), 'QuickGaurd'),
    supabase_region       = coalesce(nullif(btrim(supabase_region), ''), 'eu-west-2'),
    supabase_dashboard_url = coalesce(nullif(btrim(supabase_dashboard_url), ''), 'https://supabase.com/dashboard/project/vnywjfpkepjgclkbcmsj'),
    production_provider   = coalesce(nullif(btrim(production_provider), ''), 'Readdy'),
    production_url        = coalesce(nullif(btrim(production_url), ''), 'https://quickguard.uk'),
    monitoring_provider   = coalesce(nullif(btrim(monitoring_provider), ''), 'DFP Command'),
    monitoring_target     = coalesce(nullif(btrim(monitoring_target), ''), 'quickguard'),
    updated_at            = now()
WHERE project_id = 2;