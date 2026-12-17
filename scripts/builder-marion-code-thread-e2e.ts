import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Effect, Option, Schema } from "effect";
import type { CoderRecovery, CoderRunStart, CoderRunUsage } from "../src/backend/agent/personal-tools";
import { ToolOperationFailed } from "../src/backend/agent/tool-operation";
import type { CoderRelayOptions } from "../src/main/coder-relay";
import {
  BuilderProviderInstances,
  builderSavedKeyEnvironment,
} from "../src/main/marion-code/builder-provider-instances";
import { isTerminalRunStatus, type MarionCodeRun } from "../src/main/marion-code/marion-code-wire";
import { checkOllamaServer, ollamaServerAddress } from "../src/main/marion-code/ollama-server";
import { runBuilder, startBuilderThreadHarness, waitUntil } from "./builder-thread-fakes/harness";
import {
  type FakeOllamaChat,
  type FakeOllamaReply,
  fakeOllamaToolResults,
  startFakeOllamaServer,
} from "./builder-thread-fakes/ollama";

const OUT = resolve(import.meta.dirname, "../.marion-build/builder-marion-code-thread-e2e");

interface Step {
  name: string;
  ok: boolean;
  detail: string;
}

const steps: Step[] = [];

const decodeClaudeSettings = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)) })),
);

async function step(name: string, body: () => Promise<string>): Promise<void> {
  try {
    const detail = await body();
    steps.push({ name, ok: true, detail });
    process.stdout.write(`PASS ${name}: ${detail}\n`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    steps.push({ name, ok: false, detail });
    process.stdout.write(`FAIL ${name}: ${detail}\n`);
  }
}

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

const ollama = await startFakeOllamaServer();
const harness = await startBuilderThreadHarness("builder-thread-e2e", ollama.address);

function activeRun(threadId: string, timeoutMs = 30_000): Promise<MarionCodeRun> {
  const client = harness.secondClient();
  return new Promise((resolveRun, reject) => {
    const runs = new Map<string, MarionCodeRun>();
    const timer = setTimeout(() => {
      subscription.close();
      reject(new Error("No active run in the thread."));
    }, timeoutMs);
    const check = () => {
      const active = [...runs.values()].find((run) => run.status === "running");
      if (!active) return;
      clearTimeout(timer);
      subscription.close();
      resolveRun(active);
    };
    const subscription = client.subscribeThread(threadId, {
      item: (item) => {
        if (item.kind === "snapshot") for (const run of item.snapshot.runs) runs.set(run.id, run);
        else if (item.event.type === "run") runs.set(item.event.run.id, item.event.run);
        check();
      },
    });
  });
}

function threadRuns(threadId: string): Promise<MarionCodeRun[]> {
  const client = harness.secondClient();
  return new Promise((resolveRuns, reject) => {
    const timer = setTimeout(() => {
      subscription.close();
      reject(new Error("No thread snapshot."));
    }, 20_000);
    const subscription = client.subscribeThread(threadId, {
      item: (item) => {
        if (item.kind !== "snapshot") return;
        clearTimeout(timer);
        subscription.close();
        resolveRuns([...item.snapshot.runs]);
      },
    });
  });
}

function openRequest(threadId: string): Promise<string> {
  return new Promise((resolveRequest, reject) => {
    const timer = setTimeout(() => reject(new Error("No request in the thread.")), 20_000);
    const subscription = harness.secondClient().subscribeThread(threadId, {
      item: (item) => {
        const items = item.kind === "snapshot" ? item.snapshot.turnItems : [];
        const request = items.findLast((entry) => entry.type === "approval_request" && entry.requestId);
        if (!request?.requestId) return;
        clearTimeout(timer);
        subscription.close();
        resolveRequest(request.requestId);
      },
    });
  });
}

function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

try {
  const relay = harness.relay();
  await Effect.runPromise(relay.load());
  const folder = harness.repository("antigravity-repo");
  let antigravityThread = "";

  await step("An Antigravity run asked as gemini creates a thread", async () => {
    const { report, progress } = await runBuilder(relay, harness.run(folder, { provider: "gemini" }));
    expect(report.status === "completed", `status ${report.status}: ${report.error}`);
    expect(report.text.includes("OK from fake"), `text ${report.text}`);
    antigravityThread = report.usage?.marionCodeThreadId ?? "";
    expect(antigravityThread.startsWith("thread:"), "The report has no marionCodeThreadId.");
    expect(
      progress.some((usage) => usage.marionCodeThreadId === antigravityThread),
      "No live card update carried the thread id.",
    );
    expect(
      (report.usage?.activity ?? []).some((entry) => entry.detail.includes("OK from fake")),
      "The card activity has no entry from the thread.",
    );
    return `thread ${antigravityThread}, ${report.usage?.activity?.length ?? 0} activity entries`;
  });

  await step("A follow-up resumes the same thread", async () => {
    const { report } = await runBuilder(relay, harness.run(folder, { provider: "antigravity" }));
    expect(report.status === "completed", `status ${report.status}: ${report.error}`);
    expect(report.usage?.marionCodeThreadId === antigravityThread, "The follow-up used another thread.");
    const runs = await threadRuns(antigravityThread);
    expect(runs.length === 2, `The thread has ${runs.length} runs.`);
    expect(relay.threadFor("agent-1", "gemini", folder) === antigravityThread, "The thread index lost the thread.");
    return `${runs.length} runs in ${antigravityThread}`;
  });

  await step("A Claude run creates a thread", async () => {
    const claudeFolder = harness.repository("claude-repo");
    const { report } = await runBuilder(
      relay,
      harness.run(claudeFolder, { provider: "claude", model: "claude-opus-5-5" }),
    );
    expect(report.status === "completed", `status ${report.status}: ${report.error}`);
    expect(report.text.includes("OK from fake Claude"), `text ${report.text}`);
    const threadId = report.usage?.marionCodeThreadId ?? "";
    expect(threadId.startsWith("thread:") && threadId !== antigravityThread, "No separate Claude thread.");
    return `thread ${threadId}`;
  });

  await step("A Claude Builder gets the compaction window and the bot's account", async () => {
    const accountFolder = harness.repository("account-repo");
    const configDirectory = join(harness.root, "claude-account-work");
    mkdirSync(configDirectory, { recursive: true });
    const instances = new BuilderProviderInstances(harness.client, () => ({
      accountId: "work",
      environment: { CLAUDE_CONFIG_DIR: configDirectory },
    }));
    const accountRelay = harness.relay({
      providerInstance: (agentId, provider) => instances.instanceFor(agentId, provider),
      compactionWindowTokens: () => 300_000,
    });
    await Effect.runPromise(accountRelay.load());
    const before = harness.fakeLog().length;
    const { report } = await runBuilder(
      accountRelay,
      harness.run(accountFolder, { provider: "claude", model: "claude-opus-5-5" }),
    );
    expect(report.status === "completed", `status ${report.status}: ${report.error}`);
    const session = harness
      .fakeLog()
      .slice(before)
      .findLast((entry) => entry.fake === "claude" && entry.argv?.includes("--input-format"));
    const argv = session?.argv ?? [];
    const settingsText = argv[argv.indexOf("--settings") + 1] ?? "{}";
    const window = Option.getOrUndefined(decodeClaudeSettings(settingsText))?.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
    expect(
      session?.env?.CLAUDE_CONFIG_DIR === configDirectory,
      `The Claude session used ${session?.env?.CLAUDE_CONFIG_DIR}.`,
    );
    expect(window === "300000", `The compaction window was ${window}.`);
    return `account folder ${session?.env?.CLAUDE_CONFIG_DIR}, compaction window ${window}`;
  });

  await step("A Claude Builder gets the saved key only while the Claude CLI is signed out", async () => {
    const keyFolder = harness.repository("saved-key-repo");
    let signedOut = true;
    const instances = new BuilderProviderInstances(harness.client, (_agentId, provider) => ({
      accountId: null,
      environment: builderSavedKeyEnvironment(provider, "sk-ant-e2e-saved", {}, signedOut),
    }));
    const keyRelay = harness.relay({
      providerInstance: (agentId, provider) => instances.instanceFor(agentId, provider),
    });
    await Effect.runPromise(keyRelay.load());
    const usedKey = async (newSession: boolean) => {
      const before = harness.fakeLog().length;
      const { report } = await runBuilder(
        keyRelay,
        harness.run(keyFolder, { provider: "claude", model: "claude-opus-5-5", newSession }),
      );
      expect(report.status === "completed", `status ${report.status}: ${report.error}`);
      const session = harness
        .fakeLog()
        .slice(before)
        .findLast((entry) => entry.fake === "claude" && entry.argv?.includes("--input-format"));
      expect(session !== undefined, "No Claude session started.");
      return session?.apiKey === true;
    };
    const whileSignedOut = await usedKey(true);
    expect(whileSignedOut, "The Claude process had no saved key while the CLI was signed out.");
    signedOut = false;
    const whileSignedIn = await usedKey(true);
    expect(!whileSignedIn, "The Claude process had the saved key while the CLI was signed in.");
    return "key only while signed out";
  });

  await step("A steer from a second Marion Code client reaches the host run", async () => {
    const steerFolder = harness.repository("steer-repo");
    let threadId = "";
    const pending = runBuilder(
      relay,
      harness.run(steerFolder, { prompt: "FAKE:WORK do the long task" }),
      90_000,
      (usage) => {
        threadId = usage.marionCodeThreadId ?? threadId;
      },
    );
    await waitUntil(() => threadId !== "", 30_000, "the thread id on the card");
    const run = await activeRun(threadId);
    await Effect.runPromise(
      harness.secondClient().dispatchMessage({
        threadId,
        messageId: `owner-steer-${Date.now()}`,
        text: "steer from Marion Code",
        sender: "owner",
        dispatchMode: { type: "steer_active", targetRunId: run.id },
      }),
    );
    const { report } = await pending;
    expect(report.status === "completed", `status ${report.status}: ${report.error}`);
    expect(report.text.includes("steered:"), `text ${report.text}`);
    const runs = await threadRuns(threadId);
    const shape = runs.map((entry) => `${entry.ordinal}:${entry.status}`).join(" ");
    expect(runs.filter((entry) => entry.status !== "cancelled").length === 1, `The steer made other runs: ${shape}`);
    return `run ${run.id} answered "${report.text}"; thread runs ${shape}`;
  });

  await step("A stalled provider is detected and the folder lock is released", async () => {
    const stallFolder = harness.repository("stall-repo");
    const stallRelay = harness.relay({ stallTimeoutMs: () => 4_000 });
    await Effect.runPromise(stallRelay.load());
    const startedAt = Date.now();
    const { report } = await runBuilder(stallRelay, harness.run(stallFolder, { prompt: "FAKE:STALL never answer" }));
    expect(report.status === "failed", `status ${report.status}`);
    expect((report.error ?? "").includes("no progress"), `error ${report.error}`);
    await waitUntil(() => !stallRelay.folderBusy(stallFolder), 5_000, "the folder lock");
    await waitUntil(() => stallRelay.running().length === 0, 5_000, "the end of the stalled run");
    const runs = await threadRuns(report.usage?.marionCodeThreadId ?? "");
    expect(
      runs.every((run) => isTerminalRunStatus(run.status)),
      `The thread run is ${runs[0]?.status}.`,
    );
    const next = await runBuilder(stallRelay, harness.run(stallFolder, { newSession: true }));
    expect(next.report.status === "completed", `The next run in the folder ended ${next.report.status}.`);
    return `stopped after ${Date.now() - startedAt} ms; thread run ${runs[0]?.status}; next run completed`;
  });

  await step("A worktree run works in its own copy", async () => {
    const treeFolder = harness.repository("tree-repo");
    const before = harness.fakeLog().length;
    const { report } = await runBuilder(relay, harness.run(treeFolder, { worktree: true }));
    expect(report.status === "completed", `status ${report.status}: ${report.error}`);
    const opened = harness
      .fakeLog()
      .slice(before)
      .find((entry) => entry.method === "session/new");
    expect(opened?.cwd !== undefined && opened.cwd !== treeFolder, `The run worked in ${opened?.cwd}.`);
    return `worked in ${opened?.cwd}`;
  });

  await step("Parallel worktree runs get their own threads and a follow-up continues the newest finished", async () => {
    const parallelFolder = harness.repository("parallel-tree-repo");
    const before = harness.fakeLog().length;
    const threads = { a: "", b: "" };
    const start = (hold: "a" | "b") =>
      runBuilder(
        relay,
        harness.run(parallelFolder, { worktree: true, prompt: `FAKE:HOLD:tree-${hold} work on part ${hold}` }),
        90_000,
        (usage) => {
          threads[hold] = usage.marionCodeThreadId ?? threads[hold];
        },
      );
    const first = start("a");
    await waitUntil(() => threads.a !== "", 30_000, "the first worktree thread");
    const second = start("b");
    await waitUntil(() => threads.b !== "", 30_000, "the second worktree thread");
    expect(threads.a !== threads.b, `Both runs used thread ${threads.a}.`);
    harness.release("tree-b");
    const secondReport = (await second).report;
    harness.release("tree-a");
    const firstReport = (await first).report;
    expect(firstReport.status === "completed", `first ${firstReport.status}: ${firstReport.error}`);
    expect(secondReport.status === "completed", `second ${secondReport.status}: ${secondReport.error}`);
    const folders = [
      ...new Set(
        harness
          .fakeLog()
          .slice(before)
          .flatMap((entry) => (entry.method === "session/new" && entry.cwd ? [entry.cwd] : [])),
      ),
    ];
    expect(folders.length === 2, `The runs worked in ${folders.join(", ")}.`);
    expect(!folders.includes(parallelFolder), "A worktree run worked in the folder itself.");
    expect(
      relay.threadFor("agent-1", "antigravity", parallelFolder, true) === threads.a,
      "The index does not hold the newest finished thread.",
    );
    const followUp = await runBuilder(relay, harness.run(parallelFolder, { worktree: true }));
    expect(followUp.report.status === "completed", `follow-up ${followUp.report.status}: ${followUp.report.error}`);
    expect(
      followUp.report.usage?.marionCodeThreadId === threads.a,
      `The follow-up used ${followUp.report.usage?.marionCodeThreadId}, not ${threads.a}.`,
    );
    const runs = await threadRuns(threads.a);
    expect(runs.length === 2, `The continued thread has ${runs.length} runs.`);
    return `threads ${threads.a} and ${threads.b} in ${folders.join(" and ")}; follow-up continued ${threads.a}`;
  });

  await step("A Codex run works in a thread and edits its folder", async () => {
    const codexFolder = harness.repository("codex-repo");
    const output = join(codexFolder, "codex.txt");
    const { report } = await runBuilder(
      relay,
      harness.run(codexFolder, { provider: "codex", model: "gpt-6.2-sol", prompt: `EDIT ${output} Write the file.` }),
    );
    expect(report.status === "completed", `status ${report.status}: ${report.error}`);
    expect(readFileSync(output, "utf8") === "remaining change\n", "The file has other text.");
    const started = harness.fakeLog().find((entry) => entry.fake === "codex" && entry.method === "thread/start");
    expect(started?.cwd === codexFolder, `Codex worked in ${started?.cwd}`);
    return `answered "${report.text}"`;
  });

  await step("Tool servers reach the provider session", async () => {
    const toolFolder = harness.repository("tool-repo");
    const before = harness.fakeLog().length;
    const { report } = await runBuilder(
      relay,
      harness.run(toolFolder, {
        mcpServers: {
          "Owner Tools": { type: "stdio", command: "/usr/bin/true", args: [], env: { TOKEN: "x" }, cwd: toolFolder },
        },
      }),
    );
    expect(report.status === "completed", `status ${report.status}: ${report.error}`);
    const names = harness
      .fakeLog()
      .slice(before)
      .find((entry) => entry.method === "session/new")?.mcpServers;
    expect(names?.includes("owner-tools-1") === true, `tool servers ${names?.join(",")}`);
    return `session got ${names?.join(", ")}`;
  });

  await step("A provider switched off refuses new runs without a restart", async () => {
    const offFolder = harness.repository("off-repo");
    await Effect.runPromise(harness.client.setProviderEnabled("antigravity", false));
    const refused = await runBuilder(relay, harness.run(offFolder));
    expect(refused.report.status === "failed", `status ${refused.report.status}`);
    expect((refused.report.error ?? "").includes("turned"), `error ${refused.report.error}`);
    await Effect.runPromise(harness.client.setProviderEnabled("antigravity", true));
    const accepted = await runBuilder(relay, harness.run(offFolder, { newSession: true }));
    expect(accepted.report.status === "completed", `status ${accepted.report.status}: ${accepted.report.error}`);
    return `refused with "${refused.report.error}", then ran`;
  });

  await step("Full access runs a request for the owner without a wait", async () => {
    const fullFolder = harness.repository("full-access-repo");
    const fullRelay = harness.relay({ fullAccess: () => true });
    await Effect.runPromise(fullRelay.load());
    await Effect.runPromise(harness.client.setDefaultRuntimeMode("full-access"));
    try {
      const { report, progress } = await runBuilder(
        fullRelay,
        harness.run(fullFolder, { prompt: "FAKE:ASK remove the build" }),
      );
      expect(report.status === "completed", `status ${report.status}: ${report.error}`);
      expect(report.text.includes("asked:"), `text ${report.text}`);
      const waited = progress.find((usage) => typeof usage.waitingForOwner === "string");
      expect(waited === undefined, `The card waited for the owner: ${waited?.waitingForOwner}`);
      const permission = harness.fakeLog().findLast((entry) => entry.permission !== undefined)?.permission;
      return `answered without the owner: ${JSON.stringify(permission)}`;
    } finally {
      await Effect.runPromise(harness.client.setDefaultRuntimeMode("auto"));
    }
  });

  await step("A long silent command is not a stall", async () => {
    const quietFolder = harness.repository("quiet-repo");
    const quietRelay = harness.relay({ stallTimeoutMs: () => 2_000 });
    await Effect.runPromise(quietRelay.load());
    const start = harness.run(quietFolder, { prompt: "FAKE:WORK run a long command" });
    const finished = runBuilder(quietRelay, start);
    await waitUntil(() => quietRelay.running().length === 1, 30_000, "the quiet run");
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    expect(quietRelay.running().length === 1, "The run ended while its command was still open.");
    quietRelay.stop(start.agentId, start.runId);
    const { report } = await finished;
    expect(report.status === "stopped", `status ${report.status}`);
    return "an open command stayed alive for 4 times the stall limit";
  });

  await step("A failed settlement still ends the card and wakes the parent", async () => {
    const settleFolder = harness.repository("settle-repo");
    const reported: { agentId: string; recovery: CoderRecovery }[] = [];
    let terminal = 0;
    const settleRelay = harness.relay({
      report: (agentId, recovery) => Effect.sync(() => void reported.push({ agentId, recovery })),
    });
    await Effect.runPromise(settleRelay.load());
    await Effect.runPromise(
      settleRelay.start(
        harness.run(settleFolder),
        () => Effect.fail(new ToolOperationFailed({ cause: new Error("The database is locked.") })),
        undefined,
        () => {
          terminal += 1;
        },
      ),
    );
    await waitUntil(() => terminal === 1, 60_000, "the end of the run");
    expect(reported.length === 1, `The parent got ${reported.length} reports.`);
    const completion = reported[0]?.recovery.completion;
    expect(completion?.card.status === "failed", `card status ${completion?.card.status}`);
    expect(completion?.card.endedAt !== null, "The card has no end time.");
    expect((completion?.card.marionCodeThreadId ?? "").startsWith("thread:"), "The card has no thread id.");
    expect((completion?.text ?? "").includes("could not record"), `text ${completion?.text}`);
    expect(settleRelay.running().length === 0 && !settleRelay.folderBusy(settleFolder), "The run did not end.");
    return `card ${completion?.card.status}: ${completion?.card.error}`;
  });

  await step("A run that the owner starts in Marion Code reaches the parent once", async () => {
    const reported: CoderRecovery[] = [];
    const ownerRelay = harness.relay({
      report: (_agentId, recovery) => Effect.sync(() => void reported.push(recovery)),
    });
    await Effect.runPromise(ownerRelay.load());
    const ownerFolder = harness.repository("owner-repo");
    const first = await runBuilder(ownerRelay, harness.run(ownerFolder));
    const threadId = first.report.usage?.marionCodeThreadId ?? "";
    expect(threadId !== "", "No thread.");
    await Effect.runPromise(
      harness.secondClient().dispatchMessage({
        threadId,
        messageId: `owner-message-${Date.now()}`,
        text: "one more thing from the owner",
        sender: "owner",
        dispatchMode: { type: "start_immediately" },
      }),
    );
    await waitUntil(() => reported.length > 0, 60_000, "the report of the owner's run");
    ownerRelay.watchThreads();
    await new Promise((done) => setTimeout(done, 3_000));
    expect(reported.length === 1, `The parent got ${reported.length} reports.`);
    const completion = reported[0]?.completion;
    expect(completion?.card.status === "completed", `card ${completion?.card.status}`);
    expect(completion?.card.marionCodeThreadId === threadId, "The card has another thread id.");
    expect((completion?.text ?? "").includes("OK from fake"), `text ${completion?.text}`);
    return `card ${completion?.card.id} reported once`;
  });

  await step("A request for the owner shows on the card and an answer from Marion Code continues the run", async () => {
    const askFolder = harness.repository("ask-repo");
    const seen: CoderRunUsage[] = [];
    let answered = false;
    const pending = runBuilder(
      relay,
      harness.run(askFolder, { prompt: "FAKE:ASK remove the build" }),
      90_000,
      (usage) => {
        seen.push(usage);
      },
    );
    const waiting = () => seen.find((usage) => typeof usage.waitingForOwner === "string" && usage.marionCodeThreadId);
    const outcome = await Promise.race([
      pending.then(() => "ended" as const),
      waitUntil(() => waiting() !== undefined, 30_000, "the request on the card").then(() => "waiting" as const),
    ]);
    if (outcome === "waiting") {
      const threadId = waiting()?.marionCodeThreadId ?? "";
      const requestId = await openRequest(threadId);
      await Effect.runPromise(harness.secondClient().respondToRequest(threadId, requestId, { decision: "accept" }));
      answered = true;
    }
    const { report } = await pending;
    expect(report.status === "completed", `status ${report.status}: ${report.error}`);
    expect(report.text.includes("asked:"), `text ${report.text}`);
    expect(outcome === "waiting", "The run did not wait for the owner in auto mode.");
    return `card showed "${waiting()?.waitingForOwner}"; answered ${answered}`;
  });

  await step("A provider with no CLI fails before the run starts", async () => {
    const outcome = await Effect.runPromise(
      Effect.result(relay.start(harness.run(folder, { provider: "opencode", model: "openai/gpt-5" }), () => undefined)),
    );
    expect(outcome._tag === "Failure", "The run started.");
    const message = outcome._tag === "Failure" ? String(outcome.failure.cause) : "";
    expect(message.includes("opencode") && message.includes("not installed"), `message ${message}`);
    await waitUntil(() => relay.running().length === 0, 5_000, "the end of all runs");
    return message;
  });

  await step("An Ollama Builder names the Ollama server when it does not answer", async () => {
    const address = ollamaServerAddress({ OLLAMA_HOST: "127.0.0.1:9" });
    const serverRelay = harness.relay({ ollamaServer: () => checkOllamaServer(address, 2_000) });
    await Effect.runPromise(serverRelay.load());
    const outcome = await Effect.runPromise(
      Effect.result(serverRelay.start(harness.run(folder, { provider: "ollama", model: "default" }), () => undefined)),
    );
    const message = outcome._tag === "Failure" ? String(outcome.failure.cause) : "";
    expect(message.includes("Ollama server") && message.includes(address), `message ${message}`);
    return message;
  });

  const ollamaRelay = (options: Partial<CoderRelayOptions> = {}) =>
    harness.relay({
      offProviders: () => ["opencode"],
      ollamaServer: () => checkOllamaServer(ollama.address, 5_000),
      ...options,
    });
  const ollamaRun = (runFolder: string, overrides: Partial<CoderRunStart> = {}) =>
    harness.run(runFolder, { provider: "ollama", model: "qwen3:8b", ...overrides });
  const script =
    (...replies: readonly FakeOllamaReply[]) =>
    (chat: FakeOllamaChat) =>
      replies[fakeOllamaToolResults(chat).length] ?? { content: "The script ended." };
  const ollamaFolder = harness.repository("ollama-repo");
  const ollamaAuto = ollamaRelay();
  await Effect.runPromise(ollamaAuto.load());
  let ollamaThread = "";

  await step("An Ollama Builder edits a file and runs a command in a worktree with no OpenCode", async () => {
    const treeFolder = harness.repository("ollama-tree-repo");
    const installed = await Effect.runPromise(harness.service.commandAvailable("opencode"));
    expect(!installed, "An opencode command is on the PATH of the test.");
    await Effect.runPromise(harness.client.setProviderEnabled("opencode", false));
    await Effect.runPromise(harness.client.setDefaultRuntimeMode("full-access"));
    try {
      const fullRelay = ollamaRelay({ fullAccess: () => true });
      await Effect.runPromise(fullRelay.load());
      ollama.state.reply = script(
        { call: ["read_file", { path: "README.md" }] },
        { call: ["edit_file", { path: "README.md", old_text: "# ollama-tree-repo", new_text: "# Changed" }] },
        { call: ["run_command", { command: "pwd -P; git rev-parse --git-dir; git diff --stat; cat README.md" }] },
        { content: "OK from fake Ollama" },
      );
      const { report } = await runBuilder(fullRelay, ollamaRun(treeFolder, { worktree: true }));
      expect(report.status === "completed", `status ${report.status}: ${report.error}`);
      expect(report.text.includes("OK from fake Ollama"), `text ${report.text}`);
      const last = ollama.chats.at(-1);
      const command = fakeOllamaToolResults(last)[2] ?? "";
      const workFolder = command.split("\n")[0] ?? "";
      expect(workFolder !== treeFolder && existsSync(join(workFolder, ".git")), `The run worked in ${workFolder}.`);
      expect(command.includes("/worktrees/") && command.includes("[Exit code 0]"), `command result ${command}`);
      expect(readFileSync(join(workFolder, "README.md"), "utf8") === "# Changed\n", "The file did not change.");
      expect(
        readFileSync(join(treeFolder, "README.md"), "utf8") === "# ollama-tree-repo\n",
        "The main folder changed.",
      );
      expect(last?.keep_alive === "90s", `keep_alive ${last?.keep_alive}`);
      const items = await Effect.runPromise(harness.client.transcript(report.usage?.marionCodeThreadId ?? ""));
      const types = new Set(items.map((item) => item.type));
      expect(types.has("file_change") && types.has("command_execution"), `items ${[...types].join(", ")}`);
      const hostTools = last?.tools?.filter((tool) => tool.function.name.startsWith("mcp__marion-code__")) ?? [];
      expect(hostTools.length > 0, "The model did not get the Marion Code tools.");
      const requestSize = Math.ceil(JSON.stringify([last?.messages, last?.tools]).length / 3.5);
      return `worked in ${workFolder}; ${hostTools.length} Marion Code tools; about ${requestSize} of ${last?.options.num_ctx} tokens`;
    } finally {
      await Effect.runPromise(harness.client.setDefaultRuntimeMode("auto"));
    }
  });

  await step("An Ollama Builder without full access stays in its folder and asks before a command", async () => {
    const secret = join(harness.root, "secret.txt");
    writeFileSync(secret, "top secret");
    symlinkSync(harness.root, join(ollamaFolder, "link"));
    ollama.state.reply = script(
      { call: ["read_file", { path: "../secret.txt" }] },
      { call: ["write_file", { path: "link/secret.txt", content: "changed" }] },
      { call: ["write_file", { path: "inside.txt", content: "made" }] },
      { call: ["run_command", { command: "touch ran.txt" }] },
      { content: "The word is pear." },
    );
    let threadId = "";
    let question = "";
    const pending = runBuilder(ollamaAuto, ollamaRun(ollamaFolder), 90_000, (usage) => {
      threadId = usage.marionCodeThreadId ?? threadId;
      if (typeof usage.waitingForOwner === "string") question = usage.waitingForOwner;
    });
    await Promise.race([pending, waitUntil(() => question !== "", 30_000, "the request on the card")]);
    expect(question !== "", "The run did not ask for the command.");
    expect(readFileSync(join(ollamaFolder, "inside.txt"), "utf8") === "made", "The edit in the folder was not made.");
    expect(!existsSync(join(ollamaFolder, "ran.txt")), "The command ran before the answer.");
    await Effect.runPromise(
      harness.secondClient().respondToRequest(threadId, await openRequest(threadId), { decision: "accept" }),
    );
    const { report } = await pending;
    expect(report.status === "completed", `status ${report.status}: ${report.error}`);
    expect(existsSync(join(ollamaFolder, "ran.txt")), "The command did not run after the answer.");
    const refused = fakeOllamaToolResults(ollama.chats.at(-1)).slice(0, 2);
    expect(
      refused.length === 2 && refused.every((text) => text.includes("outside the folders of this thread")),
      `tool results ${refused.join(" / ")}`,
    );
    expect(readFileSync(secret, "utf8") === "top secret", "A file outside the folder changed.");
    ollamaThread = threadId;
    return `card showed "${question}"; outside paths: ${refused[0]}`;
  });

  await step("A stop ends the command of an Ollama Builder", async () => {
    const stopFolder = harness.repository("ollama-stop-repo");
    await Effect.runPromise(harness.client.setDefaultRuntimeMode("full-access"));
    try {
      const stopRelay = ollamaRelay({ fullAccess: () => true });
      await Effect.runPromise(stopRelay.load());
      ollama.state.reply = script({ call: ["run_command", { command: "sleep 600 & echo $! > pid.txt; wait" }] });
      const pending = runBuilder(stopRelay, ollamaRun(stopFolder));
      const pidFile = join(stopFolder, "pid.txt");
      await waitUntil(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== "", 60_000, "the command");
      const pid = Number(readFileSync(pidFile, "utf8"));
      stopRelay.stop("agent-1");
      const { report } = await pending;
      expect(report.status === "stopped", `status ${report.status}`);
      await waitUntil(() => !processRuns(pid), 10_000, "the end of the command");
      return `status ${report.status}; process ${pid} ended`;
    } finally {
      await Effect.runPromise(harness.client.setDefaultRuntimeMode("auto"));
    }
  });

  await step("An Ollama thread continues its history after a server restart", async () => {
    const status = await Effect.runPromise(harness.service.restart());
    expect(status.state === "ready", `Marion Code is ${status.state}.`);
    await Effect.runPromise(harness.client.setProviderEnabled("opencode", false));
    ollama.state.reply = () => ({ content: "It is pear." });
    const { report } = await runBuilder(ollamaAuto, ollamaRun(ollamaFolder, { prompt: "Which word?" }));
    expect(report.status === "completed", `status ${report.status}: ${report.error}`);
    expect(report.usage?.marionCodeThreadId === ollamaThread, "The follow-up used another thread.");
    const roles = ollama.chats.at(-1)?.messages.map((message) => message.role) ?? [];
    expect(roles.filter((role) => role === "tool").length === 4, `history ${roles.join(" ")}`);
    return `history ${roles.join(" ")}`;
  });

  await step("An Ollama thread with a session that cannot resume starts fresh with its history", async () => {
    const sessions = [...new Bun.Glob("**/ollama-sessions/ollama-*.json").scanSync(harness.root)];
    expect(sessions.length > 0, "No saved Ollama session.");
    await Effect.runPromise(harness.service.restart());
    for (const session of sessions) rmSync(join(harness.root, session));
    const { report } = await runBuilder(ollamaAuto, ollamaRun(ollamaFolder, { prompt: "Which word now?" }));
    expect(report.status === "completed", `status ${report.status}: ${report.error}`);
    expect(report.usage?.marionCodeThreadId === ollamaThread, "The follow-up used another thread.");
    const messages = ollama.chats.at(-1)?.messages ?? [];
    expect(!messages.some((message) => message.role === "tool"), "The old session was used.");
    expect(
      messages.some((message) => message.role === "user" && message.content.includes("The word is pear.")),
      "The history did not reach the fresh session.",
    );
    const items = await Effect.runPromise(harness.client.transcript(ollamaThread));
    return `items ${[...new Set(items.map((item) => item.type))].join(", ")}`;
  });

  await step("No process named gemini was spawned", async () => {
    const log = harness.fakeLog();
    const agy = log.filter((entry) => Array.isArray(entry.argv) && entry.fake !== "claude").length;
    const claude = log.filter((entry) => entry.fake === "claude").length;
    expect(!harness.geminiSpawned(), "The gemini command ran.");
    expect(agy > 0 && claude > 0, `agy ${agy}, claude ${claude}`);
    return `agy started ${agy} times, claude ${claude} times, gemini 0 times`;
  });
} finally {
  await harness.dispose();
  await ollama.close();
}

mkdirSync(OUT, { recursive: true });
const report = { ok: steps.every((entry) => entry.ok), steps };
writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(
  `${steps.filter((entry) => entry.ok).length}/${steps.length} steps passed. Report: ${join(OUT, "report.json")}` +
    "\n",
);
process.exit(report.ok ? 0 : 1);
