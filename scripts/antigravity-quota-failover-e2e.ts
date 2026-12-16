import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type AgentEvent, type AgentFailoverPolicy } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { CoderRecoveryEntry } from "../src/main/coder-recovery";

const OUT = resolve(import.meta.dirname, "../.marion-build/antigravity-quota-failover-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-antigravity-quota-failover-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const install = join(root, "antigravity");
const fakeAgy = join(install, "1.5.4", "bin", "antigravity");
const logPath = join(root, "agy.jsonl");
const BACKUP = "gemini-flash";
const CONTINUATION =
  "The previous provider stopped after starting this task: it reached its usage limit or failed with an error.";

process.env.HOME = home;
process.env.GEMINI_HOME = join(home, ".gemini");
process.env.MARION_ANTIGRAVITY_PATH = fakeAgy;
process.env.FAKE_AGY_LOG = logPath;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");
const { startWorkRun, endWorkRun } = await import("../src/backend/agent/work-run-cards");
const { ToolOperationFailed } = await import("../src/backend/agent/tool-operation");
const { startBuilderThreadHarness } = await import("./builder-thread-fakes/harness");

const FAKE_AGY = `#!/usr/bin/env node
const fs = require("node:fs");
const NL = String.fromCharCode(10);
if (process.argv[2] === "--version") {
  process.stdout.write("1.5.4" + NL);
  process.exit(0);
}
const log = (entry) => fs.appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify(entry) + NL);
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
const MODELS = ["gemini-quota-a", "gemini-quota-b", "gemini-quota-c", "gemini-quota-d", "gemini-quota-e", "gemini-quota-f", "gemini-quota-g", "gemini-spent", "gemini-rate", "gemini-rate-b", "gemini-net", "gemini-gone", "gemini-gone-b", "gemini-gone-c", "gemini-gone-d", "gemini-license", "gemini-credits-a", "gemini-credits-b", "gemini-lost", "gemini-reset", "gemini-reset-b", "gemini-reset-c", "gemini-reset-d", "gemini-reset-e", "gemini-reset-f", "gemini-flash"];
const models = { availableModels: MODELS.map((modelId) => ({ modelId, name: modelId })) };
const current = new Map();
const setup = (sessionId) => ({ sessionId, models: { ...models, currentModelId: current.get(sessionId) ?? MODELS[0] } });
const update = (sessionId, value) => write({ method: "session/update", params: { sessionId, update: value } });
let sessions = 0;
function handle(message) {
  const params = message.params ?? {};
  if (message.id === undefined) return;
  if (message.method === "initialize")
    return write({ id: message.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } });
  if (message.method === "session/new") return write({ id: message.id, result: setup("agy-" + process.pid + "-" + ++sessions) });
  if (message.method === "session/resume" || message.method === "session/load") return write({ id: message.id, result: setup(params.sessionId) });
  if (message.method === "session/set_model") {
    current.set(params.sessionId, params.modelId);
    return write({ id: message.id, result: {} });
  }
  if (message.method === "session/prompt") {
    const text = params.prompt.map((block) => block.text ?? "").join("");
    const model = current.get(params.sessionId) ?? MODELS[0];
    const quota = (model.startsWith("gemini-quota-") || model === "gemini-spent") && text.includes("QUOTA-NOW");
    const rate = model.startsWith("gemini-rate") && text.includes("RATE-NOW");
    const net = model === "gemini-net" && text.includes("NET-NOW");
    const gone = model.startsWith("gemini-gone") && text.includes("GONE-NOW");
    const license = model === "gemini-license" && text.includes("LICENSE-NOW");
    const credits = model.startsWith("gemini-credits-") && text.includes("CREDITS-NOW");
    const lost = model === "gemini-lost" && text.includes("LOST-NOW");
    const reset = model.startsWith("gemini-reset") && text.includes("RESET-NOW");
    const wrote = text.includes("WRITE-FIRST") && !text.includes(${JSON.stringify(CONTINUATION)});
    if (wrote) {
      fs.appendFileSync(process.env.FAKE_AGY_LOG + ".effect", "write" + NL);
      update(params.sessionId, { sessionUpdate: "tool_call", toolCallId: "write-" + Date.now(), title: "Write result.txt", kind: "edit", status: "completed", rawInput: { path: "result.txt" } });
    }
    log({ model, quota: quota || credits || reset, rate: rate || net || gone || license || lost, text });
    if (lost || reset) {
      if (text.includes("ACT-FIRST"))
        update(params.sessionId, { sessionUpdate: "tool_call", toolCallId: "read-" + Date.now(), title: "Read notes.txt", kind: "read", status: "completed", rawInput: { path: "notes.txt" } });
      const failure = lost
        ? "\u26A0 Agent execution error: agent executor error: Error 404, Message: Requested entity was not found., Status: NOT_FOUND, Details: []"
        : "\u26A0 Agent execution error: agent executor error: Error 429, Message: Quota exhausted for this model., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:42s] map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:cloudcode-pa.googleapis.com metadata:map[model:gemini-reset quotaResetDelay:1h0m0s] reason:QUOTA_EXHAUSTED]]";
      update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: NL + failure } });
      return write({ id: message.id, result: { stopReason: "end_turn" } });
    }
    if (credits) {
      if (text.includes("ACT-FIRST"))
        update(params.sessionId, { sessionUpdate: "tool_call", toolCallId: "read-" + Date.now(), title: "Read notes.txt", kind: "read", status: "completed", rawInput: { path: "notes.txt" } });
      update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: NL + "\u26A0 Your AI credits balance is too low to continue." } });
      return write({ id: message.id, result: { stopReason: "end_turn" } });
    }
    if (net || gone || license) {
      const failure = license
        ? "\u26A0 Agent execution error: agent executor error: Error 403, Message: You do not have a valid license of this product., Status: PERMISSION_DENIED, Details: []"
        : net
        ? "\u26A0 Agent execution terminated due to error: Post https://cloudcode-pa.googleapis.com/v1internal:streamGenerateContent: read tcp 192.0.2.5:5555->198.51.100.1:443: read: connection reset by peer"
        : model === "gemini-gone"
          ? "\u26A0 Unknown model ID: " + model
          : model === "gemini-gone-c"
            ? "\u26A0 Agent execution error: request failed with code 410 Gone"
            : model === "gemini-gone-d"
              ? "\u26A0 The model " + model + " has been retired"
              : "\u26A0 Model " + model + " is unavailable for this account";
      update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: NL + failure } });
      return write({ id: message.id, result: { stopReason: "end_turn" } });
    }
    if (rate) {
      if (text.includes("ACT-FIRST"))
        update(params.sessionId, { sessionUpdate: "tool_call", toolCallId: "read-" + Date.now(), title: "Read notes.txt", kind: "read", status: "completed", rawInput: { path: "notes.txt" } });
      update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: NL + "\u26A0 Agent execution error: request failed with code 429" } });
      return write({ id: message.id, result: { stopReason: "end_turn" } });
    }
    if (quota) {
      if (text.includes("ACT-FIRST") && model !== "gemini-spent")
        update(params.sessionId, { sessionUpdate: "tool_call", toolCallId: "read-" + Date.now(), title: "Read notes.txt", kind: "read", status: "completed", rawInput: { path: "notes.txt" } });
      update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: NL + "\u26A0 Usage Limit Reached" + NL + NL + "You have reached your current quota for this period. Your limit will reset in 6 days, 22 hours." } });
      return write({ id: message.id, result: { stopReason: "end_turn" } });
    }
    update(params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } });
    return write({ id: message.id, result: { stopReason: "end_turn" } });
  }
  write({ id: message.id, result: {} });
}
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf(NL)) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
setInterval(() => {}, 1000);
`;

interface Prompt {
  model: string;
  quota: boolean;
  rate: boolean;
  text: string;
}

interface CaseReport {
  name: string;
  status: string;
  model: string | undefined;
  prompts: { model: string; quota: boolean; rate: boolean; continuation: boolean; workSteps: boolean }[];
  errors: number;
  passed: boolean;
}

let builderServer: Awaited<ReturnType<typeof startBuilderThreadHarness>> | undefined;
const report: { cases: CaseReport[]; passed: boolean; error?: string } = { cases: [], passed: false };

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

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function prompts(): Prompt[] {
  let text = "";
  try {
    text = readFileSync(logPath, "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

await mkdir(join(install, "1.5.4", "bin"), { recursive: true });
await writeFile(fakeAgy, FAKE_AGY, { mode: 0o755 });
const events: AgentEvent[] = [];
function newBackend() {
  const database = new MarionDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "antigravity",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "antigravity"),
  });
  agents.on("event", (event) => events.push(event));
  return { database, store, mailbox, agents };
}
let { database, store, mailbox, agents } = newBackend();

const idle = (agentId: string) =>
  agents
    .listQueue(agentId)
    .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status));

async function startCase(
  name: string,
  model: string,
  automatic: boolean,
  text: string,
  order: readonly string[],
  failoverPolicy: AgentFailoverPolicy,
) {
  const agent = await runCauseEffect(
    agents.createAgent({
      name,
      description: "Checks a spent Gemini quota.",
      avatarSeed: model,
      avatarHue: null,
      provider: "antigravity",
      model,
      initialMessage: "Hello.",
    }),
  );
  await waitFor(`${name}: the first turn`, () => idle(agent.id));
  assert.equal(agent.failoverPolicy, "hold", `${name}: a new bot waits for the reset by default`);
  await runCauseEffect(
    agents.updateAgent({
      agentId: agent.id,
      failoverPolicy,
      backupModels: { automatic, order: order.map((backup) => ({ provider: "antigravity", model: backup })) },
    }),
  );
  const since = events.length;
  const before = prompts().length;
  const receipt = await runCauseEffect(agents.sendMessage({ agentId: agent.id, text }));
  const deliveryId = receipt.deliveries[0]?.id;
  assert.ok(deliveryId, `${name}: the message has a delivery`);
  return { agent, since, before, deliveryId };
}

function caseReport(name: string, agentId: string, status: string, since: number, before: number): CaseReport {
  return {
    name,
    status,
    model: store.list().find((candidate) => candidate.id === agentId)?.model,
    prompts: prompts()
      .slice(before)
      .map((prompt) => ({
        model: prompt.model,
        quota: prompt.quota,
        rate: prompt.rate,
        continuation: prompt.text.includes(CONTINUATION),
        workSteps: prompt.text.includes("Read notes.txt"),
      })),
    errors: events.slice(since).filter((event) => event.type === "error" && event.agentId === agentId).length,
    passed: false,
  };
}

async function holdCase(
  name: string,
  model: string,
  automatic: boolean,
  text: string,
  failoverPolicy: AgentFailoverPolicy,
): Promise<CaseReport> {
  const { agent, since, before, deliveryId } = await startCase(name, model, automatic, text, [BACKUP], failoverPolicy);
  const status = await waitFor(`${name}: the message to wait for the reset`, () => {
    const delivery = mailbox.getDelivery(deliveryId);
    return delivery?.delivery.status === "queued" &&
      delivery.resumeAfterUsageLimit &&
      agents.getRuntimeSnapshot().usageLimits?.some((limit) => limit.agentId === agent.id && limit.resetsAt !== null)
      ? "queued"
      : null;
  });
  const result = caseReport(name, agent.id, status, since, before);
  report.cases.push(result);
  assert.deepEqual(
    result.prompts.map((prompt) => prompt.model),
    [model],
    `${name}: only the own model runs`,
  );
  assert.equal(result.model, model, `${name}: the agent stays on its own model`);
  assert.equal(result.errors, 0, `${name}: no error shows`);
  assert.equal(
    store.list().find((candidate) => candidate.id === agent.id)?.usageLimitReturn,
    undefined,
    `${name}: the agent did not move`,
  );
  await runCauseEffect(agents.cancelQueuedMessage(agent.id, deliveryId));
  result.passed = true;
  return result;
}

async function runCase(
  name: string,
  model: string,
  automatic: boolean,
  text: string,
  order: readonly string[] = [BACKUP],
  failoverPolicy: AgentFailoverPolicy = "inherit",
): Promise<CaseReport> {
  const { agent, since, before, deliveryId } = await startCase(name, model, automatic, text, order, failoverPolicy);
  const status = await waitFor(`${name}: the message to end`, () => {
    const value = mailbox.getDelivery(deliveryId)?.delivery.status;
    return value === "completed" || value === "failed" || value === "interrupted" ? value : null;
  });
  const result = caseReport(name, agent.id, status, since, before);
  report.cases.push(result);
  assert.equal(status, "completed", `${name}: ${mailbox.getDelivery(deliveryId)?.delivery.error ?? status}`);
  assert.equal(result.model, BACKUP, `${name}: the agent is on the backup model`);
  assert.equal(result.errors, 0, `${name}: no error shows`);
  return result;
}

try {
  await runCauseEffect(agents.initialize());

  const before = await runCase("quota before work", "gemini-quota-a", true, "QUOTA-NOW");
  assert.deepEqual(
    before.prompts.map((prompt) => [prompt.model, prompt.continuation]),
    [
      ["gemini-quota-a", false],
      [BACKUP, false],
    ],
    "The message runs again on the backup, as a new message.",
  );
  before.passed = true;

  const after = await runCase("quota after work, switch without asking", "gemini-quota-b", true, "ACT-FIRST QUOTA-NOW");
  assert.deepEqual(
    after.prompts.map((prompt) => [prompt.model, prompt.continuation]),
    [
      ["gemini-quota-b", false],
      [BACKUP, true],
    ],
    "The backup continues the started work.",
  );
  after.passed = true;

  const backupPolicy = await runCase(
    "quota after work, backup policy",
    "gemini-quota-f",
    true,
    "ACT-FIRST QUOTA-NOW",
    [BACKUP],
    "backup",
  );
  assert.deepEqual(
    backupPolicy.prompts.map((prompt) => [prompt.model, prompt.continuation]),
    [
      ["gemini-quota-f", false],
      [BACKUP, true],
    ],
    "A bot set to use its backup moves the started work to the backup.",
  );
  backupPolicy.passed = true;

  await holdCase(
    "quota after work, ask before switching, waits for the reset",
    "gemini-quota-c",
    false,
    "ACT-FIRST QUOTA-NOW",
    "inherit",
  );
  await holdCase(
    "quota after work, hold policy with automatic backups, waits for the reset",
    "gemini-quota-d",
    true,
    "ACT-FIRST QUOTA-NOW",
    "hold",
  );
  await holdCase(
    "429 after work, hold policy, waits for the reset",
    "gemini-reset-e",
    true,
    "ACT-FIRST RESET-NOW",
    "hold",
  );

  const chained = await runCase(
    "quota after work, first backup spent too",
    "gemini-quota-g",
    true,
    "ACT-FIRST QUOTA-NOW",
    ["gemini-spent", BACKUP],
  );
  assert.deepEqual(
    chained.prompts.map((prompt) => [prompt.model, prompt.continuation, prompt.workSteps]),
    [
      ["gemini-quota-g", false, false],
      ["gemini-spent", true, true],
      [BACKUP, true, true],
    ],
    "The next backup continues the work that the first provider started.",
  );
  chained.passed = true;

  const rate = await runCase("rate limit before work", "gemini-rate", true, "RATE-NOW");
  assert.deepEqual(
    rate.prompts.map((prompt) => [prompt.model, prompt.continuation]),
    [
      ["gemini-rate", false],
      [BACKUP, false],
    ],
    "The message runs again on the backup after a rate limit.",
  );
  rate.passed = true;

  const rateAfter = await runCase(
    "rate limit after work, switch without asking",
    "gemini-rate-b",
    true,
    "ACT-FIRST RATE-NOW",
  );
  assert.deepEqual(
    rateAfter.prompts.map((prompt) => [prompt.model, prompt.continuation, prompt.workSteps]),
    [
      ["gemini-rate-b", false, false],
      [BACKUP, true, true],
    ],
    "The backup continues the work that a rate limit stopped.",
  );
  rateAfter.passed = true;

  const lostAfter = await runCase("404 after work", "gemini-lost", true, "ACT-FIRST LOST-NOW");
  assert.deepEqual(
    lostAfter.prompts.map((prompt) => [prompt.model, prompt.continuation, prompt.workSteps]),
    [
      ["gemini-lost", false, false],
      [BACKUP, true, true],
    ],
    "The backup continues the work that a 404 after the first answer stopped.",
  );
  lostAfter.passed = true;

  async function createReporter(name: string, model: string) {
    const agent = await runCauseEffect(
      agents.createAgent({
        name,
        description: "Checks a Google quota rejection.",
        avatarSeed: model,
        avatarHue: null,
        provider: "antigravity",
        model,
        initialMessage: "Hello.",
      }),
    );
    await waitFor(`${name}: the first turn`, () => idle(agent.id));
    await runCauseEffect(agents.updateAgent({ agentId: agent.id, failoverPolicy: "inherit" }));
    return agent;
  }

  const requester = await createReporter("Requester", BACKUP);
  const reporter = await createReporter("Reporter", "gemini-reset");
  await runCauseEffect(
    agents.updateAgent({
      agentId: reporter.id,
      backupModels: { automatic: true, order: [{ provider: "antigravity", model: "gemini-reset-b" }] },
    }),
  );
  const delegatedText = "WRITE-FIRST RESET-NOW. Preserve this delegated request.";
  const parkedAt = Date.now();
  const delegatedEvents = events.length;
  const delegated = await runCauseEffect(
    mailbox.enqueue({
      sender: { kind: "agent", agentId: requester.id },
      recipientAgentIds: [reporter.id],
      text: delegatedText,
      expectsReply: true,
    }),
  );
  const delegatedId = delegated.deliveries[0]?.id;
  assert.ok(delegatedId);
  agents.turnLimitsChanged();
  const held = await waitFor("both reporter models to reach quota", () => {
    const snapshot = agents.getRuntimeSnapshot();
    if (
      !snapshot.usageLimitedModels?.some(({ model }) => model === "gemini-reset") ||
      !snapshot.usageLimitedModels?.some(({ model }) => model === "gemini-reset-b") ||
      mailbox.getDelivery(delegatedId)?.delivery.status !== "queued"
    )
      return null;
    return snapshot.usageLimits?.find(({ agentId }) => agentId === reporter.id);
  });
  assert.ok(held.resetsAt !== null && held.resetsAt * 1000 - parkedAt >= 3_600_000);
  assert.equal(mailbox.hasReplyFrom(reporter.id, delegated.messageId), false);
  const parked = mailbox.getDelivery(delegatedId);
  assert.equal(parked?.delivery.text, delegatedText);
  assert.ok(parked?.resumeAfterUsageLimit?.workSteps.includes("Write result.txt"));
  const knownHold = await runCauseEffect(
    mailbox.enqueue({
      sender: { kind: "agent", agentId: requester.id },
      recipientAgentIds: [reporter.id],
      text: "Preflight checks the existing quota hold.",
    }),
  );
  const preflightId = knownHold.deliveries[0]?.id;
  assert.ok(preflightId);
  agents.turnLimitsChanged();
  assert.equal(mailbox.getDelivery(preflightId)?.delivery.status, "queued");
  assert.equal(prompts().filter(({ text }) => text.includes(delegatedText)).length, 2);

  await runCauseEffect(
    agents.updateAgent({
      agentId: reporter.id,
      backupModels: { automatic: true, order: [{ provider: "antigravity", model: BACKUP }] },
    }),
  );
  await waitFor(
    "the original delegation to finish",
    () => mailbox.getDelivery(delegatedId)?.delivery.status === "completed",
  );
  await waitFor(
    "the request held at preflight to finish",
    () => mailbox.getDelivery(preflightId)?.delivery.status === "completed",
  );
  const attempts = prompts().filter(({ text }) => text.includes(delegatedText));
  assert.deepEqual(
    attempts.map(({ model, text }) => [model, text.includes(CONTINUATION)]),
    [
      ["gemini-reset", false],
      ["gemini-reset-b", true],
      [BACKUP, true],
    ],
  );
  const preflightAttempts = prompts().filter(({ text }) => text.includes("Preflight checks the existing quota hold."));
  assert.deepEqual(
    preflightAttempts.map(({ model }) => model),
    [BACKUP],
  );
  assert.equal(readFileSync(`${logPath}.effect`, "utf8"), "write\n");
  assert.ok(!events.slice(delegatedEvents).some((event) => event.type === "error" && event.agentId === reporter.id));
  report.cases.push({
    name: "delegated quota after an effect, all models limited, and preflight",
    status: "completed",
    model: BACKUP,
    prompts: attempts.map(({ model, quota, rate, text }) => ({
      model,
      quota,
      rate,
      continuation: text.includes(CONTINUATION),
      workSteps: text.includes("Write result.txt"),
    })),
    errors: 0,
    passed: true,
  });

  const heldRoutineReporter = await createReporter("Held Routine Reporter", "gemini-reset-f");
  await runCauseEffect(
    agents.updateAgent({
      agentId: heldRoutineReporter.id,
      backupModels: { automatic: true, order: [{ provider: "antigravity", model: BACKUP }] },
    }),
  );
  const heldRoutine = agents.createRoutine({
    agentId: heldRoutineReporter.id,
    name: "Held quota routine",
    instruction: "ACT-FIRST RESET-NOW. Finish this routine after the reset.",
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
    runIn: "thread",
    limitPolicy: "wait",
  });
  const heldRoutineEvents = events.length;
  const heldRun = await runCauseEffect(
    agents.testRoutine({ agentId: heldRoutineReporter.id, routineId: heldRoutine.id }),
  );
  const heldRoutineDelivery = heldRun.deliveryId;
  assert.ok(heldRoutineDelivery);
  await waitFor("the routine of a bot that inherits the app setting to wait for the reset", () => {
    const delivery = mailbox.getDelivery(heldRoutineDelivery);
    return (
      delivery?.delivery.status === "queued" &&
      delivery.resumeAfterUsageLimit &&
      agents.getRuntimeSnapshot().usageLimits?.some(({ agentId }) => agentId === heldRoutineReporter.id)
    );
  });
  const heldRoutineAttempts = prompts().filter(({ text }) => text.includes(heldRoutine.instruction));
  assert.deepEqual(
    heldRoutineAttempts.map(({ model }) => model),
    ["gemini-reset-f"],
    "A routine turn of a bot that inherits the app setting never moves to the backup.",
  );
  assert.equal(store.list().find(({ id }) => id === heldRoutineReporter.id)?.model, "gemini-reset-f");
  assert.ok(
    !events
      .slice(heldRoutineEvents)
      .some((event) => event.type === "error" && event.agentId === heldRoutineReporter.id),
  );
  await runCauseEffect(agents.cancelQueuedMessage(heldRoutineReporter.id, heldRoutineDelivery));
  report.cases.push({
    name: "routine quota of a bot that inherits the app setting waits for the reset",
    status: "queued",
    model: "gemini-reset-f",
    prompts: heldRoutineAttempts.map(({ model, quota, rate, text }) => ({
      model,
      quota,
      rate,
      continuation: text.includes(CONTINUATION),
      workSteps: text.includes("Read notes.txt"),
    })),
    errors: 0,
    passed: true,
  });

  const routineReporter = await createReporter("Routine Reporter", "gemini-reset-c");
  await runCauseEffect(
    agents.updateAgent({
      agentId: routineReporter.id,
      failoverPolicy: "backup",
      backupModels: { automatic: true, order: [{ provider: "antigravity", model: BACKUP }] },
    }),
  );
  const routine = agents.createRoutine({
    agentId: routineReporter.id,
    name: "Quota routine",
    instruction: "WRITE-FIRST RESET-NOW. Finish this routine.",
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
    runIn: "thread",
    limitPolicy: "wait",
  });
  const routineEvents = events.length;
  const run = await runCauseEffect(agents.testRoutine({ agentId: routineReporter.id, routineId: routine.id }));
  assert.ok(run.deliveryId);
  const routineDelivery = run.deliveryId;
  await waitFor(
    "the original routine delivery to finish",
    () => mailbox.getDelivery(routineDelivery)?.delivery.status === "completed",
  );
  const routineAttempts = prompts().filter(({ text }) => text.includes(routine.instruction));
  assert.deepEqual(
    routineAttempts.map(({ model, text }) => [model, text.includes(CONTINUATION)]),
    [
      ["gemini-reset-c", false],
      [BACKUP, true],
    ],
  );
  assert.ok(
    routineAttempts[1]?.text.includes("Write result.txt"),
    "The routine continuation carries its completed write.",
  );
  assert.equal(readFileSync(`${logPath}.effect`, "utf8"), "write\nwrite\n");
  assert.ok(
    !events.slice(routineEvents).some((event) => event.type === "error" && event.agentId === routineReporter.id),
  );
  report.cases.push({
    name: "routine quota after a tool completes",
    status: "completed",
    model: BACKUP,
    prompts: routineAttempts.map(({ model, quota, rate, text }) => ({
      model,
      quota,
      rate,
      continuation: text.includes(CONTINUATION),
      workSteps: text.includes("Write result.txt"),
    })),
    errors: 0,
    passed: true,
  });

  for (const [name, model, text] of [
    ["dropped connection before work", "gemini-net", "NET-NOW"],
    ["unknown model before work", "gemini-gone", "GONE-NOW"],
    ["unavailable model before work", "gemini-gone-b", "GONE-NOW"],
    ["410 Gone model before work", "gemini-gone-c", "GONE-NOW"],
    ["retired model before work", "gemini-gone-d", "GONE-NOW"],
    ["license refusal before work", "gemini-license", "LICENSE-NOW"],
  ] as const) {
    const moved = await runCase(name, model, true, text);
    assert.deepEqual(
      moved.prompts.map((prompt) => [prompt.model, prompt.continuation]),
      [
        [model, false],
        [BACKUP, false],
      ],
      `${name}: the message runs again on the backup.`,
    );
    moved.passed = true;
  }

  for (const [name, model, automatic, text, continuation] of [
    ["spent credits balance before work", "gemini-credits-a", true, "CREDITS-NOW", false],
    [
      "spent credits balance after work, switch without asking",
      "gemini-credits-b",
      true,
      "ACT-FIRST CREDITS-NOW",
      true,
    ],
  ] as const) {
    const credits = await runCase(name, model, automatic, text);
    assert.deepEqual(
      credits.prompts.map((prompt) => [prompt.model, prompt.continuation]),
      [
        [model, false],
        [BACKUP, continuation],
      ],
      `${name}: the message moves to the backup.`,
    );
    credits.passed = true;
  }

  const channelCase: CaseReport = {
    name: "quota on a channel task, switch without asking",
    status: "",
    model: undefined,
    prompts: [],
    errors: 0,
    passed: false,
  };
  report.cases.push(channelCase);
  const member = await runCauseEffect(
    agents.createAgent({
      name: channelCase.name,
      description: "Checks a spent Gemini quota.",
      avatarSeed: "gemini-quota-e",
      avatarHue: null,
      provider: "antigravity",
      model: "gemini-quota-e",
      initialMessage: "Hello.",
    }),
  );
  await waitFor(`${channelCase.name}: the first turn`, () => idle(member.id));
  await runCauseEffect(
    agents.updateAgent({
      agentId: member.id,
      failoverPolicy: "inherit",
      backupModels: { automatic: true, order: [{ provider: "antigravity", model: BACKUP }] },
    }),
  );
  const channelId = randomUUID();
  const actor = { id: "local", name: "Alex" };
  await runCauseEffect(
    agents.channels.command(
      {
        type: "save",
        operationId: randomUUID(),
        channelId,
        draft: {
          name: "Quota",
          title: "",
          instructions: "Finish the assigned work.",
          members: [{ agentId: member.id }],
          leadAgentId: member.id,
        },
      },
      actor,
    ),
  );
  const channelBefore = prompts().length;
  const ended = new Set<string>();
  for (const text of ["QUOTA-NOW first", "QUOTA-NOW second"]) {
    await runCauseEffect(
      agents.channels.command(
        {
          type: "send",
          operationId: randomUUID(),
          channelId,
          text,
          recipientAgentId: member.id,
          replyToMessageId: null,
          attachmentDraftIds: [],
        },
        actor,
      ),
    );
    const task = await waitFor(`${channelCase.name}: the channel task "${text}" to end`, () =>
      agents.channels.store
        .tasks(channelId)
        .find((item) => !ended.has(item.id) && ["completed", "failed", "paused"].includes(item.state)),
    );
    ended.add(task.id);
    channelCase.status = task.state;
  }
  channelCase.model = store.list().find((candidate) => candidate.id === member.id)?.model;
  channelCase.prompts = prompts()
    .slice(channelBefore)
    .map((prompt) => ({
      model: prompt.model,
      quota: prompt.quota,
      rate: prompt.rate,
      continuation: prompt.text.includes(CONTINUATION),
      workSteps: prompt.text.includes("Read notes.txt"),
    }));
  assert.deepEqual(
    channelCase.prompts.map((prompt) => prompt.model),
    ["gemini-quota-e", BACKUP],
    "The next channel task runs on the backup, not on the spent model.",
  );
  assert.equal(channelCase.status, "completed", `${channelCase.name}: the next channel task completes`);
  assert.equal(channelCase.model, BACKUP, `${channelCase.name}: the agent is on the backup model`);
  channelCase.passed = true;

  const restarting = await createReporter("Restart Reporter", "gemini-reset-d");
  const restartText = "WRITE-FIRST RESET-NOW. Resume this request after restart.";
  const restartEvents = events.length;
  const restartReceipt = await runCauseEffect(
    mailbox.enqueue({
      sender: { kind: "agent", agentId: requester.id },
      recipientAgentIds: [restarting.id],
      text: restartText,
      expectsReply: true,
    }),
  );
  const restartId = restartReceipt.deliveries[0]?.id;
  assert.ok(restartId);
  agents.turnLimitsChanged();
  await waitFor(
    "the restart request to park",
    () =>
      mailbox.getDelivery(restartId)?.delivery.status === "queued" &&
      agents.getRuntimeSnapshot().usageLimits?.some(({ agentId }) => agentId === restarting.id),
  );
  await runCauseEffect(agents.stop());
  database.close();
  ({ database, store, mailbox, agents } = newBackend());
  await runCauseEffect(agents.initialize());
  assert.ok(agents.getRuntimeSnapshot().usageLimits?.some(({ agentId }) => agentId === restarting.id));
  assert.equal(mailbox.getDelivery(restartId)?.delivery.status, "queued");
  assert.equal(prompts().filter(({ text }) => text.includes(restartText)).length, 1);
  await runCauseEffect(
    agents.updateAgent({
      agentId: restarting.id,
      backupModels: { automatic: true, order: [{ provider: "antigravity", model: BACKUP }] },
    }),
  );
  await waitFor(
    "the parked request to finish after restart",
    () => mailbox.getDelivery(restartId)?.delivery.status === "completed",
  );
  const restartPrompts = prompts().filter(({ text }) => text.includes(restartText));
  assert.deepEqual(
    restartPrompts.map(({ quota, text }) => [quota, text.includes(CONTINUATION), text.includes("Write result.txt")]),
    [
      [true, false, false],
      [false, true, true],
    ],
  );
  assert.equal(readFileSync(`${logPath}.effect`, "utf8"), "write\nwrite\nwrite\n");
  assert.ok(!events.slice(restartEvents).some((event) => event.type === "error" && event.agentId === restarting.id));
  report.cases.push({
    name: "parked delegation through backend restart and an available backup",
    status: "completed",
    model: BACKUP,
    prompts: restartPrompts.map(({ model, quota, rate, text }) => ({
      model,
      quota,
      rate,
      continuation: text.includes(CONTINUATION),
      workSteps: text.includes("Write result.txt"),
    })),
    errors: 0,
    passed: true,
  });
  const builders = await startBuilderThreadHarness("marion-antigravity-failover-builders");
  builderServer = builders;
  const builderFolder = builders.repository("builder-recovery");
  for (const scenario of ["after mailbox write", "after shutdown"] as const) {
    const reporter = await createReporter(`Builder recovery ${scenario}`, BACKUP);
    const { threadId } = await runCauseEffect(agents.readConversation(reporter.id));
    assert.ok(threadId);
    const runId = randomUUID().replaceAll("-", "").slice(0, 16);
    const key = `coder-report:${runId}`;
    const text = `Builder finished ${runId}`;
    const card = startWorkRun({
      id: runId,
      kind: "coder",
      provider: "antigravity",
      model: BACKUP,
      effort: "medium",
      title: "Prepare files",
      folder: builderFolder,
      step: { kind: "start", detail: builderFolder },
    });
    const recovery = { threadId, turnId: runId, card, handoff: "Prepare files" };
    const completion = { card: endWorkRun(card, { status: "completed", error: null }), text };
    const options = { path: join(userData, "builder-approvals.json") };
    let observed: string | undefined;
    const relay = builders.relay(options);
    await runCauseEffect(
      relay.start(
        {
          runId,
          agentId: reporter.id,
          provider: "antigravity",
          model: "gemini-4-neon",
          effort: "medium",
          folder: builderFolder,
          prompt: recovery.handoff,
          newSession: true,
          label: "Builder",
          mcpServers: {},
          addDirs: [],
          recovery,
        },
        (_, checkpoint) =>
          checkpoint(completion).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                if (scenario === "after mailbox write") {
                  yield* mailbox
                    .enqueue({
                      sender: { kind: "agent", agentId: reporter.id },
                      recipientAgentIds: [reporter.id],
                      text,
                      replyToMessageId: null,
                      expectsReply: false,
                      idempotencyKey: key,
                    })
                    .pipe(Effect.mapError(({ cause }) => new ToolOperationFailed({ cause })));
                  observed = mailbox.deliveryForKey(key)?.delivery.id;
                  return yield* new ToolOperationFailed({
                    cause: new Error("Injected crash before the terminal card write."),
                  });
                }
                yield* Effect.promise(() => runCauseEffect(agents.stop()));
                const stopped = yield* Effect.result(agents.recoverCoderRun(reporter.id, { ...recovery, completion }));
                observed = stopped._tag;
                assert.equal(mailbox.deliveryForKey(key), null);
                if (stopped._tag === "Failure") return yield* stopped.failure;
              }),
            ),
          ),
      ),
    );
    await waitFor("the Builder settlement attempt to end", () => relay.running().length === 0);
    assert.ok(observed);
    if (scenario === "after mailbox write") await runCauseEffect(agents.stop());
    else assert.equal(observed, "Failure");
    database.close();
    ({ database, store, mailbox, agents } = newBackend());
    await runCauseEffect(agents.initialize());

    const restarted = builders.relay(options);
    await runCauseEffect(restarted.load());
    const restore = ({ agentId, recovery }: CoderRecoveryEntry) => agents.recoverCoderRun(agentId, recovery);
    await runCauseEffect(restarted.recoverInterrupted(restore));
    const delivery = mailbox.deliveryForKey(key);
    assert.ok(delivery);
    await runCauseEffect(restarted.recoverInterrupted(restore));
    assert.equal(mailbox.deliveryForKey(key)?.delivery.id, delivery.delivery.id);
    const journal = JSON.parse(readFileSync(join(userData, "marion-coder-recovery-v1.json"), "utf8"));
    assert.equal(journal.runs[runId], undefined);
    if (scenario === "after mailbox write") assert.equal(delivery.delivery.id, observed);
    const snapshot = await runCauseEffect(agents.readConversation(reporter.id));
    assert.equal(snapshot.messages.find(({ workRun }) => workRun?.id === runId)?.workRun?.status, "completed");
    report.cases.push({
      name: `Builder completion survives ${scenario}`,
      status: "completed",
      model: BACKUP,
      prompts: [],
      errors: 0,
      passed: true,
    });
  }

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  await builderServer?.dispose();
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
