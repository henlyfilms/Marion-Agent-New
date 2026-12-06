import { mkdirSync, writeFileSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentEvent } from "@marion/contracts/ipc";
import { Deferred, Effect } from "effect";
import type { CoderRunReport, CoderRunStart, PersonalToolsHost } from "../src/backend/agent/personal-tools";
import { CloudLaunchFailed } from "../src/backend/agent/personal-tools";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { CoderCommand, CoderProcessResult } from "../src/main/coder-cli";

const OUT = resolve(import.meta.dirname, "../.marion-build/builder-queue-safety-e2e");
const BURST = 6;
const root = await mkdtemp(join(tmpdir(), "marion-builder-queue-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const shared = join(root, "shared-project");
const other = join(root, "other-project");
const fakeOpenCode = join(root, "bin", "opencode");

process.env.HOME = home;
process.env.XDG_CONFIG_HOME = join(home, ".config");
process.env.XDG_DATA_HOME = join(home, ".local/share");
process.env.XDG_CACHE_HOME = join(home, ".cache");
process.env.XDG_STATE_HOME = join(home, ".local/state");
process.env.MARION_OPENCODE_PATH = fakeOpenCode;
for (const folder of [join(root, "bin"), home, shared, other]) mkdirSync(folder, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");
const { CoderRelay } = await import("../src/main/coder-relay");

interface Report {
  passed: boolean;
  checks: Array<{ name: string; passed: boolean; detail?: string }>;
  error?: string;
}

const report: Report = { passed: false, checks: [] };

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function check(name: string, passed: boolean, detail?: string): void {
  report.checks.push({ name, passed, ...(detail === undefined ? {} : { detail }) });
}

const fakeAgent = resolve(import.meta.dirname, "provider-fakes/agents/subagents.ts");
await writeFile(
  fakeOpenCode,
  [
    "#!/bin/sh",
    'if [ "$1" = "--version" ]; then echo 2.2.5; exit 0; fi',
    "export FAKE_STYLE=opencode",
    `exec "${process.execPath}" "${fakeAgent}" "$@"`,
    "",
  ].join("\n"),
);
await chmod(fakeOpenCode, 0o755);

interface Launch {
  prompt: string;
  cwd: string;
  signal: AbortSignal;
  exit: Deferred.Deferred<CoderProcessResult>;
}

const launches: Launch[] = [];
const relay = new CoderRelay({
  path: join(userData, "coder-approvals.json"),
  stateDirectory: userData,
  runner: {
    run: (command: CoderCommand, cwd: string, signal: AbortSignal) => {
      const exit = Effect.runSync(Deferred.make<CoderProcessResult>());
      launches.push({ prompt: command.args.at(-1) ?? "", cwd, signal, exit });
      return Deferred.await(exit);
    },
  },
});
const personalTools: PersonalToolsHost = {
  coder: relay,
  cloud: {
    preflight: () => Effect.fail(new CloudLaunchFailed({ detail: "Not used by this check.", retryable: false })),
    launch: () => Effect.fail(new CloudLaunchFailed({ detail: "Not used by this check.", retryable: false })),
  },
};
const reports = new Map<string, CoderRunReport>();
const startBuilder = (agentId: string, runId: string, folder: string) => {
  const run: CoderRunStart = {
    runId,
    agentId,
    provider: "codex",
    model: "gpt-6.2-sol",
    effort: "medium",
    folder,
    prompt: `Work ${runId}.`,
    newSession: true,
    label: `Codex ${runId}`,
    mcpServers: {},
    addDirs: [],
  };
  return Effect.runPromise(
    relay.start(run, (finished) => {
      reports.set(runId, finished);
    }),
  );
};
const finishBuilder = (prompt: string) => {
  const launch = launches.find((item) => item.prompt === prompt);
  if (!launch) throw new Error(`No Builder process for ${prompt}`);
  Effect.runSync(
    Deferred.succeed(launch.exit, {
      exitCode: 0,
      stdout: JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Done." } }),
      stderr: "",
    }),
  );
};

const database = new MarionDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  requestTimeoutMs: 5_000,
  preferredProvider: "opencode",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "opencode"),
  personalTools,
});
const events: AgentEvent[] = [];
agents.on("event", (event) => events.push(event));

try {
  await runCauseEffect(agents.initialize());
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Reporter",
      description: "Checks that message bursts never cancel older work.",
      avatarSeed: "builder-queue",
      avatarHue: null,
      initialMessage: "work",
    }),
  );
  const completions = () =>
    events.flatMap((event) => (event.type === "turn-completed" && event.agentId === agent.id ? [event.status] : []));
  await waitFor("the first turn to end", () => completions().length === 1);

  await startBuilder(agent.id, "first", shared);
  await waitFor("the first Builder process", () => launches.length === 1);
  await startBuilder(agent.id, "second", shared);
  await startBuilder(agent.id, "elsewhere", other);
  await waitFor("the Builder in the other folder", () => launches.some((item) => item.prompt === "Work elsewhere."));
  check(
    "a second Builder in the same folder waits while a Builder in another folder starts",
    !launches.some((item) => item.prompt === "Work second.") && relay.running().length === 3,
    JSON.stringify(launches.map((item) => item.prompt)),
  );

  const stopReceipt = await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "stop" }));
  const activeTurn = await waitFor(
    "the long turn to start",
    () => agents.getRuntimeSnapshot().activeTurns.find((turn) => turn.agentId === agent.id)?.turnId,
  );
  await Promise.all(
    Array.from({ length: BURST }, (_, index) =>
      runCauseEffect(agents.sendMessage({ agentId: agent.id, text: `Burst message ${index + 1}.` })),
    ),
  );
  await waitFor("the burst to be recorded", () =>
    Array.from({ length: BURST }, (_, index) => `Burst message ${index + 1}.`).every((text) =>
      agents.listQueue(agent.id).deliveries.some((delivery) => delivery.text === text),
    ),
  );
  await new Promise((done) => setTimeout(done, 500));
  const stillActive = agents.getRuntimeSnapshot().activeTurns.find((turn) => turn.agentId === agent.id)?.turnId;
  const interruptedBeforeStop = completions().filter((status) => status === "interrupted").length;
  check(
    "a burst of owner messages does not stop the older active turn",
    stillActive === activeTurn && interruptedBeforeStop === 0,
    JSON.stringify({ activeTurn, stillActive, completions: completions() }),
  );
  check(
    "a burst of owner messages does not stop a running Builder",
    launches.every((item) => !item.signal.aborted) && relay.running().length === 3 && reports.size === 0,
  );

  finishBuilder("Work first.");
  await waitFor("the first Builder report", () => reports.get("first"));
  await waitFor("the queued Builder to start", () => launches.some((item) => item.prompt === "Work second."));
  check(
    "the queued Builder starts in the same folder after the first one ends",
    launches.findIndex((item) => item.prompt === "Work second.") === 2,
  );
  finishBuilder("Work second.");
  finishBuilder("Work elsewhere.");
  await waitFor("all Builders to end", () => reports.size === 3 && relay.running().length === 0);
  check(
    "every Builder completes and none was stopped",
    [...reports.values()].every((item) => item.status === "completed"),
    JSON.stringify([...reports.values()].map((item) => item.status)),
  );

  await runCauseEffect(agents.interrupt(agent.id, activeTurn));
  await waitFor("the owner Stop to end the turn", () => completions().includes("interrupted"));
  await waitFor("every message to settle", () =>
    agents
      .listQueue(agent.id)
      .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
  );
  const statuses = agents
    .listQueue(agent.id)
    .deliveries.filter((delivery) => delivery.text.startsWith("Burst message"))
    .map((delivery) => delivery.status);
  check(
    "only the owner Stop ends the older turn, and no burst message is lost",
    statuses.length === BURST && statuses.every((status) => status !== "failed" && status !== "cancelled"),
    JSON.stringify({ statuses, stopDelivery: stopReceipt.deliveries[0]?.id ?? null }),
  );

  report.passed = report.checks.every((item) => item.passed);
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  relay.dispose();
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}
