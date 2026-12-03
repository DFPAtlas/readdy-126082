// ============================================================================
// DFP COMMAND 10 — PROJECT MONITORING / OPERATIONAL HEALTH DASHBOARD
// ============================================================================
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '@/lib/supabase';
import type { Project, SectionKey } from '../types';
import type { ProjectIntegration } from '../infrastructureTypes';
import { configured } from '../infrastructureUtils';
import type { MonitoringAlert } from '../monitoringTypes';
import {
  PROJECT_HEALTH_LABELS,
  PROJECT_HEALTH_STYLES,
  type ComponentState,
} from '../monitoringTypes';
import {
  productionState,
  stagingState,
  runtimeState,
  databaseState,
  databaseHealth,
  databaseHeartbeatAt,
  databaseObservationAt,
  supabaseAreaChecks,
  agentsState,
  edgeFunctionsState,
  webhooksState,
  websiteForEnvironment,
  deriveProjectHealth,
  computeMonitoringSummary,
  normalizeSeverity,
  isActiveStatus,
  buildRecentChecks,
  freshnessLabel,
  CHECK_FRESHNESS_THRESHOLD_MINUTES,
} from '../monitoringUtils';
import { formatRelative, formatDate, absoluteUrl, normalizeHostname } from '../utils';
import type { ProjectMonitoringData } from '../useProjectMonitoring';
import {
  MonitorStateBadge,
  SeverityBadge,
  FreshnessBadge,
  Panel,
  FieldRow,
  EmptyNote,
  SourceUnavailableNote,
  ExternalLink,
  StalenessNote,
} from './MonitoringPanels';
import ConfirmDialog from '@/components/base/ConfirmDialog';

interface MonitoringSectionProps {
  project: Project;
  monitoring: ProjectMonitoringData;
  integration: ProjectIntegration | null;
  onNavigate: (key: SectionKey) => void;
}

export default function MonitoringSection({ project, monitoring, integration, onNavigate }: MonitoringSectionProps) {
  const [incidentTarget, setIncidentTarget] = useState<MonitoringAlert | null>(null);
  const [creatingIncident, setCreatingIncident] = useState(false);
  const [actionNote, setActionNote] = useState('');

  const productionUrlConfigured = configured(integration?.production_url) || configured(project.domain_live);
  const stagingUrlConfigured = configured(integration?.staging_url) || configured(project.domain_staging);
  const supabaseRefConfigured = configured(integration?.supabase_project_ref) || configured(integration?.supabase_project_name);
  const runtimeNodeConfigured = configured(integration?.runtime_node);

  const config = {
    monitoringProvider: integration?.monitoring_provider,
    productionUrl: integration?.production_url ?? project.domain_live,
    stagingUrl: integration?.staging_url ?? project.domain_staging,
    supabaseRef: integration?.supabase_project_ref,
    runtimeNode: integration?.runtime_node,
  };

  const sourceErrors = monitoring.errors;
  const thresholdMinutes = CHECK_FRESHNESS_THRESHOLD_MINUTES;

  const health = deriveProjectHealth({
    websites: monitoring.websites,
    supabaseMonitors: monitoring.supabaseMonitors,
    edgeFunctions: monitoring.edgeFunctions,
    agents: monitoring.agents,
    webhooks: monitoring.webhooks,
    incidents: monitoring.incidents,
    alerts: monitoring.alerts,
    config,
    sourceErrors,
    freshnessThresholdMinutes: thresholdMinutes,
  });

  const summary = computeMonitoringSummary({
    websites: monitoring.websites,
    supabaseMonitors: monitoring.supabaseMonitors,
    edgeFunctions: monitoring.edgeFunctions,
    agents: monitoring.agents,
    webhooks: monitoring.webhooks,
    incidents: monitoring.incidents,
    alerts: monitoring.alerts,
    config,
    sourceErrors,
    freshnessThresholdMinutes: thresholdMinutes,
  });

  const prod = productionState(monitoring.websites, productionUrlConfigured, thresholdMinutes);
  const stage = stagingState(monitoring.websites, stagingUrlConfigured, thresholdMinutes);
  const runtime = runtimeState(runtimeNodeConfigured);
  const backend = databaseState(monitoring.supabaseMonitors[0], thresholdMinutes);
  const ai = agentsState(monitoring.agents, thresholdMinutes);
  const edge = edgeFunctionsState(monitoring.edgeFunctions, thresholdMinutes);
  const webhook = webhooksState(monitoring.webhooks, thresholdMinutes);

  const live = websiteForEnvironment(monitoring.websites, 'live');
  const stagingSite = websiteForEnvironment(monitoring.websites, 'staging');
  const supabaseMonitor = monitoring.supabaseMonitors[0];
  const databaseObs = databaseHealth(supabaseMonitor, thresholdMinutes);
  /** The current observation is dated by the timestamp that matches its outcome:
   *  a failed/slow/check_error attempt is dated by that attempt, never by an
   *  older successful heartbeat. */
  const databaseChecked = databaseObs?.observationAt ?? null;
  const databaseHeartbeat = databaseObs?.lastSuccessAt ?? null;
  const areaChecks = supabaseAreaChecks(supabaseMonitor);

  const activeAlerts = monitoring.alerts.filter((a) => isActiveStatus(a.status));
  const activeIncidents = monitoring.incidents.filter((i) => isActiveStatus(i.status));

  const lastCheck = computeLastCheck(monitoring);

  const recentChecks = buildRecentChecks(
    monitoring.websites,
    monitoring.edgeFunctions,
    monitoring.agents,
    monitoring.supabaseMonitors,
  );

  const notConfigured = health === 'NOT CONFIGURED';

  const handleCreateIncident = async () => {
    if (!incidentTarget || !project) return;
    setCreatingIncident(true);
    setActionNote('');
    try {
      // Duplicate protection — never create a second active incident for the same alert.
      const dup = monitoring.incidents.find(
        (i) => isActiveStatus(i.status) && i.incident_title === incidentTarget.alert_title,
      );
      if (dup) {
        setActionNote('An active incident already exists for this alert.');
        setIncidentTarget(null);
        return;
      }
      const now = new Date().toISOString();
      const { error } = await supabase.from('internal_monitoring_incidents').insert({
        project_id: project.id,
        incident_title: incidentTarget.alert_title,
        incident_type: incidentTarget.alert_type ?? 'operational',
        severity: incidentTarget.severity ?? 'medium',
        status: 'new',
        source_monitor_type: 'alert',
        source_monitor_id: incidentTarget.id,
        first_seen_at: incidentTarget.time_detected ?? now,
        last_seen_at: incidentTarget.time_detected ?? now,
        summary: incidentTarget.notes ?? null,
      });
      if (error) throw error;
      try {
        await supabase.from('internal_activity_log').insert({
          entity_type: 'project',
          entity_id: project.id,
          action: 'Monitoring incident opened',
          description: `Monitoring incident opened from alert "${incidentTarget.alert_title}": ${project.project_name}`,
        });
      } catch {
        // non-critical
      }
      setActionNote('Incident opened.');
      monitoring.refresh();
    } catch (err: any) {
      setActionNote(err.message || 'Failed to open incident.');
    } finally {
      setCreatingIncident(false);
      setIncidentTarget(null);
    }
  };

  const healthNote = healthNoteFor(health, live);

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h3 className="text-base font-heading font-semibold text-foreground-100">Monitoring</h3>
          <p className="text-sm text-foreground-500 mt-1">
            Operational health for {project.project_name} — reachability, runtime, backend and alerts.
          </p>
          <p className="flex items-center gap-1.5 text-[11px] text-foreground-600 mt-2">
            <i className="ri-time-line w-3.5 h-3.5 flex items-center justify-center"></i>
            Auto-refresh every 30s while this tab is visible
            <span className="text-foreground-700">·</span>
            {monitoring.refreshing
              ? 'Refreshing…'
              : monitoring.lastLoadedAt
                ? `Read ${formatRelative(monitoring.lastLoadedAt) ?? 'just now'}`
                : 'Not read yet'}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={monitoring.refresh}
            disabled={!monitoring.configured || monitoring.refreshing}
            className="flex items-center gap-1.5 bg-background-50 border border-background-200/60 hover:border-accent-500/30 text-foreground-300 hover:text-foreground-100 px-4 py-2 rounded-full text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <i
              className={`${monitoring.refreshing ? 'ri-loader-4-line animate-spin' : 'ri-refresh-line'} w-4 h-4 flex items-center justify-center`}
            ></i>
            {monitoring.refreshing ? 'Refreshing…' : 'Refresh Status'}
          </button>
          <Link
            to="/system-status"
            className="flex items-center gap-1.5 bg-accent-500 hover:bg-accent-400 text-background-950 px-4 py-2 rounded-full text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
          >
            <i className="ri-external-link-line w-4 h-4 flex items-center justify-center"></i>
            Open System Status
          </Link>
        </div>
      </div>

      {/* Action feedback */}
      {actionNote && (
        <div className="flex items-center gap-2 bg-background-50 border border-background-200/60 rounded-lg px-4 py-3 text-sm text-foreground-300">
          <i className="ri-information-line w-4 h-4 flex items-center justify-center text-accent-400"></i>
          {actionNote}
        </div>
      )}

      {/* Overall health */}
      <div className={`rounded-lg border p-5 ${PROJECT_HEALTH_STYLES[health].split(' ').slice(1).join(' ')}`}>
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-lg bg-background-50 flex items-center justify-center">
              <i className={`${healthIcon(health)} text-xl text-foreground-300 w-6 h-6 flex items-center justify-center`}></i>
            </div>
            <div>
              <p className="text-[10px] font-label text-foreground-500 uppercase tracking-wide">Overall Health</p>
              <div className="flex items-center gap-2">
                <span className={`text-xl font-heading font-bold ${PROJECT_HEALTH_STYLES[health].split(' ')[1]}`}>
                  {PROJECT_HEALTH_LABELS[health]}
                </span>
                <span className={`inline-block text-[10px] font-label px-2 py-0.5 rounded-full border whitespace-nowrap ${PROJECT_HEALTH_STYLES[health]}`}>
                  {health}
                </span>
              </div>
            </div>
          </div>
          <div className="text-right">
            <p className="text-[10px] font-label text-foreground-500 uppercase tracking-wide">Last Check</p>
            <p className="text-sm text-foreground-200">{lastCheck}</p>
          </div>
        </div>
        <p className="text-sm text-foreground-400 mt-3 leading-relaxed">{healthNote}</p>
        <StalenessNote thresholdMinutes={thresholdMinutes} />
      </div>

      {/* Critical banner */}
      {(health === 'CRITICAL' || health === 'OFFLINE') && (
        <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-red-500/15 flex items-center justify-center shrink-0">
              <i className="ri-alert-fill text-lg text-red-400 w-5 h-5 flex items-center justify-center"></i>
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-heading font-semibold text-red-300">CRITICAL OPERATIONAL ISSUE</p>
              <p className="text-sm text-foreground-300 mt-1">
                {live && (live.status === 'offline' || live.status === 'error')
                  ? 'Production site unreachable'
                  : criticalSummary(activeAlerts, activeIncidents)}
              </p>
              {live && (
                <p className="text-xs text-foreground-500 mt-1">
                  Detected: {formatDate(live.last_checked_at ?? live.updated_at)} · Source: DFP Command
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Summary cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <SummaryCard label="Production" state={prod} />
        <SummaryCard label="Staging" state={stage} />
        <SummaryCard label="Runtime" state={runtime} />
        <SummaryCard label="Database / Backend" state={backend} />
        <SummaryCard label="AI Operations" state={ai} />
        <SummaryCard label="Active Alerts" value={summary.activeAlerts} tone={summary.criticalAlerts > 0 ? 'red' : 'neutral'} />
      </div>

      {/* Production + Staging */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Panel
          title="Production"
          icon="ri-global-line"
          source="DFP Command"
          actions={
            live && absoluteUrl(live.url)
              ? <ExternalLink href={absoluteUrl(live.url)!} label="Open Site" />
              : undefined
          }
        >
          {live ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2 flex-wrap">
                <MonitorStateBadge state={prod} />
                <FreshnessBadge lastCheckedAt={live.last_checked_at} thresholdMinutes={thresholdMinutes} />
                {freshnessLabel(live.last_checked_at, thresholdMinutes) && (
                  <span className="text-[10px] text-foreground-600 whitespace-nowrap">
                    {freshnessLabel(live.last_checked_at, thresholdMinutes)}
                  </span>
                )}
              </div>
              <FieldRow label="Domain" value={live.url} mono />
              <FieldRow label="Check Result" value={live.status} />
              <FieldRow label="HTTP Status" value={live.last_status_code != null ? String(live.last_status_code) : '—'} />
              <FieldRow label="Response Time" value={live.last_response_time_ms != null ? `${live.last_response_time_ms} ms` : '—'} />
              <FieldRow label="SSL" value={live.ssl_status ?? '—'} />
              <FieldRow label="Last Check" value={formatCheckTime(live.last_checked_at)} mono />
              <FieldRow label="Source" value="Website check · internal_monitored_websites" />
            </div>
          ) : productionUrlConfigured ? (
            <EmptyNote text="Production is configured but has no reachability check yet." />
          ) : (
            <EmptyNote text="Production is not monitored." />
          )}
        </Panel>

        <Panel
          title="Staging"
          icon="ri-stack-line"
          source="DFP Command"
          actions={
            stagingSite && absoluteUrl(stagingSite.url)
              ? <ExternalLink href={absoluteUrl(stagingSite.url)!} label="Open Staging" />
              : undefined
          }
        >
          {stagingSite ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2 flex-wrap">
                <MonitorStateBadge state={stage} />
                <FreshnessBadge lastCheckedAt={stagingSite.last_checked_at} thresholdMinutes={thresholdMinutes} />
              </div>
              <FieldRow label="Domain" value={stagingSite.url} mono />
              <FieldRow label="Check Result" value={stagingSite.status} />
              <FieldRow label="HTTP Status" value={stagingSite.last_status_code != null ? String(stagingSite.last_status_code) : '—'} />
              <FieldRow label="Response Time" value={stagingSite.last_response_time_ms != null ? `${stagingSite.last_response_time_ms} ms` : '—'} />
              <FieldRow label="Last Check" value={formatCheckTime(stagingSite.last_checked_at)} mono />
            </div>
          ) : stagingUrlConfigured ? (
            <EmptyNote text="Staging is configured but has no reachability check yet." />
          ) : (
            <EmptyNote text="No staging environment configured. This is not an operational fault." />
          )}
        </Panel>
      </div>

      {/* Runtime + Backend */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Panel title="Runtime" icon="ri-cpu-line" source="Runtime Bridge">
          {runtimeNodeConfigured ? (
            <div className="space-y-3">
              <MonitorStateBadge state={runtime} />
              <FieldRow label="Runtime Node" value={integration?.runtime_node} mono />
              <FieldRow label="Runtime Environment" value={integration?.runtime_environment} />
              <FieldRow label="Active Agents" value={monitoring.agents.length > 0 ? String(monitoring.agents.length) : '—'} />
              <div className="flex items-center gap-2 flex-wrap pt-1">
                <Link
                  to="/ai-operations/runtime-health"
                  className="flex items-center gap-1.5 text-xs font-label text-foreground-400 hover:text-accent-400 bg-background-100 border border-background-200/60 hover:border-accent-500/30 rounded-full px-3 py-1.5 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <i className="ri-pulse-line w-3.5 h-3.5 flex items-center justify-center"></i>
                  Open Runtime Health
                </Link>
              </div>
              <p className="text-xs text-foreground-500 leading-relaxed">
                Runtime heartbeat telemetry is keyed to runtime nodes, not projects. Live heartbeat/CPU/memory is
                available in Runtime Health — no physical server status is inferred from the mapping.
              </p>
            </div>
          ) : (
            <EmptyNote text="Runtime mapping is not configured. No runtime services are started or stopped here." />
          )}
        </Panel>

        <Panel
          title="Database / Backend"
          icon="ri-database-2-line"
          source="Supabase Heartbeat"
          actions={integration?.supabase_dashboard_url ? <ExternalLink href={integration.supabase_dashboard_url} label="Open Supabase" /> : undefined}
        >
          {supabaseMonitor ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2 flex-wrap">
                <MonitorStateBadge state={backend} />
                <FreshnessBadge lastCheckedAt={databaseChecked} thresholdMinutes={thresholdMinutes} />
                <span className="text-[10px] text-foreground-600 whitespace-nowrap">
                  {freshnessLabel(databaseChecked, thresholdMinutes)}
                </span>
              </div>
              <FieldRow label="Project" value={supabaseMonitor.supabase_project_name} />
              <div className="grid grid-cols-2 gap-3">
                <FieldRow label="Heartbeat Result" value={supabaseMonitor.database_status} />
                <FieldRow
                  label="Latency"
                  value={supabaseMonitor.database_latency_ms != null ? `${supabaseMonitor.database_latency_ms} ms` : '—'}
                />
                <FieldRow label="Last Attempt" value={formatCheckTime(databaseObs?.lastAttemptAt)} mono />
                <FieldRow label="Last Success" value={formatCheckTime(databaseObs?.lastSuccessAt)} mono />
                <FieldRow label="Source" value="DB heartbeat · internal_supabase_monitors" />
              </div>
              {databaseObs && databaseObs.evidence === 'last-known' && (
                <p className="text-xs text-orange-400 leading-relaxed">
                  Last known result only — no check has succeeded inside the freshness window, so this is not a
                  verified current outage.
                </p>
              )}
              {databaseObs && databaseObs.status === 'check_error' && (
                <p className="text-xs text-foreground-400 leading-relaxed">
                  The heartbeat check could not complete, so database availability is undetermined — not a confirmed
                  outage and not healthy.
                </p>
              )}
              {supabaseMonitor.database_error_code && (
                <p className="text-xs text-red-400 leading-relaxed">
                  {supabaseMonitor.database_error_code}
                  {supabaseMonitor.database_error_reason ? ` — ${supabaseMonitor.database_error_reason}` : ''}
                </p>
              )}
              <div className="pt-3 border-t border-background-200/60">
                <p className="text-[10px] font-label text-foreground-500 uppercase tracking-wide mb-2">
                  Other backend areas
                </p>
                <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                  {areaChecks.map((area) => (
                    <div key={area.key} className="flex items-center justify-between gap-2 min-w-0">
                      <span className="text-xs text-foreground-400 truncate">{area.label}</span>
                      <span
                        className={`text-[10px] font-label px-1.5 py-0.5 rounded whitespace-nowrap ${
                          area.hasIndependentCheck
                            ? 'bg-background-200/60 text-foreground-300'
                            : 'bg-foreground-500/10 text-foreground-500'
                        }`}
                        title={area.hasIndependentCheck ? 'Covered by the database heartbeat' : 'No independent check'}
                      >
                        {area.hasIndependentCheck ? area.value : `No independent check · ${area.value}`}
                      </span>
                    </div>
                  ))}
                </div>
                <p className="text-[10px] text-foreground-600 mt-2 leading-relaxed">
                  Only the database heartbeat is exercised. Auth, storage, edge functions and realtime are stored
                  values without an independent probe, so they are never asserted verified healthy here.
                </p>
              </div>
            </div>
          ) : supabaseRefConfigured ? (
            <EmptyNote text="Configured — health check not available. Only claim database/auth/storage health when those exact checks exist." />
          ) : (
            <EmptyNote text="No backend is mapped to this project." />
          )}
        </Panel>
      </div>

      {/* AI Operations + Edge/Webhooks */}
      <Panel title="AI Operations" icon="ri-robot-2-line" source="AI Operations">
        {monitoring.agents.length > 0 ? (
          <div className="space-y-4">
            <div className="flex items-center gap-2 flex-wrap">
              <MonitorStateBadge state={ai} />
              <span className="text-xs text-foreground-500">
                {monitoring.agents.filter((a) => a.status === 'healthy' || a.status === 'running').length} /{' '}
                {monitoring.agents.length} agents online
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {monitoring.agents.slice(0, 4).map((a) => (
                <div key={a.id} className="bg-background-100 border border-background-200/60 rounded-lg p-3">
                  <p className="text-xs font-heading font-semibold text-foreground-200 truncate mb-1.5">{a.agent_name}</p>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`text-[10px] font-label px-1.5 py-0.5 rounded capitalize whitespace-nowrap ${agentStatusStyle(a.status)}`}>
                      {a.status}
                    </span>
                    <span className="text-[10px] text-foreground-500 whitespace-nowrap">
                      {a.last_run_at ? formatRelative(a.last_run_at) : 'no run'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <Link
                to="/ai-operations"
                className="flex items-center gap-1.5 text-xs font-label text-foreground-400 hover:text-accent-400 bg-background-100 border border-background-200/60 hover:border-accent-500/30 rounded-full px-3 py-1.5 transition-colors whitespace-nowrap cursor-pointer"
              >
                <i className="ri-arrow-right-line w-3.5 h-3.5 flex items-center justify-center"></i>
                Open AI Operations
              </Link>
            </div>
          </div>
        ) : (
          <EmptyNote text="No project-scoped agents are monitored. AI alerts/incidents are keyed to AI sites — see AI Operations." />
        )}
      </Panel>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Panel title="Edge Functions" icon="ri-function-line" source="DFP Command">
          {monitoring.edgeFunctions.length > 0 ? (
            <div className="space-y-3">
              <MonitorStateBadge state={edge} />
              <div className="divide-y divide-background-200/60">
                {monitoring.edgeFunctions.map((f) => (
                  <div key={f.id} className="py-2 flex items-center justify-between gap-2">
                    <span className="text-sm text-foreground-200 truncate">{f.function_name}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className={`text-[10px] font-label px-1.5 py-0.5 rounded capitalize whitespace-nowrap ${agentStatusStyle(f.status)}`}>{f.status}</span>
                      <span className="text-[10px] text-foreground-500 whitespace-nowrap">{f.last_response_time_ms != null ? `${f.last_response_time_ms}ms` : '—'}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <EmptyNote text="No edge functions are monitored for this project." />
          )}
        </Panel>

        <Panel title="Webhooks" icon="ri-webhook-line" source="DFP Command">
          {monitoring.webhooks.length > 0 ? (
            <div className="space-y-3">
              <MonitorStateBadge state={webhook} />
              <div className="divide-y divide-background-200/60">
                {monitoring.webhooks.map((w) => (
                  <div key={w.id} className="py-2 flex items-center justify-between gap-2">
                    <span className="text-sm text-foreground-200 truncate">{w.webhook_name}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className={`text-[10px] font-label px-1.5 py-0.5 rounded capitalize whitespace-nowrap ${agentStatusStyle(w.status)}`}>{w.status}</span>
                      <span className="text-[10px] text-foreground-500 whitespace-nowrap">{w.failure_count_today} fails today</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <EmptyNote text="No webhooks are monitored for this project." />
          )}
        </Panel>
      </div>

      {/* Active alerts */}
      <Panel title="Active Operational Alerts" icon="ri-alert-line" source={undefined}>
        {monitoring.errors.alerts ? (
          <SourceUnavailableNote text={monitoring.errors.alerts} />
        ) : activeAlerts.length === 0 ? (
          <EmptyNote text="No active alerts." />
        ) : (
          <div className="space-y-2">
            {activeAlerts.map((a) => (
              <div key={a.id} className="bg-background-100 border border-background-200/60 rounded-lg p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-foreground-100 font-medium truncate">{a.alert_title}</p>
                    <p className="text-[11px] text-foreground-500 mt-0.5">
                      {a.source ? `${a.source} · ` : ''}Detected {formatDate(a.time_detected)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
                    <SeverityBadge severity={normalizeSeverity(a.severity)} />
                    <span className="text-[10px] font-label px-1.5 py-0.5 rounded capitalize bg-background-200/60 text-foreground-400 whitespace-nowrap">{a.status}</span>
                    <button
                      type="button"
                      onClick={() => setIncidentTarget(a)}
                      disabled={!monitoring.configured}
                      className="text-[10px] font-label text-accent-400 hover:text-accent-300 bg-accent-500/10 hover:bg-accent-500/15 px-2 py-1 rounded transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Create Incident
                    </button>
                  </div>
                </div>
                {a.notes && <p className="text-xs text-foreground-500 mt-2 leading-relaxed">{a.notes}</p>}
              </div>
            ))}
          </div>
        )}
      </Panel>

      {/* Recent incidents */}
      <Panel title="Recent Incidents" icon="ri-error-warning-line" source={undefined}>
        {monitoring.errors.incidents ? (
          <SourceUnavailableNote text={monitoring.errors.incidents} />
        ) : monitoring.incidents.length === 0 ? (
          <EmptyNote text="No incidents on record for this project." />
        ) : (
          <div className="space-y-2">
            {monitoring.incidents.slice(0, 6).map((i) => (
              <div key={i.id} className="bg-background-100 border border-background-200/60 rounded-lg p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-foreground-100 font-medium truncate">{i.incident_title}</p>
                    <p className="text-[11px] text-foreground-500 mt-0.5">
                      Opened {formatDate(i.first_seen_at)} · {i.source_monitor_type ?? 'unknown source'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
                    <SeverityBadge severity={normalizeSeverity(i.severity)} />
                    <span className={`text-[10px] font-label px-1.5 py-0.5 rounded capitalize whitespace-nowrap ${isActiveStatus(i.status) ? 'bg-red-500/10 text-red-400' : 'bg-emerald-500/10 text-emerald-400'}`}>
                      {i.status}
                    </span>
                  </div>
                </div>
                {i.summary && <p className="text-xs text-foreground-500 mt-2 leading-relaxed">{i.summary}</p>}
              </div>
            ))}
          </div>
        )}
      </Panel>

      {/* Operational dependencies */}
      <Panel title="Operational Dependencies" icon="ri-git-branch-line">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <DependencyRow label="Production" state={prod} />
          <DependencyRow label="Database" state={backend} />
          <DependencyRow label="Runtime" state={runtime} />
          <DependencyRow label="AI" state={ai} />
          <DependencyRow label="DNS" state={configured(integration?.dns_provider) ? 'UNKNOWN' : 'NOT MONITORED'} note={configured(integration?.dns_provider) ? 'No live DNS check' : undefined} />
          <DependencyRow label="Monitoring" state={configured(integration?.monitoring_provider) ? 'UNKNOWN' : 'NOT MONITORED'} note={configured(integration?.monitoring_provider) ? 'Configured' : undefined} />
        </div>
      </Panel>

      {/* Monitoring configuration */}
      <Panel
        title="Monitoring Configuration"
        icon="ri-settings-3-line"
        actions={
          <button
            type="button"
            onClick={() => onNavigate('infrastructure')}
            className="flex items-center gap-1.5 text-xs font-label text-foreground-400 hover:text-accent-400 bg-background-100 border border-background-200/60 hover:border-accent-500/30 rounded-full px-3 py-1.5 transition-colors whitespace-nowrap cursor-pointer"
          >
            <i className="ri-pencil-line w-3.5 h-3.5 flex items-center justify-center"></i>
            Edit Monitoring Mapping
          </button>
        }
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-4 gap-y-3">
          <FieldRow label="Provider" value={integration?.monitoring_provider} />
          <FieldRow label="Target" value={integration?.monitoring_target} mono />
          <FieldRow
            label="Production URL"
            value={normalizeHostname(integration?.production_url ?? project.domain_live) || null}
            mono
          />
          <FieldRow
            label="Staging URL"
            value={normalizeHostname(integration?.staging_url ?? project.domain_staging) || null}
            mono
          />
          <FieldRow label="Runtime Node" value={integration?.runtime_node} mono />
          <FieldRow label="Backend Ref" value={integration?.supabase_project_ref} mono />
        </div>
        {integration?.monitoring_provider && integration.monitoring_provider.toLowerCase().includes('librenms') && (
          <p className="text-xs text-foreground-500 mt-3">
            LibreNMS is configured as the monitoring provider — live telemetry is not integrated into DFP Command.
          </p>
        )}
        {integration?.monitoring_dashboard_url && (
          <div className="mt-3">
            <ExternalLink href={integration.monitoring_dashboard_url} label="Open Monitoring Dashboard" />
          </div>
        )}
      </Panel>

      {/* Recent checks */}
      <Panel title="Recent Checks" icon="ri-time-line">
        {recentChecks.length === 0 ? (
          <EmptyNote text="Historical check data unavailable — only current state is stored." />
        ) : (
          <div className="divide-y divide-background-200/60">
            {recentChecks.map((c) => (
              <div key={c.key} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-foreground-200 truncate">{c.component}</p>
                  <p className="text-[10px] text-foreground-500">
                    {formatCheckTime(c.time)} · {c.source}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`text-[10px] font-label px-1.5 py-0.5 rounded capitalize whitespace-nowrap ${agentStatusStyle(
                      c.result.split(' · ')[0],
                    )}`}
                  >
                    {c.result}
                  </span>
                  {c.durationMs != null && <span className="text-[10px] text-foreground-500 whitespace-nowrap">{c.durationMs}ms</span>}
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>

      {/* Not configured empty state */}
      {notConfigured && monitoring.websites.length === 0 && monitoring.supabaseMonitors.length === 0 && monitoring.agents.length === 0 && (
        <div className="bg-background-50 border border-background-200/60 rounded-lg px-6 py-10 text-center">
          <div className="w-14 h-14 mx-auto mb-4 rounded-full bg-background-200/60 flex items-center justify-center">
            <i className="ri-pulse-line text-2xl text-foreground-500 w-7 h-7 flex items-center justify-center"></i>
          </div>
          <h4 className="text-sm font-heading font-semibold text-foreground-100 mb-1">Monitoring not configured</h4>
          <p className="text-sm text-foreground-500 max-w-md mx-auto mb-5">
            No monitoring source is linked to this project. Map a monitoring provider and target to begin tracking reachability.
          </p>
          <button
            type="button"
            onClick={() => onNavigate('infrastructure')}
            className="bg-accent-500 hover:bg-accent-400 text-background-950 px-4 py-2 rounded-full text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
          >
            Configure Monitoring
          </button>
        </div>
      )}

      {/* Create incident confirm */}
      <ConfirmDialog
        open={incidentTarget != null}
        onClose={() => setIncidentTarget(null)}
        title="Create Incident"
        message={`Open a monitoring incident for "${incidentTarget?.alert_title ?? ''}"? This does not trigger remediation, restart or auto-recovery.`}
        confirmLabel={creatingIncident ? 'Creating...' : 'Create Incident'}
        confirmVariant="danger"
        onConfirm={handleCreateIncident}
        loading={creatingIncident}
      />
    </div>
  );
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function SummaryCard({ label, state, value, tone }: { label: string; state?: ComponentState; value?: number; tone?: 'red' | 'neutral' }) {
  return (
    <div className="bg-background-50 border border-background-200/60 rounded-lg p-4">
      <p className="text-[10px] font-label text-foreground-500 uppercase tracking-wide mb-2 whitespace-nowrap">{label}</p>
      {state != null ? (
        <MonitorStateBadge state={state} />
      ) : (
        <span className={`text-lg font-heading font-bold ${tone === 'red' ? 'text-red-400' : 'text-foreground-50'}`}>{value}</span>
      )}
    </div>
  );
}

function DependencyRow({ label, state, note }: { label: string; state: ComponentState; note?: string }) {
  return (
    <div className="bg-background-100 border border-background-200/60 rounded-lg p-3">
      <p className="text-[10px] font-label text-foreground-500 uppercase tracking-wide mb-1.5 whitespace-nowrap">{label}</p>
      <MonitorStateBadge state={state} />
      {note && <p className="text-[10px] text-foreground-500 mt-1.5 whitespace-nowrap">{note}</p>}
    </div>
  );
}

function computeLastCheck(monitoring: ProjectMonitoringData): string {
  const times: string[] = [];
  for (const w of monitoring.websites) if (w.last_checked_at) times.push(w.last_checked_at);
  for (const s of monitoring.supabaseMonitors) {
    const attempt = databaseObservationAt(s);
    if (attempt) times.push(attempt);
    const success = databaseHeartbeatAt(s);
    if (success) times.push(success);
  }
  for (const f of monitoring.edgeFunctions) if (f.last_success_at) times.push(f.last_success_at);
  for (const a of monitoring.agents) if (a.last_run_at) times.push(a.last_run_at);
  if (times.length === 0) return 'Never';
  const latest = times.map((t) => new Date(t).getTime()).reduce((m, t) => Math.max(m, t), 0);
  return formatRelative(new Date(latest).toISOString()) ?? formatDate(new Date(latest).toISOString());
}

function formatCheckTime(value: string | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  });
}

function agentStatusStyle(status: string): string {
  const map: Record<string, string> = {
    online: 'bg-emerald-500/10 text-emerald-400',
    healthy: 'bg-emerald-500/10 text-emerald-400',
    running: 'bg-emerald-500/10 text-emerald-400',
    slow: 'bg-amber-500/10 text-amber-400',
    warning: 'bg-amber-500/10 text-amber-400',
    offline: 'bg-red-500/10 text-red-400',
    error: 'bg-red-500/10 text-red-400',
    failed: 'bg-red-500/10 text-red-400',
    unknown: 'bg-foreground-500/10 text-foreground-400',
    paused: 'bg-foreground-500/10 text-foreground-400',
  };
  return map[status] ?? map.unknown;
}

function healthIcon(health: string): string {
  switch (health) {
    case 'HEALTHY':
      return 'ri-check-double-line';
    case 'DEGRADED':
      return 'ri-alert-line';
    case 'CRITICAL':
    case 'OFFLINE':
      return 'ri-alert-fill';
    case 'NOT CONFIGURED':
      return 'ri-pulse-line';
    default:
      return 'ri-question-line';
  }
}

function healthNoteFor(health: string, live: ReturnType<typeof websiteForEnvironment>): string {
  switch (health) {
    case 'HEALTHY':
      return 'All monitored components report current, successful telemetry with no active critical or high operational alerts.';
    case 'DEGRADED':
      return 'One or more monitored components are impaired, stale, warning, or a high-severity alert exists.';
    case 'CRITICAL':
      return 'A critical operational condition exists — a critical alert, incident or backend failure requires attention.';
    case 'OFFLINE':
      return 'A required production service is confirmed offline.';
    case 'NOT CONFIGURED':
      return 'No monitoring mapping exists for this project yet.';
    default:
      return live
        ? 'Monitoring is configured but the current state could not be determined from available telemetry.'
        : 'Monitoring is configured but no live check has been recorded yet.';
  }
}

function criticalSummary(
  activeAlerts: MonitoringAlert[],
  activeIncidents: { incident_title: string; severity: string; status: string }[],
): string {
  const crit = activeAlerts.find((a) => normalizeSeverity(a.severity) === 'CRITICAL');
  if (crit) return crit.alert_title;
  const critInc = activeIncidents.find((i) => normalizeSeverity(i.severity) === 'CRITICAL');
  if (critInc) return critInc.incident_title;
  return 'A critical operational condition exists.';
}