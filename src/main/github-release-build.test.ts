import type { ReleaseBuildStatus } from "@marion/contracts/ipc";
import { describe, expect, it, vi } from "vitest";
import { fetchActiveReleaseBuild, parseActiveReleaseBuild, startReleaseBuildWatcher } from "./github-release-build";

describe("github-release-build", () => {
  it("extracts an active in_progress or queued GitHub Actions release build", () => {
    const parsed = parseActiveReleaseBuild({
      workflow_runs: [
        {
          status: "completed",
          conclusion: "success",
          html_url: "https://github.com/henlyfilms/Marion-Agent-New/actions/runs/1",
          created_at: "2026-11-30T20:00:00Z",
          display_title: "Old release",
        },
        {
          status: "in_progress",
          html_url: "https://github.com/henlyfilms/Marion-Agent-New/actions/runs/2",
          run_started_at: "2026-11-30T21:20:00Z",
          display_title: "Fix Gemini usage & offline queue (#9)",
        },
      ],
    });
    expect(parsed).toEqual({
      status: "in_progress",
      url: "https://github.com/henlyfilms/Marion-Agent-New/actions/runs/2",
      startedAt: "2026-11-30T21:20:00Z",
      commitTitle: "Fix Gemini usage & offline queue (#9)",
    });
  });

  it("returns null when no build is active or when GitHub returns an error", async () => {
    expect(
      parseActiveReleaseBuild({ workflow_runs: [{ status: "completed", html_url: "https://github.com/x" }] }),
    ).toBeNull();
    const failedFetch = vi.fn(async () => new Response("rate limited", { status: 403 }));
    expect(await fetchActiveReleaseBuild({ fetchImpl: failedFetch })).toBeNull();
  });

  it("notifies onChange when a build starts and triggers onCompleted when it finishes", async () => {
    let call = 0;
    const fetchImpl = vi.fn(async () => {
      call += 1;
      const runs =
        call === 1
          ? [
              {
                status: "in_progress",
                html_url: "https://github.com/henlyfilms/Marion-Agent-New/actions/runs/42",
                run_started_at: "2026-11-30T21:25:00Z",
                display_title: "Ship v0.81.6",
              },
            ]
          : [
              {
                status: "completed",
                conclusion: "success",
                html_url: "https://github.com/henlyfilms/Marion-Agent-New/actions/runs/42",
                run_started_at: "2026-11-30T21:25:00Z",
                display_title: "Ship v0.81.6",
              },
            ];
      return new Response(JSON.stringify({ workflow_runs: runs }), { status: 200 });
    });

    const changes: Array<ReleaseBuildStatus | null> = [];
    let completed = 0;
    const stop = startReleaseBuildWatcher({
      fetchImpl,
      pollIdleMs: 10,
      pollActiveMs: 10,
      onChange: (build) => changes.push(build),
      onCompleted: () => {
        completed += 1;
      },
    });

    await vi.waitFor(() => {
      expect(completed).toBe(1);
    });
    stop();

    expect(changes[0]?.status).toBe("in_progress");
    expect(changes[1]).toBeNull();
  });
});
