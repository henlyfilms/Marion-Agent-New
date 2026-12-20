import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ReleaseBuildStatus, UpdateStatus } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { releaseBuildView } from "../packages/ui/src/features/settings/release-build-view";
import { startReleaseBuildWatcher } from "../src/main/github-release-build";
import {
  createReleaseReadyNoticeStore,
  createReleaseReadyNotifier,
  RELEASE_READY_NOTICE_FILE,
} from "../src/main/release-ready-notifier";

const OUT = resolve(import.meta.dirname, "../.marion-build/release-build-tracking-e2e");
const RUNS = "https://github.com/henlyfilms/Marion-Agent-New/actions/runs";
const NOW = Date.parse("2026-12-01T15:00:00Z");
const root = await mkdtemp(join(tmpdir(), "marion-release-build-"));
const noticeFile = join(root, RELEASE_READY_NOTICE_FILE);
const checks: string[] = [];

function run(id: number, status: string, conclusion: string | null, created: string, updated = created) {
  return {
    id,
    name: "Release",
    status,
    conclusion,
    html_url: `${RUNS}/${id}`,
    created_at: created,
    run_started_at: created,
    updated_at: updated,
    display_title: `Release ${id}`,
  };
}

const history = [
  run(10, "completed", "success", "2026-12-01T10:00:00Z", "2026-12-01T10:20:00Z"),
  run(9, "completed", "success", "2026-12-01T08:00:00Z", "2026-12-01T08:24:00Z"),
];

function body(...runs: ReturnType<typeof run>[]): string {
  return JSON.stringify({ total_count: runs.length, workflow_runs: [...runs, ...history] });
}

async function watch(steps: readonly string[]) {
  let call = 0;
  const changes: Array<ReleaseBuildStatus | null> = [];
  const completed: ReleaseBuildStatus[] = [];
  let settle: () => void = () => undefined;
  const settled = new Promise<void>((resolveSettled) => {
    settle = resolveSettled;
  });
  const stop = startReleaseBuildWatcher({
    now: () => NOW,
    pollActiveMs: 1,
    pollIdleMs: 1,
    fetchImpl: async () => {
      const step = steps[Math.min(call, steps.length - 1)];
      call += 1;
      if (call > steps.length + 1) settle();
      return step === "offline" ? new Response("unavailable", { status: 503 }) : new Response(step, { status: 200 });
    },
    onChange: (build) => changes.push(build),
    onCompleted: (build) => completed.push(build),
  });
  await settled;
  stop();
  return { changes, completed };
}

const baseStatus: UpdateStatus = {
  phase: "up-to-date",
  currentVersion: "0.82.0",
  availableVersion: null,
  progress: null,
  checkedAt: "2026-12-01T14:00:00Z",
  message: null,
  errorCode: null,
};

async function openNotifier(shown: string[], notifications = { enabled: true }) {
  const store = createReleaseReadyNoticeStore(noticeFile);
  await Effect.runPromise(store.load());
  const show = (version: string) => {
    if (!notifications.enabled) return false;
    shown.push(version);
    return true;
  };
  return { store, notify: createReleaseReadyNotifier({ store, show }) };
}

try {
  const success = await watch([
    body(run(40, "queued", null, "2026-12-01T14:58:00Z")),
    body(run(40, "in_progress", null, "2026-12-01T14:58:00Z")),
    body(run(40, "completed", "success", "2026-12-01T14:58:00Z", "2026-12-01T14:59:40Z")),
  ]);
  assert.deepEqual(
    success.changes.map((change) => change?.status),
    ["queued", "building", "ready"],
  );
  assert.equal(success.changes[1]?.etaAt, "2026-12-01T15:20:00.000Z");
  assert.equal(success.completed.length, 1);
  checks.push("queued -> building (ETA from recent runs) -> ready, one update check");

  const canceled = await watch([
    body(run(50, "in_progress", null, "2026-12-01T14:58:00Z")),
    body(run(50, "completed", "cancelled", "2026-12-01T14:58:00Z", "2026-12-01T14:59:00Z")),
  ]);
  assert.deepEqual(
    canceled.changes.map((change) => change?.status),
    ["building", "canceled"],
  );
  assert.equal(canceled.completed.length, 0);
  checks.push("a canceled run shows canceled, not failed, and asks for no update check");

  const superseded = await watch([
    body(run(60, "in_progress", null, "2026-12-01T14:40:00Z")),
    body(
      run(61, "completed", "cancelled", "2026-12-01T14:55:00Z", "2026-12-01T14:55:30Z"),
      run(60, "completed", "cancelled", "2026-12-01T14:40:00Z", "2026-12-01T14:55:00Z"),
    ),
  ]);
  assert.deepEqual(
    superseded.changes.map((change) => change?.status),
    ["building", "superseded"],
  );
  assert.equal(superseded.completed.length, 0);
  checks.push("a run that a newer push cancels shows superseded");

  const failed = await watch([
    body(run(70, "in_progress", null, "2026-12-01T14:50:00Z")),
    body(run(70, "completed", "failure", "2026-12-01T14:50:00Z", "2026-12-01T14:58:00Z")),
  ]);
  assert.deepEqual(
    failed.changes.map((change) => change?.status),
    ["building", "failed"],
  );
  checks.push("a failed run shows failed");

  const offline = await watch([body(run(80, "in_progress", null, "2026-12-01T14:50:00Z")), "offline"]);
  assert.deepEqual(
    offline.changes.map((change) => change?.status),
    ["building", "unavailable"],
  );
  const idleOffline = await watch(["offline"]);
  assert.deepEqual(idleOffline.changes, []);
  checks.push("GitHub errors show unavailable only while a build was tracked");

  const ready = success.changes[2];
  assert.ok(ready);
  assert.equal(
    releaseBuildView({ ...baseStatus, phase: "checking", releaseBuild: ready })?.title,
    "settings.updates.releaseBuild.readyTitle",
  );
  assert.equal(
    releaseBuildView({ ...baseStatus, phase: "available", availableVersion: "0.82.1", releaseBuild: ready })?.title,
    "settings.updates.releaseBuild.installableTitle",
  );
  assert.equal(releaseBuildView({ ...baseStatus, checkedAt: "2026-12-01T15:01:00Z", releaseBuild: ready }), null);
  const failure = failed.changes[1];
  const cancellation = canceled.changes[1];
  assert.ok(failure);
  assert.ok(cancellation);
  assert.equal(releaseBuildView({ ...baseStatus, releaseBuild: failure })?.tone, "danger");
  assert.equal(releaseBuildView({ ...baseStatus, releaseBuild: cancellation })?.tone, "neutral");
  checks.push("Settings shows ready to install only for an installable version and hides an installed build");

  const shown: string[] = [];
  const first = await openNotifier(shown);
  await Promise.all([
    first.notify({ ...baseStatus, phase: "checking" }),
    first.notify({ ...baseStatus, phase: "available", availableVersion: "0.82.1" }),
    first.notify({ ...baseStatus, phase: "downloading", availableVersion: "0.82.1", progress: 40 }),
    first.notify({ ...baseStatus, phase: "ready", availableVersion: "0.82.1", progress: 100 }),
    first.notify({ ...baseStatus, phase: "ready", availableVersion: "0.82.1", progress: 100 }),
  ]);
  assert.deepEqual(shown, ["0.82.1"]);
  checks.push("one ready notice for one installable version");

  const restarted = await openNotifier(shown);
  await restarted.notify({ ...baseStatus, phase: "ready", availableVersion: "0.82.1", progress: 100 });
  assert.deepEqual(shown, ["0.82.1"]);
  checks.push("no repeat notice after a restart");

  await restarted.notify({ ...baseStatus, phase: "available", availableVersion: "0.82.0" });
  await restarted.notify({ ...baseStatus, phase: "available", availableVersion: "0.82.2" });
  assert.deepEqual(shown, ["0.82.1", "0.82.2"]);
  checks.push("a newer version gets its own single notice; the running version never does");

  const notifications = { enabled: false };
  const muted = await openNotifier(shown, notifications);
  await muted.notify({ ...baseStatus, phase: "ready", availableVersion: "0.82.3", progress: 100 });
  assert.deepEqual(shown, ["0.82.1", "0.82.2"]);
  notifications.enabled = true;
  await muted.notify({ ...baseStatus, phase: "ready", availableVersion: "0.82.3", progress: 100 });
  assert.deepEqual(shown, ["0.82.1", "0.82.2", "0.82.3"]);
  checks.push("a notice that notifications blocked is shown once they are on again");

  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), JSON.stringify({ passed: true, checks }, null, 2));
  process.stdout.write(`PASS ${checks.length} checks\n`);
} finally {
  await rm(root, { recursive: true, force: true });
}
