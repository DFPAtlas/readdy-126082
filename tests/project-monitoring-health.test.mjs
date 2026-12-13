// ============================================================================
// DFP COMMAND — MONITORING HEALTH CONTRACT CHECKS
// ============================================================================
// Focused executable checks for the QuickGuard live-monitoring repair.
// They exercise the real runner vocabulary written by
// supabase/functions/quickguard-db-heartbeat and the two distinct timestamps
// (last_checked_at = latest attempt, database_last_heartbeat_at = last success).
//
// Run: node --test tests/project-monitoring-health.test.mjs
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FRESHNESS_THRESHOLD_MINUTES,
  MAX_CLOCK_SKEW_SECONDS,
  checkRowState,
  databaseObservation,
  databaseState,
  databaseTimestamps,
  deriveHealth,
  freshness,
  normalizeDatabaseStatus,
  timestampKind,
  websiteState,
} from '../src/pages/projects/detail/monitoringHealth.ts';

// Fixed clock so the checks are deterministic.
const NOW = Date.parse('2026-12-03T12:00:00Z');
const minsAgo = (m) => new Date(NOW - m * 60000).toISOString();
const minsAhead = (m) => new Date(NOW + m * 60000).toISOString();

const TH = DEFAULT_FRESHNESS_THRESHOLD_MINUTES;

/** Two independent, real-looking runner timestamps. */
const ATTEMPT_NOW = minsAgo(1);
const SUCCESS_OLD = minsAgo(47);
const ATTEMPT_STALE = minsAgo(95);

const website = (status, at) => ({ status, last_checked_at: at });

function health({ production, database, others = [], productionRequired = true, databaseRequired = true, criticalCondition = false, highCondition = false, sourceFailed = false, anyConfigured = true, anyMonitors = true }) {
  return deriveHealth({
    production,
    database,
    others,
    productionRequired,
    databaseRequired,
    criticalCondition,
    highCondition,
    sourceFailed,
    anyConfigured,
    anyMonitors,
  });
}

// ─── 1. Actual runner vocabulary ───────────────────────────────────────────

test('runner statuses healthy/degraded/offline/check_error map to honest states', () => {
  // healthy: success written this cycle.
  const healthy = { database_status: 'healthy', last_checked_at: ATTEMPT_NOW, database_last_heartbeat_at: ATTEMPT_NOW };
  assert.equal(databaseState(healthy, TH, NOW), 'UP');

  // degraded (SLOW_RESPONSE): the previous success is nearly an hour old, so it
  // must not be used to date this observation.
  const degraded = { database_status: 'degraded', last_checked_at: ATTEMPT_NOW, database_last_heartbeat_at: SUCCESS_OLD };
  assert.equal(databaseState(degraded, TH, NOW), 'DEGRADED');
  assert.equal(databaseTimestamps(degraded, NOW).observationAt, ATTEMPT_NOW);

  // offline: the runner clears the heartbeat, the failure is dated by the attempt.
  const offline = { database_status: 'offline', last_checked_at: ATTEMPT_NOW, database_last_heartbeat_at: null };
  assert.equal(databaseState(offline, TH, NOW), 'DOWN');

  // check_error (PROBE_TIMEOUT / CONFIG_MISSING): unavailable, never an outage
  // and never green — even if a stale success still sits on the row.
  const withOldSuccess = { database_status: 'check_error', last_checked_at: ATTEMPT_NOW, database_last_heartbeat_at: SUCCESS_OLD, database_error_code: 'PROBE_TIMEOUT', database_error_reason: 'Heartbeat query timed out; database availability undetermined.' };
  assert.equal(databaseState(withOldSuccess, TH, NOW), 'UNKNOWN');
  const observation = databaseObservation(withOldSuccess, TH, NOW);
  assert.equal(observation.evidence, 'none');
  assert.equal(observation.errorCode, 'PROBE_TIMEOUT');
  assert.match(observation.errorMessage, /availability undetermined/);
});

test('legacy aliases are supported without inventing health or outages', () => {
  assert.equal(normalizeDatabaseStatus('warning'), 'degraded');
  assert.equal(normalizeDatabaseStatus('failed'), 'offline');
  assert.equal(normalizeDatabaseStatus('error'), 'check_error');
  assert.equal(normalizeDatabaseStatus('healthy'), 'healthy');
  assert.equal(normalizeDatabaseStatus('degraded'), 'degraded');
  assert.equal(normalizeDatabaseStatus('offline'), 'offline');
  assert.equal(normalizeDatabaseStatus('check_error'), 'check_error');
  assert.equal(normalizeDatabaseStatus('something_else'), 'unknown');

  assert.equal(databaseState({ database_status: 'warning', last_checked_at: ATTEMPT_NOW }, TH, NOW), 'DEGRADED');
  assert.equal(databaseState({ database_status: 'failed', last_checked_at: ATTEMPT_NOW }, TH, NOW), 'DOWN');
  // A bare legacy "error" cannot prove the database is down.
  assert.equal(databaseState({ database_status: 'error', last_checked_at: ATTEMPT_NOW }, TH, NOW), 'UNKNOWN');
  // A legacy degraded row dated only by its check timestamp.
  assert.equal(databaseState({ database_status: 'warning', last_checked_at: ATTEMPT_STALE }, TH, NOW), 'STALE');
});

// ─── 2. Attempt vs last-success timestamps stay independent ────────────────

test('a new failed observation is never dated by an older last success', () => {
  const monitor = { database_status: 'offline', last_checked_at: ATTEMPT_NOW, database_last_heartbeat_at: SUCCESS_OLD };
  const stamps = databaseTimestamps(monitor, NOW);
  assert.equal(stamps.lastAttemptAt, ATTEMPT_NOW);
  assert.equal(stamps.lastSuccessAt, SUCCESS_OLD);
  assert.equal(stamps.observationAt, ATTEMPT_NOW);
  assert.notEqual(stamps.observationAt, stamps.lastSuccessAt);

  // A stale failure is last-known, not a verified current outage.
  const staleFailure = { database_status: 'offline', last_checked_at: ATTEMPT_STALE, database_last_heartbeat_at: SUCCESS_OLD };
  assert.equal(databaseState(staleFailure, TH, NOW), 'STALE');
  const staleObservation = databaseObservation(staleFailure, TH, NOW);
  assert.equal(staleObservation.evidence, 'last-known');
  assert.equal(staleObservation.errorCode, null);
});

test('fresh health is never inferred without last-success evidence', () => {
  // Healthy status, fresh attempt, but no success timestamp on the row.
  const noSuccess = { database_status: 'healthy', last_checked_at: ATTEMPT_NOW, database_last_heartbeat_at: null };
  assert.equal(databaseState(noSuccess, TH, NOW), 'UNKNOWN');
  assert.equal(databaseTimestamps(noSuccess, NOW).lastSuccessAt, null);

  // Healthy success that has gone stale.
  assert.equal(databaseState({ database_status: 'healthy', last_checked_at: SUCCESS_OLD, database_last_heartbeat_at: SUCCESS_OLD }, TH, NOW), 'STALE');
});

// ─── 3. Website: missing / invalid / future / stale ─────────────────────────

test('missing, invalid and far-future timestamps are UNKNOWN for every outcome', () => {
  for (const status of ['online', 'slow', 'offline', 'error']) {
    assert.equal(websiteState(website(status, null), TH, NOW), 'UNKNOWN', `${status} with no timestamp`);
    assert.equal(websiteState(website(status, 'not-a-date'), TH, NOW), 'UNKNOWN', `${status} with invalid timestamp`);
    assert.equal(websiteState(website(status, minsAhead(45)), TH, NOW), 'UNKNOWN', `${status} with implausible future timestamp`);
  }

  for (const status of ['healthy', 'degraded', 'offline', 'check_error']) {
    assert.equal(
      databaseState({ database_status: status, last_checked_at: null, database_last_heartbeat_at: null }, TH, NOW),
      'UNKNOWN',
      `${status} with no timestamps`,
    );
    assert.equal(
      databaseState({ database_status: status, last_checked_at: 'bad', database_last_heartbeat_at: 'bad' }, TH, NOW),
      'UNKNOWN',
      `${status} with invalid timestamps`,
    );
    assert.equal(
      databaseState({ database_status: status, last_checked_at: minsAhead(30), database_last_heartbeat_at: minsAhead(30) }, TH, NOW),
      'UNKNOWN',
      `${status} with far-future timestamps`,
    );
  }
});

test('freshness allows bounded clock skew and rejects everything else', () => {
  const withinSkew = new Date(NOW + MAX_CLOCK_SKEW_SECONDS * 1000).toISOString();
  assert.equal(timestampKind(withinSkew, NOW), 'ok');
  assert.equal(freshness(withinSkew, TH, NOW), 'fresh');

  const beyondSkew = new Date(NOW + (MAX_CLOCK_SKEW_SECONDS + 1) * 1000).toISOString();
  assert.equal(timestampKind(beyondSkew, NOW), 'future');
  assert.equal(freshness(beyondSkew, TH, NOW), 'none');

  assert.equal(timestampKind(null, NOW), 'missing');
  assert.equal(timestampKind('2026-13-45T99:99:99Z', NOW), 'invalid');
  assert.equal(freshness(null, TH, NOW), 'none');
});

test('stale observations are last-known, never a freshly verified outage', () => {
  assert.equal(websiteState(website('offline', ATTEMPT_STALE), TH, NOW), 'STALE');
  assert.equal(websiteState(website('online', ATTEMPT_STALE), TH, NOW), 'STALE');
  assert.equal(websiteState(website('offline', ATTEMPT_NOW), TH, NOW), 'DOWN');
  assert.equal(websiteState(website('online', ATTEMPT_NOW), TH, NOW), 'UP');
  assert.equal(websiteState(website('slow', ATTEMPT_NOW), TH, NOW), 'DEGRADED');
  assert.equal(websiteState(website('weird', ATTEMPT_NOW), TH, NOW), 'UNKNOWN');
});

// ─── 4. Edge / agent / webhook rows ────────────────────────────────────────

test('a newer failed edge check is not masked by an older success', () => {
  const latestFailed = {
    status: 'healthy',
    lastSuccessAt: minsAgo(240),
    lastFailureAt: minsAgo(2),
  };
  assert.equal(checkRowState(latestFailed, TH, NOW), 'DOWN');

  const latestFailedStale = {
    status: 'healthy',
    lastSuccessAt: minsAgo(600),
    lastFailureAt: minsAgo(120),
  };
  assert.equal(checkRowState(latestFailedStale, TH, NOW), 'STALE');

  const genuinelyHealthy = {
    status: 'healthy',
    lastSuccessAt: minsAgo(2),
    lastFailureAt: minsAgo(40),
  };
  assert.equal(checkRowState(genuinelyHealthy, TH, NOW), 'UP');
  assert.equal(checkRowState(genuinelyHealthy, TH, NOW + 60 * 60000), 'STALE');

  // An explicit failure status dated by its own failure event.
  assert.equal(checkRowState({ status: 'failed', lastSuccessAt: minsAgo(300), lastFailureAt: minsAgo(1) }, TH, NOW), 'DOWN');
  // A check attempt with no recorded outcome is not a result.
  assert.equal(checkRowState({ status: 'pending', attemptAt: minsAgo(1) }, TH, NOW), 'UNKNOWN');
  assert.equal(checkRowState({ status: 'healthy' }, TH, NOW), 'UNKNOWN');
});

// ─── 5. Overall health ─────────────────────────────────────────────────────

test('fresh website + fresh database heartbeat is HEALTHY', () => {
  const production = websiteState(website('online', ATTEMPT_NOW), TH, NOW);
  const database = databaseState({ database_status: 'healthy', last_checked_at: ATTEMPT_NOW, database_last_heartbeat_at: ATTEMPT_NOW }, TH, NOW);
  assert.equal(production, 'UP');
  assert.equal(database, 'UP');
  assert.equal(health({ production, database }), 'HEALTHY');
});

test('website alone with a required database missing is not HEALTHY', () => {
  const production = websiteState(website('online', ATTEMPT_NOW), TH, NOW);
  // Configured backend but no heartbeat row yet.
  assert.equal(health({ production, database: 'UNKNOWN' }), 'UNKNOWN');
  // No heartbeat row at all, but a backend is required.
  assert.equal(health({ production, database: 'NOT MONITORED' }), 'UNKNOWN');
  // Explicitly not required → a single fresh source may be healthy.
  assert.equal(health({ production, database: 'NOT MONITORED', databaseRequired: false }), 'HEALTHY');
});

test('partial query failure is never healthy', () => {
  const production = websiteState(website('online', ATTEMPT_NOW), TH, NOW);
  const database = databaseState({ database_status: 'healthy', last_checked_at: ATTEMPT_NOW, database_last_heartbeat_at: ATTEMPT_NOW }, TH, NOW);
  assert.equal(health({ production, database, sourceFailed: true }), 'DEGRADED');
});

test('stale, missing, invalid or undetermined required sources stay non-healthy', () => {
  const freshWebsite = websiteState(website('online', ATTEMPT_NOW), TH, NOW);
  const freshDatabase = databaseState({ database_status: 'healthy', last_checked_at: ATTEMPT_NOW, database_last_heartbeat_at: ATTEMPT_NOW }, TH, NOW);
  const staleWebsite = websiteState(website('online', ATTEMPT_STALE), TH, NOW);
  const staleDatabase = databaseState({ database_status: 'healthy', last_checked_at: SUCCESS_OLD, database_last_heartbeat_at: SUCCESS_OLD }, TH, NOW);
  const missingWebsite = websiteState(website('online', null), TH, NOW);
  const invalidWebsite = websiteState(website('online', 'bad'), TH, NOW);
  const futureWebsite = websiteState(website('online', minsAhead(90)), TH, NOW);
  const undeterminedDatabase = databaseState({ database_status: 'check_error', last_checked_at: ATTEMPT_NOW }, TH, NOW);

  for (const states of [
    { production: staleWebsite, database: freshDatabase },
    { production: freshWebsite, database: staleDatabase },
    { production: missingWebsite, database: freshDatabase },
    { production: invalidWebsite, database: freshDatabase },
    { production: futureWebsite, database: freshDatabase },
    { production: freshWebsite, database: undeterminedDatabase },
  ]) {
    const result = health(states);
    assert.notEqual(result, 'HEALTHY', `${states.production}/${states.database} must not be healthy`);
  }

  assert.equal(health({ production: staleWebsite, database: freshDatabase }), 'DEGRADED');
  assert.equal(health({ production: missingWebsite, database: freshDatabase }), 'UNKNOWN');
  assert.equal(health({ production: freshWebsite, database: undeterminedDatabase }), 'UNKNOWN');
});

test('confirmed failure and critical conditions outrank everything else', () => {
  const up = 'UP';
  assert.equal(health({ production: 'DOWN', database: up }), 'OFFLINE');
  assert.equal(health({ production: up, database: 'DOWN' }), 'CRITICAL');
  assert.equal(health({ production: up, database: up, others: ['STALE'] }), 'DEGRADED');
  assert.equal(health({ production: up, database: up, criticalCondition: true }), 'CRITICAL');
  assert.equal(health({ production: up, database: up, highCondition: true }), 'DEGRADED');
  assert.equal(health({ production: 'NOT MONITORED', database: 'NOT MONITORED', anyConfigured: false, anyMonitors: false }), 'NOT CONFIGURED');
});