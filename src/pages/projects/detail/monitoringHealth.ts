// ============================================================================
// DFP COMMAND — MONITORING HEALTH DERIVATION (PURE / DEPENDENCY-FREE)
// ============================================================================
// This module is the single source of truth for turning stored monitoring
// telemetry into an honest operational state.
//
// It is deliberately dependency-free (no React, no env, no value imports) so
// the exact same logic can be executed by focused regression checks.
//
// Verified runner contract (supabase/functions/quickguard-db-heartbeat):
//   database_status          healthy | degraded | offline | check_error
//   database_last_heartbeat_at   last ATTEMPT that actually succeeded
//   last_checked_at              latest ATTEMPT (successful, slow or failed)
//   database_error_code / database_error_reason   safe diagnostic detail
//
// Core principle: NEVER manufacture a healthy state.
//   configured ≠ healthy · no-data ≠ green · stale success ≠ healthy
//   probe error ≠ confirmed outage · old success ≠ current status
// ============================================================================

// ─── Types ──────────────────────────────────────────────────────────────────

export type ComponentState =
  | 'UP'
  | 'DEGRADED'
  | 'DOWN'
  | 'STALE'
  | 'UNKNOWN'
  | 'NOT MONITORED';

export type ProjectHealth =
  | 'HEALTHY'
  | 'DEGRADED'
  | 'CRITICAL'
  | 'OFFLINE'
  | 'UNKNOWN'
  | 'NOT CONFIGURED';

/** Freshness of a stored observation. Anything we cannot trust is not fresh. */
export type Freshness = 'fresh' | 'stale' | 'none';

/** Normalized database status across the live runner and legacy aliases. */
export type DatabaseStatus = 'healthy' | 'degraded' | 'offline' | 'check_error' | 'unknown';

/** Normalized one-row check status (edge functions, agents, webhooks). */
export type CheckStatus = 'healthy' | 'degraded' | 'failed' | 'unknown';

export type TimestampKind = 'ok' | 'missing' | 'invalid' | 'future';

// ─── Constants ──────────────────────────────────────────────────────────────

/** Website checks and the database heartbeat both run every 5 minutes; a
 *  15-minute window tolerates two missed cycles before data is stale. */
export const DEFAULT_FRESHNESS_THRESHOLD_MINUTES = 15;

/** Small bounded tolerance for clock skew. Anything further in the future is
 *  treated as an unusable timestamp, never as "very fresh". */
export const MAX_CLOCK_SKEW_SECONDS = 60;

// ─── Timestamps ─────────────────────────────────────────────────────────────

export function timestampKind(
  at: string | null | undefined,
  now: number = Date.now(),
): TimestampKind {
  if (!at) return 'missing';
  const ms = new Date(String(at)).getTime();
  if (!Number.isFinite(ms)) return 'invalid';
  if (ms - now > MAX_CLOCK_SKEW_SECONDS * 1000) return 'future';
  return 'ok';
}

/** Milliseconds since epoch, or null when the value is unusable. */
export function parseTimestamp(
  at: string | null | undefined,
  now: number = Date.now(),
): number | null {
  if (timestampKind(at, now) !== 'ok') return null;
  return new Date(String(at)).getTime();
}

/** A usable timestamp string, or null when absent/invalid/implausibly future. */
export function usableTimestamp(
  at: string | null | undefined,
  now: number = Date.now(),
): string | null {
  return parseTimestamp(at, now) == null ? null : String(at);
}

/** Age of a usable stored timestamp in minutes (may be slightly negative for
 *  small, tolerated clock skew). Null when the timestamp is unusable. */
export function ageMinutes(
  at: string | null | undefined,
  now: number = Date.now(),
): number | null {
  const ms = parseTimestamp(at, now);
  if (ms == null) return null;
  return (now - ms) / 60000;
}

/** Freshness of a stored observation. Absent/invalid/future → 'none'. */
export function freshness(
  at: string | null | undefined,
  thresholdMinutes: number = DEFAULT_FRESHNESS_THRESHOLD_MINUTES,
  now: number = Date.now(),
): Freshness {
  const age = ageMinutes(at, now);
  if (age == null) return 'none';
  return age > thresholdMinutes ? 'stale' : 'fresh';
}

export function freshnessLabel(
  at: string | null | undefined,
  thresholdMinutes: number = DEFAULT_FRESHNESS_THRESHOLD_MINUTES,
  now: number = Date.now(),
): string {
  const kind = timestampKind(at, now);
  if (kind === 'missing') return 'no timestamp';
  if (kind === 'invalid') return 'invalid timestamp';
  if (kind === 'future') return 'implausible future timestamp';

  const age = ageMinutes(at, now) ?? 0;
  if (freshness(at, thresholdMinutes, now) === 'stale') {
    return age < 120 ? `stale (${Math.round(age)}m old)` : `stale (${Math.round(age / 60)}h old)`;
  }
  if (age < 1) return 'fresh (just now)';
  return `fresh (${Math.round(age)}m ago)`;
}

// ─── Status vocabulary ──────────────────────────────────────────────────────

export type WebsiteStatus = 'online' | 'slow' | 'failed' | 'unknown';

export function normalizeWebsiteStatus(status: string | null | undefined): WebsiteStatus {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'online':
    case 'up':
    case 'healthy':
    case 'ok':
      return 'online';
    case 'slow':
    case 'degraded':
    case 'warning':
    case 'warn':
      return 'slow';
    case 'offline':
    case 'down':
    case 'error':
    case 'failed':
    case 'unreachable':
      return 'failed';
    default:
      return 'unknown';
  }
}

/** Maps the live runner vocabulary AND legacy stored aliases. */
export function normalizeDatabaseStatus(status: string | null | undefined): DatabaseStatus {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'healthy':
    case 'ok':
    case 'up':
    case 'online':
    case 'passing':
      return 'healthy';
    case 'degraded':
    case 'warning':
    case 'warn':
    case 'slow':
      return 'degraded';
    case 'offline':
    case 'failed':
    case 'down':
      return 'offline';
    case 'check_error':
    case 'check-error':
    case 'checkerror':
    case 'probe_error':
    case 'probe-error':
    case 'probe_timeout':
    case 'timeout':
    // A bare legacy "error" records that the check could not complete; it is
    // not evidence that the database itself is down.
    case 'error':
      return 'check_error';
    default:
      return 'unknown';
  }
}

export function normalizeCheckStatus(status: string | null | undefined): CheckStatus {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'healthy':
    case 'ok':
    case 'up':
    case 'online':
    case 'passing':
    case 'running':
    case 'active':
    case 'success':
      return 'healthy';
    case 'degraded':
    case 'warning':
    case 'warn':
    case 'slow':
      return 'degraded';
    case 'failed':
    case 'failing':
    case 'error':
    case 'offline':
    case 'down':
    case 'unreachable':
      return 'failed';
    default:
      return 'unknown';
  }
}

// ─── Website reachability ───────────────────────────────────────────────────

export interface WebsiteTelemetry {
  status?: string | null;
  last_checked_at?: string | null;
}

/**
 * Reachability state. Missing/invalid/future timestamps are always UNKNOWN —
 * a stored status cannot be asserted as "now". A stale observation is STALE
 * (last known), never a freshly verified outage or a green state.
 */
export function websiteState(
  website: WebsiteTelemetry | null | undefined,
  thresholdMinutes: number = DEFAULT_FRESHNESS_THRESHOLD_MINUTES,
  now: number = Date.now(),
): ComponentState {
  if (!website) return 'UNKNOWN';
  const f = freshness(website.last_checked_at, thresholdMinutes, now);
  if (f === 'none') return 'UNKNOWN';

  switch (normalizeWebsiteStatus(website.status)) {
    case 'online':
      return f === 'stale' ? 'STALE' : 'UP';
    case 'slow':
      return f === 'stale' ? 'STALE' : 'DEGRADED';
    case 'failed':
      return f === 'stale' ? 'STALE' : 'DOWN';
    default:
      return 'UNKNOWN';
  }
}

// ─── Database heartbeat ─────────────────────────────────────────────────────

export interface DatabaseTelemetry {
  database_status?: string | null;
  last_checked_at?: string | null;
  database_last_heartbeat_at?: string | null;
  database_error_code?: string | null;
  database_error_reason?: string | null;
}

export interface DatabaseTimestamps {
  /** Latest ATTEMPT — dates a failed/slow/check_error observation. */
  lastAttemptAt: string | null;
  /** Last ATTEMPT that actually SUCCEEDED — never used to date a failure. */
  lastSuccessAt: string | null;
  /** The timestamp that legitimately dates the stored status. */
  observationAt: string | null;
}

/**
 * Resolves the three distinct timestamps.
 *
 * The runner only writes database_last_heartbeat_at on success; last_checked_at
 * is written on every attempt. A success therefore dates a healthy claim, while
 * a failure/degraded/probe-error observation must be dated by its own attempt —
 * an older last success may never stand in for it.
 */
export function databaseTimestamps(
  monitor: DatabaseTelemetry | null | undefined,
  now: number = Date.now(),
): DatabaseTimestamps {
  if (!monitor) return { lastAttemptAt: null, lastSuccessAt: null, observationAt: null };

  const lastAttemptAt = usableTimestamp(monitor.last_checked_at, now);
  const lastSuccessAt = usableTimestamp(monitor.database_last_heartbeat_at, now);
  const status = normalizeDatabaseStatus(monitor.database_status);

  if (status === 'healthy') {
    // Health needs actual success evidence — an unrelated attempt is not proof.
    return { lastAttemptAt, lastSuccessAt, observationAt: lastSuccessAt };
  }

  // Every non-healthy outcome is dated by its own latest attempt. Legacy rows
  // predating the heartbeat column fall back to their stored check timestamp.
  const observationAt = lastAttemptAt ?? lastSuccessAt;

  return { lastAttemptAt, lastSuccessAt, observationAt };
}

export interface DatabaseObservation {
  status: DatabaseStatus;
  state: ComponentState;
  observationAt: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  observationFreshness: Freshness;
  lastSuccessFreshness: Freshness;
  /** current = fresh evidence for this outcome; last-known = historical only. */
  evidence: 'current' | 'last-known' | 'none';
  errorCode: string | null;
  errorMessage: string | null;
}

/**
 * Full database observation used by both the summary and the UI so per-component
 * and overall labels can never drift apart.
 */
export function databaseObservation(
  monitor: DatabaseTelemetry | null | undefined,
  thresholdMinutes: number = DEFAULT_FRESHNESS_THRESHOLD_MINUTES,
  now: number = Date.now(),
): DatabaseObservation | null {
  if (!monitor) return null;

  const status = normalizeDatabaseStatus(monitor.database_status);
  const { lastAttemptAt, lastSuccessAt, observationAt } = databaseTimestamps(monitor, now);
  const observationFreshness = freshness(observationAt, thresholdMinutes, now);
  const lastSuccessFreshness = freshness(lastSuccessAt, thresholdMinutes, now);

  let state: ComponentState;
  switch (status) {
    case 'healthy':
      state = lastSuccessFreshness === 'none'
        ? 'UNKNOWN'
        : lastSuccessFreshness === 'stale'
          ? 'STALE'
          : 'UP';
      break;
    case 'degraded':
      state = observationFreshness === 'none'
        ? 'UNKNOWN'
        : observationFreshness === 'stale'
          ? 'STALE'
          : 'DEGRADED';
      break;
    case 'offline':
      state = observationFreshness === 'none'
        ? 'UNKNOWN'
        : observationFreshness === 'stale'
          ? 'STALE'
          : 'DOWN';
      break;
    case 'check_error':
    default:
      // A probe that could not complete is unavailable — never an outage, never green.
      state = 'UNKNOWN';
      break;
  }

  let evidence: DatabaseObservation['evidence'] = 'none';
  if (state === 'UP' || state === 'DEGRADED' || state === 'DOWN') evidence = 'current';
  else if (state === 'STALE') evidence = 'last-known';

  return {
    status,
    state,
    observationAt,
    lastAttemptAt,
    lastSuccessAt,
    observationFreshness,
    lastSuccessFreshness,
    evidence,
    errorCode: monitor.database_error_code ?? null,
    errorMessage: monitor.database_error_reason ?? null,
  };
}

export function databaseState(
  monitor: DatabaseTelemetry | null | undefined,
  thresholdMinutes: number = DEFAULT_FRESHNESS_THRESHOLD_MINUTES,
  now: number = Date.now(),
): ComponentState {
  const observation = databaseObservation(monitor, thresholdMinutes, now);
  if (!observation) return 'NOT MONITORED';
  return observation.state;
}

// ─── Single-row checks (edge functions, agents, webhooks) ───────────────────

export interface CheckRowTelemetry {
  status?: string | null;
  lastSuccessAt?: string | null;
  lastFailureAt?: string | null;
  /** The row's own "latest attempt" column, where the real schema has one. */
  attemptAt?: string | null;
}

export interface CheckObservation {
  latestEvent: 'success' | 'failure' | 'attempt' | 'none';
  at: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  status: CheckStatus;
  /** true when a failure is newer than the recorded success. */
  newerFailureThanSuccess: boolean;
}

/**
 * Chooses the event timestamp that matches the current status, or the newest
 * relevant event. This is what stops an old success from masking a newer
 * failed check (the previous `last_success_at ?? last_failure_at` bug).
 */
export function checkObservation(
  row: CheckRowTelemetry | null | undefined,
  now: number = Date.now(),
): CheckObservation {
  const empty: CheckObservation = {
    latestEvent: 'none',
    at: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    status: 'unknown',
    newerFailureThanSuccess: false,
  };
  if (!row) return empty;

  const lastSuccessAt = usableTimestamp(row.lastSuccessAt, now);
  const lastFailureAt = usableTimestamp(row.lastFailureAt, now);
  const attemptAt = usableTimestamp(row.attemptAt, now);
  const status = normalizeCheckStatus(row.status);

  const successMs = lastSuccessAt ? Date.parse(lastSuccessAt) : null;
  const failureMs = lastFailureAt ? Date.parse(lastFailureAt) : null;
  const newerFailureThanSuccess =
    failureMs != null && (successMs == null || failureMs > successMs);

  const base = { lastSuccessAt, lastFailureAt, status, newerFailureThanSuccess };

  if (status === 'failed') {
    // A failure claim is dated by the failure, otherwise by its own attempt.
    if (lastFailureAt) return { ...base, latestEvent: 'failure', at: lastFailureAt };
    if (attemptAt) return { ...base, latestEvent: 'attempt', at: attemptAt };
    return { ...base, latestEvent: 'none', at: null };
  }

  if (status === 'healthy') {
    if (newerFailureThanSuccess) return { ...base, latestEvent: 'failure', at: lastFailureAt };
    if (lastSuccessAt) return { ...base, latestEvent: 'success', at: lastSuccessAt };
    if (attemptAt) return { ...base, latestEvent: 'attempt', at: attemptAt };
    return { ...base, latestEvent: 'none', at: null };
  }

  if (status === 'degraded') {
    if (newerFailureThanSuccess) return { ...base, latestEvent: 'failure', at: lastFailureAt };
    const at = lastSuccessAt ?? lastFailureAt ?? attemptAt;
    if (!at) return { ...base, latestEvent: 'none', at: null };
    return { ...base, latestEvent: 'success', at };
  }

  // Unknown status: only a recorded failure may raise a state.
  if (newerFailureThanSuccess) return { ...base, latestEvent: 'failure', at: lastFailureAt };
  if (lastSuccessAt) return { ...base, latestEvent: 'success', at: lastSuccessAt };
  if (attemptAt) return { ...base, latestEvent: 'attempt', at: attemptAt };
  return { ...base, latestEvent: 'none', at: null };
}

export function checkRowState(
  row: CheckRowTelemetry | null | undefined,
  thresholdMinutes: number = DEFAULT_FRESHNESS_THRESHOLD_MINUTES,
  now: number = Date.now(),
): ComponentState {
  const observation = checkObservation(row, now);
  if (!observation.at) return 'UNKNOWN';

  const f = freshness(observation.at, thresholdMinutes, now);
  if (f === 'none') return 'UNKNOWN';
  const stale = f === 'stale';

  if (observation.latestEvent === 'failure') return stale ? 'STALE' : 'DOWN';

  if (observation.latestEvent === 'success') {
    // A success timestamp without any health claim cannot assert green.
    if (observation.status === 'unknown') return 'UNKNOWN';
    if (observation.status === 'degraded') return stale ? 'STALE' : 'DEGRADED';
    return stale ? 'STALE' : 'UP';
  }

  // A check attempt with no recorded outcome is not a result.
  return 'UNKNOWN';
}

// ─── Aggregation ────────────────────────────────────────────────────────────

export function aggregateStates(states: ComponentState[]): ComponentState {
  const meaningful = states.filter((s) => s !== 'NOT MONITORED');
  if (meaningful.length === 0) return 'NOT MONITORED';
  if (meaningful.includes('DOWN')) return 'DOWN';
  if (meaningful.includes('DEGRADED')) return 'DEGRADED';
  if (meaningful.includes('STALE')) return 'STALE';
  if (meaningful.includes('UNKNOWN')) return 'UNKNOWN';
  return 'UP';
}

// ─── Overall health ─────────────────────────────────────────────────────────

export interface HealthSignals {
  production: ComponentState;
  database: ComponentState;
  /** Every other existing monitor's state (NOT MONITORED entries are ignored). */
  others: ComponentState[];
  productionRequired: boolean;
  databaseRequired: boolean;
  /** A CRITICAL severity alert or incident is active. */
  criticalCondition: boolean;
  /** A HIGH severity alert or incident is active. */
  highCondition: boolean;
  /** At least one monitoring query failed. */
  sourceFailed: boolean;
  anyConfigured: boolean;
  anyMonitors: boolean;
}

/**
 * Overall health. Missing, invalid, stale or unavailable required sources and
 * any failed source query can never produce HEALTHY — they fall through to
 * UNKNOWN / DEGRADED, mirroring the per-component normalization above.
 */
export function deriveHealth(signals: HealthSignals): ProjectHealth {
  if (!signals.anyConfigured && !signals.anyMonitors) return 'NOT CONFIGURED';

  const others = signals.others.filter((s) => s !== 'NOT MONITORED');

  // 1. Confirmed production outage.
  if (signals.production === 'DOWN') return 'OFFLINE';

  // 2. Confirmed component failure.
  if (signals.database === 'DOWN' || others.includes('DOWN')) return 'CRITICAL';

  // 3. Confirmed critical operational condition.
  if (signals.criticalCondition) return 'CRITICAL';

  // 4. Degraded: warnings, stale telemetry or an unavailable source query.
  const degraded =
    signals.production === 'DEGRADED' ||
    signals.production === 'STALE' ||
    signals.database === 'DEGRADED' ||
    signals.database === 'STALE' ||
    others.some((s) => s === 'DEGRADED' || s === 'STALE');
  if (degraded || signals.highCondition || signals.sourceFailed) return 'DEGRADED';

  // 5. Healthy requires every required source fresh, present and up.
  const requiredSourcesPresent =
    signals.production !== 'NOT MONITORED' || signals.database !== 'NOT MONITORED';
  const productionSatisfied = !signals.productionRequired || signals.production === 'UP';
  const databaseSatisfied = !signals.databaseRequired || signals.database === 'UP';
  const othersSatisfied = others.every((s) => s === 'UP');
  const atLeastOneUp =
    signals.production === 'UP' || signals.database === 'UP' || others.includes('UP');

  if (
    requiredSourcesPresent &&
    atLeastOneUp &&
    productionSatisfied &&
    databaseSatisfied &&
    othersSatisfied
  ) {
    return 'HEALTHY';
  }

  return 'UNKNOWN';
}