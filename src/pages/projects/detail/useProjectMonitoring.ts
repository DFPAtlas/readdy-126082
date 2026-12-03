// ============================================================================
// DFP COMMAND — PROJECT-SCOPED MONITORING DATA
// ============================================================================
// Loads the selected project's monitoring telemetry from the existing System
// Status tables (already project-scoped by internal_projects.id). Each source
// loads independently so one failing query can never erase another panel's
// data, and a failure is surfaced per source — never rewritten into a
// misleading zero.
//
// Refresh behaviour:
//   • loads immediately on project entry
//   • auto-refreshes every 30s while the tab is visible
//   • refreshes when the tab becomes visible again
//   • never overlaps requests (a manual refresh joins/queues)
//   • late responses for a previous project or after unmount are discarded
//   • READ ONLY — telemetry timestamps are never renewed by a UI refresh
import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import type {
  MonitoredWebsite,
  SupabaseMonitor,
  EdgeFunctionMonitor,
  AgentMonitor,
  WebhookMonitor,
  MonitoringIncident,
  MonitoringAlert,
} from './monitoringTypes';

export const MONITORING_REFRESH_INTERVAL_MS = 30_000;

export type MonitoringSourceKey =
  | 'websites'
  | 'supabase'
  | 'edgeFunctions'
  | 'agents'
  | 'webhooks'
  | 'incidents'
  | 'alerts';

export interface ProjectMonitoringData {
  websites: MonitoredWebsite[];
  supabaseMonitors: SupabaseMonitor[];
  edgeFunctions: EdgeFunctionMonitor[];
  agents: AgentMonitor[];
  webhooks: WebhookMonitor[];
  incidents: MonitoringIncident[];
  alerts: MonitoringAlert[];
  loading: boolean;
  /** True while any request (initial or background) is in flight. */
  refreshing: boolean;
  /** When the last successful read completed (client clock, display only). */
  lastLoadedAt: string | null;
  /** Per-source error message (empty record = all sources loaded). */
  errors: Partial<Record<MonitoringSourceKey, string>>;
  /** Whether the backend is connected at all. */
  configured: boolean;
  refresh: () => void;
}

interface SourceDef {
  key: MonitoringSourceKey;
  run: (projectId: number) => Promise<{ data: unknown; error: string | null }>;
}

const SOURCES: SourceDef[] = [
  {
    key: 'websites',
    run: async (projectId) => {
      const { data, error } = await supabase
        .from('internal_monitored_websites')
        .select('*')
        .eq('project_id', projectId)
        .order('environment');
      return { data: data ?? [], error: error?.message ?? null };
    },
  },
  {
    key: 'supabase',
    run: async (projectId) => {
      const { data, error } = await supabase
        .from('internal_supabase_monitors')
        .select('*')
        .eq('project_id', projectId)
        .order('database_status');
      return { data: data ?? [], error: error?.message ?? null };
    },
  },
  {
    key: 'edgeFunctions',
    run: async (projectId) => {
      const { data, error } = await supabase
        .from('internal_edge_function_monitors')
        .select('*')
        .eq('project_id', projectId)
        .order('status');
      return { data: data ?? [], error: error?.message ?? null };
    },
  },
  {
    key: 'agents',
    run: async (projectId) => {
      const { data, error } = await supabase
        .from('internal_agent_monitors')
        .select('*')
        .eq('project_id', projectId)
        .order('status');
      return { data: data ?? [], error: error?.message ?? null };
    },
  },
  {
    key: 'webhooks',
    run: async (projectId) => {
      const { data, error } = await supabase
        .from('internal_webhook_monitors')
        .select('*')
        .eq('project_id', projectId)
        .order('status');
      return { data: data ?? [], error: error?.message ?? null };
    },
  },
  {
    key: 'incidents',
    run: async (projectId) => {
      const { data, error } = await supabase
        .from('internal_monitoring_incidents')
        .select('*')
        .eq('project_id', projectId)
        .order('created_at', { ascending: false });
      return { data: data ?? [], error: error?.message ?? null };
    },
  },
  {
    key: 'alerts',
    run: async (projectId) => {
      const { data, error } = await supabase
        .from('internal_monitoring_alerts')
        .select('*')
        .eq('project_id', projectId)
        .order('time_detected', { ascending: false });
      return { data: data ?? [], error: error?.message ?? null };
    },
  },
];

const NOT_CONFIGURED_ERRORS: Partial<Record<MonitoringSourceKey, string>> = {
  websites: 'Monitoring data unavailable — backend is not connected.',
  supabase: 'Monitoring data unavailable — backend is not connected.',
  edgeFunctions: 'Monitoring data unavailable — backend is not connected.',
  agents: 'Monitoring data unavailable — backend is not connected.',
  webhooks: 'Monitoring data unavailable — backend is not connected.',
  incidents: 'Monitoring data unavailable — backend is not connected.',
  alerts: 'Monitoring data unavailable — backend is not connected.',
};

export function useProjectMonitoring(projectId: number | undefined): ProjectMonitoringData {
  const [websites, setWebsites] = useState<MonitoredWebsite[]>([]);
  const [supabaseMonitors, setSupabaseMonitors] = useState<SupabaseMonitor[]>([]);
  const [edgeFunctions, setEdgeFunctions] = useState<EdgeFunctionMonitor[]>([]);
  const [agents, setAgents] = useState<AgentMonitor[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookMonitor[]>([]);
  const [incidents, setIncidents] = useState<MonitoringIncident[]>([]);
  const [alerts, setAlerts] = useState<MonitoringAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastLoadedAt, setLastLoadedAt] = useState<string | null>(null);
  const [errors, setErrors] = useState<Partial<Record<MonitoringSourceKey, string>>>({});

  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const queuedRef = useRef<{ projectId: number; background: boolean } | null>(null);
  const projectIdRef = useRef<number | undefined>(projectId);
  projectIdRef.current = projectId;

  const configured = Boolean(
    import.meta.env.VITE_PUBLIC_SUPABASE_URL && import.meta.env.VITE_PUBLIC_SUPABASE_ANON_KEY,
  );

  const reset = useCallback(() => {
    setWebsites([]);
    setSupabaseMonitors([]);
    setEdgeFunctions([]);
    setAgents([]);
    setWebhooks([]);
    setIncidents([]);
    setAlerts([]);
    setErrors({});
    setLastLoadedAt(null);
    setLoading(false);
    setRefreshing(false);
  }, []);

  const applyResults = useCallback(
    (
      results: PromiseSettledResult<{ key: MonitoringSourceKey; data: unknown; error: string | null }>[],
    ) => {
      const nextErrors: Partial<Record<MonitoringSourceKey, string>> = {};
      const setByKey: Record<MonitoringSourceKey, (v: any) => void> = {
        websites: setWebsites,
        supabase: setSupabaseMonitors,
        edgeFunctions: setEdgeFunctions,
        agents: setAgents,
        webhooks: setWebhooks,
        incidents: setIncidents,
        alerts: setAlerts,
      };

      results.forEach((res, idx) => {
        const key = SOURCES[idx].key;
        if (res.status === 'fulfilled') {
          const { data, error } = res.value;
          if (error) {
            // Keep the failure visible; never mask it behind another success.
            nextErrors[key] = error;
            setByKey[key]([]);
          } else {
            setByKey[key](data);
          }
        } else {
          nextErrors[key] = 'Monitoring source unavailable.';
          setByKey[key]([]);
        }
      });

      setErrors(nextErrors);
    },
    [],
  );

  const fetchAll = useCallback(
    async (id: number, background: boolean) => {
      const requestId = ++requestIdRef.current;
      if (!background) setLoading(true);
      setRefreshing(true);

      try {
        const results = await Promise.allSettled(
          SOURCES.map(async (s) => {
            try {
              const { data, error } = await s.run(id);
              return { key: s.key, data, error };
            } catch (err: any) {
              return { key: s.key, data: [], error: err?.message ?? 'Monitoring source unavailable.' };
            }
          }),
        );

        // Discard late responses after project change / unmount.
        if (!mountedRef.current || requestId !== requestIdRef.current) return;

        applyResults(results);
        setLastLoadedAt(new Date().toISOString());
      } finally {
        if (mountedRef.current && requestId === requestIdRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [applyResults],
  );

  const runLoad = useCallback(
    async (id: number, background: boolean) => {
      if (!configured) {
        setErrors(NOT_CONFIGURED_ERRORS);
        setLoading(false);
        setRefreshing(false);
        return;
      }
      if (inFlightRef.current) {
        // No overlapping requests — remember the intent and run afterwards.
        queuedRef.current = { projectId: id, background };
        return;
      }
      inFlightRef.current = true;
      try {
        await fetchAll(id, background);
      } finally {
        inFlightRef.current = false;
        const queued = queuedRef.current;
        queuedRef.current = null;
        if (queued && mountedRef.current && queued.projectId === projectIdRef.current) {
          void runLoad(queued.projectId, queued.background);
        }
      }
    },
    [configured, fetchAll],
  );

  // Mount / unmount bookkeeping — unmount invalidates any in-flight response.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  // Load on entry, and clear immediately when the project changes so the
  // previous project's telemetry is never shown against the new one.
  useEffect(() => {
    requestIdRef.current += 1;
    queuedRef.current = null;

    if (!projectId) {
      reset();
      return;
    }

    setWebsites([]);
    setSupabaseMonitors([]);
    setEdgeFunctions([]);
    setAgents([]);
    setWebhooks([]);
    setIncidents([]);
    setAlerts([]);
    setErrors({});
    setLastLoadedAt(null);
    setLoading(true);

    void runLoad(projectId, false);
  }, [projectId, reset, runLoad]);

  // Auto-refresh while visible + refresh on returning to the tab.
  useEffect(() => {
    if (!projectId) return undefined;

    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      void runLoad(projectId, true);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void runLoad(projectId, true);
      }
    };

    const interval = window.setInterval(tick, MONITORING_REFRESH_INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [projectId, runLoad]);

  const refresh = useCallback(() => {
    const id = projectIdRef.current;
    if (!id) return;
    void runLoad(id, true);
  }, [runLoad]);

  return {
    websites,
    supabaseMonitors,
    edgeFunctions,
    agents,
    webhooks,
    incidents,
    alerts,
    loading,
    refreshing,
    lastLoadedAt,
    errors,
    configured,
    refresh,
  };
}