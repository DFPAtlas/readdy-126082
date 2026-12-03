// ============================================================================
// AI Operations — Wallboard Database & Supabase selectors.
//
// Pure read-only derivations over the database snapshot (databaseStore.ts) +
// the live supabase service probe (dfp_service_health, reused via
// infrastructureStore.ts) + backup risk (reused via backupStore.ts). These
// produce a distance-readable database/Supabase view and the critical
// database incidents that feed Wallboard 22 Incident Mode.
//
// Honesty rules honoured here:
//   * Presentation states (HEALTHY / DEGRADED / OFFLINE / UNKNOWN /
//     NOT CONFIGURED) are NORMALISED for the wallboard only — the underlying
//     monitor states (healthy/warning/failed/unknown) are never rewritten.
//   * A single non-database service failing is DEGRADED, never OFFLINE. Only an
//     explicit database_status=failed reading marks a backend OFFLINE.
//   * Capacity (db size / storage / connections / pool) has NO authoritative
//     metric source, so it is surfaced honestly as "not monitored" — never
//     invented, and no percentages are manufactured.
//   * Migration state has NO tracking source, so it is reported "not tracked".
//   * Monitoring-unavailable is never reported as healthy.
// ============================================================================

import {
  getDatabaseData,
  type SupabaseMonitorRow,
} from '@/pages/ai-operations/wallboard/databaseStore';
import { getInfrastructureData } from '@/pages/ai-operations/wallboard/infrastructureStore';
import { getBackupSummary } from '@/pages/ai-operations/wallboard/backupSelectors';

// --- Normalised wallboard status ---------------------------------------------

export type DatabaseState =
  | 'healthy'
  | 'degraded'
  | 'offline'
  | 'stale'
  | 'check_error'
  | 'unknown'
  | 'not_configured'
  | 'testing';

export const DATABASE_STATE_META: Record<
  DatabaseState,
  { label: string; tone: 'emerald' | 'amber' | 'red' | 'secondary' }
> = {
  healthy: { label: 'HEALTHY', tone: 'emerald' },
  degraded: { label: 'DEGRADED', tone: 'amber' },
  offline: { label: 'OFFLINE', tone: 'red' },
  stale: { label: 'STALE', tone: 'amber' },
  check_error: { label: 'CHECK ERROR', tone: 'secondary' },
  unknown: { label: 'UNKNOWN', tone: 'secondary' },
  not_configured: { label: 'NOT CONFIGURED', tone: 'secondary' },
  testing: { label: 'TESTING', tone: 'amber' },
};

/** Normalise a single monitor service status onto the wallboard levels. */
function normalizeServiceStatus(status: string | null | undefined): DatabaseState {
  switch ((status ?? '').toLowerCase()) {
    case 'healthy':
      return 'healthy';
    case 'warning':
    case 'degraded':
      return 'degraded';
    case 'failed':
    case 'error':
    case 'offline':
      return 'offline';
    case 'stale':
      return 'stale';
    case 'testing':
      return 'testing';
    case 'check_error':
      return 'check_error';
    case 'unknown':
    default:
      return 'unknown';
  }
}

// Heartbeat freshness threshold — a database heartbeat older than this is STALE
// (it has missed multiple expected monitoring cycles). Kept as a single named
// constant so it is configurable in one place.
const DB_HEARTBEAT_STALE_MS = 15 * 60_000; // 15 minutes

/**
 * Monitor error codes that describe a MISSING MONITORING CREDENTIAL rather than
 * a database fault. The heartbeat function short-circuits before opening a
 * connection when its per-site secret (e.g. `<SITE_KEY>_DB_URL`) is absent, so
 * the reading proves nothing about the database itself. This is a monitoring
 * gap — the same class as an unmonitored site — never evidence of downtime.
 */
const MONITOR_CONFIG_MISSING = 'CONFIG_MISSING';

/**
 * Normalise the DATABASE heartbeat onto the wallboard states, honouring
 * freshness. A reading older than the freshness threshold is STALE — an old
 * success must never read healthy, and an old failure must never be trusted as
 * confirmed offline. `check_error` (monitor failure) is kept distinct from
 * `offline` (confirmed database unreachable). A monitor that has NO credential
 * is `not_configured`: it never probed the database, so it can neither confirm
 * a fault nor claim health.
 */
function normalizeDatabaseHeartbeat(
  rawStatus: string | null | undefined,
  lastCheckedAt: string | null | undefined,
  errorCode?: string | null,
): DatabaseState {
  if (!lastCheckedAt) return 'unknown';
  if ((errorCode ?? '').trim().toUpperCase() === MONITOR_CONFIG_MISSING) return 'not_configured';
  const age = Date.now() - new Date(lastCheckedAt).getTime();
  if (Number.isNaN(age) || age > DB_HEARTBEAT_STALE_MS) return 'stale';
  return normalizeServiceStatus(rawStatus);
}

// --- Core service labels ------------------------------------------------------

export interface CoreService {
  key: 'database' | 'auth' | 'realtime' | 'storage' | 'functions';
  label: string;
  status: DatabaseState;
}

/** Extract the five core service states for a single monitor. */
function coreServices(m: SupabaseMonitorRow): CoreService[] {
  return [
    {
      key: 'database',
      label: 'Database',
      status: normalizeDatabaseHeartbeat(m.database_status, m.last_checked_at, m.database_error_code),
    },
    { key: 'auth', label: 'Auth', status: normalizeServiceStatus(m.auth_status) },
    { key: 'realtime', label: 'Realtime', status: normalizeServiceStatus(m.realtime_status) },
    { key: 'storage', label: 'Storage', status: normalizeServiceStatus(m.storage_status) },
    { key: 'functions', label: 'Edge Functions', status: normalizeServiceStatus(m.edge_functions_status) },
  ];
}

// --- Per-database card model --------------------------------------------------

export interface DatabaseCard {
  key: string;
  name: string;
  site: string;
  siteKey: string | null;
  state: DatabaseState;
  services: CoreService[];
  anonKeyConfigured: boolean;
  serviceRoleConfigured: boolean;
  lastChecked: string | null;
  /** Safe database heartbeat display fields (no credentials / URLs / keys). */
  databaseStatus: DatabaseState;
  databaseLatencyMs: number | null;
  databaseLastCheckedAt: string | null;
  databaseLastHeartbeatAt: string | null;
  databaseErrorCode: string | null;
  databaseErrorReason: string | null;
  liveLatency: { database: number | null; auth: number | null; storage: number | null };
}

/** Friendly site name from the project registry. */
function projectName(projectId: number): string {
  const data = getDatabaseData();
  return data.projects.find((p) => p.id === projectId)?.project_name ?? '';
}

/**
 * The LIVE latency probe (dfp_service_health, already fetched by
 * infrastructureStore). Returns response-time for supabase database / auth /
 * storage. This is a group-wide live probe, not a per-monitor metric.
 */
function liveLatency(): DatabaseCard['liveLatency'] {
  const infra = getInfrastructureData();
  const find = (service: string) =>
    infra.services.find((s) => s.service === service)?.response_time_ms ?? null;
  return {
    database: find('supabase_database'),
    auth: find('supabase_auth'),
    storage: find('supabase_storage'),
  };
}

/** Overall state for a monitor — a single service failure never means OFFLINE. */
function overallState(services: CoreService[]): DatabaseState {
  const database = services.find((s) => s.key === 'database')?.status;
  const hasOffline = services.some((s) => s.status === 'offline');
  const hasDegraded = services.some((s) => s.status === 'degraded');
  const hasStale = services.some((s) => s.status === 'stale');
  const hasCheckError = services.some((s) => s.status === 'check_error');
  const allHealthy = services.every((s) => s.status === 'healthy');
  const allUnknown = services.every((s) => s.status === 'unknown');

  if (database === 'offline') return 'offline';
  if (database === 'testing') return 'testing';
  if (hasOffline || hasDegraded || hasStale || hasCheckError) return 'degraded';
  if (allHealthy) return 'healthy';
  if (allUnknown) return 'unknown';
  return 'unknown';
}

/** Registered database/backends (one card per Supabase monitor). */
export function getDatabaseCards(): DatabaseCard[] {
  const data = getDatabaseData();
  const lat = liveLatency();

  return data.monitors.map((m: SupabaseMonitorRow) => {
    const services = coreServices(m);
    return {
      key: `db-${m.id}`,
      name: m.supabase_project_name,
      site: projectName(m.project_id),
      siteKey: m.site_key,
      state: overallState(services),
      services,
      anonKeyConfigured: m.anon_key_configured,
      serviceRoleConfigured: m.service_role_configured,
      lastChecked: m.last_checked_at,
      databaseStatus: normalizeDatabaseHeartbeat(m.database_status, m.last_checked_at, m.database_error_code),
      databaseLatencyMs: m.database_latency_ms,
      databaseLastCheckedAt: m.last_checked_at,
      databaseLastHeartbeatAt: m.database_last_heartbeat_at,
      databaseErrorCode: m.database_error_code,
      databaseErrorReason: m.database_error_reason,
      liveLatency: lat,
    };
  });
}

/** Projects in the registry with no Supabase monitor (NOT CONFIGURED). */
export function getUnconfiguredDatabases(): { id: number; name: string }[] {
  const data = getDatabaseData();
  const monitoredProjectIds = new Set(data.monitors.map((m) => m.project_id));
  return data.projects
    .filter((p) => !monitoredProjectIds.has(p.id))
    .map((p) => ({ id: p.id, name: p.project_name }));
}

// --- Per-site database heartbeat (safe display model) -----------------------

export interface SiteDatabaseHealth {
  status: DatabaseState;
  latencyMs: number | null;
  lastCheckedAt: string | null;
  lastHeartbeatAt: string | null;
  errorCode: string | null;
  errorReason: string | null;
}

/**
 * Map each monitored site_key to its safe database heartbeat view. Joins by the
 * canonical site_key (never the project display-name spelling). Only monitors
 * carrying a site_key participate, so sites without a database monitor are
 * simply absent (their website health is unchanged).
 */
export function getDatabaseHealthBySiteKey(): Map<string, SiteDatabaseHealth> {
  const data = getDatabaseData();
  const map = new Map<string, SiteDatabaseHealth>();
  for (const m of data.monitors) {
    if (!m.site_key) continue;
    map.set(m.site_key, {
      status: normalizeDatabaseHeartbeat(m.database_status, m.last_checked_at, m.database_error_code),
      latencyMs: m.database_latency_ms,
      lastCheckedAt: m.last_checked_at,
      lastHeartbeatAt: m.database_last_heartbeat_at,
      errorCode: m.database_error_code,
      errorReason: m.database_error_reason,
    });
  }
  return map;
}

// --- Core services (group-level) ---------------------------------------------

export interface CoreServicesSummary {
  database: DatabaseState;
  auth: DatabaseState;
  realtime: DatabaseState;
  storage: DatabaseState;
  functions: DatabaseState;
  /** Live probe latency for database/auth/storage (dfp-health-probe). */
  liveLatency: { database: number | null; auth: number | null; storage: number | null };
  liveProbeAvailable: boolean;
}

/** Group-wide core service roll-up (worst state across all monitors). */
export function getCoreServicesSummary(): CoreServicesSummary {
  const cards = getDatabaseCards();
  const lat = liveLatency();
  const infra = getInfrastructureData();
  const liveProbeAvailable =
    infra.availability && infra.services.some((s) => s.service.startsWith('supabase_'));

  const worst = (key: CoreService['key']): DatabaseState => {
    const states = cards.flatMap((c) => c.services.filter((s) => s.key === key).map((s) => s.status));
    if (states.length === 0) return 'unknown';
    if (states.includes('offline')) return 'offline';
    if (states.includes('degraded')) return 'degraded';
    // A backend whose monitor has no credential is NOT VERIFIED — the group
    // roll-up must not claim healthy on the strength of the other backends.
    if (states.includes('unknown') || states.includes('not_configured')) return 'unknown';
    return 'healthy';
  };

  return {
    database: worst('database'),
    auth: worst('auth'),
    realtime: worst('realtime'),
    storage: worst('storage'),
    functions: worst('functions'),
    liveLatency: lat,
    liveProbeAvailable,
  };
}

// --- Edge function summary ----------------------------------------------------

export interface EdgeFunctionSummary {
  total: number;
  healthy: number;
  errored: number;
  other: number;
  sourceState: 'live' | 'unavailable';
}

export function getEdgeFunctionSummary(): EdgeFunctionSummary {
  const data = getDatabaseData();
  const fns = data.edgeFunctions;

  const healthy = fns.filter((f) => (f.status ?? '').toLowerCase() === 'healthy').length;
  const errored = fns.filter((f) =>
    ['failed', 'error'].includes((f.status ?? '').toLowerCase()),
  ).length;

  return {
    total: fns.length,
    healthy,
    errored,
    other: fns.length - healthy - errored,
    sourceState: data.edgeFunctionsAvailability && !data.loading ? 'live' : 'unavailable',
  };
}

// --- Summary -----------------------------------------------------------------

export interface DatabaseSummary {
  total: number;
  healthy: number;
  degraded: number;
  offline: number;
  unknown: number;
  testing: number;
  notConfigured: number;
  sourceState: 'live' | 'partial' | 'unavailable';
  label: string;
  detail: string;
  tone: 'emerald' | 'amber' | 'red' | 'secondary';
}

export function getDatabaseSummary(): DatabaseSummary {
  const data = getDatabaseData();
  const cards = getDatabaseCards();
  const unconfigured = getUnconfiguredDatabases().length;

  const counts = { healthy: 0, degraded: 0, offline: 0, unknown: 0, testing: 0 };
  for (const c of cards) counts[c.state] += 1;

  const available = data.monitorsAvailability && !data.loading;
  let sourceState: DatabaseSummary['sourceState'];
  if (data.loading) {
    sourceState = 'unavailable';
  } else if (available) {
    sourceState = 'live';
  } else {
    sourceState = 'unavailable';
  }

  let label: string;
  let detail: string;
  let tone: DatabaseSummary['tone'];

  if (sourceState === 'unavailable') {
    label = 'DATABASE STATUS UNKNOWN';
    detail = 'Database monitoring source could not be reached.';
    tone = 'secondary';
  } else if (counts.offline > 0) {
    label = 'DATABASE OFFLINE';
    detail = `${counts.offline} backend${counts.offline > 1 ? 's' : ''} unreachable.`;
    tone = 'red';
  } else if (counts.degraded > 0) {
    label = 'DATABASE DEGRADED';
    detail = `${counts.degraded} backend${counts.degraded > 1 ? 's' : ''} with a degraded service.`;
    tone = 'amber';
  } else if (counts.unknown > 0) {
    label = 'DATABASE STATUS PARTIAL';
    detail = `${counts.unknown} backend${counts.unknown > 1 ? 's' : ''} not verifiable.`;
    tone = 'secondary';
  } else {
    label = 'DATABASES HEALTHY';
    detail = 'All monitored backends report healthy core services.';
    tone = 'emerald';
  }

  return {
    total: cards.length,
    healthy: counts.healthy,
    degraded: counts.degraded,
    offline: counts.offline,
    unknown: counts.unknown,
    testing: counts.testing,
    notConfigured: unconfigured,
    sourceState,
    label,
    detail,
    tone,
  };
}

// --- Backup risk (reused, not duplicated) ------------------------------------

export interface BackupRiskView {
  hasRisk: boolean;
  label: string;
}

/** Preserve the database/backup distinction — a database can be healthy but at
 *  backup risk. Reuses the existing Wallboard 28 backup summary. */
export function getBackupRisk(): BackupRiskView {
  const summary = getBackupSummary();
  if (summary.sourceState === 'unavailable') {
    return { hasRisk: false, label: 'Backup status unknown' };
  }
  const risk =
    summary.failed > 0 || summary.stale > 0 || summary.neverBackedUp > 0;
  return {
    hasRisk: risk,
    label: risk
      ? `Backup risk — ${summary.failed + summary.stale + summary.neverBackedUp} target(s)`
      : 'Backups current',
  };
}

// --- Monitoring gaps (honest, never fabricated) ------------------------------

export interface DatabaseGap {
  area: string;
  note: string;
}

export function getDatabaseGaps(): DatabaseGap[] {
  return [
    { area: 'Database size / capacity', note: 'No authoritative size or capacity metric source.' },
    { area: 'Connection / pool utilisation', note: 'No connection-pool telemetry source.' },
    { area: 'Storage utilisation', note: 'No storage-capacity metric source.' },
    { area: 'Slow-query / error rate', note: 'No aggregate query-performance source.' },
    { area: 'Migration state', note: 'No migration tracking source is registered.' },
  ];
}

// --- Critical incidents (feed Wallboard 22 Incident Mode) --------------------

export interface DatabaseIncident {
  id: string;
  severity: 'critical' | 'high';
  title: string;
  affectedService: string;
  sourceLabel: string;
  firstDetected: string | null;
  lastUpdated: string | null;
  status: string;
  description: string;
}

/**
 * Authoritative database incidents only (existing approved conditions):
 *   * database_status failed (production database unreachable) → CRITICAL.
 *   * auth_status failed (production authentication unavailable) → CRITICAL.
 *   * storage / edge-functions / realtime failed (critical backend service
 *     failure) → HIGH.
 *
 * warning / unknown / not_configured never raise the alarm. No thresholds are
 * invented — only explicit `failed` monitor readings are used.
 */
export function getDatabaseIncidents(): DatabaseIncident[] {
  const data = getDatabaseData();
  const incidents: DatabaseIncident[] = [];

  for (const m of data.monitors) {
    const name = m.supabase_project_name;
    const site = projectName(m.project_id);
    const affected = site ? `${name} (${site})` : name;

    const push = (
      key: string,
      status: string | null,
      serviceLabel: string,
      severity: 'critical' | 'high',
      description: string,
    ) => {
      if (normalizeServiceStatus(status) !== 'offline') return;
      incidents.push({
        id: `db-${m.id}-${key}`,
        severity,
        title: `${name} ${serviceLabel} unavailable`,
        affectedService: affected,
        sourceLabel: 'Database',
        firstDetected: m.last_checked_at,
        lastUpdated: m.last_checked_at,
        status: 'failed',
        description,
      });
    };

    push('database', m.database_status, 'database', 'critical', 'Production database is reporting an unreachable state.');
    push('auth', m.auth_status, 'authentication', 'critical', 'Production authentication service is reporting an unavailable state.');
    push('storage', m.storage_status, 'storage', 'high', 'Storage service is reporting a failed state.');
    push('functions', m.edge_functions_status, 'edge functions', 'high', 'Edge function service is reporting a failed state.');
    push('realtime', m.realtime_status, 'realtime', 'high', 'Realtime service is reporting a failed state.');
  }

  return incidents;
}