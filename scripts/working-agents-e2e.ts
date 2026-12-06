import { mkdirSync, writeFileSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentEvent } from "@marion/contracts/ipc";
import { Deferred, Effect } from "effect";
import type { CoderRunReport, PersonalToolsHost } from "../src/backend/agent/personal-tools";
import { CloudLaunchFailed } from "../src/backend/agent/personal-tools";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { CoderCommand, CoderProcessResult } from "../src/main/coder-cli";

const OUT = resolve(import.meta.dirname, "../.marion-build/working-agents-e2e");
const BACKGROUND_MS = 1_500;
const root = await mkdtemp(join(tmpdir(), "marion-working-agents-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const project = join(root, "project");
const fakeOpenCode = join(root, "bin", "opencode");

process.env.HOME = home;
process.env.XDG_CONFIG_HOME = join(home, ".config");
process.env.XDG_DATA_HOME = join(home, ".local/share");
process.env.XDG_CACHE_HOME = join(home, ".cache");
process.env.XDG_STATE_HOME = join(home, ".local/state");
process.env.MARION_OPENCODE_PATH = fakeOpenCode;
mkdirSync(join(root, "bin"), { recursive: true });
mkdirSync(home, { recursive: true });
mkdirSync(project, { recursive: true });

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
    `export FAKE_BACKGROUND_MS=${BACKGROUND_MS}`,
    `exec "${process.execPath}" "${fakeAgent}" "$@"`,
    "",
  ].join("\n"),
);
await chmod(fakeOpenCode, 0o755);

const builderExit = Effect.runSync(Deferred.make<CoderProcessResult>());
const builderCommands: CoderCommand[] = [];
const relay = new CoderRelay({
  path: join(userData, "coder-approvals.json"),
  stateDirectory: userData,
  runner: {
    run: (command: CoderCommand) => {
      builderCommands.push(command);
      return Deferred.await(builderExit);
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
      description: "Checks the working state after its own turn ends.",
      avatarSeed: "working-agents",
      avatarHue: null,
      initialMessage: "work",
    }),
  );
  const turnEnds = () => events.filter((event) => event.type === "turn-completed" && event.agentId === agent.id).length;
  const working = () => agents.workingAgents().some((one) => one.id === agent.id);
  await waitFor("the first turn to end", () => turnEnds() === 1);
  await waitFor("the agent to be idle", () => !working());
  check("an idle Reporter is not working", !working());

  let builderReport: CoderRunReport | null = null;
  await Effect.runPromise(
    relay.start(
      {
        runId: "builder-1",
        agentId: agent.id,
        provider: "codex",
        model: "gpt-6.2-sol",
        effort: "medium",
        folder: project,
        prompt: "Fix the bug.",
        newSession: true,
        label: "Codex in project",
        mcpServers: {},
        addDirs: [],
      },
      (finished) => {
        builderReport = finished;
      },
    ),
  );
  await waitFor("the Builder process to start", () => builderCommands.length === 1);
  check("a Reporter whose Builder runs after its turn ended is working", working());
  const builderShown = () =>
    (agents.getRuntimeSnapshot().builderRuns ?? []).some(
      (run) => run.agentId === agent.id && run.runId === "builder-1",
    );
  check("the renderer runtime snapshot names the running Builder of the Reporter", builderShown());
  Effect.runSync(
    Deferred.succeed(builderExit, {
      exitCode: 0,
      stdout: JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Fixed." } }),
      stderr: "",
    }),
  );
  await waitFor("the Builder report", () => builderReport);
  await waitFor("the Builder run to end", () => relay.running().length === 0);
  check("the working state clears when the Builder finishes", !working());
  check("the renderer runtime snapshot drops the Builder when it finishes", !builderShown());

  await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "background" }));
  await waitFor("the second turn to end", () => turnEnds() === 2);
  const subagentRunning = (agents.getRuntimeSnapshot().subagentTurns ?? []).some((turn) => turn.agentId === agent.id);
  check(
    "a Reporter whose background subagent runs after its turn ended is working",
    subagentRunning && working(),
    `subagentRunning=${subagentRunning}`,
  );
  await waitFor(
    "the background subagent to end",
    () => !(agents.getRuntimeSnapshot().subagentTurns ?? []).some((turn) => turn.agentId === agent.id),
    10_000,
  );
  await waitFor("the working state to clear after the subagent", () => !working(), 5_000).catch(() => false);
  check("the working state clears when the background subagent finishes", !working());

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
