// ============================================================================
// DFP COMMAND — Operations Wall selectors.
//
// Pure read-only composition over the EXISTING shared DFP Command sources —
// no new store, no new fetch, no new table, no second data model. Every zone
// on the wall is derived from data already fetched by the wallboard refresh
// cycle (group live data + infrastructure + n8n + database + runtime health +
// knowledge + security + presence + activity).
//
// Honesty rules honoured here:
//   * A site without a registry row is surfaced as NOT CONFIGURED, never
//     fabricated into a healthy state.
//   * CPU / RAM come from live host telemetry relayed by HAL's bridge heartbeat
//     (never invented; absent telemetry is honestly labelled NOT MONITORED).
//   * GPU / disk metrics have no authoritative source and are shown as
//     "not monitored".
//   * TRON / Overwatch has no registry → NOT CONNECTED.
//   * UNKNOWN / NO DATA is never reported as healthy.
//   * No credentials, keys, PII, or message bodies are ever selected.
// ============================================================================

import { getGroupLiveData } from '@/pages/ai-operations/live/groupLiveDataStore';
import { getSiteHealth, getStatusBarMetrics } from '@/pages/ai-operations/live/liveDataSelectors';
import {
  getUsersOnline,
  getWallboardActivity,
  type PresenceSource,
} from '@/pages/ai-operations/wallboard/selectors';
import {
  getSiteMasterCards,
  getGroupOrchestrator,
  type GroupOrchestrator,
} from '@/pages/ai-operations/wallboard/masterAgentsSelectors';
import { getOperationsHealthData } from '@/pages/ai-operations/wallboard/operationsHealthStore';
import { getHalHost, getTronHost } from '@/pages/ai-operations/wallboard/aiInfraSelectors';
import { getRuntimeHealthState, HAL_RUNTIME_NODE_KEY, TRON_RUNTIME_NODE_KEY } from '@/pages/ai-operations/runtime-health/runtimeHealthStore';
import { getVectorHealth } from '@/pages/ai-operations/wallboard/knowledgeSelectors';
import { getSafetyAssessment, getSecurityConnections } from '@/pages/ai-operations/wallboard/securitySelectors';
import { getSitesServicesList } from '@/pages/ai-operations/wallboard/siteSelectors';
import { getDatabaseHealthBySiteKey, type SiteDatabaseHealth } from '@/pages/ai-operations/wallboard/databaseSelectors';
import { getN8nInstances } from '@/pages/ai-operations/wallboard/n8nSelectors';
import { getN8nData, type N8nCallbackRow } from '@/pages/ai-operations/wallboard/n8nStore';
import { getWidgetConfigData } from '@/pages/ai-operations/wallboard/widgetConfigStore';

// ---------------------------------------------------------------------------
// Brand colour palette
// ---------------------------------------------------------------------------

export type BrandColor = 'cyan' | 'blue' | 'teal' | 'orange' | 'purple' | 'yellow' | 'pink' | 'violet';

const BRAND_HEX: Record<BrandColor, string> = {
  cyan: '#22d3ee',
  blue: '#3b82f6',
  teal: '#2dd4bf',
  orange: '#fb923c',
  purple: '#a78bfa',
  yellow: '#facc15',
  pink: '#f472b6',
  violet: '#8b5cf6',
};

/** Inline style accent for a brand (text/border colour + subtle glow). */
export function brandAccent(color: BrandColor): { color: string; borderColor: string; boxShadow: string } {
  const hex = BRAND_HEX[color];
  return {
    color: hex,
    borderColor: `${hex}55`,
    boxShadow: `0 0 16px 0 ${hex}30`,
  };
}

export function brandHex(color: BrandColor): string {
  return BRAND_HEX[color];
}

// ---------------------------------------------------------------------------
// Health / state tone helpers
// ---------------------------------------------------------------------------

export type Tone = 'green' | 'amber' | 'red' | 'cyan' | 'muted';

const TONE_HEX: Record<Tone, string> = {
  green: '#22c55e',
  amber: '#f59e0b',
  red: '#ef4444',
  cyan: '#22d3ee',
  muted: '#64748b',
};

export function toneHex(tone: Tone): string {
  return TONE_HEX[tone];
}

// ---------------------------------------------------------------------------
// Site membership — resolved from the SAVED widget configuration
// ---------------------------------------------------------------------------

// The wall has NO hard-coded site membership. The authoritative list is the
// persistent `ai_site_widgets` table (one widget per `ai_sites.id`), surfaced
// through the widget-config store. Each widget is resolved to its live
// registry row by `ai_sites.id` → `site_key` (never a display name or
// abbreviation). The Forge is `the-forge` / "TF"; BuildNerve appears only when
// a manager explicitly adds it through the dashboard.

export type WebsiteState =
  | 'online'
  | 'offline'
  | 'degraded'
  | 'stale'
  | 'unknown'
  | 'not_monitored'
  | 'not_configured';

export interface SiteModule {
  /** Stable identity — the registry `site_key` (never a display name). */
  key: string;
  /** The authoritative `ai_sites.id` this widget resolves to. */
  siteId: string;
  name: string;
  shortCode: string;
  subtitle: string;
  color: BrandColor;
  hub: boolean;
  /** Saved presentation order (0 = hub). */
  displayOrder: number;
  visibleOnWall: boolean;
  visibleInAutonomous: boolean;
  /**
   * Whether this module counts toward the command-wide SYSTEM STATE verdict.
   * false = the site is still displayed on the wall, but its health is ignored
   * by the badge (knowingly out-of-scope / unmonitored site).
   */
  affectsSystemStatus: boolean;
  state: WebsiteState;
  stateLabel: string;
  stateTone: Tone;
  users: number | null;
  agents: number | null;
  alerts: number | null;
  responseTimeMs: number | null;
  sslStatus: 'valid' | 'warning' | 'expired' | null;
  heartbeat: SiteHeartbeat;
  /** Raw website-monitor last-check timestamp (drives the one-shot heartbeat pulse). */
  lastCheckAt: string | null;
  /** Separate database-health signal (null when the site has no database monitor). */
  database: SiteDatabaseHealth | null;
  /** n8n service reachability + per-site workflow health. */
  n8n: SiteN8nHealth;
  /** Human-readable reason when website + database combine into a degraded state. */
  reason: string | null;
}

// ---------------------------------------------------------------------------
// Site heartbeat — the SAME authoritative website-monitor result as `state`,
// shown compactly with a pulse + reading age. It is never a competing signal.
// ---------------------------------------------------------------------------

export type HeartbeatState = 'live' | 'stale' | 'no_heartbeat' | 'not_monitored';

export interface SiteHeartbeat {
  state: HeartbeatState;
  label: string;
  tone: Tone;
  age: string | null;
}

const WEBSITE_STATE_LABEL: Record<WebsiteState, string> = {
  online: 'ONLINE',
  offline: 'OFFLINE',
  degraded: 'DEGRADED',
  stale: 'STALE',
  unknown: 'UNKNOWN',
  not_monitored: 'NOT MONITORED',
  not_configured: 'NOT CONFIGURED',
};

const WEBSITE_STATE_TONE: Record<WebsiteState, Tone> = {
  online: 'green',
  offline: 'red',
  degraded: 'amber',
  stale: 'amber',
  unknown: 'muted',
  not_monitored: 'muted',
  not_configured: 'muted',
};

// Authoritative monitor failure states (internal_monitored_websites.status).
const FAILING_MONITOR_STATUS = new Set(['offline', 'error', 'failed']);
// Monitor warning states that map to DEGRADED (surfaced only where the monitor
// actually emits them; the scheduled runner currently emits online/offline/error).
const WARNING_MONITOR_STATUS = new Set(['degraded', 'warning']);

function heartbeatAge(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  let diff = Date.now() - d.getTime();
  if (diff < 0) diff = 0;
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

/** Map the unified website state onto the compact heartbeat pulse category. */
function heartbeatStateOf(state: WebsiteState): HeartbeatState {
  switch (state) {
    case 'online':
      return 'live';
    case 'stale':
      return 'stale';
    case 'not_monitored':
    case 'not_configured':
      return 'not_monitored';
    default:
      return 'no_heartbeat';
  }
}

/**
 * SINGLE authoritative website-health resolver — shared by the main label, the
 * heartbeat and the group online count. ONLINE requires a fresh, explicitly
 * successful monitor result; a status is never inferred online merely because
 * it is not a recognised failure.
 */
function resolveWebsiteHealth(
  hasRegistry: boolean,
  monitoring: 'monitored' | 'not_monitored' | 'stale',
  monitorStatus: string | null,
  lastCheck: string | null,
): { state: WebsiteState; heartbeat: SiteHeartbeat; lastCheckAt: string | null } {
  let state: WebsiteState;
  if (!hasRegistry) {
    state = 'not_configured';
  } else if (monitoring === 'not_monitored') {
    state = 'not_monitored';
  } else if (monitoring === 'stale') {
    state = 'stale';
  } else {
    const status = (monitorStatus ?? '').toLowerCase();
    if (status === 'online') state = 'online';
    else if (FAILING_MONITOR_STATUS.has(status)) state = 'offline';
    else if (WARNING_MONITOR_STATUS.has(status)) state = 'degraded';
    else state = 'unknown';
  }

  const fresh =
    state === 'online' || state === 'offline' || state === 'degraded' || state === 'unknown';

  return {
    state,
    heartbeat: {
      state: heartbeatStateOf(state),
      label: WEBSITE_STATE_LABEL[state],
      tone: WEBSITE_STATE_TONE[state],
      age: fresh ? heartbeatAge(lastCheck) : null,
    },
    lastCheckAt: lastCheck,
  };
}

/**
 * Combine website health and database health into a single overall site state.
 * Website and database remain SEPARATE signals; the combination only degrades
 * (never declares offline) a LIVE website when its database is CONFIRMED
 * offline, degraded or in check-error by a fresh reading. A stale heartbeat is
 * a monitoring gap (no fresh evidence), so it never degrades the site — exactly
 * like an unknown database, and exactly like a monitor with NO CREDENTIAL
 * (`not_configured`), which never reached the database in the first place. A
 * database problem is never confused with a website outage, and a monitoring
 * failure is never presented as downtime.
 */
function combineSiteHealth(
  websiteState: WebsiteState,
  database: SiteDatabaseHealth | null,
): { state: WebsiteState; reason: string | null } {
  if (websiteState === 'online' && database) {
    switch (database.status) {
      case 'healthy':
      case 'unknown':
      case 'not_configured':
      case 'stale':
      case 'testing':
        return { state: 'online', reason: null };
      case 'offline':
        return { state: 'degraded', reason: 'Website responding / Database unavailable' };
      case 'check_error':
        return { state: 'degraded', reason: 'Website responding / Database check error' };
      case 'degraded':
        return { state: 'degraded', reason: 'Website responding / Database degraded' };
    }
  }
  return { state: websiteState, reason: null };
}

// ---------------------------------------------------------------------------
// n8n service health (shared runtime reachability + per-site workflow health)
// ---------------------------------------------------------------------------

export type N8nHealthStatus = 'online' | 'degraded' | 'offline' | 'unknown' | 'not_configured';

export interface SiteN8nHealth {
  status: N8nHealthStatus;
  label: string;
  tone: Tone;
  /** Number of this site's workflows whose latest callback is a failure (null = none registered). */
  workflowErrors: number | null;
  /** Timestamp of the most recent successful n8n signal for this site. */
  lastSuccessAt: string | null;
}

const N8N_HEALTH_META: Record<N8nHealthStatus, { label: string; tone: Tone }> = {
  online: { label: 'LIVE', tone: 'green' },
  degraded: { label: 'DEGRADED', tone: 'amber' },
  offline: { label: 'UNREACHABLE', tone: 'red' },
  unknown: { label: 'UNKNOWN', tone: 'muted' },
  not_configured: { label: 'NOT CONFIGURED', tone: 'muted' },
};

function callbackFailed(c: N8nCallbackRow): boolean {
  const type = (c.callback_type ?? '').toLowerCase();
  const outcome = (c.outcome ?? '').toLowerCase();
  return type.includes('error') || outcome === 'failed' || outcome === 'error';
}

function callbackSucceeded(c: N8nCallbackRow): boolean {
  const type = (c.callback_type ?? '').toLowerCase();
  const outcome = (c.outcome ?? '').toLowerCase();
  return type.includes('result') && !['failed', 'error'].includes(outcome);
}

/**
 * n8n reachability is a SHARED runtime signal, surfaced per-site so a site
 * widget can show "service reachable" — which never proves that site's
 * workflows are succeeding. Workflow health is resolved separately from the
 * per-site workflow registry + callbacks.
 *
 * SOURCE PRIORITY (authoritative first):
 *   1. HAL's own bridge heartbeat `local_services.n8n` — the container health
 *      check performed on the host that actually runs n8n (GET /healthz, a
 *      short round trip). This is the closest evidence to the container itself.
 *   2. The cloud `n8n-runtime-connector` round trip, used ONLY when the bridge
 *      has no definitive reading. A cloud connector that cannot reach N8N_URL
 *      says nothing about a container that is verifiably healthy on HAL, so it
 *      must never override a live bridge reading with UNKNOWN.
 * A definitive bridge verdict (online / degraded / offline) always wins; the
 * connector is only a fallback for `not_monitored` / `not_configured` / unknown.
 */
function resolveN8nHealth(siteKey: string | null): SiteN8nHealth {
  const bridge = n8nServiceDetail('n8n');
  const instance = getN8nInstances()[0] ?? null;

  let status: N8nHealthStatus;
  if (bridge.status === 'online') status = 'online';
  else if (bridge.status === 'degraded') status = 'degraded';
  else if (bridge.status === 'offline') status = 'offline';
  else if (bridge.status === 'not_configured') status = 'not_configured';
  else {
    // No definitive bridge reading — fall back to the cloud connector state.
    status = !instance
      ? 'unknown'
      : instance.state === 'healthy' ? 'online'
        : instance.state === 'degraded' ? 'degraded'
          : instance.state === 'offline' ? 'offline'
            : instance.state === 'not_configured' ? 'not_configured'
              : 'unknown';
  }

  const meta = N8N_HEALTH_META[status];

  const data = getN8nData();
  const live = getGroupLiveData();

  let siteUuid: string | null = null;
  if (siteKey) {
    for (const [uuid, key] of live.siteKeyByUuid.entries()) {
      if (key === siteKey) {
        siteUuid = uuid;
        break;
      }
    }
  }

  const siteWorkflows = data.workflows.filter((w) => w.site_id === siteUuid);
  const workflowKeys = new Set(siteWorkflows.map((w) => w.workflow_key));

  // Latest callback per site workflow (callbacks arrive newest-first).
  const latestByKey = new Map<string, N8nCallbackRow>();
  for (const c of data.callbacks) {
    if (!c.workflow_key || !workflowKeys.has(c.workflow_key)) continue;
    if (!latestByKey.has(c.workflow_key)) latestByKey.set(c.workflow_key, c);
  }

  let workflowErrors = 0;
  for (const c of latestByKey.values()) {
    if (callbackFailed(c)) workflowErrors += 1;
  }

  let lastSuccessAt: string | null = null;
  for (const c of data.callbacks) {
    if (!c.workflow_key || !workflowKeys.has(c.workflow_key)) continue;
    if (callbackSucceeded(c)) {
      lastSuccessAt = c.occurred_at;
      break;
    }
  }
  if (!lastSuccessAt) {
    const verified = siteWorkflows
      .map((w) => w.last_verified_at)
      .filter((t): t is string => Boolean(t))
      .sort((a, b) => b.localeCompare(a))[0];
    // Fall back to the n8n container check time itself: a reachable container
    // IS a fresh n8n signal for the site, even when that site has no callback
    // history. Never used when the container is unreachable or unmonitored.
    const reachableCheck = status === 'online' || status === 'degraded' ? bridge.lastCheck : null;
    lastSuccessAt = verified ?? reachableCheck ?? null;
  }

  return {
    status,
    label: meta.label,
    tone: meta.tone,
    workflowErrors: siteWorkflows.length > 0 ? workflowErrors : null,
    lastSuccessAt,
  };
}

/** Map a saved `brand_color` string onto the wall's BrandColor palette,
 *  falling back to cyan for any unrecognised value (never crashes the wall). */
function toBrandColor(color: string): BrandColor {
  return Object.prototype.hasOwnProperty.call(BRAND_HEX, color)
    ? (color as BrandColor)
    : 'cyan';
}

/**
 * The connected site ecosystem — one module per SAVED widget, joined to the
 * authoritative Group Site Registry by `ai_sites.id` → `site_key`. Membership
 * comes from the widget configuration (no hard-coded brand list); a widget
 * whose site has no registry row is NOT CONFIGURED (never fabricated healthy).
 * Hidden widgets remain in this list so estate-wide totals stay estate-wide.
 */
export function getSiteModules(): SiteModule[] {
  const data = getGroupLiveData();
  const health = getSiteHealth();
  const presence = getUsersOnline();
  const services = getSitesServicesList();
  const config = getWidgetConfigData();

  const healthByKey = new Map(health.map((h) => [h.id, h]));
  const presenceByKey = new Map(presence.sites.map((s) => [s.siteKey, s.count]));
  const servicesByKey = new Map(services.map((s) => [s.key, s]));
  const databaseByKey = getDatabaseHealthBySiteKey();
  const siteByUuid = new Map(data.sites.map((s) => [s.id, s]));

  return config.widgets.map((widget) => {
    const site = siteByUuid.get(widget.site_id);
    const siteKey = site?.site_key ?? null;
    const key = siteKey ?? widget.site_id;

    const card = siteKey ? healthByKey.get(siteKey) : undefined;
    const service = siteKey ? servicesByKey.get(siteKey) : undefined;

    // One shared website-health resolution for the main label, heartbeat and
    // group counts. Registry existence only determines configured vs not —
    // website availability comes exclusively from the monitor result.
    const hasRegistry = Boolean(site && card);
    const website = resolveWebsiteHealth(
      hasRegistry,
      service?.monitoring ?? 'not_monitored',
      service?.monitorStatus ?? null,
      service?.lastCheck ?? null,
    );
    const database = siteKey ? (databaseByKey.get(siteKey) ?? null) : null;
    const combined = combineSiteHealth(website.state, database);

    return {
      key,
      siteId: widget.site_id,
      name: widget.display_name,
      shortCode: widget.initials,
      subtitle: widget.subtitle ?? '',
      color: toBrandColor(widget.brand_color),
      hub: widget.is_hub,
      displayOrder: widget.display_order,
      visibleOnWall: widget.visible_on_wall,
      visibleInAutonomous: widget.visible_in_autonomous,
      affectsSystemStatus: widget.affects_system_status !== false,
      state: combined.state,
      stateLabel: WEBSITE_STATE_LABEL[combined.state],
      stateTone: WEBSITE_STATE_TONE[combined.state],
      heartbeat: website.heartbeat,
      lastCheckAt: website.lastCheckAt,
      database,
      n8n: resolveN8nHealth(siteKey),
      reason: combined.reason,
      users: hasRegistry ? (presenceByKey.get(siteKey!) ?? null) : null,
      agents: hasRegistry ? card!.activeAgents : null,
      alerts: hasRegistry ? card!.alerts : null,
      responseTimeMs: service?.responseTimeMs ?? null,
      sslStatus: service?.sslStatus ?? null,
    };
  });
}

// ---------------------------------------------------------------------------
// Group Operations — top metrics + estate health
// ---------------------------------------------------------------------------

export interface GroupMetrics {
  /** Sites with a fresh successful website-monitor result (ONLINE), never registry-active. */
  sitesOnline: number;
  /** Registry-configured sites (have a registry row). */
  sitesConfigured: number;
  /** Full planned estate (all wall modules). */
  sitesPlanned: number;
  /** Planned modules without a live configuration. */
  sitesNotConfigured: number;
  usersActive: number | null;
  agentsRunning: number;
  alerts: number;
  /** Monitored-estate percentage (online / monitored-configured), or null when no
   *  authoritative monitored denominator exists. Never derived from configuration alone. */
  estatePercent: number | null;
  /** Whether any configured site has a website monitor (drives NOT MONITORED state). */
  monitoringCoverage: boolean;
  /** Configured sites that have a website monitor record (any reading). */
  monitored: number;
  /** Configured sites without a website monitor record. */
  unmonitored: number;
  /** Estate label when a percentage cannot be computed. */
  estateLabel: 'ONLINE' | 'NOT MONITORED' | 'NOT CONFIGURED';
}

export function getGroupMetrics(): GroupMetrics {
  const m = getStatusBarMetrics();
  const presence = getUsersOnline();
  const modules = getSiteModules();

  // ONLINE is authoritative only when backed by a fresh, explicitly successful
  // monitor result. Registry-configured sites are NEVER counted online from
  // configuration alone — availability comes only from the website monitor.
  const configured = modules.filter((x) => x.state !== 'not_configured').length;
  const planned = modules.length;
  const notConfigured = planned - configured;

  const online = modules.filter((x) => x.state === 'online').length;
  // Monitored = configured sites that have a monitor record (fresh success,
  // fresh failure, stale, or unknown — anything except NOT MONITORED / NOT
  // CONFIGURED). This is the estate denominator, never derived from health.
  const monitored = modules.filter(
    (x) => x.state !== 'not_monitored' && x.state !== 'not_configured',
  ).length;
  const unmonitored = modules.filter((x) => x.state === 'not_monitored').length;

  const estatePercent = monitored > 0 ? Math.round((online / monitored) * 100) : null;

  const estateLabel: GroupMetrics['estateLabel'] =
    monitored > 0 ? 'ONLINE' : configured > 0 ? 'NOT MONITORED' : 'NOT CONFIGURED';

  return {
    sitesOnline: online,
    sitesConfigured: configured,
    sitesPlanned: planned,
    sitesNotConfigured: notConfigured,
    usersActive: presence.total,
    agentsRunning: m.agentsWorking,
    alerts: m.criticalAlerts,
    estatePercent,
    monitoringCoverage: monitored > 0,
    monitored,
    unmonitored,
    estateLabel,
  };
}

// ---------------------------------------------------------------------------
// Platform user totals (header) — ONLINE NOW + TOTAL USERS
// ---------------------------------------------------------------------------

export interface PlatformAccountTotal {
  /** Stable platform identity — the registry `site_key`. */
  key: string;
  name: string;
  /** The platform's OWN reported registered-account total, or null when it has not reported. */
  count: number | null;
  reportedAt: string | null;
  /** Minutes since the platform last reported (server-stamped). */
  ageMinutes: number | null;
}

export interface WallUserTotals {
  /** Distinct anonymous visitors active in the last 5 minutes, across every platform. */
  onlineNow: number | null;
  onlineSource: PresenceSource;
  /**
   * Grand total of the platforms' OWN reported registered-account totals. Null
   * when no platform has reported yet — never a fabricated zero, and never a
   * sum of unrelated local tables.
   */
  totalAccounts: number | null;
  accountsSource: 'live' | 'partial' | 'unavailable';
  platformsTotal: number;
  platformsReporting: number;
  platforms: PlatformAccountTotal[];
}

/**
 * Header user totals. Two distinct, separately-sourced figures:
 *
 *   ONLINE NOW  — live presence from the built-in analytics (distinct anonymous
 *                 sessions in the last 5 minutes), already privacy-safe.
 *   TOTAL USERS — the grand total of every platform's OWN authoritative
 *                 registered-account count, reported from each brand's backend
 *                 through the authenticated account-feed receiver.
 *
 * A platform that has not reported appears in `platforms` with `count = null`
 * and is excluded from the total; the running/total platform count is exposed so
 * the display can state coverage honestly instead of implying completeness.
 */
export function getUserTotals(): WallUserTotals {
  const data = getGroupLiveData();
  const presence = getUsersOnline();

  const platforms: PlatformAccountTotal[] = data.platformAccounts.map((p) => ({
    key: p.site_key,
    name: p.platform_name,
    count: typeof p.account_count === 'number' ? p.account_count : null,
    reportedAt: p.reported_at ?? null,
    ageMinutes: typeof p.feed_age_minutes === 'number' ? p.feed_age_minutes : null,
  }));

  const reporting = platforms.filter((p) => p.count !== null);
  const totalAccounts = reporting.length > 0
    ? reporting.reduce((acc, p) => acc + (p.count ?? 0), 0)
    : null;

  let accountsSource: WallUserTotals['accountsSource'];
  if (!data.availability.platformAccounts || reporting.length === 0) {
    accountsSource = 'unavailable';
  } else if (reporting.length === platforms.length) {
    accountsSource = 'live';
  } else {
    accountsSource = 'partial';
  }

  return {
    onlineNow: presence.total,
    onlineSource: presence.source,
    totalAccounts,
    accountsSource,
    platformsTotal: platforms.length,
    platformsReporting: reporting.length,
    platforms,
  };
}

// ---------------------------------------------------------------------------
// Global system state
// ---------------------------------------------------------------------------

export type GlobalState = 'nominal' | 'degraded' | 'critical' | 'offline';

export interface GlobalSystemState {
  state: GlobalState;
  label: string;
  tone: Tone;
}

/** Core-system statuses that are explicitly healthy. Every other status —
 *  offline / degraded / unknown / not_monitored / not_configured — is
 *  non-healthy and prevents an unsupported NOMINAL claim. */
const CORE_HEALTHY_STATUS = new Set<CoreSystemStatus>(['online', 'active', 'healthy']);

/** AI-system displayed values that are NOT healthy (offline / degraded /
 *  unknown). The command-wide state can never report NOMINAL while any AI
 *  system row is showing one of these. */
const AI_UNHEALTHY_VALUES = new Set<string>([
  'OFFLINE',
  'DEGRADED',
  'UNKNOWN',
  'UNAVAILABLE',
  'ALERT',
  'WARNING',
]);

/**
 * Command-wide system state — derived from EVERY required current signal, not
 * only the website modules and persisted alerts. Priority:
 *
 *   1. Group live-data unavailable                          → OFFLINE
 *   2. Active critical alert / incident                     → CRITICAL
 *   3. HAL + TRON both offline, the data platform offline,
 *      or a safety alert                                    → CRITICAL
 *   4. Any core system not explicitly healthy (including
 *      unknown / not monitored / not configured)            → DEGRADED
 *   5. Any website offline / degraded / stale / unknown      → DEGRADED
 *   6. Any AI system offline / degraded / unknown            → DEGRADED
 *   7. Otherwise                                             → NOMINAL
 *
 * NOMINAL is allowed ONLY when every required current signal is explicitly
 * healthy — missing, unknown, stale and fallback data are never treated as
 * healthy. The website metrics ("8/8 sites online" / "100% estate online")
 * stay website-only and never determine the command-wide state.
 */
export function getGlobalSystemState(): GlobalSystemState {
  const data = getGroupLiveData();

  // 1. No authoritative group live data at all.
  if (data.mode === 'unavailable') {
    return { state: 'offline', label: 'OFFLINE', tone: 'muted' };
  }

  const activeIncident = (i: { status?: string | null; severity?: string | null }) =>
    !['resolved', 'closed'].includes(i.status ?? '') &&
    (i.severity === 'critical' || i.severity === 'high');

  const criticalIncidents = data.incidents.filter((i) => activeIncident(i) && i.severity === 'critical').length;
  const highIncidents = data.incidents.filter((i) => activeIncident(i) && i.severity === 'high').length;
  const criticalAlerts = data.alerts.filter((a) => isActiveAlert(a) && a.severity === 'critical').length;
  const highAlerts = data.alerts.filter((a) => isActiveAlert(a) && a.severity === 'high').length;

  // 2. Active critical alert / incident.
  if (criticalIncidents > 0 || criticalAlerts > 0) {
    return { state: 'critical', label: 'CRITICAL', tone: 'red' };
  }

  // 3. Critical core / safety fault — both runtime nodes down, the data
  //    platform down, or a safety alert.
  const core = getCoreSystems();
  const coreByKey = new Map(core.map((c) => [c.key, c]));
  const halOffline = coreByKey.get('hal')?.status === 'offline';
  const tronOffline = coreByKey.get('tron')?.status === 'offline';
  const supabaseOffline = coreByKey.get('supabase')?.status === 'offline';
  const safetyAlert = getSafetyAssessment().status === 'alert';

  if ((halOffline && tronOffline) || supabaseOffline || safetyAlert) {
    return { state: 'critical', label: 'CRITICAL', tone: 'red' };
  }

  // 4. Any visible core system that is not explicitly healthy (this includes
  //    offline / degraded / unknown / not monitored / not configured).
  if (core.some((c) => !CORE_HEALTHY_STATUS.has(c.status))) {
    return { state: 'degraded', label: 'DEGRADED', tone: 'amber' };
  }

  // High-severity incidents / alerts sit below the critical tier.
  if (highIncidents > 0 || highAlerts > 0) {
    return { state: 'degraded', label: 'DEGRADED', tone: 'amber' };
  }

  // 5. Website estate contribution — offline/degraded failures plus stale and
  //    unknown (unverifiable) results all prevent an unsupported NOMINAL claim.
  //    Modules whose widget has been switched OFF for system status are still
  //    displayed on the wall but are deliberately excluded from this tier.
  const modules = getSiteModules();
  const websiteDegraded = modules.filter(
    (x) =>
      x.affectsSystemStatus &&
      (x.state === 'degraded' ||
        x.state === 'offline' ||
        x.state === 'stale' ||
        x.state === 'unknown'),
  ).length;
  if (websiteDegraded > 0) {
    return { state: 'degraded', label: 'DEGRADED', tone: 'amber' };
  }

  // 6. AI systems contribution — any offline / degraded / unknown row.
  if (getAiSystemsStatus().some((r) => AI_UNHEALTHY_VALUES.has(r.value))) {
    return { state: 'degraded', label: 'DEGRADED', tone: 'amber' };
  }

  // 7. Every required current signal is explicitly healthy.
  return { state: 'nominal', label: 'NOMINAL', tone: 'green' };
}

function isActiveAlert(a: { status?: string | null }): boolean {
  return !['resolved', 'closed', 'suppressed'].includes(a.status ?? '');
}

// ---------------------------------------------------------------------------
// Core Systems (left rail)
// ---------------------------------------------------------------------------

export type CoreSystemStatus =
  | 'online'
  | 'active'
  | 'healthy'
  | 'degraded'
  | 'offline'
  | 'unknown'
  | 'not_configured'
  | 'not_monitored';

export interface CoreSystemRow {
  key: string;
  name: string;
  subtitle: string;
  status: CoreSystemStatus;
  statusLabel: string;
  tone: Tone;
  /** True when this system's latest heartbeat was operator-injected (SIM-). */
  simulated: boolean;
  /**
   * Optional extended telemetry — every field below is populated ONLY when the
   * authoritative source actually relays it. They are never hard-coded and stay
   * null otherwise (so existing consumers remain fully backwards compatible).
   */
  /** The runtime host this service runs on (e.g. HAL). */
  host?: string | null;
  /** Service endpoint, when reported. */
  endpoint?: string | null;
  /** Host/internal port, when reported. */
  port?: number | null;
  /** Measured round-trip latency (ms), when reported. */
  latencyMs?: number | null;
  /** Container state (e.g. running / stopped), when reported. */
  containerStatus?: string | null;
  /** Restart count, when reported. */
  restartCount?: number | null;
  /** Container uptime in seconds, when reported. */
  uptimeSeconds?: number | null;
  /** Last-check timestamp (ISO), when reported. */
  lastCheck?: string | null;
}

// Centralised freshness thresholds (single source of truth for the wall):
//   LIVE:   sample age up to 150 seconds.
//   STALE:  over 150 seconds and up to 5 minutes.
//   OFFLINE: over 5 minutes.
const LIVE_AGE_MS = 150_000;
const STALE_AGE_MS = 5 * 60_000;

type Freshness = 'live' | 'stale' | 'offline';

function freshnessOf(iso: string | null | undefined): Freshness {
  if (!iso) return 'offline';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return 'offline';
  const age = Date.now() - t;
  if (age < 0) return 'live';
  if (age <= LIVE_AGE_MS) return 'live';
  if (age <= STALE_AGE_MS) return 'stale';
  return 'offline';
}

// Overwatch freshness — the cloud-side runtime monitoring sweep runs on a
// ~15-minute schedule (ai_runtime_monitoring_rules.interval_minutes), so a
// much longer window than the 150s/5m bridge-heartbeat window is authoritative:
//   LIVE    ≤ 30 min  (≤ 1 missed cycle)
//   STALE   ≤ 60 min  (2–3 missed cycles)
//   OFFLINE  > 60 min
const OVERWATCH_LIVE_AGE_MS = 30 * 60_000;
const OVERWATCH_STALE_AGE_MS = 60 * 60_000;

function overwatchFreshnessOf(iso: string | null | undefined): Freshness {
  if (!iso) return 'offline';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return 'offline';
  const age = Date.now() - t;
  if (age < 0) return 'live';
  if (age <= OVERWATCH_LIVE_AGE_MS) return 'live';
  if (age <= OVERWATCH_STALE_AGE_MS) return 'stale';
  return 'offline';
}

interface CoreStatusResult {
  status: CoreSystemStatus;
  tone: Tone;
  simulated: boolean;
}

/** Resolve a runtime node's status from ITS OWN newest paired heartbeat, using
 *  the stable node key (never array order, never another node's data). A SIM-
 *  heartbeat is surfaced as SIMULATED (amber) and never as LIVE/HEALTHY. */
function runtimeNodeStatus(nodeKey: string): CoreStatusResult {
  const health = getRuntimeHealthState();
  const node = health.bridgeNodesByKey[nodeKey];
  const hb = health.latestHeartbeatByNodeKey[nodeKey];
  const simulated = hb?.heartbeat_key?.startsWith('SIM') ?? false;
  if (!node) return { status: 'not_monitored', tone: 'muted', simulated: false };
  if (simulated) return { status: 'degraded', tone: 'amber', simulated: true };
  switch (freshnessOf(hb?.received_at ?? node.last_heartbeat_at ?? node.last_seen_at)) {
    case 'live':
      return { status: 'healthy', tone: 'green', simulated: false };
    case 'stale':
      return { status: 'degraded', tone: 'amber', simulated: false };
    default:
      return { status: 'offline', tone: 'red', simulated: false };
  }
}

/** Whether a runtime node's own heartbeat is fresh (≤ 150s). */
function isNodeFresh(nodeKey: string): boolean {
  const health = getRuntimeHealthState();
  const node = health.bridgeNodesByKey[nodeKey];
  const hb = health.latestHeartbeatByNodeKey[nodeKey];
  return freshnessOf(hb?.received_at ?? node?.last_heartbeat_at ?? node?.last_seen_at) === 'live';
}

/** Read an optional non-empty string from an untyped telemetry payload. */
function optionalString(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

/** Read an optional finite number (accepts a numeric string) from telemetry. */
function optionalNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** An n8n container row: honest status + whatever extra telemetry the bridge
 *  actually relayed for THIS container. Every optional field is null unless the
 *  payload supplied it — nothing is ever invented. */
interface N8nServiceDetail extends CoreStatusResult {
  /** The runtime host this container runs on (both n8n containers run on HAL). */
  host: string;
  endpoint: string | null;
  port: number | null;
  latencyMs: number | null;
  containerStatus: string | null;
  restartCount: number | null;
  uptimeSeconds: number | null;
  lastCheck: string | null;
}

/** Resolve ONE n8n container from HAL's own heartbeat `local_services`.
 *
 *  Health mapping (the wall's runtime vocabulary):
 *    * `healthy` + fresh reading       → ONLINE   (n8n /healthz succeeded)
 *    * `healthy` but reading aged out  → DEGRADED (container up, no fresh check)
 *    * `degraded`                      → DEGRADED (container running, /healthz failing)
 *    * `unavailable` / reading aged out→ OFFLINE  (container stopped / unreachable)
 *    * no telemetry at all             → NOT MONITORED (never assumed healthy)
 *
 *  Optional fields (endpoint/port/latency/container/restarts/uptime/last check)
 *  are only read when present; a feed that omits them leaves them null. */
function n8nServiceDetail(serviceKey: 'n8n' | 'n8n_secondary'): N8nServiceDetail {
  const health = getRuntimeHealthState();
  const hb = health.latestHeartbeatByNodeKey[HAL_RUNTIME_NODE_KEY];
  const local = hb?.local_services as Record<string, unknown> | null | undefined;
  const service = local?.[serviceKey];

  if (!service || typeof service !== 'object') {
    return {
      status: 'not_monitored',
      tone: 'muted',
      simulated: false,
      host: 'HAL',
      endpoint: null,
      port: null,
      latencyMs: null,
      containerStatus: null,
      restartCount: null,
      uptimeSeconds: null,
      lastCheck: null,
    };
  }

  const s = service as Record<string, unknown>;
  const detail = {
    host: 'HAL',
    endpoint: optionalString(s.endpoint) ?? optionalString(s.url),
    port: optionalNumber(s.port) ?? optionalNumber(s.host_port),
    latencyMs: optionalNumber(s.latency_ms) ?? optionalNumber(s.latencyMs),
    containerStatus: optionalString(s.container_status) ?? optionalString(s.containerStatus),
    restartCount:
      optionalNumber(s.restart_count) ?? optionalNumber(s.restartCount) ?? optionalNumber(s.restarts),
    uptimeSeconds:
      optionalNumber(s.uptime_seconds) ?? optionalNumber(s.uptimeSeconds) ?? optionalNumber(s.container_uptime_seconds),
    lastCheck: optionalString(s.sampled_at) ?? optionalString(s.last_check),
    simulated: false,
  };

  if (s.configured !== true) {
    return { ...detail, status: 'not_configured', tone: 'muted' };
  }

  const status = typeof s.status === 'string' ? s.status : null;
  const fresh = freshnessOf(detail.lastCheck);

  if (status === 'healthy') {
    if (fresh === 'live') return { ...detail, status: 'online', tone: 'green' };
    if (fresh === 'stale') return { ...detail, status: 'degraded', tone: 'amber' };
    return { ...detail, status: 'offline', tone: 'red' };
  }
  if (status === 'degraded') return { ...detail, status: 'degraded', tone: 'amber' };
  if (status === 'unavailable') return { ...detail, status: 'offline', tone: 'red' };
  return { ...detail, status: 'unknown', tone: 'muted' };
}

/** SUPABASE — the DFP cloud database/API, from the operations-health snapshot. */
function supabaseStatus(): CoreStatusResult {
  const ops = getOperationsHealthData();
  const snap = ops.snapshot;
  if (!ops.availability || !snap) return { status: 'unknown', tone: 'muted', simulated: false };
  const fresh = freshnessOf(snap.sampled_at);
  if (snap.database.status === 'healthy') {
    if (fresh === 'live') return { status: 'healthy', tone: 'green', simulated: false };
    if (fresh === 'stale') return { status: 'degraded', tone: 'amber', simulated: false };
    return { status: 'offline', tone: 'red', simulated: false };
  }
  if (snap.database.status === 'degraded') return { status: 'degraded', tone: 'amber', simulated: false };
  return { status: 'offline', tone: 'red', simulated: false };
}

/** STORAGE — DFP Supabase Storage, from the operations-health Storage check. */
function storageStatus(): CoreStatusResult {
  const ops = getOperationsHealthData();
  const snap = ops.snapshot;
  if (!ops.availability || !snap) return { status: 'unknown', tone: 'muted', simulated: false };
  if (snap.storage.status === 'healthy') return { status: 'healthy', tone: 'green', simulated: false };
  if (snap.storage.status === 'degraded') return { status: 'degraded', tone: 'amber', simulated: false };
  return { status: 'offline', tone: 'red', simulated: false };
}

/** NETWORK — DFP CONNECTIVITY (not whole-LAN monitoring), derived from the
 *  operations-health cloud round trip + HAL/TRON bridge freshness. */
function networkStatus(): CoreStatusResult {
  const ops = getOperationsHealthData();
  const snap = ops.snapshot;
  const cloudFresh = freshnessOf(snap?.sampled_at ?? null);

  // Cloud health request unavailable beyond the offline threshold → OFFLINE.
  if (cloudFresh === 'offline') return { status: 'offline', tone: 'red', simulated: false };

  const halFresh = isNodeFresh(HAL_RUNTIME_NODE_KEY);
  const tronFresh = isNodeFresh(TRON_RUNTIME_NODE_KEY);

  // Cloud succeeds and both bridges fresh → HEALTHY.
  if (cloudFresh === 'live' && halFresh && tronFresh) {
    return { status: 'healthy', tone: 'green', simulated: false };
  }
  // Cloud succeeds but not both bridges fresh → DEGRADED.
  return { status: 'degraded', tone: 'amber', simulated: false };
}

const CORE_STATUS_LABEL: Record<CoreSystemStatus, string> = {
  online: 'ONLINE',
  active: 'ACTIVE',
  healthy: 'HEALTHY',
  degraded: 'DEGRADED',
  offline: 'OFFLINE',
  unknown: 'UNKNOWN',
  not_configured: 'NOT CONFIGURED',
  not_monitored: 'NOT MONITORED',
};

export function getCoreSystems(): CoreSystemRow[] {
  const hal = runtimeNodeStatus(HAL_RUNTIME_NODE_KEY);
  const tron = runtimeNodeStatus(TRON_RUNTIME_NODE_KEY);
  // Two INDEPENDENT n8n containers on HAL — never merged into one row.
  const n8nHal = n8nServiceDetail('n8n');
  const n8nLeadGen = n8nServiceDetail('n8n_secondary');
  const supabase = supabaseStatus();
  const network = networkStatus();
  const storage = storageStatus();

  const make = (
    key: string,
    name: string,
    subtitle: string,
    status: CoreSystemStatus,
    tone: Tone,
    simulated = false,
  ): CoreSystemRow => ({ key, name, subtitle, status, statusLabel: CORE_STATUS_LABEL[status], tone, simulated });

  // n8n rows also carry the optional extended telemetry (host / endpoint / port /
  // latency / container / restarts / uptime / last check) when the bridge relays it.
  const makeN8n = (key: string, name: string, d: N8nServiceDetail): CoreSystemRow => ({
    key,
    name,
    subtitle: 'AUTOMATION ENGINE',
    status: d.status,
    statusLabel: CORE_STATUS_LABEL[d.status],
    tone: d.tone,
    simulated: d.simulated,
    host: d.host,
    endpoint: d.endpoint,
    port: d.port,
    latencyMs: d.latencyMs,
    containerStatus: d.containerStatus,
    restartCount: d.restartCount,
    uptimeSeconds: d.uptimeSeconds,
    lastCheck: d.lastCheck,
  });

  return [
    make('hal', 'HAL', 'ORCHESTRATION NODE', hal.status, hal.tone, hal.simulated),
    make('tron', 'TRON', 'AI OVERWATCH', tron.status, tron.tone, tron.simulated),
    makeN8n('n8n-01', 'HAL n8n', n8nHal),
    makeN8n('n8n-02', 'LeadGen n8n', n8nLeadGen),
    make('supabase', 'SUPABASE', 'DATA PLATFORM', supabase.status, supabase.tone, supabase.simulated),
    make('network', 'NETWORK', 'DFP CONNECTIVITY', network.status, network.tone, network.simulated),
    make('storage', 'STORAGE', 'SUPABASE STORAGE', storage.status, storage.tone, storage.simulated),
  ];
}

// ---------------------------------------------------------------------------
// Autonomous Operations (right rail) — master agents
// ---------------------------------------------------------------------------

export type MasterRowState = 'running' | 'review' | 'standby' | 'failed' | 'blocked' | 'unassigned';

export interface MasterAgentRow {
  /** Stable identity — the registry `site_key` (never a display name). */
  key: string;
  /** Short command code from the saved widget initials (e.g. TF, QG). */
  code: string;
  label: string;
  /** Registry site_key, or null when the widget's site is not resolved. */
  siteKey: string | null;
  isHub: boolean;
  visibleInAutonomous: boolean;
  state: MasterRowState;
  stateLabel: string;
  tone: Tone;
  task: string;
  /** Stable persisted reference key (real agent/run key) — never a synthetic id. */
  refKey: string;
  /** Authoritative numeric progress, or null when no real progress source exists. */
  progress: number | null;
}

const MASTER_ROW_STATE_LABEL: Record<MasterRowState, string> = {
  running: 'RUNNING',
  review: 'REVIEW',
  standby: 'STANDBY',
  failed: 'FAILED',
  blocked: 'BLOCKED',
  unassigned: 'NOT ASSIGNED',
};

const MASTER_ROW_STATE_TONE: Record<MasterRowState, Tone> = {
  running: 'green',
  review: 'amber',
  standby: 'muted',
  failed: 'red',
  blocked: 'red',
  unassigned: 'muted',
};

// Map a registry master-agent state onto the wall's presentation vocabulary.
function toRowState(state: string | null | undefined): MasterRowState {
  switch (state) {
    case 'active':
    case 'working':
      return 'running';
    case 'idle':
    case 'waiting':
    case 'unknown':
      return 'standby';
    case 'degraded':
    case 'paused':
      return 'review';
    case 'offline':
      return 'blocked';
    default:
      return 'unassigned';
  }
}

// No authoritative numeric progress source exists for master agents — the
// segmented progress bar is intentionally left inactive (null → —) and the real
// agent state is preserved separately via `state`.

/**
 * Master-agent rows, driven by the SAVED widget configuration joined to the
 * authoritative per-site master mapping (getSiteMasterCards) + the group
 * orchestrator. The hub widget (is_hub) maps to the DFP group orchestrator;
 * every other widget resolves its master by `ai_sites.id` → `site_key`. A site
 * without a master is surfaced NOT ASSIGNED, never fabricated. The Forge uses
 * `the-forge` / "TF"; BuildNerve appears only when a manager adds it.
 */
export function getMasterAgentRows(): MasterAgentRow[] {
  const cards = getSiteMasterCards();
  const group = getGroupOrchestrator();
  const data = getGroupLiveData();
  const config = getWidgetConfigData();

  const cardBySiteKey = new Map(cards.map((c) => [c.siteKey, c]));
  const siteByUuid = new Map(data.sites.map((s) => [s.id, s]));

  return config.widgets.map((widget) => {
    const site = siteByUuid.get(widget.site_id);
    const siteKey = site?.site_key ?? null;
    const key = siteKey ?? widget.site_id;
    const code = widget.initials;

    if (widget.is_hub) {
      // DFP master = the group orchestrator.
      const state = group ? toRowState(group.state) : 'unassigned';
      return {
        key,
        code,
        label: `${widget.display_name} MASTER`,
        siteKey,
        isHub: true,
        visibleInAutonomous: widget.visible_in_autonomous,
        state,
        stateLabel: MASTER_ROW_STATE_LABEL[state],
        tone: MASTER_ROW_STATE_TONE[state],
        task: group?.currentTask ?? 'No active task',
        refKey: group?.agentKey ?? '—',
        progress: null,
      };
    }

    const card = siteKey ? cardBySiteKey.get(siteKey) : undefined;
    if (!card || card.masterAgentKey == null) {
      return {
        key,
        code,
        label: widget.display_name,
        siteKey,
        isHub: false,
        visibleInAutonomous: widget.visible_in_autonomous,
        state: 'unassigned' as const,
        stateLabel: MASTER_ROW_STATE_LABEL.unassigned,
        tone: MASTER_ROW_STATE_TONE.unassigned,
        task: 'No master agent',
        refKey: '—',
        progress: null,
      };
    }

    const state = toRowState(card.masterAgentState);
    return {
      key,
      code,
      label: widget.display_name,
      siteKey,
      isHub: false,
      visibleInAutonomous: widget.visible_in_autonomous,
      state,
      stateLabel: MASTER_ROW_STATE_LABEL[state],
      tone: MASTER_ROW_STATE_TONE[state],
      task: card.currentTask ?? 'No active task',
      refKey: card.masterAgentKey ?? '—',
      progress: null,
    };
  });
}

// ---------------------------------------------------------------------------
// Compute Core (HAL / TRON)
// ---------------------------------------------------------------------------

export interface ComputeGauge {
  label: string;
  value: string;
  percent: number | null;
  accent: 'orange' | 'cyan';
  /** Telemetry freshness derived from the node's OWN heartbeat. A stored value
   *  alone is never live — stale/offline retained readings are labelled
   *  LAST KNOWN by the presentation layer. */
  freshness: 'live' | 'stale' | 'offline';
}

/** Ring tone for a TRON HUD instrument (count/status dials, never a percentage). */
export type TronDialTone = 'violet' | 'green' | 'amber' | 'red' | 'muted';

/** A TRON HUD instrument — a non-percentage circular dial (count or status). */
export interface TronDial {
  key: 'models' | 'ollama';
  /** Main label under the dial (MODELS / OLLAMA). */
  label: string;
  /** Centre value (a count, or LIVE / ALERT / N/C / —). Never a percentage. */
  value: string;
  /** Status line beneath the label (LOCAL / HEALTHY / DEGRADED / NOT CONFIGURED / UNKNOWN). */
  statusLabel: string;
  tone: TronDialTone;
  /** Whether valid live telemetry exists (drives orbit/pulse + LIVE dot). */
  live: boolean;
}

/** A single role-specific status row (N8N/MASTER/BRIDGE on HAL; RAG/OVERWATCH
 *  on TRON). `tone` drives the value colour — green/amber/red for live states,
 *  muted for AWAITING TELEMETRY / NOT CONFIGURED / —. `detail` is an optional
 *  secondary sub-label (e.g. "SUPABASE SCHEDULER") rendered beneath the row
 *  to record the authoritative source of the status. */
export interface ComputeStatusRow {
  label: string;
  value: string;
  tone: Tone;
  detail?: string;
}

export interface ComputeNode {
  name: string;
  subtitle: string;
  state: 'nominal' | 'degraded' | 'offline';
  stateLabel: string;
  tone: Tone;
  /** Role-specific status rows (node fields that are NOT the heartbeat). */
  statusRows: ComputeStatusRow[];
  /** The ECG heartbeat signal (label + value derived from the bridge node). */
  heartbeat: { label: string; value: string };
  gauges?: ComputeGauge[];
  dials?: TronDial[];
  /** True when this node's latest heartbeat was operator-injected (SIM- key). */
  simulated: boolean;
}

/** Freshness of a runtime node's OWN heartbeat, reusing the shared 150s live /
 *  5-minute offline thresholds. An operator-injected (SIM-) heartbeat is never
 *  treated as live telemetry. */
function nodeHeartbeatFreshness(nodeKey: string): 'live' | 'stale' | 'offline' {
  const health = getRuntimeHealthState();
  const node = health.bridgeNodesByKey[nodeKey];
  const hb = health.latestHeartbeatByNodeKey[nodeKey];
  if (hb?.heartbeat_key?.startsWith('SIM')) return 'stale';
  return freshnessOf(hb?.received_at ?? node?.last_heartbeat_at ?? node?.last_seen_at);
}

/** Read HAL's own bridge heartbeat host telemetry (CPU / memory). Never falls
 *  back to TRON or any other node. Missing/invalid telemetry → null → NOT
 *  MONITORED (never fabricated zero). `freshness` is HAL's OWN heartbeat
 *  freshness — a stored numeric value alone never makes the telemetry live. */
function getHalHostTelemetry(): {
  cpuPercent: number | null;
  memoryPercent: number | null;
  freshness: 'live' | 'stale' | 'offline';
} {
  const health = getRuntimeHealthState();
  const hb = health.latestHeartbeatByNodeKey[HAL_RUNTIME_NODE_KEY];
  const freshness = nodeHeartbeatFreshness(HAL_RUNTIME_NODE_KEY);
  const host = hb?.local_services && typeof hb.local_services === 'object'
    ? (hb.local_services as Record<string, unknown>).host
    : null;
  if (!host || typeof host !== 'object') return { cpuPercent: null, memoryPercent: null, freshness };
  const h = host as Record<string, unknown>;
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? (v as number) : null;
  return {
    cpuPercent: num(h.cpu_percent),
    memoryPercent: num(h.memory_percent),
    freshness,
  };
}

/** A single n8n container's status row on HAL (HAL n8n / LeadGen n8n).
 *
 *  Uses the SAME authoritative source as the CORE SYSTEMS rail (HAL's own
 *  heartbeat `local_services`), so the Compute Core card and the rail can never
 *  disagree about a container's state. The optional endpoint/port is shown as a
 *  sub-label only when the bridge actually relays it — never hard-coded. */
function n8nServiceComputeRow(serviceKey: 'n8n' | 'n8n_secondary', label: string): ComputeStatusRow {
  const detail = n8nServiceDetail(serviceKey);

  let value: string;
  switch (detail.status) {
    case 'online':
      value = 'HEALTHY';
      break;
    case 'degraded':
      value = 'DEGRADED';
      break;
    case 'offline':
      // Distinguish a stopped container from an unreachable endpoint when the
      // container state was actually reported.
      value = detail.containerStatus && detail.containerStatus.toLowerCase() !== 'running' ? 'STOPPED' : 'OFFLINE';
      break;
    case 'not_configured':
      value = 'NOT CONFIGURED';
      break;
    case 'not_monitored':
      value = 'AWAITING TELEMETRY';
      break;
    default:
      value = '—';
  }

  const endpointText = detail.endpoint
    ? `${detail.endpoint}${detail.port != null ? `:${detail.port}` : ''}`
    : detail.port != null
      ? `:${detail.port}`
      : null;

  return { label, value, tone: detail.tone, detail: endpointText ?? undefined };
}

/** HAL MASTER freshness window — the DFP master/orchestration layer is
 *  on-demand and planning/governance-only (orchestration rows carry
 *  execution_allowed=false; schedules are never registered with a scheduler),
 *  so there is NO periodic master heartbeat. "Fresh" therefore means recent
 *  human-driven orchestration activity (a new orchestration request, a run, or
 *  a schedule execution) within this window — never HAL host health, never n8n
 *  health, and never the static registry status alone. */
const MASTER_ACTIVITY_LIVE_MS = 24 * 60 * 60 * 1000; // 24 hours

/** The freshest orchestration activity timestamp across the real orchestration
 *  runtime evidence already fetched by the wallboard cycle (ai_orchestrations,
 *  ai_runs, ai_schedules). Returns 'offline' when no activity has ever been
 *  recorded (treated as stale, never ACTIVE). */
function masterActivityFreshness(): Freshness {
  const data = getGroupLiveData();
  let latest: string | null = null;
  const consider = (ts: string | null | undefined): void => {
    if (!ts) return;
    if (!latest || ts > latest) latest = ts;
  };
  for (const o of data.orchestrations) {
    consider(o.updated_at ?? o.created_at);
    consider(o.requested_at);
    consider(o.completed_at);
  }
  for (const r of data.runs) {
    consider(r.updated_at ?? r.created_at);
    consider(r.started_at);
    consider(r.completed_at);
  }
  for (const s of data.schedules) {
    consider(s.last_run_at);
    consider(s.updated_at);
  }
  if (!latest) return 'offline';
  const t = new Date(latest).getTime();
  if (Number.isNaN(t)) return 'offline';
  return Date.now() - t <= MASTER_ACTIVITY_LIVE_MS ? 'live' : 'stale';
}

/** HAL MASTER — the orchestration / master-agent layer (NOT an individual site
 *  master).
 *
 *  AUTHORITATIVE OWNER: `getGroupOrchestrator()` → the DFP Group Master
 *  Orchestrator (`core-orchestrator`, category = orchestration, agent_type =
 *  core, site_id = null) in the Central Agent Registry (ai_operations_agents).
 *  This is a cloud-side (Supabase) registry agent — there is NO HAL-local
 *  master process, and HAL's runtime bridge relays only n8n/ollama/host/rag.
 *
 *  REGISTRY-GATED (wired 2026-09-20): static registry status alone can NEVER
 *  produce ACTIVE. ACTIVE requires fresh orchestration activity (≤ 24h across
 *  ai_orchestrations / ai_runs / ai_schedules); absence of activity is
 *  ambiguous between "idle" and "dead", so it degrades (never fabricates
 *  ACTIVE, and never fabricates OFFLINE from mere idleness).
 *
 *    ACTIVE    → registered, no fault, AND fresh orchestration activity.
 *    DEGRADED  → registered but activity stale (> 24h), or health warning/paused.
 *    OFFLINE   → master explicitly reported offline.
 *    AWAITING  → no group orchestrator record.
 *
 *  The `detail` sub-label "CLOUD ORCHESTRATOR" records honestly that the source
 *  executes cloud-side (Supabase), not locally on HAL. */
function masterRow(group: GroupOrchestrator | null): ComputeStatusRow {
  if (!group) return { label: 'MASTER', value: 'AWAITING TELEMETRY', tone: 'muted' };
  if (group.state === 'offline') {
    return { label: 'MASTER', value: 'OFFLINE', tone: 'red', detail: 'CLOUD ORCHESTRATOR' };
  }
  if (group.state === 'degraded' || group.state === 'paused') {
    return { label: 'MASTER', value: 'DEGRADED', tone: 'amber', detail: 'CLOUD ORCHESTRATOR' };
  }
  // Enabled + no explicit fault → freshness-gated (registry-gated, never static).
  if (masterActivityFreshness() === 'live') {
    return { label: 'MASTER', value: 'ACTIVE', tone: 'green', detail: 'CLOUD ORCHESTRATOR' };
  }
  return { label: 'MASTER', value: 'DEGRADED', tone: 'amber', detail: 'CLOUD ORCHESTRATOR' };
}

/** TRON RAG — the live Atlas TRON RAG / retrieval layer.
 *
 *  AUTHORITATIVE LIVE SOURCE (wired 2026-09-20): the Atlas TRON RAG API, a
 *  local FastAPI service (systemd `atlas-rag-api.service`) bound to TRON on
 *  port 8100. The TRON runtime bridge checks `GET /health` (expects
 *  `status = ok`, `service = atlas-tron-rag`) and verifies the required
 *  embedding model `nomic-embed-text` is present in the sanitised Ollama
 *  catalogue, then relays a sanitised `local_services.rag` object in the
 *  heartbeat. No retrieval query, embedding, or knowledge content is sent to
 *  DFP Command.
 *
 *    READY     → RAG API /health ok AND nomic-embed-text present AND fresh.
 *    DEGRADED  → API healthy but embedding model missing (or telemetry stale).
 *    OFFLINE   → API unreachable / unhealthy, or stale beyond threshold.
 *    AWAITING  → no RAG report received yet (or RAG_LOCAL_URL not configured). */
function ragRow(): ComputeStatusRow {
  const health = getRuntimeHealthState();
  const hb = health.latestHeartbeatByNodeKey[TRON_RUNTIME_NODE_KEY];
  const local = hb?.local_services;
  const rag = local && typeof local === 'object'
    ? (local as Record<string, unknown>).rag
    : null;

  if (!rag || typeof rag !== 'object') {
    return { label: 'RAG', value: 'AWAITING TELEMETRY', tone: 'muted' };
  }

  const r = rag as Record<string, unknown>;
  const status = typeof r.status === 'string' ? r.status : null;
  const configured = r.configured !== false;
  const sampledAt = typeof r.sampled_at === 'string' ? r.sampled_at : (hb?.received_at ?? null);

  if (!configured || status == null || status === 'not_configured') {
    return { label: 'RAG', value: 'AWAITING TELEMETRY', tone: 'muted' };
  }

  const fresh = freshnessOf(sampledAt);

  if (status === 'ready') {
    if (fresh === 'live') return { label: 'RAG', value: 'READY', tone: 'green' };
    if (fresh === 'stale') return { label: 'RAG', value: 'DEGRADED', tone: 'amber' };
    return { label: 'RAG', value: 'OFFLINE', tone: 'red' };
  }
  if (status === 'degraded') return { label: 'RAG', value: 'DEGRADED', tone: 'amber' };
  if (status === 'offline') return { label: 'RAG', value: 'OFFLINE', tone: 'red' };

  return { label: 'RAG', value: 'AWAITING TELEMETRY', tone: 'muted' };
}

/** TRON OVERWATCH — the estate-wide AI/runtime observation + supervision role.
 *
 *  AUTHORITATIVE LIVE SOURCE (wired 2026-09-20): a derived supervisory status
 *  over the existing DFP runtime-monitoring capability — NOT a TRON-local
 *  process. The real Overwatch-equivalent runs as the cloud-side scheduled
 *  runtime monitoring sweep (Supabase pg_cron → `runtime-health-scheduled` →
 *  `ai_runtime_health_sweeps` + `ai_runtime_health_checks` + `ai_alerts` for
 *  anomaly/escalation). The Central Agent Registry's `Monitoring Agent`
 *  (core-monitoring) / `Diagnostics Agent` (core-diagnostics) carry only static
 *  metadata and have NO heartbeat, so they are the logical owner identity, not
 *  the liveness proof — sweep freshness + fault counts ARE the liveness proof.
 *  TRON's own bridge health is a dependency, never proof of Overwatch.
 *
 *  The `detail` sub-label "SUPABASE SCHEDULER" records honestly that the source
 *  executes cloud-side (Supabase), not on TRON itself.
 *
 *    ACTIVE    → fresh sweep (≤ 30 min) AND no degraded/unavailable systems
 *                AND active monitoring rules present.
 *    DEGRADED  → sweep stale (≤ 60 min), OR a degraded/unavailable system in
 *                the latest sweep, OR no active monitoring rules.
 *    OFFLINE   → established sweep source gone stale beyond 60 min.
 *    AWAITING  → no sweep has ever been recorded. */
function overwatchRow(): ComputeStatusRow {
  const health = getRuntimeHealthState();
  const sweep = health.sweeps[0] ?? null;

  if (!sweep) {
    return { label: 'OVERWATCH', value: 'AWAITING TELEMETRY', tone: 'muted', detail: 'SUPABASE SCHEDULER' };
  }

  const completedAt = sweep.completed_at ?? sweep.created_at ?? sweep.started_at;
  const fresh = overwatchFreshnessOf(completedAt);

  if (fresh === 'offline') {
    return { label: 'OVERWATCH', value: 'OFFLINE', tone: 'red', detail: 'SUPABASE SCHEDULER' };
  }

  const hasFault = (sweep.unavailable_count ?? 0) > 0 || (sweep.degraded_count ?? 0) > 0;
  const activeRules = health.rules.filter((r) => r.enabled === true && r.is_active === true);

  if (fresh === 'stale' || hasFault || activeRules.length === 0) {
    return { label: 'OVERWATCH', value: 'DEGRADED', tone: 'amber', detail: 'SUPABASE SCHEDULER' };
  }

  return { label: 'OVERWATCH', value: 'ACTIVE', tone: 'green', detail: 'SUPABASE SCHEDULER' };
}

/** BRIDGE connection status → compact role row (BRIDGE row on HAL). */
function bridgeRow(state: string | null): ComputeStatusRow {
  switch (state) {
    case 'healthy':
      return { label: 'BRIDGE', value: 'LIVE', tone: 'green' };
    case 'stale':
    case 'degraded':
      return { label: 'BRIDGE', value: 'STALE', tone: 'amber' };
    case 'offline':
      return { label: 'BRIDGE', value: 'OFFLINE', tone: 'red' };
    default:
      return { label: 'BRIDGE', value: 'UNKNOWN', tone: 'muted' };
  }
}

/** Heartbeat signal value for the ECG row (node-alive signal, mirroring the
 *  existing TRON derivation: healthy→LIVE, stale→STALE, else OFFLINE). */
function heartbeatValue(host: { state: string } | null): string {
  if (!host) return '—';
  if (host.state === 'healthy') return 'LIVE';
  if (host.state === 'stale') return 'STALE';
  return 'OFFLINE';
}

export function getComputeCore(): { hal: ComputeNode; tron: ComputeNode; link: { label: string; sublabel: string; tone: Tone } } {
  const halHost = getHalHost();
  const tronHost = getTronHost();
  const group = getGroupOrchestrator();
  const hostTelemetry = getHalHostTelemetry();

  const halState: ComputeNode['state'] =
    halHost == null ? 'offline'
      : halHost.state === 'healthy' ? 'nominal'
        : halHost.state === 'offline' ? 'offline'
          : 'degraded';

  const halTone: Tone = halState === 'nominal' ? 'green' : halState === 'offline' ? 'red' : 'amber';

  const hal: ComputeNode = {
    name: 'HAL',
    subtitle: 'ORCHESTRATION NODE',
    state: halState,
    stateLabel: halState === 'nominal' ? 'NOMINAL' : halState === 'offline' ? 'OFFLINE' : 'DEGRADED',
    tone: halTone,
    simulated: halHost?.simulated ?? false,
    statusRows: [
      n8nServiceComputeRow('n8n', 'HAL N8N'),
      n8nServiceComputeRow('n8n_secondary', 'LEADGEN N8N'),
      masterRow(group),
      bridgeRow(halHost?.state ?? null),
    ],
    heartbeat: { label: 'HEARTBEAT', value: heartbeatValue(halHost) },
    gauges: [
      {
        label: 'CPU',
        value: hostTelemetry.cpuPercent != null ? `${hostTelemetry.cpuPercent.toFixed(1)}%` : '—',
        percent: hostTelemetry.cpuPercent,
        accent: 'orange',
        freshness: hostTelemetry.freshness,
      },
      {
        label: 'MEMORY',
        value: hostTelemetry.memoryPercent != null ? `${hostTelemetry.memoryPercent.toFixed(1)}%` : '—',
        percent: hostTelemetry.memoryPercent,
        accent: 'cyan',
        freshness: hostTelemetry.freshness,
      },
    ],
  };

  // TRON resolved ONLY from its own bridge node + heartbeat (never HAL data).
  const tronState: ComputeNode['state'] =
    tronHost == null ? 'offline'
      : tronHost.state === 'healthy' ? 'nominal'
        : tronHost.state === 'offline' ? 'offline'
          : 'degraded';

  const tronTone: Tone =
    tronHost == null ? 'muted'
      : tronState === 'nominal' ? 'green'
        : tronState === 'offline' ? 'red'
          : 'amber';

  const tronStateLabel =
    tronHost == null ? 'NOT CONNECTED'
      : tronState === 'nominal' ? 'NOMINAL'
        : tronState === 'offline' ? 'OFFLINE'
          : 'DEGRADED';

  // TRON dial data — resolved ONLY from TRON's own host/status (never HAL).
  const modelCount = tronHost?.ollamaModelCount ?? null;
  const ollamaStatus = tronHost?.ollamaStatus ?? null;

  // TRON's OWN heartbeat freshness — model count and Ollama status are only
  // LIVE while TRON's own heartbeat is fresh. A stale or offline heartbeat can
  // never present OLLAMA LIVE / HEALTHY (retained values become LAST KNOWN).
  const tronFreshness = nodeHeartbeatFreshness(TRON_RUNTIME_NODE_KEY);
  const tronTelemetryLive = tronFreshness === 'live';
  const staleLabel = tronFreshness === 'offline' ? 'LAST KNOWN / OFFLINE' : 'LAST KNOWN / STALE';

  let ollamaValue: string;
  let ollamaStatusLabel: string;
  let ollamaTone: TronDialTone;
  let ollamaLive: boolean;
  switch (ollamaStatus) {
    case 'healthy':
      ollamaValue = 'LIVE';
      ollamaStatusLabel = 'HEALTHY';
      ollamaTone = 'green';
      ollamaLive = true;
      break;
    case 'degraded':
      ollamaValue = 'ALERT';
      ollamaStatusLabel = 'DEGRADED';
      ollamaTone = 'amber';
      ollamaLive = true;
      break;
    case 'unavailable':
      ollamaValue = 'ALERT';
      ollamaStatusLabel = 'UNKNOWN';
      ollamaTone = 'red';
      ollamaLive = true;
      break;
    case 'not_configured':
      ollamaValue = 'N/C';
      ollamaStatusLabel = 'NOT CONFIGURED';
      ollamaTone = 'muted';
      ollamaLive = false;
      break;
    case 'unknown':
      ollamaValue = 'ALERT';
      ollamaStatusLabel = 'UNKNOWN';
      ollamaTone = 'muted';
      ollamaLive = false;
      break;
    default:
      ollamaValue = '—';
      ollamaStatusLabel = 'UNKNOWN';
      ollamaTone = 'muted';
      ollamaLive = false;
  }

  // A retained health reading is only LIVE while TRON's own heartbeat is fresh;
  // otherwise it is honestly labelled LAST KNOWN and never shown as LIVE/HEALTHY.
  const retainedOllamaReading =
    ollamaStatus === 'healthy' || ollamaStatus === 'degraded' || ollamaStatus === 'unavailable';
  if (!tronTelemetryLive && retainedOllamaReading) {
    ollamaLive = false;
    ollamaTone = 'muted';
    ollamaValue = '—';
    ollamaStatusLabel = staleLabel;
  }

  const tron: ComputeNode = {
    name: 'TRON',
    subtitle: 'AI OVERWATCH',
    state: tronState,
    stateLabel: tronStateLabel,
    tone: tronTone,
    simulated: tronHost?.simulated ?? false,
    statusRows: [
      ragRow(),
      overwatchRow(),
      bridgeRow(tronHost?.state ?? null),
    ],
    heartbeat: { label: 'HEARTBEAT', value: heartbeatValue(tronHost) },
    dials: [
      {
        key: 'models',
        label: 'MODELS',
        value: modelCount != null ? String(modelCount) : '—',
        statusLabel:
          modelCount == null ? 'UNKNOWN' : tronTelemetryLive ? 'LOCAL' : staleLabel,
        tone: tronTelemetryLive && modelCount != null ? 'violet' : 'muted',
        live: tronTelemetryLive && modelCount != null,
      },
      {
        key: 'ollama',
        label: 'OLLAMA',
        value: ollamaValue,
        statusLabel: ollamaStatusLabel,
        tone: ollamaTone,
        live: ollamaLive,
      },
    ],
  };

  // DFP relay honesty: both nodes connect independently to DFP Command via
  // outbound bridges. No direct HAL → TRON control channel exists.
  const bothNominal = halState === 'nominal' && tronState === 'nominal';
  const halDown = halState === 'offline';
  const tronDown = tronState === 'offline';

  let linkLabel: string;
  let linkSublabel: string;
  let linkTone: Tone;

  if (bothNominal) {
    linkLabel = 'BOTH CONNECTED';
    linkSublabel = 'VIA DFP COMMAND';
    linkTone = 'green';
  } else if (halDown && tronDown) {
    linkLabel = 'OFFLINE';
    linkSublabel = 'NO RELAY';
    linkTone = 'red';
  } else if (halDown || tronDown) {
    linkLabel = 'PARTIAL CONNECTION';
    linkSublabel = 'VIA DFP COMMAND';
    linkTone = 'amber';
  } else {
    linkLabel = 'RELAY DEGRADED';
    linkSublabel = 'VIA DFP COMMAND';
    linkTone = 'amber';
  }

  return { hal, tron, link: { label: linkLabel, sublabel: linkSublabel, tone: linkTone } };
}

// ---------------------------------------------------------------------------
// AI Systems status (compact diagnostic block beside TRON)
// ---------------------------------------------------------------------------

export type AiSystemKey = 'model_status' | 'vector_db' | 'tools' | 'safety';

export interface AiSystemRow {
  key: AiSystemKey;
  label: string;
  /** Primary status word (OPERATIONAL / CONNECTED / ONLINE / NOMINAL / …). */
  value: string;
  tone: Tone;
  /** Live numeric count for the circular instruments (null → em-dash). */
  count: number | null;
  /** Whether the instrument/row has valid live state (drives glow/pulse). */
  live: boolean;
  /** Short human-readable reason (SAFETY row) — exposed on hover + keyboard focus. */
  detail?: string;
}

export function getAiSystemsStatus(): AiSystemRow[] {
  const tron = getTronHost();
  const vector = getVectorHealth();
  const connections = getSecurityConnections();
  const data = getGroupLiveData();

  // MODEL STATUS — OPERATIONAL / DEGRADED / OFFLINE / UNKNOWN. One explicit
  // source: TRON's own paired Ollama heartbeat (this card is the live Compute
  // Core, so it uses TRON, never a blended HAL/TRON/registry state). A retained
  // reading is only LIVE while TRON's own heartbeat is fresh — a stale/offline
  // heartbeat surfaces UNKNOWN rather than a stale OPERATIONAL claim.
  const tronTelemetryLive = nodeHeartbeatFreshness(TRON_RUNTIME_NODE_KEY) === 'live';
  const tronOllama = tron?.ollamaStatus ?? null;
  let modelValue: string;
  let modelTone: Tone;
  let modelLive: boolean;
  if (!tron || !tronTelemetryLive) {
    modelValue = 'UNKNOWN';
    modelTone = 'muted';
    modelLive = false;
  } else {
    switch (tronOllama) {
      case 'healthy':
        modelValue = 'OPERATIONAL';
        modelTone = 'green';
        modelLive = true;
        break;
      case 'degraded':
        modelValue = 'DEGRADED';
        modelTone = 'amber';
        modelLive = true;
        break;
      case 'offline':
      case 'unavailable':
        modelValue = 'OFFLINE';
        modelTone = 'red';
        modelLive = true;
        break;
      default:
        modelValue = 'UNKNOWN';
        modelTone = 'muted';
        modelLive = false;
    }
  }

  // VECTOR DB — embedding count + INDEXED / EMPTY / UNKNOWN. An embedding count
  // proves indexed data exists, NOT a live database connection (there is no
  // vector-store health check), so CONNECTED is never shown from the count alone.
  const vectorAvailable = data.availability.knowledge;
  const vectorCount = vectorAvailable ? vector.embedded : null;
  let vectorValue: string;
  let vectorTone: Tone;
  if (!vectorAvailable) {
    vectorValue = 'UNKNOWN';
    vectorTone = 'muted';
  } else if (vector.embedded > 0) {
    vectorValue = 'INDEXED';
    vectorTone = 'cyan';
  } else {
    vectorValue = 'EMPTY';
    vectorTone = 'muted';
  }

  // TOOLS — online count + ONLINE / DEGRADED / UNAVAILABLE / UNKNOWN.
  const onlineTools = connections.filter((c) => c.state === 'healthy').length;
  const degradedTools = connections.filter((c) => c.state === 'warning' || c.state === 'degraded').length;
  const unavailableTools = connections.filter((c) => c.state === 'offline').length;
  const toolsAvailable = data.availability.tools;
  const toolsCount = toolsAvailable ? onlineTools : null;
  let toolsValue: string;
  let toolsTone: Tone;
  if (!toolsAvailable) {
    toolsValue = 'UNKNOWN';
    toolsTone = 'muted';
  } else if (onlineTools > 0) {
    toolsValue = 'ONLINE';
    toolsTone = 'green';
  } else if (degradedTools > 0) {
    toolsValue = 'DEGRADED';
    toolsTone = 'amber';
  } else if (unavailableTools > 0) {
    toolsValue = 'UNAVAILABLE';
    toolsTone = 'red';
  } else {
    toolsValue = 'UNKNOWN';
    toolsTone = 'muted';
  }

  // SAFETY — UNKNOWN / NOMINAL / WARNING / ALERT (four honest states, never
  // collapsing a non-critical warning into a red alert).
  const safety = getSafetyAssessment();
  const safetyValue = safety.label;
  const safetyTone: Tone =
    safety.status === 'nominal' ? 'green'
      : safety.status === 'warning' ? 'amber'
        : safety.status === 'alert' ? 'red'
          : 'muted';
  const safetyDetail = safety.detail;

  return [
    { key: 'model_status', label: 'MODEL STATUS', value: modelValue, tone: modelTone, count: null, live: modelLive },
    { key: 'vector_db', label: 'VECTOR DB', value: vectorValue, tone: vectorTone, count: vectorCount, live: vectorAvailable && vector.embedded > 0 },
    { key: 'tools', label: 'TOOLS', value: toolsValue, tone: toolsTone, count: toolsCount, live: toolsAvailable && onlineTools > 0 },
    { key: 'safety', label: 'SAFETY', value: safetyValue, tone: safetyTone, count: null, live: safety.status !== 'unknown', detail: safetyDetail },
  ];
}

// ---------------------------------------------------------------------------
// Live events (bottom strip)
// ---------------------------------------------------------------------------

export type EventProvenance = 'live' | 'simulated';

export interface LiveEventItem {
  id: string;
  time: string;
  site: string;
  text: string;
  tone: Tone;
  sourceType: string;
  provenance: EventProvenance;
}

// Machine action names → readable ticker labels. Unknown actions fall through
// to a safe generic humanisation (never raw JSON or payloads).
const EVENT_LABELS: Record<string, string> = {
  runtime_bridge: 'Runtime bridge heartbeat received',
  simulate_runtime_heartbeat: 'Runtime heartbeat test recorded',
  approval_created: 'Approval created',
  run_completed: 'Agent run completed',
  run_failed: 'Agent run failed',
  site_status_changed: 'Site status changed',
  runtime_rag_ready: 'TRON · RAG ready',
  runtime_rag_degraded: 'TRON · RAG degraded',
  runtime_rag_offline: 'TRON · RAG offline',
  runtime_rag_recovered: 'TRON · RAG recovered',
  runtime_overwatch_active: 'TRON · Overwatch active',
  runtime_overwatch_degraded: 'TRON · Overwatch degraded',
  runtime_overwatch_offline: 'TRON · Overwatch offline',
  runtime_overwatch_recovered: 'TRON · Overwatch recovered',
  runtime_master_active: 'HAL · Master orchestrator active',
  runtime_master_degraded: 'HAL · Master orchestrator degraded',
  runtime_master_offline: 'HAL · Master orchestrator offline',
  runtime_master_recovered: 'HAL · Master orchestrator recovered',
};

function humaniseEvent(action: string | null | undefined): string {
  const raw = (action ?? '').trim();
  if (!raw) return 'Activity recorded';
  if (EVENT_LABELS[raw]) return EVENT_LABELS[raw];
  return raw.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

// Severity colour from BOTH outcome/status and severity. Critical/high must
// never surface as green even when the outcome reads informational.
function eventTone(status: string | null | undefined, severity: string | null | undefined): Tone {
  const sev = (severity ?? '').toLowerCase();
  const s = (status ?? '').toLowerCase();

  if (sev === 'critical' || sev === 'high') return 'red';
  if (['failed', 'blocked', 'error', 'critical', 'rejected', 'offline'].includes(s)) return 'red';
  if (sev === 'warning' || sev === 'medium') return 'amber';
  if (['warning', 'degraded', 'partial'].includes(s)) return 'amber';
  if (['success', 'completed', 'healthy', 'approved', 'resolved', 'ready', 'recovered'].includes(s)) return 'green';
  if (sev === 'info' || sev === 'low' || ['informational', 'info'].includes(s)) return 'cyan';
  return 'muted';
}

/**
 * Recent operational events for the Live Events ticker, deduplicated for
 * display. Reads up to the newest 40 audit events, collapses repeated
 * heartbeats (same site + sourceType + normalised event + status +
 * provenance) to their newest occurrence, and returns up to `limit` unique
 * events. Display-only — no audit record is modified.
 */
export function getLiveEvents(limit = 12): LiveEventItem[] {
  const events = getWallboardActivity(40);
  const seen = new Set<string>();
  const unique: LiveEventItem[] = [];

  for (const e of events) {
    const provenance: EventProvenance = e.event === 'simulate_runtime_heartbeat' ? 'simulated' : 'live';
    const text = humaniseEvent(e.event);
    const normEvent = (e.event ?? '').toLowerCase();
    const key = `${e.site}|${e.sourceType}|${normEvent}|${e.status ?? ''}|${provenance}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({
      id: e.id,
      time: e.timestamp ? e.timestamp.split(' · ').pop() ?? e.timestamp : '—',
      site: e.site,
      text,
      tone: eventTone(e.status, e.severity),
      sourceType: e.sourceType,
      provenance,
    });
    if (unique.length >= limit) break;
  }

  return unique;
}

// ---------------------------------------------------------------------------
// Time / clock helpers
// ---------------------------------------------------------------------------

export function formatWallTime(d: Date): string {
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function formatWallDate(d: Date): string {
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
}

export function timezoneLabel(d: Date): string {
  const parts = d.toTimeString().match(/\(([^)]+)\)|([A-Z]{2,4})$/);
  const tz = parts?.[1] ?? parts?.[2] ?? 'UTC';
  return tz.replace(/\s+/g, ' ');
}