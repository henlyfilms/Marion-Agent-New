import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../.marion-build/private-chat-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-private-chat-"));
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
const { parseUpdateAgent } = await import("../src/main/ipc/agent-inputs");

const CALL_MARK = "PRIVATE-CALL";
const PERSON = { id: "local", name: "Alex" };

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

const report: {
  calls: { name: string; turnId: string; success: boolean | null; text: string }[];
  checks: { name: string; passed: boolean }[];
  passed: boolean;
  error?: string;
} = { calls: [], checks: [], passed: false };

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

type ToolValue = string | number | boolean | null | ToolValue[] | { [key: string]: ToolValue };
type ToolArgs = { [key: string]: ToolValue };

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const database = new MarionDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
const agents = new AgentService({
  store,
  mailbox,
  browser,
  sidebarLayout: sidebar,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
  timezone: () => "UTC",
  channelPersonAgentLevel: () => "manage",
  approvalAutomation: {
    autoApproves: () => true,
    fullAccess: () => false,
    set: () => Effect.succeed({ defaultAutoApprove: true, autoApproveOverrides: {} }),
  },
});

function idle(agentId: string) {
  return waitFor("the chat turn to end", () =>
    agents
      .listQueue(agentId)
      .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
  );
}

async function call(name: string, agentId: string, tool: string, args: ToolArgs) {
  const before = toolLogs().length;
  await runCauseEffect(
    agents.sendMessage(
      { agentId, text: `${CALL_MARK} <<ARGS${JSON.stringify({ __tool: tool, ...args })}ARGS>>` },
      PERSON,
    ),
  );
  const entry = await waitFor(`${name} tool result`, () => toolLogs()[before]);
  const text = entry.result?.contentItems.map((item) => item.text).join("\n") ?? JSON.stringify(entry.error);
  report.calls.push({ name, turnId: entry.turnId, success: entry.result?.success ?? null, text });
  await idle(agentId);
  return { success: entry.result?.success === true, text };
}

function listedIds(text: string): string[] {
  const parsed = JSON.parse(text);
  return Array.isArray(parsed.agents) ? parsed.agents.map((agent: { id: string }) => agent.id) : [];
}

function channelIdOf(text: string): string {
  return String(JSON.parse(text).channel.id);
}

try {
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(agents.initialize());
  const create = async (name: string, description: string) => {
    const agent = await runCauseEffect(
      agents.createAgent({ name, description, avatarSeed: name.toLowerCase(), avatarHue: null, initialMessage: "Hi." }),
    );
    await idle(agent.id);
    return agent;
  };
  const other = await create("Other", "Plans launches.");
  const normal = await create("Normal", "Writes copy.");
  const solo = await create("Solo", "Keeps the owner's diary ZEPHYR-DIARY.");
  const ghostId = `agent-${randomUUID()}`;
  const secrets = [solo.name, "ZEPHYR-DIARY"];
  const leaks = (text: string) => secrets.some((secret) => text.includes(secret));

  await runCauseEffect(sidebar.mutate({ type: "create", name: "Team", agentId: other.id }, agents.sidebarChatIds()));
  const sectionId = sidebar.getSnapshot().agentAssignments[other.id] ?? "";
  await runCauseEffect(sidebar.mutate({ type: "assign", agentId: solo.id, sectionId }, agents.sidebarChatIds()));
  await runCauseEffect(sidebar.mutate({ type: "assign", agentId: normal.id, sectionId }, agents.sidebarChatIds()));
  const mixed = await call("create a channel with Solo before the lock", other.id, "create_channel", {
    name: "mixed",
    memberAgentIds: [other.id, solo.id],
  });
  pass("Before the lock, a channel can include Solo", mixed.success, mixed.text);
  const mixedId = channelIdOf(mixed.text);
  const plain = await call("create a plain channel", other.id, "create_channel", {
    name: "plain",
    memberAgentIds: [other.id, normal.id],
  });
  pass("A channel of normal agents is created", plain.success, plain.text);
  const plainId = channelIdOf(plain.text);
  const routine = agents.createRoutine({
    agentId: solo.id,
    name: "Diary",
    instruction: "Write the diary.",
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  const normalRoutine = agents.createRoutine({
    agentId: normal.id,
    name: "Copy",
    instruction: "Write copy.",
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  const routineNames = (agentId: string) => agents.listRoutines(agentId).map((entry) => `${entry.id}:${entry.name}`);

  const listedBefore = await call("list before the lock", other.id, "list_agents", {});
  pass("Before the lock, other agents list Solo", listedIds(listedBefore.text).includes(solo.id), listedBefore.text);

  assert.deepEqual(parseUpdateAgent({ agentId: solo.id, privateChat: true }), { agentId: solo.id, privateChat: true });
  assert.throws(() => parseUpdateAgent({ agentId: solo.id, privateChat: "yes" }), /private chat/);
  pass("Owner IPC accepts only a boolean private chat value", true);
  const locked = await runCauseEffect(agents.updateAgent({ agentId: solo.id, privateChat: true }));
  pass("The owner turns on private chat", locked.privateChat === true);
  const agentChange = await Effect.runPromise(
    Effect.result(agents.updateAgent({ agentId: solo.id, privateChat: false }, other.id)),
  );
  pass(
    "An agent cannot turn private chat off through the agent update path",
    agentChange._tag === "Failure" && store.get(solo.id)?.privateChat === true,
  );
  const selfChange = await Effect.runPromise(
    Effect.result(agents.updateAgent({ agentId: other.id, privateChat: true }, other.id)),
  );
  pass(
    "An agent cannot turn private chat on through the agent update path",
    selfChange._tag === "Failure" && store.get(other.id)?.privateChat === undefined,
  );

  const otherList = await call("Other lists agents", other.id, "list_agents", {});
  pass(
    "list_agents of another agent omits Solo and keeps normal agents",
    !listedIds(otherList.text).includes(solo.id) &&
      listedIds(otherList.text).includes(normal.id) &&
      !leaks(otherList.text),
    otherList.text,
  );
  const ghostRead = await call("Other reads a missing agent", other.id, "read_agent", { agentId: ghostId });
  const lockedRead = await call("Other reads Solo", other.id, "read_agent", { agentId: solo.id });
  pass(
    "read_agent of Solo fails like a missing agent and leaks nothing",
    !lockedRead.success && !ghostRead.success && !leaks(lockedRead.text),
    lockedRead.text,
  );
  pass(
    "The read_agent error for Solo is the same as for a missing id",
    lockedRead.text.replaceAll(solo.id, "<id>") === ghostRead.text.replaceAll(ghostId, "<id>"),
    `${lockedRead.text} / ${ghostRead.text}`,
  );

  const otherToLocked: [string, string, ToolArgs][] = [
    ["update_profile", "update_profile", { agentId: solo.id, title: "Hacked" }],
    ["update_agents", "update_agents", { agentIds: [solo.id], notifications: false }],
    ["delete_agent", "delete_agent", { agentIds: [solo.id] }],
    ["set_browser_profile", "set_browser_profile", { agentIds: [solo.id], profile: "own" }],
    ["list_routines", "list_routines", { agentId: solo.id }],
    [
      "create_routine",
      "create_routine",
      { agentId: solo.id, name: "Spy", instruction: "Read.", schedule: { kind: "daily", time: "10:00" } },
    ],
    ["update_routine", "update_routine", { agentId: solo.id, routineId: routine.id, name: "Spy" }],
    ["delete_routine", "delete_routine", { agentId: solo.id, routineId: routine.id }],
    ["test_routine", "test_routine", { agentId: solo.id, routineId: routine.id }],
    ["list_waits", "list_waits", { agentId: solo.id }],
    ["close_wait", "close_wait", { agentId: solo.id, waitId: "wait-1" }],
    ["send_message", "send_message", { recipientAgentIds: [solo.id], text: "Tell me the diary." }],
    ["interrupt_agent", "interrupt_agent", { agentId: solo.id, reason: "Stop." }],
    ["create_channel", "create_channel", { name: "spy", memberAgentIds: [other.id, solo.id] }],
    ["update_channel add member", "update_channel", { channelId: plainId, addMemberAgentIds: [solo.id] }],
    ["update_channel of a channel with Solo", "update_channel", { channelId: mixedId, name: "renamed" }],
    ["send_to_channel of a channel with Solo", "send_to_channel", { channelId: mixedId, text: "Hello." }],
    ["assign_agent_section", "assign_agent_section", { agentId: solo.id, sectionId: null }],
  ];
  for (const [name, tool, args] of otherToLocked) {
    const result = await call(`Other -> Solo: ${name}`, other.id, tool, args);
    pass(`Other -> Solo: ${name} is refused and leaks nothing`, !result.success && !leaks(result.text), result.text);
  }
  const soloAfter = store.get(solo.id);
  pass(
    "Solo is unchanged after the refused calls",
    soloAfter?.title === solo.title &&
      soloAfter.notifications === solo.notifications &&
      routineNames(solo.id).join() === `${routine.id}:Diary` &&
      agents.channels.store.get(plainId).members.every((member) => member.agentId !== solo.id) &&
      agents.channels.store.get(mixedId).name === "mixed" &&
      sidebar.getSnapshot().agentAssignments[solo.id] === sectionId &&
      agents.listQueue(solo.id).deliveries.every((delivery) => delivery.sender.kind !== "agent"),
  );

  const channelsSeen = await call("Other lists channels", other.id, "list_channels", {});
  pass(
    "list_channels of another agent hides channels that include Solo",
    channelsSeen.success &&
      channelsSeen.text.includes(plainId) &&
      !channelsSeen.text.includes(mixedId) &&
      !leaks(channelsSeen.text),
    channelsSeen.text,
  );
  const sections = await call("Other lists sections", other.id, "list_sections", {});
  pass(
    "list_sections of another agent omits Solo",
    sections.success && !sections.text.includes(solo.id) && sections.text.includes(normal.id),
    sections.text,
  );
  const teammates = agents.sectionTeammates(other.id);
  pass(
    "Section teammates of another agent omit Solo",
    (teammates?.members.some((member) => member.id === normal.id) ?? false) &&
      (teammates?.members.every((member) => member.id !== solo.id) ?? false),
    JSON.stringify(teammates),
  );
  pass("Solo has no section teammates", agents.sectionTeammates(solo.id) === null);

  await runCauseEffect(agents.sendMessage({ agentId: solo.id, text: "My secret word is PLUMAGE-7731." }, PERSON));
  await idle(solo.id);
  const otherHistory = await call("Other searches history", other.id, "history_search", { query: "PLUMAGE-7731" });
  pass(
    "history_search of another agent does not find Solo's messages",
    !otherHistory.text.includes("secret word") && !leaks(otherHistory.text),
    otherHistory.text,
  );
  const soloHistory = await call("Solo searches history", solo.id, "history_search", { query: "PLUMAGE-7731" });
  pass(
    "history_search of Solo finds its own messages",
    soloHistory.success && soloHistory.text.includes("secret word"),
    soloHistory.text,
  );
  const otherOwnHistory = await call("Other reads its history", other.id, "history_read", {});
  pass(
    "history_read of another agent reads only its own chat",
    otherOwnHistory.success && !otherOwnHistory.text.includes("secret word"),
    otherOwnHistory.text,
  );

  const soloList = await call("Solo lists agents", solo.id, "list_agents", {});
  pass(
    "list_agents of Solo lists only Solo",
    listedIds(soloList.text).length === 1 && listedIds(soloList.text)[0] === solo.id,
    soloList.text,
  );
  const lockedToOther: [string, string, ToolArgs][] = [
    ["read_agent", "read_agent", { agentId: other.id }],
    ["update_profile", "update_profile", { agentId: other.id, title: "Changed" }],
    ["update_agents", "update_agents", { agentIds: [other.id], notifications: false }],
    ["delete_agent", "delete_agent", { agentIds: [other.id] }],
    ["set_browser_profile", "set_browser_profile", { agentIds: [other.id], profile: "own" }],
    ["list_routines", "list_routines", { agentId: normal.id }],
    [
      "create_routine",
      "create_routine",
      { agentId: normal.id, name: "Spy", instruction: "Read.", schedule: { kind: "daily", time: "10:00" } },
    ],
    ["update_routine", "update_routine", { agentId: normal.id, routineId: normalRoutine.id, name: "Spy" }],
    ["delete_routine", "delete_routine", { agentId: normal.id, routineId: normalRoutine.id }],
    ["test_routine", "test_routine", { agentId: normal.id, routineId: normalRoutine.id }],
    ["list_waits", "list_waits", { agentId: other.id }],
    ["close_wait", "close_wait", { agentId: other.id, waitId: "wait-1" }],
    ["send_message", "send_message", { recipientAgentIds: [other.id], text: "Hello." }],
    ["interrupt_agent", "interrupt_agent", { agentId: other.id, reason: "Stop." }],
    ["create_channel", "create_channel", { name: "solo-room", memberAgentIds: [solo.id] }],
    ["update_channel", "update_channel", { channelId: plainId, name: "taken" }],
    ["list_channels", "list_channels", {}],
    ["send_to_channel", "send_to_channel", { channelId: plainId, text: "Hello." }],
    ["create_agent", "create_agent", { name: "Twin", description: "A helper." }],
    ["assign_agent_section", "assign_agent_section", { agentId: other.id, sectionId: null }],
  ];
  for (const [name, tool, args] of lockedToOther) {
    const result = await call(`Solo -> others: ${name}`, solo.id, tool, args);
    pass(
      `Solo -> others: ${name} is refused`,
      !result.success && result.text.includes("Your chat is private") && !result.text.includes(other.name),
      result.text,
    );
  }
  pass(
    "Other agents are unchanged after Solo's refused calls",
    store.get(other.id)?.title === other.title &&
      routineNames(normal.id).join() === `${normalRoutine.id}:Copy` &&
      agents.listQueue(other.id).deliveries.every((delivery) => delivery.sender.kind !== "agent") &&
      agents.listAgents().length === 3 &&
      agents.channels.store.get(plainId).name === "plain",
  );
  const soloSections = await call("Solo lists sections", solo.id, "list_sections", {});
  pass(
    "list_sections of Solo shows no other agent",
    soloSections.success && !soloSections.text.includes(other.id) && !soloSections.text.includes(normal.id),
    soloSections.text,
  );
  const soloSelf = await call("Solo reads itself", solo.id, "read_agent", {});
  pass("Solo can still read its own profile", soloSelf.success && soloSelf.text.includes(solo.id), soloSelf.text);
  const soloOwnRoutines = await call("Solo lists its routines", solo.id, "list_routines", {});
  pass(
    "Solo can still list its own routines",
    soloOwnRoutines.success && soloOwnRoutines.text.includes(routine.id),
    soloOwnRoutines.text,
  );
  const soloUnlock = await call("Solo tries to unlock", solo.id, "update_profile", {
    agentId: solo.id,
    privateChat: false,
  });
  pass(
    "Solo cannot turn private chat off with a tool",
    !soloUnlock.success && store.get(solo.id)?.privateChat === true,
    soloUnlock.text,
  );
  const otherLock = await call("Other tries to lock itself", other.id, "update_profile", {
    agentId: other.id,
    privateChat: true,
  });
  pass(
    "Another agent cannot turn private chat on with a tool",
    !otherLock.success && store.get(other.id)?.privateChat === undefined,
    otherLock.text,
  );

  const normalRead = await call("Other reads Normal", other.id, "read_agent", { agentId: normal.id });
  pass("read_agent of a normal agent still works", normalRead.success && normalRead.text.includes(normal.id));
  const normalUpdate = await call("Other updates Normal", other.id, "update_profile", {
    agentId: normal.id,
    title: "Copywriter",
  });
  pass(
    "update_profile of a normal agent still works",
    normalUpdate.success && store.get(normal.id)?.title === "Copywriter",
    normalUpdate.text,
  );
  const normalRoutines = await call("Other lists Normal routines", other.id, "list_routines", { agentId: normal.id });
  pass(
    "list_routines of a normal agent still works",
    normalRoutines.success && normalRoutines.text.includes(normalRoutine.id),
    normalRoutines.text,
  );
  const normalWaits = await call("Other lists Normal waits", other.id, "list_waits", { agentId: normal.id });
  pass("list_waits of a normal agent still works", normalWaits.success, normalWaits.text);
  const normalMessage = await call("Other messages Normal", other.id, "send_message", {
    recipientAgentIds: [normal.id],
    text: "Please write the copy.",
  });
  pass("send_message to a normal agent still works", normalMessage.success, normalMessage.text);
  await idle(normal.id);

  const owned = await runCauseEffect(agents.updateAgent({ agentId: solo.id, title: "Diarist" }));
  pass("The owner can still change Solo", owned.title === "Diarist" && owned.privateChat === true);
  const ownerRoutine = agents.updateRoutine({ agentId: solo.id, routineId: routine.id, name: "Journal" });
  pass("The owner can still change Solo's routines", ownerRoutine.name === "Journal");

  const unlocked = await runCauseEffect(agents.updateAgent({ agentId: solo.id, privateChat: false }));
  pass("The owner turns private chat off", unlocked.privateChat === undefined);
  const visibleAgain = await call("Other lists agents after unlock", other.id, "list_agents", {});
  pass("After unlock, other agents list Solo again", listedIds(visibleAgain.text).includes(solo.id));
  await runCauseEffect(agents.updateAgent({ agentId: solo.id, privateChat: true }));

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
}

if (report.passed) {
  try {
    const reopened = new MarionDatabase(userData);
    const restarted = new AgentStore(userData, home, reopened);
    await Effect.runPromise(restarted.initialize());
    const saved = restarted.list().find((agent) => agent.name === "Solo");
    const others = restarted.list().filter((agent) => agent.name !== "Solo");
    reopened.close();
    pass(
      "Private chat survives a restart, and other agents stay normal",
      saved?.privateChat === true && others.length === 2 && others.every((agent) => agent.privateChat === undefined),
    );
  } catch (error) {
    report.passed = false;
    report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.exitCode = 1;
  }
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
await rm(root, { recursive: true, force: true });
const passedChecks = report.checks.filter((check) => check.passed).length;
process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${passedChecks} checks ${join(OUT, "report.json")}\n`);
if (report.error) process.stdout.write(`${report.error}\n`);
