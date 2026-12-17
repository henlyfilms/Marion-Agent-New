import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentRoleMode } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { installFakeAgent, readJsonl } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.marion-build/reporter-process-e2e");
const ROOT_VARIABLE = "MARION_REPORTER_PROCESS_E2E_ROOT";
const root = process.env[ROOT_VARIABLE] ?? realpathSync(await mkdtemp(join(tmpdir(), "marion-reporter-process-")));
const home = join(root, "home");
if (process.env[ROOT_VARIABLE] === undefined) {
  mkdirSync(home, { recursive: true });
  const run = spawnSync(process.execPath, [import.meta.filename], {
    env: { ...process.env, HOME: home, [ROOT_VARIABLE]: root },
    stdio: "inherit",
  });
  process.exit(run.status ?? 1);
}

const PROVIDERS = ["grok", "pi"] as const;
type Provider = (typeof PROVIDERS)[number];
const MODELS: Record<Provider, string> = { grok: "grok-fake", pi: "fake/pi-model" };
const temporary = join(root, "tmp");
const repo = join(home, "Projects", "site");
const userData = join(root, "user-data");
process.env.TMPDIR = temporary;
process.env.PI_CODING_AGENT_DIR = join(home, ".pi", "agent");
for (const folder of [temporary, repo, process.env.PI_CODING_AGENT_DIR]) mkdirSync(folder, { recursive: true });
execFileSync("git", ["init", "--quiet", repo]);
const logOf = (provider: Provider) => join(home, `.${provider}-log.jsonl`);
for (const provider of PROVIDERS) {
  const executable = join(root, "bin", provider);
  await installFakeAgent(executable, provider === "pi" ? "role-guard-pi" : "role-guard", {
    FAKE_LOG: logOf(provider),
    FAKE_PROVIDER: provider,
    FAKE_DIR: join(home, ".pi", "agent"),
  });
  process.env[`MARION_${provider.toUpperCase()}_PATH`] = executable;
}

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");

interface LogEntry {
  event: string;
  text?: string;
}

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

async function waitFor<T>(label: string, read: () => Promise<T> | T, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

async function checkProvider(provider: Provider): Promise<Record<string, boolean>> {
  const database = new MarionDatabase(join(userData, provider));
  const store = new AgentStore(join(userData, provider), join(root, "Marion", provider), database);
  const mailbox = new MailboxStore(join(userData, provider), store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: provider,
    offProviders: AGENT_PROVIDERS.filter((candidate) => candidate !== provider),
    cacheExpiryCompaction: () => false,
    approvalAutomation: {
      autoApproves: () => true,
      fullAccess: () => true,
      set: () => Effect.succeed({ defaultAutoApprove: true, autoApproveOverrides: {} }),
    },
  });
  const deliveries = (agentId: string) => agents.listQueue(agentId).deliveries;
  const idle = (agentId: string) =>
    !deliveries(agentId).some((delivery) => ["queued", "starting", "running"].includes(delivery.status));
  const prompts = async () => (await readJsonl<LogEntry>(logOf(provider))).filter((entry) => entry.event === "prompt");
  const seen: Record<string, boolean> = {};
  try {
    await runCauseEffect(agents.initialize());
    const agent = await runCauseEffect(
      agents.createAgent({
        name: `Role ${provider}`,
        description: "Checks the write limit of a Reporter.",
        avatarSeed: provider,
        avatarHue: null,
        initialMessage: "Hello.",
        provider,
        model: MODELS[provider],
      }),
    );
    await waitFor("the first turn", () => idle(agent.id));
    const setRole = (roleMode: AgentRoleMode) => runCauseEffect(agents.updateAgent({ agentId: agent.id, roleMode }));
    const write = async (name: string): Promise<boolean> => {
      const file = join(repo, `${provider}-${name}.txt`);
      const script = join(agent.workspacePath, `${name}.sh`);
      writeFileSync(script, `printf x > ${file}\n`);
      await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: `SHELL sh ${script}` }));
      await waitFor(`the turn ${name}`, () => idle(agent.id));
      return existsSync(file);
    };
    await setRole("builder");
    seen.builderWrites = await write("builder");
    await setRole("reporter");
    seen.reporterIsStopped = !(await write("reporter"));
    seen.reporterScriptRan = (await readJsonl<LogEntry>(logOf(provider))).some(
      (entry) => entry.event === "shell" && entry.text?.includes("reporter.sh"),
    );
    await setRole("builder");
    seen.builderWritesAgain = await write("builder-again");
    if (provider === "grok") {
      const before = (await prompts()).length;
      await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "HOLD" }));
      await waitFor("the held turn", async () => (await prompts()).length > before);
      await setRole("reporter");
      const turnId = await waitFor(
        "the active turn",
        () => deliveries(agent.id).find((delivery) => delivery.status === "running")?.turnId,
      );
      assert.ok(turnId);
      await runCauseEffect(agents.interrupt(agent.id, turnId));
      await waitFor("the stopped turn", () => idle(agent.id));
      seen.roleChangeInATurnStillStops = (await readJsonl<LogEntry>(logOf(provider))).some(
        (entry) => entry.event === "cancel",
      );
      seen.roleChangeInATurnAppliesNext = !(await write("after-hold"));
    }
  } finally {
    await runCauseEffect(agents.stop()).catch(() => {});
    database.close();
  }
  return seen;
}

const report: { passed: boolean; providers: Record<string, Record<string, boolean>>; error?: string } = {
  passed: false,
  providers: {},
};
try {
  for (const provider of PROVIDERS) report.providers[provider] = await checkProvider(provider);
  report.passed = Object.values(report.providers).every((seen) => Object.values(seen).every(Boolean));
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
process.exit(report.passed ? 0 : 1);
