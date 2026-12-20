import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Effect, Schema } from "effect";
import {
  type BuilderClock,
  type BuilderThreadOutcome,
  BuilderThreadRuns,
  type ForeignBuilderRun,
} from "../src/main/marion-code/builder-thread-runs";
import type {
  MarionCodeHostOptions,
  MarionCodeThreadListener,
  MarionCodeThreads,
} from "../src/main/marion-code/marion-code-client";
import {
  decodeStreamItem,
  type MarionCodeRun,
  type MarionCodeTurnItem,
} from "../src/main/marion-code/marion-code-wire";

const OUT = resolve(import.meta.dirname, "../.marion-build/builder-watchdog-e2e");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const STALL_MS = 20 * MINUTE;
const THREAD = "thread:one";

class TestClock implements BuilderClock {
  #now = 1_000_000;
  readonly #timers = new Set<{ at: number; every: number | null; run: () => void }>();

  now(): number {
    return this.#now;
  }

  every(ms: number, run: () => void): () => void {
    return this.#add({ at: this.#now + ms, every: ms, run });
  }

  after(ms: number, run: () => void): () => void {
    return this.#add({ at: this.#now + ms, every: null, run });
  }

  async advance(ms: number): Promise<void> {
    const end = this.#now + ms;
    for (;;) {
      const next = [...this.#timers].sort((left, right) => left.at - right.at)[0];
      if (!next || next.at > end) break;
      this.#now = Math.max(this.#now, next.at);
      if (next.every === null) this.#timers.delete(next);
      else next.at = this.#now + next.every;
      next.run();
      await settle();
    }
    this.#now = end;
    await settle();
  }

  async sleepMac(ms: number): Promise<void> {
    this.#now += ms;
    await this.advance(0);
  }

  #add(timer: { at: number; every: number | null; run: () => void }): () => void {
    this.#timers.add(timer);
    return () => this.#timers.delete(timer);
  }
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((done) => setImmediate(done));
}

const EMPTY_SNAPSHOT = {
  sequence: 0,
  thread: { id: THREAD },
  runs: [],
  attempts: [],
  messages: [],
  turnItems: [],
  runtimeRequests: [],
  providerThreads: [],
  providerTurns: [],
};

class TestThreads implements MarionCodeThreads {
  readonly listeners = new Set<MarionCodeThreadListener>();
  readonly messages: string[] = [];
  readonly interrupted: string[] = [];
  readonly startedQueued: string[] = [];
  readonly hostOptions: MarionCodeHostOptions[] = [];
  stopped = 0;
  holdSnapshot = false;

  ensureProject = () => Effect.succeed("project:one");
  threadRunStatuses = () => Effect.succeed([]);
  threadExists = (threadId: string) => Effect.succeed(threadId === THREAD);
  launchThread = () => Effect.succeed({ threadId: THREAD, snapshot: EMPTY_SNAPSHOT, notApplied: [] });
  dispatchMessage = (input: { messageId: string }) =>
    Effect.sync(() => {
      this.messages.push(input.messageId);
    });
  interruptRun = (_threadId: string, runId: string) =>
    Effect.sync(() => {
      this.interrupted.push(runId);
    });
  cancelQueuedRun = this.interruptRun;
  startQueuedRun = (_threadId: string, runId: string) =>
    Effect.sync(() => {
      this.startedQueued.push(runId);
    });
  stopThread = () =>
    Effect.sync(() => {
      this.stopped += 1;
    });
  setRuntimeMode = () => Effect.void;
  setHostOptions = (_threadId: string, hostOptions: MarionCodeHostOptions) =>
    Effect.sync(() => {
      this.hostOptions.push(hostOptions);
      return [];
    });
  respondToRequest = () => Effect.void;
  transcript = () => Effect.succeed([]);

  subscribeThread(_threadId: string, listener: MarionCodeThreadListener): { close(): void } {
    this.listeners.add(listener);
    queueMicrotask(() => {
      listener.connection?.("connected");
      if (!this.holdSnapshot) this.snapshot();
    });
    return { close: () => this.listeners.delete(listener) };
  }

  snapshot(runs: MarionCodeRun[] = [], turnItems: MarionCodeTurnItem[] = []): void {
    for (const listener of [...this.listeners])
      listener.item({
        kind: "snapshot",
        snapshot: { ...EMPTY_SNAPSHOT, runs, turnItems },
      });
  }

  run(run: MarionCodeRun): void {
    for (const listener of [...this.listeners])
      listener.item({ kind: "event", event: { type: "run", sequence: 0, run } });
  }

  item(item: MarionCodeTurnItem): void {
    for (const listener of [...this.listeners])
      listener.item({ kind: "event", event: { type: "turn-item", sequence: 0, item } });
  }

  connection(state: "connected" | "lost"): void {
    for (const listener of [...this.listeners]) listener.connection?.(state);
  }

  end(detail: string): void {
    for (const listener of [...this.listeners]) listener.ended?.(detail);
  }
}

interface Scene {
  clock: TestClock;
  threads: TestThreads;
  runs: BuilderThreadRuns;
  messageId: string;
  outcome: () => BuilderThreadOutcome | null;
  error: () => unknown;
  waiting: () => string | null;
}

function run(id: string, status: string, overrides: Partial<MarionCodeRun> = {}): MarionCodeRun {
  return {
    id,
    threadId: THREAD,
    ordinal: 1,
    status,
    userMessageId: "message:owner",
    startedAt: "2026-12-16T00:00:00.000Z",
    ...overrides,
  };
}

function cutItem(runId: string): MarionCodeTurnItem {
  return {
    id: `turn-item:run:${runId}:signal:server-recovery`,
    runId,
    type: "system_notice",
    status: "completed",
    message: "The server restarted.",
  };
}

async function scene(shutdown?: AbortSignal): Promise<Scene> {
  const clock = new TestClock();
  const threads = new TestThreads();
  const runs = new BuilderThreadRuns(threads, clock);
  let outcome: BuilderThreadOutcome | null = null;
  let error: unknown = null;
  let waiting: string | null = null;
  Effect.runPromise(
    runs.run({
      runId: "aaaaaaaaaaaaaaaa",
      folder: "/tmp/none",
      title: "Test",
      prompt: "Test",
      newThreadPrompt: "Test",
      threadId: THREAD,
      modelSelection: { instanceId: "codex", model: "gpt" },
      runtimeMode: "full-access",
      worktree: null,
      hostOptions: { compactionWindowTokens: 200_000 },
      threadReady: () => {},
      shutdown,
      signal: new AbortController().signal,
      stallTimeoutMs: STALL_MS,
      progress: (usage) => {
        waiting = usage.waitingForOwner ?? null;
      },
    }),
  ).then(
    (value) => {
      outcome = value;
    },
    (failure: unknown) => {
      error = failure;
    },
  );
  await settle();
  const messageId = threads.messages[0];
  if (!messageId) throw new Error("The run sent no message.");
  threads.run(run("run:1", "running", { userMessageId: messageId }));
  await settle();
  return {
    clock,
    threads,
    runs,
    messageId,
    outcome: () => outcome,
    error: () => error,
    waiting: () => waiting,
  };
}

const steps: { name: string; ok: boolean; detail: string }[] = [];

async function step(name: string, body: () => Promise<string>): Promise<void> {
  let ok = true;
  let detail: string;
  try {
    detail = await body();
  } catch (error) {
    ok = false;
    detail = error instanceof Error ? error.message : String(error);
  }
  steps.push({ name, ok, detail });
  process.stdout.write(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}\n`);
}

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

for (const separate of [false, true]) {
  const delivery = separate ? "separate" : "combined";
  await step(`Live Marion Code text deltas finish the reply and the mirrored item in ${delivery} frames`, async () => {
    const fixture = resolve(import.meta.dirname, "../marion-code/apps/server/scripts/builder-stream-fixture.ts");
    const frames = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.Unknown)))(
      execFileSync("bun", ["--no-env-file", fixture, delivery], { encoding: "utf8" }),
    );
    const test = await scene();
    let deltas = 0;
    for (const frame of frames) {
      const item = decodeStreamItem(frame);
      if (item?.kind !== "event") throw new Error("Expected only live events.");
      if (item.event.type === "text-delta") deltas++;
      for (const listener of test.threads.listeners) listener.item(item);
    }
    test.threads.run(run("run:1", "completed", { userMessageId: test.messageId }));
    await settle();
    const result = test.outcome();
    const activity = result?.usage?.activity?.find((item) => item.id === "item");
    expect(deltas === (separate ? 6 : 3), `Unexpected number of ${delivery} updates.`);
    expect(result?.text === "This reply 🔵 is complete.", "Incomplete Builder reply.");
    expect(activity?.status === "done" && activity.detail === result?.text, "Mirrored item did not finish.");
    return `received ${deltas} deltas, including an empty final chunk, without a new snapshot`;
  });
}

await step("A 2 hour sleep does not end a healthy run", async () => {
  const test = await scene();
  await test.clock.advance(5 * MINUTE);
  await test.clock.sleepMac(2 * HOUR);
  await test.clock.advance(10 * MINUTE);
  expect(test.outcome() === null && test.threads.interrupted.length === 0, "The run ended.");
  test.threads.run(run("run:1", "completed", { userMessageId: test.messageId }));
  await settle();
  expect(test.outcome()?.status === "completed", `status ${test.outcome()?.status}`);
  return "the run worked 5 minutes, slept 2 hours, worked 10 minutes and completed";
});

await step("A silent run still ends after the limit of awake time", async () => {
  const test = await scene();
  await test.clock.advance(15 * MINUTE);
  await test.clock.sleepMac(2 * HOUR);
  await test.clock.advance(4 * MINUTE);
  expect(test.threads.interrupted.length === 0, "The run was interrupted too early.");
  await test.clock.advance(2 * MINUTE);
  expect(test.threads.interrupted.join() === "run:1", `interrupted ${test.threads.interrupted.join()}`);
  test.threads.run(run("run:1", "interrupted", { userMessageId: test.messageId }));
  await settle();
  expect(test.outcome()?.status === "stalled", `status ${test.outcome()?.status}`);
  return `interrupted after ${Math.round((test.outcome()?.silentMs ?? 0) / MINUTE)} awake minutes`;
});

await step("A run that waits for the owner is not stopped, and a lost server is still noticed", async () => {
  const test = await scene();
  test.threads.item({
    id: "item:question",
    runId: "run:1",
    type: "approval_request",
    status: "waiting",
    requestId: "request:1",
    prompt: "Can I delete the build folder?",
  });
  await test.clock.advance(30 * HOUR);
  expect(test.outcome() === null && test.threads.interrupted.length === 0, "The wait for the owner ended.");
  expect(test.waiting() !== null, "The card does not show the question.");
  test.threads.connection("lost");
  await test.clock.advance(4 * MINUTE);
  expect(test.outcome() === null, "The run ended too early.");
  await test.clock.advance(2 * MINUTE);
  const outcome = test.outcome();
  expect(outcome?.status === "failed", `status ${outcome?.status}`);
  return `waited 30 hours, then failed 5 minutes after the server was lost: ${outcome?.error}`;
});

await step("A server that gave up ends the run at once", async () => {
  const test = await scene();
  test.threads.connection("lost");
  await test.clock.advance(MINUTE);
  test.threads.end("Marion Code stopped too many times.");
  await settle();
  const outcome = test.outcome();
  expect(outcome?.status === "failed", `status ${outcome?.status}`);
  expect(outcome?.error?.includes("stopped too many times") === true, `error ${outcome?.error}`);
  return outcome?.error ?? "";
});

await step("A run follows its continuation after a restart and gives one result", async () => {
  const test = await scene();
  const foreign: ForeignBuilderRun[] = [];
  const watcher = test.runs.watch(THREAD, 0, (ended) => foreign.push(ended));
  await settle();
  const cut = run("run:1", "cancelled", { userMessageId: test.messageId });
  test.threads.connection("lost");
  await test.clock.advance(20_000);
  test.threads.connection("connected");
  test.threads.snapshot([cut], [cutItem("run:1")]);
  await test.clock.advance(10_000);
  expect(test.outcome() === null, "The cut run ended the Builder.");
  const next = run("run:2", "running", {
    ordinal: 2,
    userMessageId: "message:restart-continuation:run:1",
    restartContinuationOfRunId: "run:1",
  });
  test.threads.run(next);
  await test.clock.advance(MINUTE);
  expect(test.outcome() === null, "The continuation was not followed.");
  test.threads.run({ ...next, status: "completed" });
  await settle();
  expect(test.outcome()?.status === "completed", `status ${test.outcome()?.status}`);
  expect(test.threads.messages.length === 1, `${test.threads.messages.length} messages were sent.`);
  expect(foreign.length === 0, "The continuation was reported a second time as an owner run.");
  test.threads.run(run("run:3", "completed", { ordinal: 3 }));
  await settle();
  expect(foreign.length === 1, `${foreign.length} owner runs reported.`);
  watcher.close();
  return "one message, one result, and only the owner's own run was reported by the watcher";
});

await step("A cut run with no continuation ends with a truthful error", async () => {
  const test = await scene();
  test.threads.connection("lost");
  test.threads.connection("connected");
  test.threads.snapshot([run("run:1", "cancelled", { userMessageId: test.messageId })], [cutItem("run:1")]);
  await test.clock.advance(50_000);
  expect(test.outcome() === null, "The run ended too early.");
  await test.clock.advance(30_000);
  const outcome = test.outcome();
  expect(outcome?.status === "failed" && outcome.cutByRestart === true, `status ${outcome?.status}`);
  return outcome?.error ?? "";
});

await step("A message that the server lost before it started is sent again", async () => {
  const test = await scene();
  test.threads.connection("lost");
  test.threads.connection("connected");
  test.threads.snapshot(
    [run("run:1", "cancelled", { userMessageId: test.messageId, startedAt: null })],
    [cutItem("run:1")],
  );
  await settle();
  const second = test.threads.messages[1];
  expect(test.threads.messages.length === 2 && second !== test.messageId, "The message was not sent again.");
  test.threads.run(run("run:2", "completed", { ordinal: 2, userMessageId: second ?? "" }));
  await settle();
  expect(test.outcome()?.status === "completed", `status ${test.outcome()?.status}`);
  return "sent once more with a new id, then completed";
});

await step("A held queued run is started once after a restart", async () => {
  const test = await scene();
  test.threads.connection("lost");
  test.threads.connection("connected");
  const held = run("run:1", "queued", { userMessageId: test.messageId, queueHeld: true });
  test.threads.snapshot([held]);
  await settle();
  test.threads.run(held);
  await test.clock.advance(MINUTE);
  expect(test.threads.startedQueued.join() === "run:1", `started ${test.threads.startedQueued.join()}`);
  return "started once";
});

await step("Aborting before the initial snapshot never dispatches a resumed turn", async () => {
  const threads = new TestThreads();
  threads.holdSnapshot = true;
  const controller = new AbortController();
  const runs = new BuilderThreadRuns(threads, new TestClock());
  const outcome = Effect.runPromise(
    runs.run({
      runId: "aaaaaaaaaaaaaaaa",
      folder: "/tmp/none",
      title: "Test",
      prompt: "Test",
      newThreadPrompt: "Test",
      threadId: THREAD,
      modelSelection: { instanceId: "codex", model: "gpt" },
      runtimeMode: "full-access",
      worktree: null,
      hostOptions: { compactionWindowTokens: 200_000 },
      threadReady: () => {},
      signal: controller.signal,
      stallTimeoutMs: STALL_MS,
      progress: () => {},
    }),
  );
  await settle();
  expect(threads.listeners.size === 1, "The initial subscription was not ready.");
  controller.abort();
  threads.snapshot();
  expect((await outcome).status === "stopped", "Aborted run did not settle.");
  expect(threads.listeners.size === 0 && threads.messages.length === 0, "Sent a message after abort.");
  expect(threads.interrupted.length === 0 && threads.stopped === 0, "An undispatched run interrupted another run.");
  return "No message and no interrupt";
});

await step("Only failed error items count and both usage limit discriminators work", async () => {
  for (const field of ["class", "kind"]) {
    const test = await scene();
    test.threads.snapshot(
      [run("run:1", "failed", { userMessageId: test.messageId })],
      [
        {
          id: "failed",
          runId: "run:1",
          type: "error",
          status: "failed",
          failure: { message: "quota", [field]: "usage_limit" },
        },
        { id: "recovered", runId: "run:1", type: "error", status: "completed", failure: { message: "recovered" } },
      ],
    );
    await settle();
    const result = test.outcome();
    expect(result?.error === "quota" && result.usageLimited === true, "The recovered retry masked a quota failure.");
  }
  return "Handled class and kind";
});

await step("Closing the host detaches without interrupting the run", async () => {
  const shutdown = new AbortController();
  const test = await scene(shutdown.signal);
  shutdown.abort();
  await settle();
  expect(test.outcome()?.status === "stopped" && test.threads.listeners.size === 0, "The subscription remained open.");
  await test.clock.advance(2 * MINUTE);
  await settle();
  expect(test.threads.interrupted.length === 0 && test.threads.stopped === 0, "Shutdown stopped the actual thread.");
  return "Detached without any stop command";
});

await step("A resumed thread gets the host options before the message", async () => {
  const test = await scene();
  expect(test.threads.hostOptions[0]?.compactionWindowTokens === 200_000, "No host options reached the thread.");
  return "compactionWindowTokens 200000";
});

await step("Following a run that is not in the thread gives no result", async () => {
  const threads = new TestThreads();
  const runs = new BuilderThreadRuns(threads, new TestClock());
  const follow = (threadId: string) =>
    Effect.runPromise(
      runs.follow({
        runId: "bbbbbbbbbbbbbbbb",
        threadId,
        signal: new AbortController().signal,
        stallTimeoutMs: STALL_MS,
        progress: () => {},
      }),
    );
  expect((await follow("thread:gone")) === null, "A lost thread gave a result.");
  expect((await follow(THREAD)) === null, "A missing run gave a result.");
  expect(threads.messages.length === 0, "Following a run sent a message.");
  return "no result and no message";
});

mkdirSync(OUT, { recursive: true });
const ok = steps.every((entry) => entry.ok);
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ ok, steps }, null, 2)}\n`);
process.stdout.write(`${steps.filter((entry) => entry.ok).length}/${steps.length} steps passed.\n`);
process.exit(ok ? 0 : 1);
