import { PRIMARY } from "./teammate-reply-fakes";

export interface MissionCall {
  tool: "mission_get" | "mission_close_criterion" | "mission_progress" | "mission_block" | "ask" | "approval";
  arguments: Record<string, string>;
}

export interface MissionStep {
  calls?: MissionCall[];
  reply?: string;
  limitOnce?: boolean;
  planBump?: number;
  fail?: string;
  hang?: true;
}

export function missionCodexSource(fakes: string): string {
  return `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
if (process.argv.includes("--version")) { process.stdout.write("codex-cli 0.160.1\\n"); process.exit(0); }
const DIR = ${JSON.stringify(fakes)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const waiting = new Map();
process.stdout.on("error", (error) => { if (error.code === "EPIPE") process.exit(0); throw error; });
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const log = (entry) => appendFileSync(DIR + "/codex.jsonl", JSON.stringify(entry) + "\\n");
const step = (text) => {
  const key = [...text.matchAll(/SCRIPT:([a-z0-9-]+)/g)].map((match) => match[1]).at(-1);
  if (!key) return { key: null, reply: "Hello." };
  const counts = existsSync(DIR + "/counts.json") ? JSON.parse(readFileSync(DIR + "/counts.json", "utf8")) : {};
  const index = counts[key] ?? 0;
  counts[key] = index + 1;
  writeFileSync(DIR + "/counts.json", JSON.stringify(counts));
  const steps = JSON.parse(readFileSync(DIR + "/script.json", "utf8"))[key] ?? [];
  const chosen = steps[Math.min(index, steps.length - 1)] ?? { reply: "Working." };
  const limitFlag = DIR + "/limited-" + key + "-" + index;
  if (chosen.limitOnce && !existsSync(limitFlag)) {
    writeFileSync(limitFlag, "1");
    counts[key] = index;
    writeFileSync(DIR + "/counts.json", JSON.stringify(counts));
    writeFileSync(DIR + "/limited-until", String(Date.now() + 2500));
    return { key, index, limited: true };
  }
  const open = [...text.matchAll(/- \\[open\\] (c-[0-9a-f]+):/g)].map((match) => match[1]);
  const calls = (chosen.calls ?? []).map((call) => ({
    ...call,
    arguments: Object.fromEntries(Object.entries(call.arguments || {}).map(([name, value]) => [name, value === "$OPEN" ? open[0] : value])),
  }));
  return { key, index, reply: chosen.reply, calls, planBump: chosen.planBump ?? 0, fail: chosen.fail ?? null, hang: chosen.hang === true };
};
const limitedUntil = () => existsSync(DIR + "/limited-until") ? Number(readFileSync(DIR + "/limited-until", "utf8")) : 0;
const planUsed = () => existsSync(DIR + "/plan-used") ? Number(readFileSync(DIR + "/plan-used", "utf8")) : 10;
const rateLimits = () => {
  const until = limitedUntil();
  const spent = until > Date.now();
  const primary = { usedPercent: spent ? 100 : planUsed(), windowDurationMins: 300, resetsAt: Math.ceil((spent ? until : Date.now() + 3600000) / 1000) };
  return { rateLimits: { limitId: "codex", primary, secondary: null }, rateLimitsByLimitId: null };
};
const finish = (turn) => {
  const { threadId, turnId } = turn;
  const saved = existsSync(DIR + "/totals.json") ? JSON.parse(readFileSync(DIR + "/totals.json", "utf8")) : {};
  const total = (saved[threadId] ?? 0) + 1500;
  saved[threadId] = total;
  writeFileSync(DIR + "/totals.json", JSON.stringify(saved));
  write({ method: "thread/tokenUsage/updated", params: { threadId, turnId, tokenUsage: { total: { inputTokens: total - total / 5, cachedInputTokens: 0, outputTokens: total / 5, totalTokens: total }, last: { inputTokens: 1200, cachedInputTokens: 0, outputTokens: 300, totalTokens: 1500 }, modelContextWindow: 200000 } } });
  if (turn.planBump) {
    writeFileSync(DIR + "/plan-used", String(planUsed() + turn.planBump));
    write({ method: "account/rateLimits/updated", params: rateLimits() });
  }
  const item = { type: "agentMessage", id: "message-" + turnId, text: turn.reply ?? "Working.", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
  log({ turnId, key: turn.key, index: turn.index, ended: true });
};
const failTurn = (turn, error) => {
  log({ turnId: turn.turnId, key: turn.key, failed: true });
  setTimeout(() => {
    write({ method: "error", params: { threadId: turn.threadId, turnId: turn.turnId, error, willRetry: false } });
    write({ method: "turn/completed", params: { threadId: turn.threadId, turn: { id: turn.turnId, status: "failed", error } } });
  }, 20);
};
const callNext = (turn) => {
  const call = (turn.calls ?? []).shift();
  if (!call && turn.hang) return log({ turnId: turn.turnId, key: turn.key, hangs: true });
  if (!call && turn.fail) return failTurn(turn, { message: turn.fail });
  if (!call) return setTimeout(() => finish(turn), 20);
  const id = "tool-" + turn.turnId + "-" + turn.calls.length;
  waiting.set(id, turn);
  if (call.tool === "approval") {
    log({ turnId: turn.turnId, approval: id });
    return write({ id, method: "item/commandExecution/requestApproval", params: { threadId: turn.threadId, turnId: turn.turnId, itemId: "item-" + id, command: call.arguments.command, cwd: "/tmp", reason: "The command needs your approval." } });
  }
  if (call.tool === "ask") {
    log({ turnId: turn.turnId, asked: id });
    const questions = [{ id: "pick", header: "Pick", question: call.arguments.question || "Which one?", options: [{ label: "Yes", description: "Do it" }, { label: "No", description: "Do not do it" }] }];
    return write({ id, method: "item/tool/call", params: { threadId: turn.threadId, turnId: turn.turnId, callId: "call-" + id, namespace: "marion", tool: "ask_user", arguments: { questions } } });
  }
  write({ id, method: "item/tool/call", params: { threadId: turn.threadId, turnId: turn.turnId, callId: "call-" + id, namespace: "marion", tool: call.tool, arguments: call.arguments || {} } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: rateLimits() });
    case "model/list": return write({ id: message.id, result: { data: [{ model: ${JSON.stringify(PRIMARY)}, displayName: "Primary" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + process.pid + "-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + process.pid + "-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      const turn = { threadId: params.threadId, turnId, ...step(text) };
      log({ turnId, key: turn.key, index: turn.index, started: true, text });
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      if (turn.planBump) write({ method: "account/rateLimits/updated", params: rateLimits() });
      if (turn.limited) {
        const error = { message: "You've hit your usage limit. Try again later.", codexErrorInfo: "usageLimitExceeded" };
        log({ turnId, key: turn.key, limited: true });
        return setTimeout(() => {
          write({ method: "error", params: { threadId: params.threadId, turnId, error, willRetry: false } });
          write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "failed", error } } });
        }, 20);
      }
      return callNext(turn);
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default: return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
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
        log({ turnId: turn.turnId, toolResult: message.result ?? message.error ?? null });
        callNext(turn);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;
}
