import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS, type BillingOverview } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { Effect } from "effect";
import type { BillingToolHost } from "../src/backend/agent/billing-tool";
import type { GmailToolHost } from "../src/backend/agent/gmail-tool";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../.marion-build/bot-access-card-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-access-card-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.MARION_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");
const { SidebarLayoutStore } = await import("../src/backend/sidebar-layout-store");
const { LibraryFoldersStore } = await import("../src/backend/library-folders-store");

const CALL_MARK = "ACCESS-CALL";
const PERSON = { id: "local", name: "Alex" };
const MEMBER = { id: "member-remote", name: "Sam" };

const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const waiting = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const log = (entry) => appendFileSync(LOG, JSON.stringify(entry) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const finish = (threadId, turnId) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6 Luna" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const calls = text.includes(${JSON.stringify(CALL_MARK)}) ? [...text.matchAll(/<<ARGS([\\s\\S]*?)ARGS>>/g)] : [];
      const match = calls.at(-1);
      if (!match) return setTimeout(() => finish(params.threadId, turnId), 20);
      const id = "tool-" + turnId;
      waiting.set(id, { threadId: params.threadId, turnId });
      const { __tool, ...args } = JSON.parse(match[1].replace(/\\\\"/g, '"'));
      return write({
        id,
        method: "item/tool/call",
        params: {
          threadId: params.threadId,
          turnId,
          callId: "call-" + turnId,
          namespace: "marion",
          tool: "tool_call",
          arguments: { name: "marion." + __tool, arguments: args },
        },
      });
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
      else if (!message.method && waiting.has(message.id)) {
        const turn = waiting.get(message.id);
        waiting.delete(message.id);
        log({ turnId: turn.turnId, result: message.result ?? null, error: message.error ?? null });
        finish(turn.threadId, turn.turnId);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface ToolLog {
  turnId: string;
  result: { success: boolean; contentItems: { type: string; text: string }[] } | null;
  error: unknown;
}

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

function toolLogs(): ToolLog[] {
  let text = "";
  try {
    text = readFileSync(fakeLog, "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

const report: {
  calls: { name: string; turnId: string; success: boolean | null; text: string }[];
  checks: { name: string; passed: boolean }[];
  passed: boolean;
  error?: string;
} = { calls: [], checks: [], passed: false };

const gmailAgents = new Set<string>();
const billingAgents = new Set<string>();
let reads = 0;
const overview: BillingOverview = {
  today: "2026-12-22",
  plans: [],
  credits: [],
  modal: { state: "ready", readAt: null, usedUsd: null, coveredUsd: null, billedUsd: null },
  colab: { state: "ready", readAt: null, balanceUnits: null, unitsPerHour: null, monthUnits: 0 },
  receipts: { state: "not-set-up", accounts: [], inboxOnly: false, missed: false, readAt: null, unread: [] },
  life: { state: "not-set-up", readAt: null, found: 0 },
  payments: [],
  months: [],
  totals: { monthUsd: 0, yearUsd: 99.14, allUsd: 99.14, since: null, creditLeftUsd: null, creditMissing: [] },
  warnings: [],
  agentIds: [],
  valueState: "ready",
  monthPlanValueUsd: null,
  monthValuePartial: false,
  valueMissing: [],
};
const billing: BillingToolHost = {
  allows: (agentId) => billingAgents.has(agentId),
  allow: (agentId) => Effect.sync(() => billingAgents.add(agentId)),
  read: () =>
    Effect.sync(() => {
      reads += 1;
      return overview;
    }),
};
const gmail: GmailToolHost = {
  status: () => ({
    accounts: [{ id: "one", address: "owner@example.com", state: "connected", checkedAt: null }],
    agentIds: [...gmailAgents],
  }),
  allows: (agentId) => gmailAgents.has(agentId),
  allowAgent: (agentId) => Effect.sync(() => gmailAgents.add(agentId)),
  preview: () =>
    Effect.sync(() => {
      reads += 1;
      return [];
    }),
  read: () => Effect.succeed(null),
};

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const database = new MarionDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
const library = new LibraryFoldersStore(join(userData, "library-folders.json"));
const agents = new AgentService({
  store,
  mailbox,
  browser,
  sidebarLayout: sidebar,
  libraryFolders: {
    getSnapshot: () => library.getSnapshot(),
    placeInPath: (agentId, names, fileIds, context) => library.placeInPath(agentId, names, fileIds, context),
    mutate: (action, context) => library.mutate(action, context),
    removeAgent: (agentId) => library.removeAgent(agentId),
    fileAgents: () => Effect.succeed(new Map<string, string | null>()),
    fileWorkflows: () => Effect.succeed(new Map()),
  },
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
  timezone: () => "UTC",
  channelRemotePerson: (personId) => personId === MEMBER.id,
  gmail: () => gmail,
  billing: () => billing,
  approvalAutomation: {
    autoApproves: () => true,
    fullAccess: () => true,
    set: () => Effect.succeed({ defaultAutoApprove: true, autoApproveOverrides: {} }),
  },
});

const approvals: { requestId: string | number; reason: string | null }[] = [];
agents.on("event", (event) => {
  if (event.type === "approval") approvals.push({ requestId: event.approval.requestId, reason: event.approval.reason });
});

function idle(agentId: string) {
  return waitFor("the chat turn to end", () =>
    agents
      .listQueue(agentId)
      .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
  );
}

async function logged(name: string, before: number) {
  const entry = await waitFor(`${name} tool result`, () => toolLogs()[before]);
  const text = entry.result?.contentItems.map((item) => item.text).join("\n") ?? JSON.stringify(entry.error);
  report.calls.push({ name, turnId: entry.turnId, success: entry.result?.success === true, text });
  return { success: entry.result?.success === true, text };
}

const callText = (tool: string, args: Readonly<Record<string, string>>) =>
  `${CALL_MARK} <<ARGS${JSON.stringify({ __tool: tool, ...args })}ARGS>>`;

async function callFromChat(tool: string, args: Readonly<Record<string, string>>, agentId: string, sender = PERSON) {
  const before = toolLogs().length;
  await runCauseEffect(agents.sendMessage({ agentId, text: callText(tool, args) }, sender));
  const result = await logged(tool, before);
  await idle(agentId);
  return result;
}

async function callFromRoutine(tool: string, args: Readonly<Record<string, string>>, agentId: string) {
  const before = toolLogs().length;
  const routine = agents.createRoutine({
    agentId,
    name: tool,
    instruction: callText(tool, args),
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  await runCauseEffect(agents.testRoutine({ agentId, routineId: routine.id }));
  const result = await logged(tool, before);
  await idle(agentId);
  return result;
}

try {
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(library.initialize());
  await runCauseEffect(agents.initialize());
  const chief = await runCauseEffect(
    agents.createAgent({
      name: "Chief",
      description: "Chief helps.",
      avatarSeed: "chief",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await idle(chief.id);

  const kinds: {
    tool: string;
    args: Readonly<Record<string, string>>;
    given: Set<string>;
    found: string;
    card: string;
  }[] = [
    {
      tool: "billing_read",
      args: {},
      given: billingAgents,
      found: "99.14",
      card: sourceText("status.agent.allowBilling", { agent: "Chief" }),
    },
    {
      tool: "gmail_search",
      args: { query: "receipt" },
      given: gmailAgents,
      found: '"mails":[]',
      card: sourceText("status.agent.allowGmail", { agent: "Chief", accounts: "owner@example.com" }),
    },
  ];
  for (const { tool, args, given, found, card } of kinds) {
    approvals.length = 0;
    reads = 0;
    const routine = await callFromRoutine(tool, args, chief.id);
    pass(`${tool}: a routine cannot ask for access`, !routine.success && approvals.length === 0, routine.text);
    const member = await callFromChat(tool, args, chief.id, MEMBER);
    pass(`${tool}: a team member cannot ask for access`, !member.success && approvals.length === 0, member.text);

    const declinedCall = callFromChat(tool, args, chief.id);
    const first = await waitFor("the first card", () => approvals[0]);
    pass(
      `${tool}: the card names the bot and the data, also with full access`,
      first.reason === card,
      `${first.reason}`,
    );
    await new Promise((done) => setTimeout(done, 300));
    pass(`${tool}: nothing is read before the answer`, reads === 0 && !given.has(chief.id));
    await runCauseEffect(agents.respondToApproval({ requestId: first.requestId, decision: "decline" }));
    const declined = await declinedCall;
    pass(`${tool}: a no reads nothing`, !declined.success && reads === 0 && !given.has(chief.id), declined.text);

    const acceptedCall = callFromChat(tool, args, chief.id);
    const second = await waitFor("the second card", () => approvals[1]);
    const byMember = await Effect.runPromise(
      Effect.result(agents.respondToApproval({ requestId: second.requestId, decision: "accept" }, { owner: false })),
    );
    pass(`${tool}: a member cannot answer the card`, byMember._tag === "Failure" && !given.has(chief.id));
    await runCauseEffect(agents.respondToApproval({ requestId: second.requestId, decision: "accept" }));
    const accepted = await acceptedCall;
    pass(
      `${tool}: a yes gives the data in the same answer`,
      accepted.success && accepted.text.includes(found) && given.has(chief.id),
      accepted.text,
    );
    const later = await callFromChat(tool, args, chief.id);
    pass(`${tool}: later requests need no card`, later.success && approvals.length === 2, later.text);
  }

  const shown = await callFromChat("show_setting", { setting: "usage.billing" }, chief.id);
  pass(
    "The bot can show the card that opens Billing",
    shown.success && shown.text.includes("Usage > Billing"),
    shown.text,
  );
  const search = await callFromChat("show_setting", { setting: "connect billing" }, chief.id);
  pass("The bot finds Billing by words", search.text.includes("usage.billing"), search.text);

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
