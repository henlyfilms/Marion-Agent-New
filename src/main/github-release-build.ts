import type { ReleaseBuildState, ReleaseBuildStatus } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";

const DEFAULT_OWNER = "henlyfilms";
const DEFAULT_REPO = "Marion-Agent-New";
const DEFAULT_WORKFLOW = "release.yml";
const DEFAULT_TIMEOUT_MS = 6_000;
const IDLE_POLL_MS = 60_000;
const ACTIVE_POLL_MS = 15_000;
const RUNS_PER_PAGE = 10;
const ETA_SAMPLE_SIZE = 5;
const TERMINAL_VISIBLE_MS = 24 * 60 * 60 * 1000;
const QUEUED_RUN_STATES = new Set(["queued", "waiting", "requested", "pending"]);
const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure", "action_required", "stale"]);

export type ReleaseBuildFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ReleaseBuildFetchOptions {
  readonly owner?: string | undefined;
  readonly repo?: string | undefined;
  readonly workflow?: string | undefined;
  readonly fetchImpl?: ReleaseBuildFetch | undefined;
  readonly timeoutMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

interface ReleaseRun {
  readonly id: string;
  readonly url: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly createdAt: number;
  readonly startedAt: string;
  readonly updatedAt: string | null;
  readonly commitTitle: string | null;
}

function timestamp(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function runTitle(run: DynamicRecord): string | null {
  const rawTitle = isString(run.display_title)
    ? run.display_title.trim()
    : isDynamicRecord(run.head_commit) && isString(run.head_commit.message)
      ? (run.head_commit.message.split(/\r?\n/u)[0]?.trim() ?? "")
      : "";
  return rawTitle ? rawTitle.slice(0, 120) : null;
}

function readRun(run: unknown, now: number): ReleaseRun | null {
  if (!isDynamicRecord(run) || !isString(run.status)) return null;
  const url = isString(run.html_url) ? run.html_url.trim() : "";
  if (!url.startsWith("https://")) return null;
  const createdAt = isString(run.created_at) ? run.created_at : null;
  const startedAt = (isString(run.run_started_at) && run.run_started_at) || createdAt || new Date(now).toISOString();
  const id = typeof run.id === "number" || isString(run.id) ? String(run.id) : url;
  return {
    id,
    url,
    status: run.status,
    conclusion: isString(run.conclusion) ? run.conclusion : null,
    createdAt: timestamp(createdAt) ?? timestamp(startedAt) ?? now,
    startedAt,
    updatedAt: isString(run.updated_at) ? run.updated_at : null,
    commitTitle: runTitle(run),
  };
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1 ? upper : Math.round(((sorted[middle - 1] ?? upper) + upper) / 2);
}

export function expectedReleaseBuildDurationMs(runs: readonly ReleaseRun[]): number | null {
  const durations: number[] = [];
  for (const run of runs) {
    if (durations.length >= ETA_SAMPLE_SIZE) break;
    if (run.status !== "completed" || run.conclusion !== "success") continue;
    const started = timestamp(run.startedAt);
    const finished = timestamp(run.updatedAt);
    if (started === null || finished === null || finished <= started) continue;
    durations.push(finished - started);
  }
  return median(durations);
}

function runState(run: ReleaseRun, newerRunExists: boolean): ReleaseBuildState | null {
  if (QUEUED_RUN_STATES.has(run.status)) return "queued";
  if (run.status === "in_progress") return "building";
  if (run.status !== "completed") return null;
  if (run.conclusion === "success") return "ready";
  if (run.conclusion === "cancelled") return newerRunExists ? "superseded" : "canceled";
  if (run.conclusion === "skipped" || run.conclusion === "neutral") return null;
  if (run.conclusion !== null && FAILED_CONCLUSIONS.has(run.conclusion)) return "failed";
  return null;
}

export function parseReleaseBuild(payload: unknown, now: number = Date.now()): ReleaseBuildStatus | null {
  if (!isDynamicRecord(payload) || !Array.isArray(payload.workflow_runs)) return null;
  const runs = payload.workflow_runs
    .map((run) => readRun(run, now))
    .filter((run): run is ReleaseRun => run !== null)
    .sort((left, right) => right.createdAt - left.createdAt);
  const latest = runs[0];
  if (!latest) return null;
  const state = runState(latest, false);
  if (state === null) return null;
  const active = state === "queued" || state === "building";
  const completedAt = active ? null : latest.updatedAt;
  const completedTime = timestamp(completedAt);
  if (!active && (completedTime === null || now - completedTime > TERMINAL_VISIBLE_MS)) return null;
  const expectedMs = active ? expectedReleaseBuildDurationMs(runs.slice(1)) : null;
  const started = timestamp(latest.startedAt);
  const etaAt = expectedMs !== null && started !== null ? new Date(started + expectedMs).toISOString() : null;
  return {
    status: state,
    runId: latest.id,
    url: latest.url,
    startedAt: latest.startedAt,
    commitTitle: latest.commitTitle,
    completedAt,
    etaAt,
  };
}

export function classifyTrackedRun(
  payload: unknown,
  runId: string,
  now: number = Date.now(),
): ReleaseBuildState | null {
  if (!isDynamicRecord(payload) || !Array.isArray(payload.workflow_runs)) return null;
  const runs = payload.workflow_runs.map((run) => readRun(run, now)).filter((run): run is ReleaseRun => run !== null);
  const tracked = runs.find((run) => run.id === runId);
  if (!tracked) return null;
  return runState(
    tracked,
    runs.some((run) => run.createdAt > tracked.createdAt),
  );
}

export async function fetchReleaseBuildPayload(options: ReleaseBuildFetchOptions = {}): Promise<unknown | null> {
  const owner = options.owner ?? DEFAULT_OWNER;
  const repo = options.repo ?? DEFAULT_REPO;
  const workflow = options.workflow ?? DEFAULT_WORKFLOW;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const endpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflow)}/runs?branch=main&per_page=${RUNS_PER_PAGE}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(endpoint, {
      signal: controller.signal,
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "Marion-Agent",
      },
    });
    if (!response.ok) return null;
    const body = await response.json();
    return isDynamicRecord(body) && Array.isArray(body.workflow_runs) ? body : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface ReleaseBuildWatcherOptions extends ReleaseBuildFetchOptions {
  readonly onChange: (build: ReleaseBuildStatus | null) => void;
  readonly onCompleted?: ((build: ReleaseBuildStatus) => void) | undefined;
  readonly pollIdleMs?: number | undefined;
  readonly pollActiveMs?: number | undefined;
}

function sameReleaseBuild(left: ReleaseBuildStatus | null, right: ReleaseBuildStatus | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.status === right.status &&
    left.runId === right.runId &&
    left.url === right.url &&
    left.startedAt === right.startedAt &&
    left.commitTitle === right.commitTitle &&
    left.completedAt === right.completedAt &&
    left.etaAt === right.etaAt
  );
}

function isActiveBuild(build: ReleaseBuildStatus | null): boolean {
  return build?.status === "queued" || build?.status === "building";
}

export function nextReleaseBuild(
  previous: ReleaseBuildStatus | null,
  payload: unknown | null,
  now: number,
): ReleaseBuildStatus | null {
  if (payload === null) {
    if (previous !== null && (isActiveBuild(previous) || previous.status === "unavailable")) {
      return { ...previous, status: "unavailable", completedAt: null, etaAt: null };
    }
    return null;
  }
  const current = parseReleaseBuild(payload, now);
  if (previous !== null && isActiveBuild(previous) && current?.runId !== previous.runId) {
    const trackedState = classifyTrackedRun(payload, previous.runId, now);
    if (trackedState === "superseded" && !isActiveBuild(current)) {
      return { ...previous, status: "superseded", completedAt: new Date(now).toISOString(), etaAt: null };
    }
  }
  if (previous?.status === "superseded" && current?.status === "canceled") return previous;
  return current;
}

export function startReleaseBuildWatcher(options: ReleaseBuildWatcherOptions): () => void {
  const idleMs = options.pollIdleMs ?? IDLE_POLL_MS;
  const activeMs = options.pollActiveMs ?? ACTIVE_POLL_MS;
  const now = options.now ?? Date.now;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let previous: ReleaseBuildStatus | null = null;

  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => {
      void poll();
    }, delayMs);
  };

  const poll = async (): Promise<void> => {
    if (stopped) return;
    const payload = await fetchReleaseBuildPayload(options);
    if (stopped) return;
    const current = nextReleaseBuild(previous, payload, now());
    if (!sameReleaseBuild(previous, current)) {
      const wasActive = isActiveBuild(previous);
      previous = current;
      options.onChange(current);
      if (wasActive && current?.status === "ready") {
        options.onCompleted?.(current);
      }
    }
    schedule(isActiveBuild(current) ? activeMs : idleMs);
  };

  void poll();

  return () => {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
}
