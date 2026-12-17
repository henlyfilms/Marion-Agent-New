import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentProviderId, type AgentStatus } from "@marion/contracts/ipc";
import { providerShown } from "@marion/contracts/provider-visibility";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { checkOllamaServer } from "../src/backend/ollama-server";
import type { MarionCodeSavedProviderInstances } from "../src/main/marion-code/marion-code-client";
import {
  sendMarionCodeProviderSwitches,
  switchedOffForMarionCode,
} from "../src/main/marion-code/marion-code-provider-switches";
import { ProviderUseSettingsStore } from "../src/main/provider-use-settings-store";
import stages from "../src/renderer/src/features/usage/provider-visibility-stages.json";
import { moveLegacyOpenCodeVisibility } from "../src/renderer/src/provider-visibility";
import { runBuilder, startBuilderThreadHarness, waitUntil } from "./builder-thread-fakes/harness";
import { startFakeOllamaServer } from "./builder-thread-fakes/ollama";

const OUT = resolve(import.meta.dirname, "../.marion-build/provider-visibility-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-provider-visibility-"));
const home = join(root, "home");
const userData = join(root, "user-data");
for (const folder of [home, userData]) mkdirSync(folder, { recursive: true });
const ownerPath = process.env.PATH ?? "";
process.env.HOME = home;
process.env.OLLAMA_HOST = "127.0.0.1:9";
delete process.env.MARION_OPENCODE_PATH;

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");

interface Step {
  name: string;
  ok: boolean;
  detail: string;
}
const steps: Step[] = [];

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

class FakeStorage {
  readonly #values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.#values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.#values.set(key, value);
  }
  removeItem(key: string): void {
    this.#values.delete(key);
  }
}
const storage = new FakeStorage();
Object.defineProperty(globalThis, "window", { value: { localStorage: storage }, configurable: true });

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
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

const LEGACY_KEY = "marion:show-opencode";
const providerUsePath = join(userData, "marion-provider-use-v1.json");
const START_OFF = AGENT_PROVIDERS.filter(
  (provider) => provider !== "opencode" && provider !== "ollama" && provider !== "acp",
);
writeFileSync(providerUsePath, JSON.stringify({ version: 1, off: START_OFF }));
let providerUse = new ProviderUseSettingsStore(providerUsePath);
await runCauseEffect(providerUse.load());
const running = new Set<AgentProviderId>();
const ollama = await startFakeOllamaServer();
let syncNow: () => Promise<void> = async () => undefined;
const harness = await startBuilderThreadHarness("provider-visibility", ollama.address, {
  changed: (status) => {
    if (status.state === "ready") void syncNow();
  },
  providerCommandLinked: (runtime) => !currentSwitchedOff().some((provider) => provider === runtime),
});
process.env.PATH = "/usr/bin:/bin";
writeFileSync(join(harness.root, "bin", "opencode"), "#!/bin/sh\nexit 0\n");
await chmod(join(harness.root, "bin", "opencode"), 0o755);

function currentSwitchedOff(): readonly AgentProviderId[] {
  return switchedOffForMarionCode(providerUse.notShown(), [...running]);
}
syncNow = async () => {
  await Effect.runPromise(harness.service.refreshProviderCommands());
  await Effect.runPromise(sendMarionCodeProviderSwitches(harness.client, currentSwitchedOff()));
};

function createAgents(store: ProviderUseSettingsStore) {
  const database = new MarionDatabase(userData);
  const agentStore = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, agentStore.sharedRoot, agentStore.database);
  return new AgentService({
    store: agentStore,
    mailbox,
    browser,
    preferredProvider: "codex",
    offProviders: store.off(),
    hiddenProviders: store.hidden(),
    hiddenProvidersSaved: () => store.hiddenSaved(),
    saveProviderUse: (provider, on) =>
      store.set(provider, on).pipe(Effect.andThen(Effect.promise(() => syncNow())), Effect.orDie),
    saveProviderHidden: (provider, hidden) =>
      store.setHidden(provider, hidden).pipe(Effect.andThen(Effect.promise(() => syncNow())), Effect.orDie),
  });
}

function row(status: AgentStatus, provider: AgentProviderId) {
  return status.providers?.find((candidate) => candidate.id === provider);
}

async function instances(): Promise<MarionCodeSavedProviderInstances> {
  return Effect.runPromise(harness.client.providerInstances());
}

function enabledOf(saved: MarionCodeSavedProviderInstances, instanceId: string): boolean {
  return saved[instanceId]?.enabled !== false;
}

async function waitForInstances(check: (saved: MarionCodeSavedProviderInstances) => boolean, label: string) {
  const deadline = Date.now() + 30_000;
  let last: MarionCodeSavedProviderInstances = {};
  while (Date.now() < deadline) {
    last = await instances().catch(() => last);
    if (check(last)) return last;
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  }
  throw new Error(`${label}: ${JSON.stringify(last)}`);
}

const linkPath = join(harness.root, "marion-code", "provider-bin", "opencode");
const linked = () => {
  try {
    return lstatSync(linkPath).isSymbolicLink();
  } catch {
    return false;
  }
};

type Stage = keyof typeof stages;

function stageRows(status: AgentStatus, stage: Stage): string {
  const seen = stages[stage].map(({ id }) => {
    const current = status.providers?.find((candidate) => candidate.id === id);
    return {
      id,
      ...(current?.off === true ? { off: true } : {}),
      ...(current?.hidden === true ? { hidden: true } : {}),
    };
  });
  assert.deepStrictEqual(seen, stages[stage], `The backend rows do not match the ${stage} stage.`);
  return JSON.stringify(seen);
}

let agents = createAgents(providerUse);

try {
  await step("The old Show OpenCode choice moves to the backend one time", async () => {
    expect(
      !providerUse.hiddenSaved() && providerUse.hidden().includes("opencode"),
      "OpenCode is not hidden by default.",
    );
    storage.setItem(LEGACY_KEY, "true");
    await moveLegacyOpenCodeVisibility((hidden) => runCauseEffect(agents.setProviderHidden("opencode", hidden, true)));
    expect(storage.getItem(LEGACY_KEY) === null, "The old key is still saved.");
    expect(providerUse.hiddenSaved() && !providerUse.hidden().includes("opencode"), "The choice did not move.");
    storage.setItem(LEGACY_KEY, "false");
    await moveLegacyOpenCodeVisibility((hidden) => runCauseEffect(agents.setProviderHidden("opencode", hidden, true)));
    expect(!providerUse.hidden().includes("opencode"), "A second old value changed the saved choice.");
    expect(storage.getItem(LEGACY_KEY) === null, "The second old key is still saved.");
    const reread = new ProviderUseSettingsStore(providerUsePath);
    await runCauseEffect(reread.load());
    expect(!reread.hidden().includes("opencode"), "The moved choice is not in the file.");
    return `shown after the move; saved hidden ${JSON.stringify(reread.hidden())}`;
  });

  await step("Marion Agent starts with OpenCode and Ollama shown and on", async () => {
    await runCauseEffect(agents.initialize());
    await Effect.runPromise(
      harness.client.upsertProviderInstance("opencode", {
        driver: "opencode",
        displayName: "Owner OpenCode",
        enabled: true,
        environment: [],
      }),
    );
    await Effect.runPromise(
      harness.client.upsertProviderInstance("opencode_work", {
        driver: "opencode",
        displayName: "Work OpenCode",
        enabled: true,
        environment: [],
      }),
    );
    await syncNow();
    const status = agents.getStatus();
    expect(row(status, "opencode")?.off !== true && row(status, "opencode")?.hidden !== true, "OpenCode is not shown.");
    const saved = await instances();
    expect(enabledOf(saved, "opencode") && enabledOf(saved, "opencode_work"), JSON.stringify(saved));
    expect(enabledOf(saved, "ollama"), `Ollama is off in Marion Code: ${JSON.stringify(saved.ollama)}`);
    expect(linked(), "The opencode command is not linked.");
    return stageRows(status, "start");
  });

  await step("OpenCode off leaves every surface and Marion Code at once", async () => {
    await runCauseEffect(agents.setProviderOn("opencode", false));
    const status = agents.getStatus();
    expect(row(status, "opencode")?.off === true, "The status row is not off.");
    const detail = stageRows(status, "opencodeOff");
    const saved = await instances();
    expect(!enabledOf(saved, "opencode") && !enabledOf(saved, "opencode_work"), JSON.stringify(saved));
    expect(saved.opencode?.displayName === "Owner OpenCode", "The owner's OpenCode name was lost.");
    expect(enabledOf(saved, "ollama"), "Ollama went off with OpenCode.");
    expect(!linked(), "The opencode command is still linked.");
    return detail;
  });

  await step("OpenCode hidden as well stays hidden and off", async () => {
    await runCauseEffect(agents.setProviderHidden("opencode", true));
    const status = agents.getStatus();
    expect(
      row(status, "opencode")?.off === true && row(status, "opencode")?.hidden === true,
      "Row is not off and hidden.",
    );
    expect(providerUse.hidden().includes("opencode"), "The hidden choice is not saved.");
    return stageRows(status, "opencodeHidden");
  });

  await step("Ollama off and hidden leaves every surface and Marion Code", async () => {
    await runCauseEffect(agents.setProviderOn("ollama", false));
    expect(!enabledOf(await instances(), "ollama"), "Ollama is still on in Marion Code.");
    await runCauseEffect(agents.setProviderHidden("ollama", true));
    const status = agents.getStatus();
    expect(row(status, "ollama")?.off === true && row(status, "ollama")?.hidden === true, "Row is not off and hidden.");
    return stageRows(status, "bothHidden");
  });

  await step("Marion Code keeps the switches after its restart", async () => {
    const restarted = await Effect.runPromise(harness.service.restart());
    expect(restarted.state === "ready", `Marion Code is ${restarted.state}.`);
    const saved = await waitForInstances(
      (current) =>
        !enabledOf(current, "opencode") && !enabledOf(current, "opencode_work") && !enabledOf(current, "ollama"),
      "The switches did not come back after the restart",
    );
    expect(saved.opencode?.displayName === "Owner OpenCode", "The owner's OpenCode name was lost.");
    return `opencode ${saved.opencode?.enabled}, opencode_work ${saved.opencode_work?.enabled}, ollama ${saved.ollama?.enabled}`;
  });

  await step("Marion Agent keeps off and hidden after its restart", async () => {
    await runCauseEffect(agents.stop());
    providerUse = new ProviderUseSettingsStore(providerUsePath);
    await runCauseEffect(providerUse.load());
    agents = createAgents(providerUse);
    await runCauseEffect(agents.initialize());
    await syncNow();
    const status = agents.getStatus();
    for (const provider of ["opencode", "ollama"] as const)
      expect(
        row(status, provider)?.off === true && row(status, provider)?.hidden === true,
        `${provider}: ${JSON.stringify(row(status, provider))}`,
      );
    const detail = stageRows(status, "bothHidden");
    const saved = await instances();
    expect(!enabledOf(saved, "opencode") && !enabledOf(saved, "ollama"), JSON.stringify(saved));
    return detail;
  });

  await step("Show again brings a hidden provider back and keeps the owner's settings", async () => {
    await runCauseEffect(agents.setProviderHidden("opencode", false));
    const status = agents.getStatus();
    expect(row(status, "opencode")?.hidden !== true, "OpenCode is still hidden.");
    expect(row(status, "opencode")?.off === true, "Show turned OpenCode on.");
    expect(!providerShown(status.providers, "opencode"), "An off provider counts as shown.");
    const saved = await instances();
    expect(!enabledOf(saved, "opencode"), "OpenCode is on in Marion Code while it is off.");
    await runCauseEffect(agents.setProviderHidden("opencode", true));
    return "OpenCode is shown in Settings and stays off until the owner turns it on";
  });

  await step("Hiding Ollama does not stop a running Ollama Builder", async () => {
    await runCauseEffect(agents.setProviderHidden("ollama", false));
    await runCauseEffect(agents.setProviderOn("ollama", true)).catch(() => undefined);
    expect(!providerUse.off().includes("ollama") && !providerUse.hidden().includes("ollama"), "Ollama is not back.");
    await syncNow();
    expect(enabledOf(await instances(), "ollama"), "Ollama is not on in Marion Code.");
    const folder = harness.repository("hold-repo");
    const relay = harness.relay({
      ollamaServer: () => checkOllamaServer(ollama.address, 5_000),
      hiddenProviders: () => providerUse.hidden(),
      offProviders: () => providerUse.off(),
      runEnded: () => {
        running.delete("ollama");
        void syncNow();
      },
    });
    await Effect.runPromise(relay.load());
    ollama.state.reply = () => ({ content: "Working", hold: true });
    const chatsBefore = ollama.chats.length;
    running.add("ollama");
    const pending = runBuilder(relay, harness.run(folder, { provider: "ollama", model: "qwen3:8b" }), 120_000);
    await waitUntil(() => ollama.chats.length > chatsBefore, 60_000, "the held Ollama chat");
    await runCauseEffect(agents.setProviderHidden("ollama", true));
    const during = await instances();
    expect(enabledOf(during, "ollama"), "Marion Code turned Ollama off during the run.");
    await new Promise((resolveWait) => setTimeout(resolveWait, 1_500));
    expect(ollama.state.endedByClient === 0, "The running Ollama chat was cut.");
    expect(relay.running().length === 1, "The Builder run ended.");
    relay.stop("agent-1");
    const { report } = await pending;
    const after = await waitForInstances(
      (current) => !enabledOf(current, "ollama"),
      "Ollama did not go off after the run",
    );
    const refused = await Effect.runPromise(
      Effect.result(relay.start(harness.run(folder, { provider: "ollama", model: "qwen3:8b" }), () => undefined)),
    );
    const message = refused._tag === "Failure" ? String(refused.failure.cause) : "";
    expect(message.includes("hidden"), `A new Builder of a hidden provider was not refused: ${message}`);
    return `run ${report.status} by the owner; ollama ${after.ollama?.enabled} after the run; new run: ${message}`;
  });

  await step("Plan limits, Stats and Usage hide the providers of each backend stage", async () => {
    const result = spawnSync(
      process.execPath,
      ["run", "test:desktop", "--", "src/renderer/src/features/usage/provider-visibility-surfaces.test.ts"],
      { cwd: resolve(import.meta.dirname, ".."), encoding: "utf8", env: { ...process.env, PATH: ownerPath } },
    );
    const summary = `${result.stdout}${result.stderr}`
      .split("\n")
      .filter((line) => line.includes("Tests"))
      .join(" ");
    expect(result.status === 0, `The surface test failed: ${result.stdout}${result.stderr}`);
    return summary.trim();
  });

  await step("Control: a switch sent during a run would cut it", async () => {
    await Effect.runPromise(sendMarionCodeProviderSwitches(harness.client, []));
    const folder = harness.repository("control-repo");
    const relay = harness.relay({ ollamaServer: () => checkOllamaServer(ollama.address, 5_000) });
    await Effect.runPromise(relay.load());
    ollama.state.reply = () => ({ content: "Working", hold: true });
    ollama.state.endedByClient = 0;
    const chatsBefore = ollama.chats.length;
    const pending = runBuilder(relay, harness.run(folder, { provider: "ollama", model: "qwen3:8b" }), 120_000);
    await waitUntil(() => ollama.chats.length > chatsBefore, 60_000, "the held Ollama chat");
    await Effect.runPromise(sendMarionCodeProviderSwitches(harness.client, ["ollama"]));
    await waitUntil(() => ollama.state.endedByClient > 0 || relay.running().length === 0, 30_000, "the cut run");
    relay.stop("agent-1");
    const { report } = await pending;
    return `without the running-Builder rule the chat was cut (${ollama.state.endedByClient} closed), run ${report.status}`;
  });
} finally {
  await runCauseEffect(agents.stop()).catch(() => undefined);
  await harness.dispose();
  await ollama.close();
  await rm(root, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
}

const failed = steps.filter((entry) => !entry.ok);
process.stdout.write(`${steps.length - failed.length}/${steps.length} passed. Report: ${join(OUT, "report.json")}\n`);
if (failed.length > 0) process.exit(1);
