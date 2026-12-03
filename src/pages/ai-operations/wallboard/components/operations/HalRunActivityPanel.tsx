import { useGroupLiveData } from '@/pages/ai-operations/live/groupLiveDataStore';
import { useN8nData } from '@/pages/ai-operations/wallboard/n8nStore';
import { useEffect, useState } from 'react';
import { useRuntimeHealth } from '@/pages/ai-operations/runtime-health/runtimeHealthStore';
import { deriveHalRunActivity } from '@/lib/ai-operations/halRunActivity';

const time = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour12: false }) : '—';

type Activity = ReturnType<typeof deriveHalRunActivity>;
type Freshness = Activity['freshness'];
type RunRowData = Activity['rows'][number];

/** Rows held on screen at once. More than the old two-row page, so the block
 *  reads as a feed rather than a pair of cards. */
const FEED_ROWS = 4;

/** Feed advance cadence (seconds). Slower than the wall page clock so the
 *  stream feels continuous instead of jumpy. */
const FEED_INTERVAL_SECONDS = 6;

/** Short, glanceable age label: seconds under a minute, then minutes, then hours. */
const relativeAge = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
};

const FRESHNESS_TONE: Record<Freshness, string> = {
  fresh: 'text-emerald-300',
  aging: 'text-amber-300',
  stale: 'text-red-400',
  none: 'text-slate-400',
  simulated: 'text-amber-300',
};

const FRESHNESS_DOT: Record<Freshness, string> = {
  fresh: 'bg-emerald-400',
  aging: 'bg-amber-400',
  stale: 'bg-red-400',
  none: 'bg-slate-500',
  simulated: 'bg-amber-400',
};

/** Status → wall colour. Simulated and unknown never look like a real success. */
function statusTone(run: RunRowData): string {
  if (run.simulated || run.status === 'unknown') return '#fbbf24';
  if (run.status === 'running') return '#22d3ee';
  if (['error', 'crashed', 'failed'].includes(run.status)) return '#ef4444';
  if (run.status === 'success') return '#4ade80';
  return '#cbd5e1';
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(query.matches);
    const onChange = () => setReduced(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

/** Continuous stream offset — advances one row per cadence and wraps around,
 *  so the feed never stops and never leaves a gap. Frozen for reduced motion. */
function useStreamOffset(rowCount: number): number {
  const [offset, setOffset] = useState(0);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    setOffset(0);
  }, [rowCount]);

  useEffect(() => {
    if (reduced || rowCount <= FEED_ROWS) return;
    const id = setInterval(() => {
      setOffset((o) => (o + 1) % rowCount);
    }, FEED_INTERVAL_SECONDS * 1000);
    return () => clearInterval(id);
  }, [rowCount, reduced]);

  return rowCount > 0 ? offset % rowCount : 0;
}

export function TelemetryFreshness({ freshness, ageMs, lastTelemetryAt }: {
  freshness: Freshness; ageMs: number | null; lastTelemetryAt: string | null;
}) {
  const label = freshness === 'simulated' ? 'SIM · no live feed'
    : ageMs === null ? 'no telemetry yet'
    : `updated ${relativeAge(ageMs)}`;
  const detail = lastTelemetryAt ? `Newest saved run sample ${time(lastTelemetryAt)} London time` : 'No saved run sample received yet';
  return <span
    className={`inline-flex items-center gap-1 text-[9px] tabular-nums whitespace-nowrap ${FRESHNESS_TONE[freshness] ?? FRESHNESS_TONE.none}`}
    title={detail}
    aria-label={`Telemetry freshness: ${label}`}
  >
    <span className={`inline-flex items-center justify-center w-1.5 h-1.5 rounded-full shrink-0 ${FRESHNESS_DOT[freshness] ?? FRESHNESS_DOT.none}`} aria-hidden="true"></span>
    {label}
  </span>;
}

/** One feed line — two rows of text per run so a run stays scannable without
 *  eating vertical space. Fixed height keeps the stream from jumping. */
function RunFeedRow({ run }: { run: RunRowData }) {
  const siteLabel = run.identity.siteName ?? run.identity.scopeLabel ?? 'Site unassigned';
  const tone = statusTone(run);
  const statusLabel = run.simulated ? 'SIMULATED' : run.status;
  const endText = run.stoppedAt
    ? `→ ${time(run.stoppedAt)}`
    : run.status === 'unknown'
      ? `LAST ${run.lastStatus}`
      : ['new', 'running', 'waiting'].includes(run.status) ? 'IN PROGRESS' : 'END UNKNOWN';
  const duration = run.durationMs === null ? '' : ` · ${(run.durationMs / 1000).toFixed(0)}s`;
  const step = run.taskEvent
    ? `${run.taskCurrent ? 'STEP' : 'LAST STEP'} ${run.taskEvent.phase.replaceAll('_', ' ').toUpperCase()}`
    : '';
  const meta = `${siteLabel} · ${run.identity.label} · Run ${run.id} · ${endText}${duration}`;

  return (
    <article
      className="ow-hal-run ow-hal-row ow-arrive flex flex-col justify-center"
      aria-label={`${run.identity.title}, ${siteLabel}, ${run.instance}, ${statusLabel}`}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="font-mono text-[8.5px] tabular-nums text-slate-500 shrink-0">{time(run.startedAt)}</span>
        <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: tone }} aria-hidden="true" />
        <span className="text-[10px] text-slate-100 truncate flex-1 min-w-0" title={`${run.identity.title} · Workflow ${run.workflowId}`}>
          {run.identity.title}
        </span>
        <strong className="text-[8.5px] uppercase shrink-0 tracking-[0.06em]" style={{ color: tone }}>{statusLabel}</strong>
      </div>
      <p className="text-[8.5px] text-slate-400 truncate mt-[2px]" title={`${meta}${step ? ` · ${step}` : ''} · ${run.instance}`}>
        <span className="text-amber-400">{siteLabel}</span>
        <span>{` · ${run.identity.label} · ${run.instance} · Run ${run.id} · ${endText}${duration}`}</span>
        {step ? <span className="text-cyan-300">{` · ${step}`}</span> : null}
      </p>
    </article>
  );
}

/** Read-only wall view. Names use exact instance-bound registry mappings. */
export default function HalRunActivityPanel() {
  const { latestHeartbeat, bridgeNode } = useRuntimeHealth();
  const group = useGroupLiveData();
  const registry = useN8nData();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  const activity = deriveHalRunActivity(latestHeartbeat?.local_services?.n8n_executions,
    latestHeartbeat?.received_at ?? null, now, latestHeartbeat?.heartbeat_key?.startsWith('SIM-') ?? false, {
      registry: registry.workflows, agents: group.agents, sites: group.sites, environment: bridgeNode?.environment ?? '',
      available: registry.registryAvailability && group.availability.agents && group.availability.sites,
    }, latestHeartbeat?.local_services?.task_activity);
  const offset = useStreamOffset(activity.rows.length);
  return <HalRunActivityView activity={activity} offset={offset} />;
}

export function HalRunActivityView({ activity, offset = 0 }: { activity: Activity; offset?: number }) {
  const rowCount = activity.rows.length;
  const start = rowCount > 0 ? offset % rowCount : 0;
  const visible: RunRowData[] = rowCount <= FEED_ROWS
    ? activity.rows
    : Array.from({ length: FEED_ROWS }, (_, i) => activity.rows[(start + i) % rowCount]);
  const streaming = rowCount > 0;

  return <section className="ow-hal-activity" aria-label="HAL workflow run activity feed">
    <div className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-2 min-w-0">
        <h3 className="text-[11px] font-semibold tracking-wider text-cyan-300 whitespace-nowrap">HAL RUN ACTIVITY</h3>
        <span
          className="inline-flex items-center gap-1 shrink-0 text-[7.5px] font-bold tracking-[0.14em] px-1.5 py-0.5 border rounded-sm whitespace-nowrap"
          style={{
            color: streaming ? '#22d3ee' : '#94a3b8',
            borderColor: streaming ? 'rgba(34, 211, 238, 0.42)' : 'rgba(148, 163, 184, 0.32)',
            background: streaming ? 'rgba(34, 211, 238, 0.08)' : 'transparent',
          }}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${streaming ? 'ow-pulse' : ''}`}
            style={{ background: streaming ? '#22d3ee' : '#64748b' }}
            aria-hidden="true"
          />
          {streaming ? 'STREAMING' : 'IDLE'}
        </span>
      </div>
      <TelemetryFreshness freshness={activity.freshness} ageMs={activity.telemetryAgeMs} lastTelemetryAt={activity.lastTelemetryAt} />
    </div>

    <div className="mt-1 mb-1.5 space-y-0.5">
      {activity.instances.map(source => <div key={source.instance} className="flex justify-between gap-1 text-[9px]">
        <span className="text-slate-400">{source.instance}</span>
        <span className={source.current ? 'text-cyan-300' : 'text-amber-400'}>{source.sample?.mappingState === 'invalid' ? `${source.label} / MAP INVALID` : source.label} · {time(source.sample?.sampledAt ?? null)}</span>
      </div>)}
    </div>

    <div className="ow-hal-stream flex-1 min-h-0">
      {visible.length === 0 ? <p className="text-[10.5px] text-slate-400 leading-relaxed">{activity.complete ? 'No saved executions in the current samples.' : 'Run activity unknown. Awaiting configured, current HAL telemetry.'}</p> : visible.map(run => <RunFeedRow key={run.key} run={run} />)}
    </div>

    <div className="flex justify-between gap-2 mt-2 text-[9px] text-slate-500">
      <span>{`${activity.running} running · ${rowCount} sampled`}{activity.complete ? '' : ' · partial'}</span>
      <span>{rowCount ? `${start + 1}/${rowCount}` : '—'}</span>
    </div>
    <p className="text-[9px] text-slate-500">{activity.tasks.state === 'not_configured' ? 'Step telemetry not configured' : !activity.taskSourceCurrent ? 'Step telemetry unavailable or stale' : activity.tasks.truncated ? 'Reported step sample · partial' : 'Streaming saved workflow samples · London time'}</p>
  </section>;
}