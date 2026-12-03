// ============================================================================
// DFP COMMAND — PROJECT MONITORING PURE HELPERS
// ============================================================================
// Derived operational-health logic only. No persistence, no side effects.
//
// The status/timestamp contracts themselves live in `monitoringHealth` so the
// exact same normalization is used by the UI, the summary and the executable
// regression checks. This file only adapts stored rows + project config into
// those pure helpers.
//
// Core principle: NEVER manufacture a healthy state.
//   configured ≠ healthy
//   no-data ≠ green
//   stale success ≠ healthy
//   failed query ≠ zero alerts
//   one healthy row ≠ project healthy
import { configured } from './infrastructureUtils';
import type {
  MonitoredWebsite,
  SupabaseMonitor,
  EdgeFunctionMonitor,
  AgentMonitor,
  WebhookMonitor,
  MonitoringIncident,
  MonitoringAlert,
  ProjectHealth,
  ComponentState,
  NormalizedSeverity,
} from './monitoringTypes';
import {
  DEFAULT_FRESHNESS_THRESHOLD_MINUTES,
  MAX_CLOCK_SKEW_SECONDS,
  ageMinutes as healthAgeMinutes,
  aggregateStates,
  checkObservation,
  checkRowState,
  databaseObservation,
  databaseState as healthDatabaseState,
  databaseTimestamps,
  deriveHealth,
  freshness as healthFreshness,
  freshnessLabel as healthFreshnessLabel,
  normalizeCheckStatus,
  normalizeDatabaseStatus,
  normalizeWebsiteStatus,
  timestampKind,
  websiteState as healthWebsiteState,
} from './monitoringHealth';
import type { DatabaseObservation, DatabaseStatus } from './monitoringHealth';

export type {
  ComponentState,
  ProjectHealth,
  Freshness,
  DatabaseObservation,
  DatabaseStatus,
} from './monitoringHealth';

export {
  MAX_CLOCK_SKEW_SECONDS,
  normalizeDatabaseStatus,
  normalizeWebsiteStatus,
  normalizeCheckStatus,
  databaseTimestamps,
  databaseObservation,
};

// ─── Status helpers ─────────────────────────────────────────────────────────

const CLOSED_STATUSES = ['resolved', 'closed'];

export function isActiveStatus(status: string | null | undefined): boolean {
  if (!status) return true;
  return !CLOSED_STATUSES.includes(status.toLowerCase());
}

export function normalizeSeverity(severity: string | null | undefined): NormalizedSeverity {
  switch ((severity ?? '').toLowerCase()) {
    case 'critical':
      return 'CRITICAL';
    case 'high':
      return 'HIGH';
    case 'medium':
      return 'MEDIUM';
    case 'low':
      return 'LOW';
    case 'info':
      return 'INFO';
    default:
      return 'UNKNOWN';
  }
}

export const SEVERITY_ORDER: Record<NormalizedSeverity, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
  INFO: 4,
  UNKNOWN: 5,
};

// ─── Freshness (real check age, tuned to the 5-minute heartbeat) ───────────

/** Website checks run every 5 minutes and the database heartbeat every 5
 *  minutes. A 15-minute default tolerates two missed cycles, then the data is
 *  reported as stale. Configurable via a public build-time env value. */
export const DEFAULT_FRESHNESS_THRESHOLD = DEFAULT_FRESHNESS_THRESHOLD_MINUTES;

function resolveFreshnessThresholdMinutes(): number {
  const raw = (import.meta.env.VITE_PUBLIC_MONITORING_FRESHNESS_MINUTES as string | undefined) ?? '';
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return DEFAULT_FRESHNESS_THRESHOLD_MINUTES;
}

export const CHECK_FRESHNESS_THRESHOLD_MINUTES = resolveFreshnessThresholdMinutes();

/** @deprecated Kept for older call sites; use CHECK_FRESHNESS_THRESHOLD_MINUTES. */
export const STALE_THRESHOLD_HOURS = CHECK_FRESHNESS_THRESHOLD_MINUTES / 60;

/** Age of a stored timestamp in minutes, or null when absent/invalid/future. */
export function ageMinutes(at: string | null | undefined): number | null {
  return healthAgeMinutes(at);
}

/** Freshness of a stored observation. Absent/invalid/future → 'none'. */
export function freshness(
  lastCheckedAt: string | null | undefined,
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): ReturnType<typeof healthFreshness> {
  return healthFreshness(lastCheckedAt, thresholdMinutes);
}

export function freshnessLabel(
  lastCheckedAt: string | null | undefined,
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): string {
  return healthFreshnessLabel(lastCheckedAt, thresholdMinutes);
}

/** Explicit reason a timestamp could not be used (missing / invalid / future). */
export function timestampIssue(at: string | null | undefined): string | null {
  const kind = timestampKind(at);
  if (kind === 'ok') return null;
  if (kind === 'missing') return 'no timestamp recorded';
  if (kind === 'invalid') return 'timestamp is not a valid date';
  return `timestamp is in the future beyond the ${MAX_CLOCK_SKEW_SECONDS}s clock-skew tolerance`;
}

// ─── Website / component state ─────────────────────────────────────────────

/**
 * Website reachability state.
 *  - missing / invalid / implausible-future timestamp → UNKNOWN (all outcomes)
 *  - fresh online → UP, fresh slow → DEGRADED, fresh offline/error → DOWN
 *  - stale anything → STALE (last known), never a freshly verified outage
 */
export function websiteState(
  w: MonitoredWebsite | null | undefined,
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): ComponentState {
  return healthWebsiteState(w, thresholdMinutes);
}

/** The last ATTEMPT timestamp for the database row (dates failed observations). */
export function databaseObservationAt(monitor: SupabaseMonitor | undefined): string | null {
  return databaseTimestamps(monitor).observationAt;
}

/** Last ATTEMPT that actually succeeded. Deliberately separate from the
 *  observation timestamp: an older success must never date a newer failure. */
export function databaseHeartbeatAt(monitor: SupabaseMonitor | undefined): string | null {
  return databaseTimestamps(monitor).lastSuccessAt;
}

/** Latest attempt timestamp, whether it succeeded or not. */
export function databaseAttemptAt(monitor: SupabaseMonitor | undefined): string | null {
  return databaseTimestamps(monitor).lastAttemptAt;
}

/** Database health from the dedicated heartbeat only, using the real runner
 *  vocabulary (healthy / degraded / offline / check_error) plus legacy aliases. */
export function databaseState(
  monitor: SupabaseMonitor | undefined,
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): ComponentState {
  return healthDatabaseState(monitor, thresholdMinutes);
}

/** Full database observation: state, both timestamps, freshness and the safe
 *  error detail. Used so summary/UI labels come from one normalization. */
export function databaseHealth(
  monitor: SupabaseMonitor | undefined,
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): DatabaseObservation | null {
  return databaseObservation(monitor, thresholdMinutes);
}

/** Backend truth is the database heartbeat. Auth/Storage/Edge/Realtime have no
 *  independent check in DFP Command, so they are never asserted healthy here. */
export function backendState(
  monitor: SupabaseMonitor | undefined,
  supabaseRefConfigured: boolean,
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): ComponentState {
  if (!monitor) return supabaseRefConfigured ? 'UNKNOWN' : 'NOT MONITORED';
  return databaseState(monitor, thresholdMinutes);
}

export interface IndependentCheck {
  key: string;
  label: string;
  value: string;
  hasIndependentCheck: boolean;
}

/** Sub-component truthfulness: which Supabase areas actually have a check. */
export function supabaseAreaChecks(monitor: SupabaseMonitor | undefined): IndependentCheck[] {
  const rows: { key: string; label: string; value: string | null | undefined }[] = [
    { key: 'database', label: 'Database', value: monitor?.database_status },
    { key: 'auth', label: 'Auth', value: monitor?.auth_status },
    { key: 'storage', label: 'Storage', value: monitor?.storage_status },
    { key: 'edge', label: 'Edge Functions', value: monitor?.edge_functions_status },
    { key: 'realtime', label: 'Realtime', value: monitor?.realtime_status },
  ];
  return rows.map((r) => ({
    key: r.key,
    label: r.label,
    value: r.value ?? '—',
    // Only the database heartbeat is independently exercised by DFP Command.
    hasIndependentCheck: r.key === 'database',
  }));
}

export function websiteForEnvironment(
  websites: MonitoredWebsite[],
  environment: 'live' | 'staging',
): MonitoredWebsite | undefined {
  return websites.find((w) => w.environment === environment);
}

export function productionState(
  websites: MonitoredWebsite[],
  productionUrlConfigured: boolean,
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): ComponentState {
  const live = websiteForEnvironment(websites, 'live');
  if (!live) return productionUrlConfigured ? 'UNKNOWN' : 'NOT MONITORED';
  return websiteState(live, thresholdMinutes);
}

export function stagingState(
  websites: MonitoredWebsite[],
  stagingUrlConfigured: boolean,
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): ComponentState {
  const staging = websiteForEnvironment(websites, 'staging');
  if (!staging) return stagingUrlConfigured ? 'UNKNOWN' : 'NOT MONITORED';
  return websiteState(staging, thresholdMinutes);
}

// ─── Single-row checks (edge functions / agents / webhooks) ────────────────

/** Event timestamp that matches the current status, or the newest event. */
export function edgeFunctionObservationAt(f: EdgeFunctionMonitor): string | null {
  return checkObservation({
    status: f.status,
    lastSuccessAt: f.last_success_at,
    lastFailureAt: f.last_failure_at,
  }).at;
}

export function edgeFunctionState(
  f: EdgeFunctionMonitor,
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): ComponentState {
  return checkRowState(
    {
      status: f.status,
      lastSuccessAt: f.last_success_at,
      lastFailureAt: f.last_failure_at,
    },
    thresholdMinutes,
  );
}

export function agentObservationAt(a: AgentMonitor): string | null {
  return checkObservation({
    status: a.status,
    lastSuccessAt: a.last_success_at,
    lastFailureAt: a.last_failure_at,
    attemptAt: a.last_run_at,
  }).at;
}

export function agentState(
  a: AgentMonitor,
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): ComponentState {
  return checkRowState(
    {
      status: a.status,
      lastSuccessAt: a.last_success_at,
      lastFailureAt: a.last_failure_at,
      attemptAt: a.last_run_at,
    },
    thresholdMinutes,
  );
}

export function webhookObservationAt(w: WebhookMonitor): string | null {
  return checkObservation({
    status: w.status,
    lastSuccessAt: w.last_success_at,
    lastFailureAt: w.last_failure_at,
    attemptAt: w.last_received_at,
  }).at;
}

export function webhookState(
  w: WebhookMonitor,
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): ComponentState {
  return checkRowState(
    {
      status: w.status,
      lastSuccessAt: w.last_success_at,
      lastFailureAt: w.last_failure_at,
      attemptAt: w.last_received_at,
    },
    thresholdMinutes,
  );
}

export function edgeFunctionsState(
  functions: EdgeFunctionMonitor[],
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): ComponentState {
  if (functions.length === 0) return 'NOT MONITORED';
  return aggregateStates(functions.map((f) => edgeFunctionState(f, thresholdMinutes)));
}

export function agentsState(
  agents: AgentMonitor[],
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): ComponentState {
  if (agents.length === 0) return 'NOT MONITORED';
  return aggregateStates(agents.map((a) => agentState(a, thresholdMinutes)));
}

export function webhooksState(
  webhooks: WebhookMonitor[],
  thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES,
): ComponentState {
  if (webhooks.length === 0) return 'NOT MONITORED';
  return aggregateStates(webhooks.map((w) => webhookState(w, thresholdMinutes)));
}

/** Runtime bridge telemetry is keyed to runtime nodes (HAL/TRON), not
 *  internal_projects. We never infer physical server status from the mapping —
 *  a mapped node shows UNKNOWN here until project-scoped telemetry exists. */
export function runtimeState(runtimeNodeConfigured: boolean): ComponentState {
  return runtimeNodeConfigured ? 'UNKNOWN' : 'NOT MONITORED';
}

// ─── Monitoring configuration detection ────────────────────────────────────

export interface MonitoringConfig {
  monitoringProvider: string | null | undefined;
  productionUrl: string | null | undefined;
  stagingUrl: string | null | undefined;
  supabaseRef: string | null | undefined;
  runtimeNode: string | null | undefined;
}

export function anyMonitoringConfigured(config: MonitoringConfig): boolean {
  return (
    configured(config.monitoringProvider) ||
    configured(config.productionUrl) ||
    configured(config.stagingUrl) ||
    configured(config.supabaseRef) ||
    configured(config.runtimeNode)
  );
}

// ─── Overall health derivation (honest) ────────────────────────────────────

export interface MonitoringInputs {
  websites: MonitoredWebsite[];
  supabaseMonitors: SupabaseMonitor[];
  edgeFunctions: EdgeFunctionMonitor[];
  agents: AgentMonitor[];
  webhooks: WebhookMonitor[];
  incidents: MonitoringIncident[];
  alerts: MonitoringAlert[];
  config: MonitoringConfig;
  /** Per-source query failures. A failed source can never be healthy. */
  sourceErrors?: Partial<Record<string, string>>;
  freshnessThresholdMinutes?: number;
}

export function deriveProjectHealth(input: MonitoringInputs): ProjectHealth {
  const th = input.freshnessThresholdMinutes ?? CHECK_FRESHNESS_THRESHOLD_MINUTES;
  const hasMonitors =
    input.websites.length > 0 ||
    input.supabaseMonitors.length > 0 ||
    input.edgeFunctions.length > 0 ||
    input.agents.length > 0 ||
    input.webhooks.length > 0;

  const anyConfig = anyMonitoringConfigured(input.config);

  const failedSources = Object.entries(input.sourceErrors ?? {})
    .filter(([, message]) => Boolean(message))
    .map(([key]) => key);
  const anySourceFailed = failedSources.length > 0;

  const live = websiteForEnvironment(input.websites, 'live');
  const productionRequired = Boolean(live) || configured(input.config.productionUrl);
  const databaseRequired =
    input.supabaseMonitors.length > 0 || configured(input.config.supabaseRef);

  const production: ComponentState = live
    ? websiteState(live, th)
    : productionRequired
      ? 'UNKNOWN'
      : 'NOT MONITORED';
  const database: ComponentState =
    input.supabaseMonitors.length > 0
      ? databaseState(input.supabaseMonitors[0], th)
      : databaseRequired
        ? 'UNKNOWN'
        : 'NOT MONITORED';

  // Every other monitor that actually exists also has a say.
  const others: ComponentState[] = [
    ...input.websites.filter((w) => w.environment !== 'live').map((w) => websiteState(w, th)),
    ...input.supabaseMonitors.slice(1).map((m) => databaseState(m, th)),
    ...input.edgeFunctions.map((f) => edgeFunctionState(f, th)),
    ...input.agents.map((a) => agentState(a, th)),
    ...input.webhooks.map((w) => webhookState(w, th)),
  ].filter((s) => s !== 'NOT MONITORED');

  const activeIncidents = input.incidents.filter((i) => isActiveStatus(i.status));
  const activeAlerts = input.alerts.filter((a) => isActiveStatus(a.status));

  const criticalCondition =
    activeIncidents.some((i) => normalizeSeverity(i.severity) === 'CRITICAL') ||
    activeAlerts.some((a) => normalizeSeverity(a.severity) === 'CRITICAL');
  const highCondition =
    activeIncidents.some((i) => normalizeSeverity(i.severity) === 'HIGH') ||
    activeAlerts.some((a) => normalizeSeverity(a.severity) === 'HIGH');

  return deriveHealth({
    production,
    database,
    others,
    productionRequired,
    databaseRequired,
    criticalCondition,
    highCondition,
    sourceFailed: anySourceFailed,
    anyConfigured: anyConfig,
    anyMonitors: hasMonitors,
  });
}

// ─── Summary (for the Overview card) ───────────────────────────────────────

export interface MonitoringSummary {
  health: ProjectHealth;
  activeAlerts: number;
  criticalAlerts: number;
  openIncidents: number;
  productionLabel: string;
  databaseLabel: string;
  lastWebsiteCheckAt: string | null;
  /** Last ATTEMPT against the database, regardless of outcome. */
  lastDatabaseCheckAt: string | null;
  /** Last ATTEMPT that actually succeeded — never dates a failure. */
  lastDatabaseHeartbeatAt: string | null;
  databaseStatusLabel: string;
  databaseEvidence: 'current' | 'last-known' | 'none';
  databaseErrorMessage: string | null;
  websiteLatencyMs: number | null;
  databaseLatencyMs: number | null;
  freshnessThresholdMinutes: number;
}

function databaseLabelFor(
  observation: DatabaseObservation | null,
  configuredRef: boolean,
): string {
  if (!observation) {
    return configuredRef ? 'Configured — no heartbeat' : 'Not monitored';
  }
  switch (observation.state) {
    case 'UP':
      return 'Database heartbeat healthy';
    case 'DEGRADED':
      return 'Database degraded';
    case 'DOWN':
      return 'Database heartbeat failing';
    case 'STALE':
      return 'Database telemetry stale (last known)';
    default:
      return observation.status === 'check_error'
        ? 'Database heartbeat unavailable (check error)'
        : 'Database heartbeat unknown';
  }
}

export function computeMonitoringSummary(input: MonitoringInputs): MonitoringSummary {
  const th = input.freshnessThresholdMinutes ?? CHECK_FRESHNESS_THRESHOLD_MINUTES;
  const health = deriveProjectHealth({ ...input, freshnessThresholdMinutes: th });
  const activeAlerts = input.alerts.filter((a) => isActiveStatus(a.status));
  const openIncidents = input.incidents.filter((i) => isActiveStatus(i.status));
  const live = websiteForEnvironment(input.websites, 'live');
  const monitor = input.supabaseMonitors[0];
  const supabaseRefConfigured = configured(input.config.supabaseRef);

  const prodState: ComponentState = live
    ? websiteState(live, th)
    : configured(input.config.productionUrl)
      ? 'UNKNOWN'
      : 'NOT MONITORED';

  let productionLabel = 'Not monitored';
  switch (prodState) {
    case 'UP':
      productionLabel = 'Production up';
      break;
    case 'DEGRADED':
      productionLabel = 'Production degraded';
      break;
    case 'DOWN':
      productionLabel = 'Production down';
      break;
    case 'STALE':
      productionLabel = 'Production telemetry stale (last known)';
      break;
    case 'UNKNOWN':
      productionLabel = 'Production unknown';
      break;
    default:
      productionLabel = configured(input.config.productionUrl)
        ? 'Configured — no check'
        : 'Not monitored';
  }

  const observation = databaseHealth(monitor, th);

  return {
    health,
    activeAlerts: activeAlerts.length,
    criticalAlerts: activeAlerts.filter((a) => normalizeSeverity(a.severity) === 'CRITICAL').length,
    openIncidents: openIncidents.length,
    productionLabel,
    databaseLabel: databaseLabelFor(observation, supabaseRefConfigured),
    lastWebsiteCheckAt: live?.last_checked_at ?? null,
    lastDatabaseCheckAt: observation?.lastAttemptAt ?? null,
    lastDatabaseHeartbeatAt: observation?.lastSuccessAt ?? null,
    databaseStatusLabel: observation?.status ?? 'unknown',
    databaseEvidence: observation?.evidence ?? 'none',
    databaseErrorMessage: observation?.errorMessage ?? null,
    websiteLatencyMs: live?.last_response_time_ms ?? null,
    databaseLatencyMs: monitor?.database_latency_ms ?? null,
    freshnessThresholdMinutes: th,
  };
}

// ─── Recent checks (derived from last-known telemetry — no history invented) ─

export interface RecentCheck {
  key: string;
  time: string;
  component: string;
  result: string;
  durationMs: number | null;
  source: string;
}

export function buildRecentChecks(
  websites: MonitoredWebsite[],
  edgeFunctions: EdgeFunctionMonitor[],
  agents: AgentMonitor[],
  supabaseMonitors: SupabaseMonitor[] = [],
  limit = 8,
): RecentCheck[] {
  const checks: RecentCheck[] = [];

  for (const w of websites) {
    if (!w.last_checked_at) continue;
    checks.push({
      key: `web-${w.id}`,
      time: w.last_checked_at,
      component: `${w.website_name} (${w.environment})`,
      result: `${w.status}${w.last_status_code != null ? ` · ${w.last_status_code}` : ''}`,
      durationMs: w.last_response_time_ms,
      source: 'Website check',
    });
  }
  for (const m of supabaseMonitors) {
    const at = databaseObservationAt(m);
    if (!at) continue;
    checks.push({
      key: `db-${m.id}`,
      time: at,
      component: `${m.supabase_project_name} (database heartbeat)`,
      result: m.database_status,
      durationMs: m.database_latency_ms ?? null,
      source: 'DB heartbeat',
    });
  }
  for (const f of edgeFunctions) {
    const t = edgeFunctionObservationAt(f);
    if (!t) continue;
    checks.push({
      key: `ef-${f.id}`,
      time: t,
      component: `${f.function_name} (edge fn)`,
      result: f.status,
      durationMs: f.last_response_time_ms,
      source: 'Edge function check',
    });
  }
  for (const a of agents) {
    const t = agentObservationAt(a);
    if (!t) continue;
    checks.push({
      key: `agent-${a.id}`,
      time: t,
      component: `${a.agent_name} (agent)`,
      result: a.status,
      durationMs: a.average_runtime_ms,
      source: 'Agent run',
    });
  }

  return checks
    .sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime())
    .slice(0, limit);
}