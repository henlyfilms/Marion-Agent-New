import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentProviderId, AgentProviderRef } from "@marion/contracts/agent-providers";
import type {
  AgentApproval,
  AgentEvent,
  AgentReasoningEffort,
  ConversationMessage,
  ModelDefaults,
  QueueSnapshot,
} from "@marion/contracts/ipc";
import { createMarionLogger } from "@marion/logging";
import { Option, Schema } from "effect";
import { ollamaServerAddress } from "../src/backend/ollama-server";
import { argument, connectChannelE2e } from "./channel-e2e-support";

const logger = createMarionLogger("live-v3-proof");
const OUT = resolve(import.meta.dirname, "../.marion-build/rework-v3-proof/live");
const HOME = homedir();
const LIVE_FOLDERS = [join(HOME, "Marion"), join(HOME, "Library/Application Support/Marion Agent Next")];
const SHARED_RUNTIMES = join(HOME, "Library/Application Support/Marion Agent Next/provider-runtimes");
const OLLAMA_MODEL = "qwen3.5:9b";
const OLLAMA_AGENT_MODEL = `ollama/${OLLAMA_MODEL}`;
const CLOUD = {
  claude: "claude-haiku-5-5",
  codex: "gpt-6-luna",
  antigravity: "gemini-4-neon",
} as const;
const ALLOWED_MODELS = new Set<string>([...Object.values(CLOUD), OLLAMA_MODEL, OLLAMA_AGENT_MODEL]);
const MIN_FREE_BYTES = 2 * 1024 ** 3;
const TURN_MS = 300_000;
const CHAIN_MS = 900_000;
const BUILDER_MS = 1_200_000;
const POLL_MS = 1_000;
const DELETE_WAIT_MS = 60_000;
const BOT_DESCRIPTION = "A live proof bot. It answers short test messages.";
const ACTIVE = new Set(["queued", "starting", "running"]);

type CloudProvider = keyof typeof CLOUD;
const CLOUD_PROVIDERS = ["claude", "codex", "antigravity"] as const satisfies readonly CloudProvider[];

type Value = string | number | boolean | null | undefined | readonly Value[] | { readonly [key: string]: Value };
type Measured = { readonly [key: string]: Value };

const decodePs = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ models: Schema.Array(Schema.Struct({ name: Schema.String })) })),
);
const decodeLogFields = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      agentId: Schema.optionalKey(Schema.String),
      provider: Schema.optionalKey(Schema.String),
      model: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
);
const decodeCustomProviders = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ providers: Schema.Array(Schema.Json) })),
);

interface Check {
  name: string;
  passed: boolean;
  measured: Measured;
}

interface Observation {
  at: number;
  agentId: string;
  statuses: string[];
}

interface Bot {
  id: string;
  name: string;
  provider: AgentProviderRef;
  model: string;
}

declare global {
  interface Window {
    liveProofApprovals?: AgentApproval[];
  }
}

if (!process.argv.includes("--allow-live-turns")) {
  logger.error(
    "This script sends real subscription and local model turns. Copy the provider-runtimes folder with `cp -cpR`, start one dev app with `MARION_DEV_PROVIDER_RUNTIMES=<copy> bun run dev`, then run it with --allow-live-turns --allow-mutations --dev-log=<path of the dev app output>.",
  );
  process.exit(2);
}

const devLogPath = argument("dev-log");
const focusLogPath = argument("focus-log");
if (!devLogPath || !existsSync(devLogPath)) {
  logger.error("Give --dev-log=<path> with the output of `bun run dev`.");
  process.exit(2);
}

function freeDiskBytes(): number {
  const line = execFileSync("df", ["-k", "/System/Volumes/Data"], { encoding: "utf8" }).trim().split("\n").at(-1) ?? "";
  return Number(line.split(/\s+/u)[3]) * 1024;
}

if (freeDiskBytes() < MIN_FREE_BYTES) {
  logger.error("Less than 2 GB of disk space is free. The proof does not start.");
  process.exit(2);
}

mkdirSync(OUT, { recursive: true });
const run = crypto.randomUUID().slice(0, 6);
const startedAt = Date.now();
const runtimesBefore = sharedRuntimesState();
const devLogStart = statSync(devLogPath).size;
const checks: Check[] = [];
const observations: Observation[] = [];
const lsofSamples: Measured[] = [];
const stackPids = new Set<number>();
const created: Bot[] = [];
const turnsByProvider: Record<string, number> = {};
const builderRuns: Measured[] = [];
const skipped: Record<string, string> = {};
const ollamaRoot = ollamaServerAddress(process.env);
let ollamaLoadedByProof = false;
let ollamaUnloaded = false;

function record(name: string, passed: boolean, measured: Measured): void {
  checks.push({ name, passed, measured });
  logger.info(`${passed ? "PASS" : "FAIL"} ${name}`, measured);
}

function randomInt(low: number, high: number): number {
  return low + Math.floor(Math.random() * (high - low + 1));
}

function hasNumber(text: string, value: number): boolean {
  return new RegExp(`(^|[^0-9])${value}([^0-9]|$)`, "u").test(text.replaceAll(",", ""));
}

function memoryBytes(): { freeGb: number; availableGb: number } {
  const text = execFileSync("vm_stat", { encoding: "utf8" });
  const pageSize = Number(/page size of (\d+) bytes/u.exec(text)?.[1] ?? 16_384);
  const pages = (label: string) => Number(new RegExp(`${label}:\\s+(\\d+)`, "u").exec(text)?.[1] ?? 0);
  const free = (pages("Pages free") + pages("Pages speculative")) * pageSize;
  const available = free + (pages("Pages inactive") + pages("Pages purgeable")) * pageSize;
  const gb = (bytes: number) => Math.round((bytes / 1024 ** 3) * 100) / 100;
  return { freeGb: gb(free), availableGb: gb(available) };
}

async function ollamaLoaded(): Promise<string[]> {
  const response = await fetch(`${ollamaRoot}/api/ps`, { signal: AbortSignal.timeout(5_000) });
  const body = Option.getOrUndefined(decodePs(await response.text()));
  return body ? body.models.map((model) => model.name) : [];
}

async function unloadOllama(): Promise<void> {
  if (ollamaUnloaded) return;
  ollamaUnloaded = true;
  await fetch(`${ollamaRoot}/api/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: OLLAMA_MODEL, keep_alive: 0 }),
    signal: AbortSignal.timeout(60_000),
  }).then((response) => response.arrayBuffer());
}

async function unloadOnSignal(signal: NodeJS.Signals): Promise<void> {
  logger.warn("A signal stops the proof. The local model is unloaded first.", { signal });
  await unloadOllama().catch((error: unknown) => logger.error("Could not unload the local model.", { error }));
  process.exit(130);
}

process.once("SIGINT", (signal) => void unloadOnSignal(signal));
process.once("SIGTERM", (signal) => void unloadOnSignal(signal));

function processTable(): { pid: number; ppid: number; command: string }[] {
  return execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 32 * 1024 ** 2 })
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
      return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] ?? "" }] : [];
    });
}

function stackOf(appPid: number): number[] {
  const table = processTable();
  const byPid = new Map(table.map((row) => [row.pid, row]));
  let root = appPid;
  for (let row = byPid.get(appPid); row && row.ppid > 1; row = byPid.get(row.ppid)) {
    const parent = byPid.get(row.ppid);
    if (!parent?.command.includes("dev-services")) break;
    root = parent.pid;
  }
  const found = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of table)
      if (found.has(row.ppid) && !found.has(row.pid)) {
        found.add(row.pid);
        grew = true;
      }
  }
  return [...found];
}

function sharedRuntimesState(): string {
  if (!existsSync(SHARED_RUNTIMES)) return "";
  return readdirSync(SHARED_RUNTIMES, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => {
      const stats = lstatSync(join(SHARED_RUNTIMES, name));
      return `${name} ${stats.size} ${stats.mtimeMs}`;
    })
    .join("\n");
}

function underLiveFolder(path: string): boolean {
  return LIVE_FOLDERS.some((folder) => path === folder || path.startsWith(`${folder}/`));
}

function sampleOpenFiles(label: string, appPid: number, profile: string): void {
  const pids = stackOf(appPid);
  for (const pid of pids) stackPids.add(pid);
  let output = "";
  try {
    output = execFileSync("lsof", ["-n", "-P", "-w", "-F", "pfn", "-p", pids.join(",")], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 ** 2,
      timeout: 60_000,
    });
  } catch (error) {
    const stdout = typeof error === "object" && error !== null && "stdout" in error ? error.stdout : "";
    output = typeof stdout === "string" ? stdout : "";
  }
  const entries: { fd: string; path: string }[] = [];
  let fd = "";
  for (const line of output.split("\n")) {
    if (line.startsWith("f")) fd = line.slice(1);
    if (line.startsWith("n/")) entries.push({ fd, path: line.slice(1) });
  }
  const live = entries.filter((entry) => underLiveFolder(entry.path));
  lsofSamples.push({
    label,
    at: new Date().toISOString(),
    pids: pids.length,
    openPaths: entries.length,
    liveFolderPaths: live.length,
    liveFolderExamples: live.slice(0, 5).map((entry) => `${entry.fd} ${entry.path.replace(HOME, "~")}`),
    devProfilePaths: entries.filter((entry) => entry.path.startsWith(profile)).length,
  });
  writeFileSync(join(OUT, "lsof-samples.json"), `${JSON.stringify(lsofSamples, null, 2)}\n`);
}

function devLogLines(): string[] {
  const buffer = readFileSync(devLogPath ?? "");
  return buffer.subarray(devLogStart).toString("utf8").split("\n");
}

function logTime(line: string): number {
  return Date.parse(line.slice(0, 24));
}

function logFields(line: string) {
  const start = line.indexOf("{");
  return (start < 0 ? undefined : Option.getOrUndefined(decodeLogFields(line.slice(start)))) ?? {};
}

function git(folder: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" }).trim();
}

function plain(message: ConversationMessage) {
  return {
    id: message.id,
    author: message.author,
    source: message.source ?? null,
    senderAgentId: message.senderAgentId ?? null,
    status: message.status,
    createdAt: message.createdAt,
    turnId: message.turnId ?? null,
    workRun: message.workRun ? { status: message.workRun.status, provider: message.workRun.provider } : null,
    text: message.text.slice(0, 400),
  };
}

const session = await connectChannelE2e("live-v3-proof");
const { page, instance } = session;
const profile = join(HOME, "Library/Application Support", instance.profile);
const customProvidersFile = join(profile, "marion-custom-providers-v1.json");
let observing = true;
let defaultsBefore: ModelDefaults | null = null;
let opencodeTurnedOff = false;
let repository: string | null = null;

const queue = (agentId: string): Promise<QueueSnapshot> =>
  page.evaluate((id) => window.marion.agent.listQueue(id), agentId);
const messages = async (agentId: string): Promise<ConversationMessage[]> =>
  (await page.evaluate((id) => window.marion.agent.readConversation(id), agentId)).messages;
const send = (agentId: string, text: string) =>
  page.evaluate((input) => window.marion.agent.sendMessage({ ...input, clientMessageId: crypto.randomUUID() }), {
    agentId,
    text,
  });

async function observeLoop(): Promise<void> {
  let lastLsof = Date.now();
  while (observing) {
    for (const bot of created) {
      const snapshot = await queue(bot.id).catch(() => null);
      if (snapshot)
        observations.push({
          at: Date.now(),
          agentId: bot.id,
          statuses: snapshot.deliveries.map((item) => item.status),
        });
    }
    const approvals = await page.evaluate(() => window.liveProofApprovals?.splice(0) ?? []).catch(() => []);
    for (const approval of approvals) await answerApproval(approval);
    if (Date.now() - lastLsof > 45_000) {
      sampleOpenFiles("periodic", instance.pid, profile);
      lastLsof = Date.now();
    }
    await page.waitForTimeout(POLL_MS);
  }
}

const approvalsSeen: Measured[] = [];

async function answerApproval(approval: AgentApproval): Promise<void> {
  const text = `${approval.command ?? ""} ${approval.reason ?? ""} ${approval.grantRoot ?? ""} ${approval.cwd ?? ""}`;
  const ours =
    repository !== null &&
    created.some((bot) => bot.id === approval.agentId) &&
    (text.includes(repository) || text.includes(realpathSync(repository)));
  approvalsSeen.push({ kind: approval.kind, ours, accepted: ours });
  if (!ours) return;
  await page.evaluate(
    (requestId) => window.marion.agent.respondToApproval({ requestId, decision: "accept" }),
    approval.requestId,
  );
}

const deletions: { name: string; provider: string; leftover: boolean; result: string; ms: number }[] = [];

async function deleteBot(id: string, name: string, provider: string, leftover: boolean): Promise<string> {
  const started = Date.now();
  const result = await Promise.race([
    page
      .evaluate((agentId) => window.marion.agent.deleteAgent(agentId).then(() => "deleted"), id)
      .catch((error: unknown) => String(error).slice(0, 200)),
    new Promise<string>((done) =>
      setTimeout(() => done(`not deleted after ${DELETE_WAIT_MS / 1000} s`), DELETE_WAIT_MS),
    ),
  ]);
  deletions.push({ name, provider, leftover, result, ms: Date.now() - started });
  return result;
}

async function createBot(
  name: string,
  provider: AgentProviderId,
  model: string,
  effort: AgentReasoningEffort | null,
  initialMessage: string,
): Promise<Bot> {
  const agent = await page.evaluate(
    (input) =>
      window.marion.agent.createAgent({
        name: input.name,
        description: input.description,
        avatarSeed: `live-proof-${input.name.toLowerCase()}`,
        avatarHue: null,
        initialMessage: input.initialMessage,
        provider: input.provider,
        model: input.model,
        ...(input.effort ? { reasoningEffort: input.effort } : {}),
      }),
    { name, provider, model, effort, initialMessage, description: BOT_DESCRIPTION },
  );
  const bot = { id: agent.id, name: agent.name, provider: agent.provider, model: agent.model };
  created.push(bot);
  return bot;
}

async function waitForAnswer(
  bot: Bot,
  label: string,
  matches: (message: ConversationMessage) => boolean,
  timeoutMs: number,
): Promise<ConversationMessage> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const list = await messages(bot.id);
    const hit = list.find(
      (message) =>
        message.author === "assistant" &&
        message.status === "completed" &&
        message.text.trim().length > 0 &&
        matches(message),
    );
    const snapshot = await queue(bot.id);
    if (hit && !snapshot.deliveries.some((delivery) => ACTIVE.has(delivery.status))) return hit;
    const failed = list.find((message) => message.status === "failed");
    if (failed) throw new Error(`${bot.name} has a failed message: ${failed.text.slice(0, 300)}`);
    const error = snapshot.deliveries.find((delivery) => delivery.error)?.error;
    if (error) throw new Error(`${bot.name} delivery error: ${error.slice(0, 300)}`);
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}. Last answer: ${list.at(-1)?.text.slice(0, 300)}`);
    await page.waitForTimeout(POLL_MS);
  }
}

async function accessOf(provider: CloudProvider) {
  const status = await page.evaluate(() => window.marion.agent.getStatus());
  const row = status.providers?.find((candidate) => candidate.id === provider);
  const keyState = await page.evaluate((id) => window.marion.getProviderApiKeyState(id), provider);
  const account = row?.accounts?.find((candidate) => candidate.id === "default");
  const apiKeyInUse = row === undefined ? "unknown" : row.apiKeyInUse === true;
  const usable =
    row?.state === "available" &&
    apiKeyInUse === false &&
    keyState.status === "missing" &&
    account?.state === "connected" &&
    account.message === null;
  return {
    usable,
    measured: {
      state: row?.state ?? "missing",
      apiKeyInUse,
      savedApiKey: keyState.status,
      defaultAccount: account ? { state: account.state, ownApiKeyNotice: account.message !== null } : null,
      planName: "not shown by the app",
    },
  };
}

function customProvidersOnDisk() {
  if (!existsSync(customProvidersFile)) return { exists: false, endpoints: 0, ollamaEndpoints: 0 };
  const providers = Option.getOrUndefined(decodeCustomProviders(readFileSync(customProvidersFile, "utf8")))?.providers;
  const ollama = (providers ?? []).filter((entry) => {
    const text = JSON.stringify(entry);
    return text.includes("11434") || text.includes('"harness":"ollama"') || text.includes('"id":"ollama"');
  });
  return {
    exists: true,
    readable: providers !== undefined,
    endpoints: providers?.length ?? -1,
    ollamaEndpoints: ollama.length,
  };
}

async function savedEndpoints() {
  const list = await page.evaluate(() => window.marion.customProviders.list());
  return {
    saved: list.length,
    savedOllama: list.filter((entry) => entry.harness === "ollama" || entry.baseUrl.includes("11434")).length,
    disk: customProvidersOnDisk(),
  };
}

function countTurns(): void {
  for (const line of devLogLines()) {
    if (!line.includes("[turn-lifecycle] A turn finished.")) continue;
    const fields = logFields(line);
    const provider = fields.provider ?? "unknown";
    turnsByProvider[provider] = (turnsByProvider[provider] ?? 0) + 1;
  }
}

try {
  sampleOpenFiles("start", instance.pid, profile);
  const leftovers = (await page.evaluate(() => window.marion.agent.listAgents())).filter(
    (agent) => agent.description === BOT_DESCRIPTION,
  );
  for (const agent of leftovers) await deleteBot(agent.id, agent.name, agent.provider, true);
  await page.evaluate(() => {
    window.liveProofApprovals = [];
    window.marion.agent.onEvent((event: AgentEvent) => {
      if (event.type === "approval") window.liveProofApprovals?.push(event.approval);
    });
  });
  defaultsBefore = await page.evaluate(() => window.marion.getModelDefaults());
  if (defaultsBefore.quotaFallback) await page.evaluate(() => window.marion.setModelDefaults({ quotaFallback: false }));
  const observer = observeLoop();

  const access = {
    claude: await accessOf("claude"),
    codex: await accessOf("codex"),
    antigravity: await accessOf("antigravity"),
  };
  record(
    "1 subscription access, no API key",
    Object.values(access).every((entry) => entry.usable),
    {
      claude: access.claude.measured,
      codex: access.codex.measured,
      antigravity: access.antigravity.measured,
    },
  );

  const endpointsBefore = await savedEndpoints();
  const modelsOffered = await page.evaluate(() => window.marion.agent.listModels());
  const offered = (provider: string, model: string) =>
    modelsOffered.some((entry) => entry.provider === provider && entry.id === model);
  const offeredModels = {
    claude: offered("claude", CLOUD.claude),
    codex: offered("codex", CLOUD.codex),
    antigravity: offered("antigravity", CLOUD.antigravity),
    ollama: offered("ollama", OLLAMA_AGENT_MODEL),
  };
  const memoryBeforeLoad = memoryBytes();
  const loadedBefore = await ollamaLoaded();

  const tasks = {
    claude: { a: randomInt(101, 999), b: randomInt(101, 999) },
    codex: { a: randomInt(101, 999), b: randomInt(101, 999) },
    antigravity: { a: randomInt(101, 999), b: randomInt(101, 999) },
    ollama: { a: randomInt(101, 999), b: randomInt(101, 999) },
  };
  const expected = {
    claude: tasks.claude.a + tasks.claude.b,
    codex: tasks.codex.a + tasks.codex.b,
    antigravity: tasks.antigravity.a + tasks.antigravity.b,
    ollama: tasks.ollama.a + tasks.ollama.b,
  };
  const question = (a: number, b: number, sign: string) =>
    `Live test ${run}. Compute ${a} ${sign} ${b}. Reply with only the number. Do not use tools.`;
  const bots: Partial<Record<CloudProvider | "ollama", Bot>> = {};
  for (const provider of CLOUD_PROVIDERS) {
    if (!access[provider].usable || !offeredModels[provider]) {
      skipped[provider] = !offeredModels[provider] ? "model not offered" : "subscription access not proven";
      continue;
    }
    const name = `${provider === "claude" ? "Lead" : provider === "codex" ? "Cobalt" : "Neon"}${run}`;
    bots[provider] = await createBot(
      name,
      provider,
      CLOUD[provider],
      "low",
      question(tasks[provider].a, tasks[provider].b, "+"),
    );
  }
  if (offeredModels.ollama) {
    ollamaLoadedByProof = !loadedBefore.includes(OLLAMA_MODEL);
    bots.ollama = await createBot(
      `Local${run}`,
      "ollama",
      OLLAMA_AGENT_MODEL,
      null,
      question(tasks.ollama.a, tasks.ollama.b, "+"),
    );
  } else skipped.ollama = "model not offered";

  const answers: Record<string, Measured> = {};
  let allAnswered = true;
  for (const key of ["claude", "codex", "antigravity", "ollama"] as const) {
    const bot = bots[key];
    if (!bot) {
      allAnswered = false;
      answers[key] = { skipped: skipped[key] };
      continue;
    }
    try {
      const answer = await waitForAnswer(bot, `${key} answer`, () => true, TURN_MS);
      const correct = hasNumber(answer.text, expected[key]);
      allAnswered &&= correct;
      answers[key] = { model: bot.model, expected: expected[key], answer: answer.text.slice(0, 200), correct };
    } catch (error) {
      allAnswered = false;
      answers[key] = { model: bot.model, expected: expected[key], error: String(error).slice(0, 400) };
    }
  }
  record("2 one real turn per model with a checkable answer", allAnswered, { offeredModels, answers });

  const loadedAfterTurn = await ollamaLoaded();
  const memoryLoaded = memoryBytes();
  sampleOpenFiles("after first turns", instance.pid, profile);

  const lead = bots.claude;
  const codex = bots.codex;
  const local = bots.ollama;
  const chainStart = Date.now();
  if (lead && codex && local) {
    const x = randomInt(21, 99);
    const y = randomInt(21, 99);
    const p = randomInt(101, 999);
    const q = randomInt(101, 999);
    const partA = `PART-A ${run}`;
    const partB = `PART-B ${run}`;
    const prompt = [
      `Automated test run ${run}. Use only the send_message tool.`,
      "In ONE turn, call send_message two times, back to back, with expectsReply true:",
      `- to agent id ${codex.id} with this text: Answer with exactly one line: ${partA} <the value of ${x} * ${y}>`,
      `- to agent id ${local.id} with this text: Answer with exactly one line: ${partB} <the value of ${p} + ${q}>`,
      "Then end your turn with one short line. Do not compute the parts yourself. Do not wait in a loop: each reply comes to you as a new message.",
      `When you have BOTH replies, answer with exactly one line: JOIN ${run} a=<the number in the ${partA} reply> b=<the number in the ${partB} reply>`,
    ].join("\n");
    const measured: Record<string, Value> = { expectedA: x * y, expectedB: p + q };
    let passed = false;
    try {
      await send(lead.id, prompt);
      const join = await waitForAnswer(
        lead,
        "the JOIN line",
        (message) => message.text.includes(`JOIN ${run}`),
        CHAIN_MS,
      );
      for (const bot of [codex, local]) await waitForAnswer(bot, `${bot.name} idle`, () => true, TURN_MS);
      const leadList = await messages(lead.id);
      const codexList = await messages(codex.id);
      const localList = await messages(local.id);
      const ownerPrompt = leadList.find(
        (message) => message.author === "user" && message.text.includes(`run ${run}. Use only`),
      );
      const time = (message: ConversationMessage | undefined) => (message ? Date.parse(message.createdAt) : Number.NaN);
      const incoming = (list: ConversationMessage[], marker: string) =>
        list.filter(
          (message) => message.author === "agent" && message.senderAgentId === lead.id && message.text.includes(marker),
        );
      const answersTo = (worker: Bot) =>
        leadList.filter(
          (message) =>
            message.author !== "assistant" && message.senderAgentId === worker.id && time(message) >= time(ownerPrompt),
        );
      const codexTask = incoming(codexList, partA);
      const localTask = incoming(localList, partB);
      const leadGotA = answersTo(codex);
      const leadGotB = answersTo(local);
      const ordered =
        time(ownerPrompt) <= time(codexTask[0]) &&
        time(ownerPrompt) <= time(localTask[0]) &&
        time(codexTask[0]) <= time(leadGotA[0]) &&
        time(localTask[0]) <= time(leadGotB[0]) &&
        time(leadGotA[0]) <= time(join) &&
        time(leadGotB[0]) <= time(join);
      const contentA = leadGotA.length === 1 && hasNumber(leadGotA[0]?.text ?? "", x * y);
      const contentB = leadGotB.length === 1 && hasNumber(leadGotB[0]?.text ?? "", p + q);
      const joined =
        new RegExp(`a=${x * y}(\\D|$)`, "u").test(join.text.replaceAll(",", "")) &&
        new RegExp(`b=${p + q}(\\D|$)`, "u").test(join.text.replaceAll(",", ""));
      const once = codexTask.length === 1 && localTask.length === 1 && leadGotA.length === 1 && leadGotB.length === 1;
      Object.assign(measured, {
        join: join.text.slice(0, 200),
        answerA: leadGotA.map((message) => message.text.slice(0, 300)),
        answerB: leadGotB.map((message) => message.text.slice(0, 300)),
        markerInAnswers: {
          a: leadGotA.some((message) => message.text.includes(partA)),
          b: leadGotB.some((message) => message.text.includes(partB)),
        },
        deliveredOnce: {
          codexTask: codexTask.length,
          localTask: localTask.length,
          leadGotA: leadGotA.length,
          leadGotB: leadGotB.length,
        },
        ordered,
        contentA,
        contentB,
        joined,
      });
      passed = ordered && contentA && contentB && joined && once;
    } catch (error) {
      measured.error = String(error).slice(0, 400);
    }
    record("4 strict three-bot chain", passed, measured);
  } else record("4 strict three-bot chain", false, { skipped: "a chain bot is missing" });
  const chainEnd = Date.now();
  sampleOpenFiles("after chain", instance.pid, profile);

  if (lead) {
    repository = mkdtempSync(join(tmpdir(), "marion-live-proof-"));
    git(repository, ["init", "-q", "-b", "main"]);
    writeFileSync(join(repository, "README.md"), "Live proof repository.\n");
    git(repository, ["add", "README.md"]);
    execFileSync(
      "git",
      ["-C", repository, "-c", "user.name=Live Proof", "-c", "user.email=proof@invalid", "commit", "-q", "-m", "Start"],
      { encoding: "utf8" },
    );
    const headBefore = git(repository, ["rev-parse", "HEAD"]);
    const token = `${randomInt(1000, 9999)}`;
    const builderPrompt = (provider: string, model: string, file: string, effort: string) =>
      [
        `Automated test run ${run}, Builder part. Call the ask_coder tool exactly once with these values:`,
        `provider "${provider}", model "${model}",${effort} worktree true, new_session true, folder "${repository}",`,
        `and this prompt: "In the current folder, create the file ${file} that contains exactly one line: BUILD ${run} ${token}. Do not change or create any other file. Do not commit. Then reply with one line: DONE ${run}."`,
        "Then end your turn with one short line.",
        `When the coder report comes, answer with exactly one line: BUILDER-OK ${run} ${file} <the status of the run>`,
      ].join("\n");
    const builderCheck = async (
      provider: string,
      model: string,
      file: string,
      effort: string,
      exactContent: boolean,
    ) => {
      const before = (await messages(lead.id)).length;
      await send(lead.id, builderPrompt(provider, model, file, effort));
      const isReport = (message: ConversationMessage) => message.text.includes("Coder report (Marion Agent note)");
      const deadline = Date.now() + BUILDER_MS;
      for (;;) {
        const after = (await messages(lead.id)).slice(before);
        const idle = !(await queue(lead.id)).deliveries.some((delivery) => ACTIVE.has(delivery.status));
        if (after.some(isReport) && idle) break;
        if (Date.now() > deadline) throw new Error(`Timed out: no ${provider} Builder report reached the bot.`);
        await page.waitForTimeout(POLL_MS);
      }
      const list = (await messages(lead.id)).slice(before);
      const finalLine = list.findLast((message) => message.author === "assistant" && message.text.trim().length > 0);
      const reports = list.filter(isReport);
      const cards = list.filter((message) => message.workRun);
      const worktrees = git(repository ?? "", ["worktree", "list", "--porcelain"])
        .split(/\n\n/u)
        .map((block) => ({
          path: /^worktree (.*)$/mu.exec(block)?.[1] ?? "",
          branch: /^branch refs\/heads\/(.*)$/mu.exec(block)?.[1] ?? null,
        }));
      const own = worktrees.slice(1).find((tree) => tree.path && existsSync(join(tree.path, file)));
      const content = own ? readFileSync(join(own.path, file), "utf8").trim() : null;
      const main = {
        branch: git(repository ?? "", ["branch", "--show-current"]),
        headUnchanged: git(repository ?? "", ["rev-parse", "HEAD"]) === headBefore,
        status: git(repository ?? "", ["status", "--porcelain", "--untracked-files=all"]),
        fileInMain: existsSync(join(repository ?? "", file)),
      };
      const outside = [repository ?? "", `${profile} Files`, join(profile, "marion-code", "worktrees")]
        .filter((root) => root !== "" && existsSync(root))
        .flatMap((root) =>
          execFileSync("find", [root, "-name", file, "-type", "f"], { encoding: "utf8", maxBuffer: 16 * 1024 ** 2 })
            .split("\n")
            .filter((path) => path !== "" && (own === undefined || !path.startsWith(`${own.path}/`))),
        );
      const measured = {
        provider,
        model,
        finalLine: finalLine?.text.slice(0, 200) ?? null,
        reports: reports.length,
        reportHead: reports.map((message) => message.text.split("\n")[0]?.slice(0, 200)),
        cards: cards.map((message) => message.workRun?.status),
        worktrees: worktrees.length,
        worktree: own
          ? { path: own.path.replace(HOME, "~"), branch: own.branch, underLiveFolder: underLiveFolder(own.path) }
          : null,
        content,
        filesOutsideWorktree: outside.map((path) => path.replace(HOME, "~")),
        main,
      };
      builderRuns.push(measured);
      return {
        measured,
        passed:
          reports.length === 1 &&
          own !== undefined &&
          own.branch !== null &&
          own.branch !== "main" &&
          !underLiveFolder(own.path) &&
          (!exactContent || content === `BUILD ${run} ${token}`) &&
          outside.length === 0 &&
          main.branch === "main" &&
          main.headUnchanged &&
          main.status === "" &&
          !main.fileInMain,
      };
    };
    try {
      const cloud = await builderCheck("claude", CLOUD.claude, "live-proof.txt", ' effort "low",', true);
      record("5a Marion Code Builder run in a worktree (cloud model)", cloud.passed, cloud.measured);
    } catch (error) {
      record("5a Marion Code Builder run in a worktree (cloud model)", false, { error: String(error).slice(0, 600) });
    }
    sampleOpenFiles("after cloud builder", instance.pid, profile);
    try {
      const status = await page.evaluate(() => window.marion.agent.getStatus());
      if (status.providers?.find((row) => row.id === "opencode")?.off !== true) {
        await page.evaluate(() => window.marion.setProviderOn({ provider: "opencode", on: false }));
        opencodeTurnedOff = true;
      }
      const memoryBeforeLocalBuilder = memoryBytes();
      const localBuilder = await builderCheck("ollama", OLLAMA_AGENT_MODEL, "local-proof.txt", "", false);
      record("5b Builder run with the local Ollama model, OpenCode off", localBuilder.passed, {
        ...localBuilder.measured,
        memoryBeforeLocalBuilder,
      });
    } catch (error) {
      record("5b Builder run with the local Ollama model, OpenCode off", false, { error: String(error).slice(0, 600) });
    }
  } else record("5a Marion Code Builder run in a worktree (cloud model)", false, { skipped: "no Claude lead" });
  sampleOpenFiles("after builders", instance.pid, profile);

  observing = false;
  await observer;

  const holdLines = devLogLines().filter(
    (line) => line.includes("A queued message waits.") && line.includes('"reason":"machine"'),
  );
  const finalQueues = new Map<string, QueueSnapshot>();
  for (const bot of created) finalQueues.set(bot.id, await queue(bot.id));
  const lastAnswerAt = new Map<string, number>();
  for (const bot of created)
    for (const message of await messages(bot.id))
      if (message.author === "assistant")
        lastAnswerAt.set(bot.id, Math.max(lastAnswerAt.get(bot.id) ?? 0, Date.parse(message.createdAt)));
  const holds = holdLines.map((line) => {
    const fields = logFields(line);
    const agentId = fields.agentId ?? "";
    const at = logTime(line);
    const ranLater = observations.some(
      (item) =>
        item.agentId === agentId &&
        item.at >= at &&
        item.statuses.some((status) => status === "starting" || status === "running"),
    );
    const answeredLater = (lastAnswerAt.get(agentId) ?? 0) >= at;
    const queuedAtEnd = (finalQueues.get(agentId)?.deliveries ?? []).some((delivery) => delivery.status === "queued");
    return { line, agentId, ended: (ranLater || answeredLater) && !queuedAtEnd };
  });
  writeFileSync(join(OUT, "machine-holds.log"), holdLines.join("\n") + (holdLines.length ? "\n" : ""));
  record(
    "4b no machine hold without an end",
    holds.every((hold) => hold.ended),
    {
      machineHolds: holds.length,
      duringChain: holds.filter((hold) => logTime(hold.line) >= chainStart && logTime(hold.line) <= chainEnd).length,
      neverEnded: holds.filter((hold) => !hold.ended).length,
      agentsWithHolds: [
        ...new Set(holds.map((hold) => created.find((bot) => bot.id === hold.agentId)?.name ?? "other")),
      ],
    },
  );

  const turnLines = devLogLines().filter((line) => line.includes("[turn-lifecycle] A turn finished."));
  writeFileSync(join(OUT, "turns.log"), turnLines.join("\n") + (turnLines.length ? "\n" : ""));
  const namedModels = turnLines.flatMap((line) => logFields(line).model ?? []);
  const modelsUsed = [...new Set(namedModels)];
  const fallbackLines = devLogLines().filter((line) => /moves (the turn )?to (its|a) backup model/u.test(line));
  countTurns();
  record(
    "2b only the listed models ran turns",
    modelsUsed.every((model) => ALLOWED_MODELS.has(model)) && fallbackLines.length === 0,
    {
      modelsUsed,
      turnsWithoutModelInLog: turnLines.length - namedModels.length,
      backupModelMoves: fallbackLines.length,
      turnsByProvider,
      builderRuns: builderRuns.length,
    },
  );

  const endpointsAfter = await savedEndpoints();
  const noSavedEndpoint = (value: Awaited<ReturnType<typeof savedEndpoints>>) =>
    value.saved === 0 && value.savedOllama === 0 && value.disk.ollamaEndpoints === 0 && value.disk.endpoints === 0;
  record(
    "3 Ollama found by automatic discovery only",
    offeredModels.ollama && noSavedEndpoint(endpointsBefore) && noSavedEndpoint(endpointsAfter),
    { offered: offeredModels.ollama, before: endpointsBefore, after: endpointsAfter },
  );

  await unloadOllama();
  let loadedAfterUnload = await ollamaLoaded();
  for (let attempt = 0; attempt < 30 && loadedAfterUnload.includes(OLLAMA_MODEL); attempt += 1) {
    await page.waitForTimeout(1_000);
    loadedAfterUnload = await ollamaLoaded();
  }
  const memoryAfterUnload = memoryBytes();
  record(
    "6 qwen3.5:9b unloaded and memory back",
    !loadedAfterUnload.includes(OLLAMA_MODEL) && loadedAfterTurn.includes(OLLAMA_MODEL),
    {
      loadedBefore,
      loadedAfterTurn,
      loadedAfterUnload,
      loadedByProof: ollamaLoadedByProof,
      memoryBeforeLoad,
      memoryLoaded,
      memoryAfterUnload,
    },
  );
} catch (error) {
  record("script", false, { error: String(error).slice(0, 800) });
} finally {
  observing = false;
  await unloadOllama().catch((error: unknown) => record("6 unload", false, { error: String(error) }));
  const cleanup: Record<string, string> = {};
  if (opencodeTurnedOff)
    await page.evaluate(() => window.marion.setProviderOn({ provider: "opencode", on: true })).catch(() => undefined);
  if (defaultsBefore?.quotaFallback)
    await page.evaluate(() => window.marion.setModelDefaults({ quotaFallback: true })).catch(() => undefined);
  for (const bot of created) {
    const snapshot = await queue(bot.id).catch(() => null);
    for (const delivery of snapshot?.deliveries ?? [])
      if (delivery.turnId && (delivery.status === "starting" || delivery.status === "running"))
        await page
          .evaluate((input) => window.marion.agent.interrupt(input), { agentId: bot.id, turnId: delivery.turnId })
          .catch(() => undefined);
    const conversation = await messages(bot.id).catch(() => []);
    writeFileSync(
      join(OUT, `conversation-${bot.provider}.json`),
      `${JSON.stringify(conversation.map(plain), null, 2)}\n`,
    );
  }
  if (!process.argv.includes("--keep"))
    for (const bot of created) cleanup[bot.name] = await deleteBot(bot.id, bot.name, bot.provider, false);
  const botsLeft = (await page.evaluate(() => window.marion.agent.listAgents()).catch(() => [])).filter(
    (agent) => agent.description === BOT_DESCRIPTION,
  );
  record(
    "9 proof bots deleted, also a Codex bot",
    deletions.length > 0 && deletions.every((entry) => entry.result === "deleted") && botsLeft.length === 0,
    { deletions, botsLeft: botsLeft.map((agent) => agent.name) },
  );
  if (repository) {
    for (const tree of git(repository, ["worktree", "list", "--porcelain"]).split(/\n\n/u).slice(1)) {
      const path = /^worktree (.*)$/mu.exec(tree)?.[1];
      if (path)
        try {
          execFileSync("git", ["-C", repository, "worktree", "remove", "--force", path]);
        } catch (error) {
          cleanup[path] = String(error).slice(0, 200);
        }
    }
    rmSync(repository, { recursive: true, force: true });
    cleanup.repository = "removed";
  }
  sampleOpenFiles("end", instance.pid, profile);
  const liveOpen = lsofSamples.reduce((sum, sample) => sum + Number(sample.liveFolderPaths), 0);
  const runtimesUnchanged = sharedRuntimesState() === runtimesBefore;
  const logLines = devLogLines();
  const liveInLog = logLines.filter((line) => LIVE_FOLDERS.some((folder) => line.includes(folder)));
  const profileLog = join(profile, "logs/main/main.log");
  const profileLogLive = existsSync(profileLog)
    ? readFileSync(profileLog, "utf8")
        .split("\n")
        .filter((line) => logTime(line) >= startedAt && LIVE_FOLDERS.some((folder) => line.includes(folder)))
    : [];
  record(
    "8 live folders untouched by the dev app",
    liveOpen === 0 && liveInLog.length === 0 && profileLogLive.length === 0 && runtimesUnchanged,
    {
      lsofSamples: lsofSamples.length,
      stackPids: stackPids.size,
      liveFolderOpenFiles: liveOpen,
      sharedRuntimesUnchanged: runtimesUnchanged,
      devLogLinesWithLiveFolder: liveInLog.length,
      profileLogLinesWithLiveFolder: profileLogLive.length,
      devProfile: instance.profile,
    },
  );
  if (focusLogPath && existsSync(focusLogPath)) {
    const lines = readFileSync(focusLogPath, "utf8").split("\n");
    const faults = lines.filter((line) => line.includes("FAULT"));
    record("7 no focus fault while the proof ran", faults.length === 0, {
      watcherLines: lines.length,
      faultLines: faults.length,
      faultsFromStack: faults.filter((line) =>
        [...stackPids].some((pid) => line.includes(`[${pid}]`) || line.includes(`pid ${pid} `)),
      ).length,
    });
  } else record("7 no focus fault while the proof ran", false, { error: "no --focus-log" });
  const report = {
    run,
    startedAt: new Date(startedAt).toISOString(),
    endedAt: new Date().toISOString(),
    devInstance: instance.instanceId,
    turnsByProvider,
    builderRuns: builderRuns.length,
    skipped,
    approvals: approvalsSeen,
    cleanup,
    checks,
    passed: checks.length > 0 && checks.every((check) => check.passed),
  };
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await session.close();
  logger.info(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}`);
  if (!report.passed) process.exitCode = 1;
}
