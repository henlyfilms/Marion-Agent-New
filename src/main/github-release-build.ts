import type { ReleaseBuildStatus } from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";

const DEFAULT_OWNER = "henlyfilms";
const DEFAULT_REPO = "Marion-Agent-New";
const DEFAULT_WORKFLOW = "release.yml";
const DEFAULT_TIMEOUT_MS = 6_000;
const IDLE_POLL_MS = 60_000;
const ACTIVE_POLL_MS = 15_000;

export type ReleaseBuildFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface ReleaseBuildFetchOptions {
  readonly owner?: string | undefined;
  readonly repo?: string | undefined;
  readonly workflow?: string | undefined;
  readonly fetchImpl?: ReleaseBuildFetch | undefined;
  readonly timeoutMs?: number | undefined;
}

export function parseActiveReleaseBuild(payload: unknown): ReleaseBuildStatus | null {
  if (!isDynamicRecord(payload) || !Array.isArray(payload.workflow_runs)) return null;
  for (const run of payload.workflow_runs) {
    if (!isDynamicRecord(run)) continue;
    const status = run.status;
    if (status !== "queued" && status !== "in_progress") continue;
    const url = isString(run.html_url) ? run.html_url.trim() : "";
    if (!url.startsWith("https://")) continue;
    const startedAt =
      (isString(run.run_started_at) && run.run_started_at) ||
      (isString(run.created_at) && run.created_at) ||
      new Date().toISOString();
    const rawTitle = isString(run.display_title)
      ? run.display_title.trim()
      : isDynamicRecord(run.head_commit) && isString(run.head_commit.message)
        ? (run.head_commit.message.split(/\r?\n/u)[0]?.trim() ?? "")
        : "";
    return {
      status,
      url,
      startedAt,
      commitTitle: rawTitle ? rawTitle.slice(0, 120) : null,
    };
  }
  return null;
}

export async function fetchActiveReleaseBuild(
  options: ReleaseBuildFetchOptions = {},
): Promise<ReleaseBuildStatus | null> {
  const owner = options.owner ?? DEFAULT_OWNER;
  const repo = options.repo ?? DEFAULT_REPO;
  const workflow = options.workflow ?? DEFAULT_WORKFLOW;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const endpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflow)}/runs?branch=main&per_page=3`;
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
    return parseActiveReleaseBuild(body);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface ReleaseBuildWatcherOptions extends ReleaseBuildFetchOptions {
  readonly onChange: (build: ReleaseBuildStatus | null) => void;
  readonly onCompleted?: (() => void) | undefined;
  readonly pollIdleMs?: number | undefined;
  readonly pollActiveMs?: number | undefined;
}

function sameReleaseBuild(left: ReleaseBuildStatus | null, right: ReleaseBuildStatus | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.status === right.status &&
    left.url === right.url &&
    left.startedAt === right.startedAt &&
    left.commitTitle === right.commitTitle
  );
}

export function startReleaseBuildWatcher(options: ReleaseBuildWatcherOptions): () => void {
  const idleMs = options.pollIdleMs ?? IDLE_POLL_MS;
  const activeMs = options.pollActiveMs ?? ACTIVE_POLL_MS;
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
    const current = await fetchActiveReleaseBuild(options);
    if (stopped) return;
    const wasActive = previous !== null;
    if (!sameReleaseBuild(previous, current)) {
      previous = current;
      options.onChange(current);
      if (wasActive && current === null) {
        options.onCompleted?.();
      }
    }
    schedule(current ? activeMs : idleMs);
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
