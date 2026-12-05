import type { ReleaseBuildStatus } from "@marion/contracts/ipc";
import { describe, expect, it, vi } from "vitest";
import {
  fetchReleaseBuildPayload,
  nextReleaseBuild,
  parseReleaseBuild,
  startReleaseBuildWatcher,
} from "./github-release-build";

const RUNS = "https://github.com/henlyfilms/Marion-Agent-New/actions/runs";
const NOW = Date.parse("2026-12-01T15:00:00Z");

interface RunInput {
  id: number;
  status: string;
  conclusion?: string | null;
  created: string;
  started?: string;
  updated?: string;
  title?: string;
}

function run(input: RunInput) {
  return {
    id: input.id,
    name: "Release",
    run_attempt: 1,
    event: "push",
    head_branch: "main",
    status: input.status,
    conclusion: input.conclusion ?? null,
    html_url: `${RUNS}/${input.id}`,
    created_at: input.created,
    run_started_at: input.started ?? input.created,
    updated_at: input.updated ?? input.created,
    display_title: input.title ?? `Release ${input.id}`,
  };
}

const history = [
  run({
    id: 10,
    status: "completed",
    conclusion: "success",
    created: "2026-12-01T10:00:00Z",
    updated: "2026-12-01T10:20:00Z",
  }),
  run({
    id: 9,
    status: "completed",
    conclusion: "success",
    created: "2026-12-01T08:00:00Z",
    updated: "2026-12-01T08:24:00Z",
  }),
  run({
    id: 8,
    status: "completed",
    conclusion: "cancelled",
    created: "2026-12-01T07:00:00Z",
    updated: "2026-12-01T07:02:00Z",
  }),
  run({
    id: 7,
    status: "completed",
    conclusion: "success",
    created: "2026-12-01T06:00:00Z",
    updated: "2026-12-01T06:22:00Z",
  }),
];

function payload(...runs: ReturnType<typeof run>[]) {
  return { total_count: runs.length, workflow_runs: runs };
}

describe("github-release-build", () => {
  it("reports a building run with an ETA from the median of recent successful runs", () => {
    const build = parseReleaseBuild(
      payload(
        run({ id: 11, status: "in_progress", created: "2026-12-01T14:50:00Z", title: "Fix usage (#9)" }),
        ...history,
      ),
      NOW,
    );
    expect(build).toEqual({
      status: "building",
      runId: "11",
      url: `${RUNS}/11`,
      startedAt: "2026-12-01T14:50:00Z",
      commitTitle: "Fix usage (#9)",
      completedAt: null,
      etaAt: "2026-12-01T15:12:00.000Z",
    });
  });

  it("reports queued runs and leaves the ETA empty without successful history", () => {
    const build = parseReleaseBuild(payload(run({ id: 3, status: "queued", created: "2026-12-01T14:59:00Z" })), NOW);
    expect(build?.status).toBe("queued");
    expect(build?.etaAt).toBeNull();
  });

  it("maps finished runs to ready, failed and canceled, and hides old or skipped runs", () => {
    const finished = (conclusion: string, updated = "2026-12-01T14:40:00Z") =>
      parseReleaseBuild(
        payload(run({ id: 12, status: "completed", conclusion, created: "2026-12-01T14:00:00Z", updated }), ...history),
        NOW,
      );
    expect(finished("success")).toMatchObject({ status: "ready", completedAt: "2026-12-01T14:40:00Z", etaAt: null });
    expect(finished("failure")?.status).toBe("failed");
    expect(finished("timed_out")?.status).toBe("failed");
    expect(finished("cancelled")?.status).toBe("canceled");
    expect(finished("skipped")).toBeNull();
    expect(finished("success", "2026-11-29T14:40:00Z")).toBeNull();
  });

  it("marks a tracked run as superseded when a newer push cancels it, and never as failed", () => {
    const tracked = parseReleaseBuild(
      payload(run({ id: 20, status: "in_progress", created: "2026-12-01T14:30:00Z" }), ...history),
      NOW,
    );
    const replaced = payload(
      run({
        id: 21,
        status: "completed",
        conclusion: "cancelled",
        created: "2026-12-01T14:55:00Z",
        updated: "2026-12-01T14:56:00Z",
      }),
      run({
        id: 20,
        status: "completed",
        conclusion: "cancelled",
        created: "2026-12-01T14:30:00Z",
        updated: "2026-12-01T14:55:00Z",
      }),
      ...history,
    );
    expect(nextReleaseBuild(tracked, replaced, NOW)).toMatchObject({ status: "superseded", runId: "20" });

    const followed = payload(
      run({ id: 22, status: "in_progress", created: "2026-12-01T14:56:00Z" }),
      run({
        id: 20,
        status: "completed",
        conclusion: "cancelled",
        created: "2026-12-01T14:30:00Z",
        updated: "2026-12-01T14:56:00Z",
      }),
      ...history,
    );
    expect(nextReleaseBuild(tracked, followed, NOW)).toMatchObject({ status: "building", runId: "22" });
  });

  it("reports unavailable only while it tracked an active build", async () => {
    const failedFetch = vi.fn(async () => new Response("rate limited", { status: 403 }));
    expect(await fetchReleaseBuildPayload({ fetchImpl: failedFetch })).toBeNull();
    expect(nextReleaseBuild(null, null, NOW)).toBeNull();
    const active = parseReleaseBuild(
      payload(run({ id: 30, status: "in_progress", created: "2026-12-01T14:50:00Z" }), ...history),
      NOW,
    );
    expect(nextReleaseBuild(active, null, NOW)).toMatchObject({ status: "unavailable", runId: "30", etaAt: null });
  });

  it("walks queued, building and ready, and asks for an update check once", async () => {
    const steps = [
      payload(run({ id: 40, status: "queued", created: "2026-12-01T14:58:00Z" }), ...history),
      payload(run({ id: 40, status: "in_progress", created: "2026-12-01T14:58:00Z" }), ...history),
      payload(
        run({
          id: 40,
          status: "completed",
          conclusion: "success",
          created: "2026-12-01T14:58:00Z",
          updated: "2026-12-01T14:59:30Z",
        }),
        ...history,
      ),
    ];
    let call = 0;
    const fetchImpl = vi.fn(async () => {
      const body = steps[Math.min(call, steps.length - 1)];
      call += 1;
      return new Response(JSON.stringify(body), { status: 200 });
    });
    const changes: Array<ReleaseBuildStatus | null> = [];
    const completed: ReleaseBuildStatus[] = [];
    const stop = startReleaseBuildWatcher({
      fetchImpl,
      now: () => NOW,
      pollIdleMs: 5,
      pollActiveMs: 5,
      onChange: (build) => changes.push(build),
      onCompleted: (build) => completed.push(build),
    });
    await vi.waitFor(() => {
      expect(call).toBeGreaterThanOrEqual(5);
    });
    stop();
    expect(changes.map((change) => change?.status)).toEqual(["queued", "building", "ready"]);
    expect(completed).toHaveLength(1);
  });

  it("does not ask for an update check when a build is canceled", async () => {
    const steps = [
      payload(run({ id: 50, status: "in_progress", created: "2026-12-01T14:58:00Z" }), ...history),
      payload(
        run({
          id: 50,
          status: "completed",
          conclusion: "cancelled",
          created: "2026-12-01T14:58:00Z",
          updated: "2026-12-01T14:59:00Z",
        }),
        ...history,
      ),
    ];
    let call = 0;
    const fetchImpl = vi.fn(async () => {
      const body = steps[Math.min(call, steps.length - 1)];
      call += 1;
      return new Response(JSON.stringify(body), { status: 200 });
    });
    const changes: Array<ReleaseBuildStatus | null> = [];
    let completed = 0;
    const stop = startReleaseBuildWatcher({
      fetchImpl,
      now: () => NOW,
      pollIdleMs: 5,
      pollActiveMs: 5,
      onChange: (build) => changes.push(build),
      onCompleted: () => {
        completed += 1;
      },
    });
    await vi.waitFor(() => {
      expect(call).toBeGreaterThanOrEqual(4);
    });
    stop();
    expect(changes.map((change) => change?.status)).toEqual(["building", "canceled"]);
    expect(completed).toBe(0);
  });
});
