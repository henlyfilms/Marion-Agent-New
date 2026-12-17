import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_PROVIDERS, defaultProviderModel } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type {
  CoderCompletion,
  CoderFinished,
  CoderRunReport,
  CoderRunStart,
  PersonalToolsHost,
} from "../src/backend/agent/personal-tools";
import { CloudLaunchFailed } from "../src/backend/agent/personal-tools";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";

export type ScriptCall =
  | {
      tool: "send_message";
      arguments: { recipientAgentIds: string[]; text: string; expectsReply: boolean; replyToMessageId?: string };
    }
  | { tool: "ask_coder"; arguments: { provider: "codex"; folder: string; prompt: string } }
  | { tool: "await_event"; arguments: { note: string } }
  | {
      tool: "ask_user";
      arguments: {
        questions: {
          id: string;
          header: string;
          question: string;
          options: { label: string; description: string }[];
        }[];
      };
    };

export interface ScriptStep {
  calls?: ScriptCall[];
  reply?: string;
  hold?: string;
  ghost?: true;
  early?: true;
  gate?: string;
}

export const PRIMARY = defaultProviderModel("codex");

export function fakeCodexSource(dir: string): string {
  return `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
if (process.argv.includes("--version")) { process.stdout.write("codex-cli 0.160.1\\n"); process.exit(0); }
const DIR = ${JSON.stringify(dir)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const waiting = new Map();
const ghosts = new Set();
process.stdout.on("error", (error) => { if (error.code === "EPIPE") process.exit(0); throw error; });
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const log = (entry) => appendFileSync(DIR + "/codex.jsonl", JSON.stringify(entry) + "\\n");
const step = (text) => {
  const keys = [...text.matchAll(/SCRIPT:([a-z0-9-]+)/g)].map((match) => match[1]);
  const key = keys.at(-1);
  if (!key) return { key: null, reply: "All good." };
  const script = JSON.parse(readFileSync(DIR + "/script.json", "utf8"));
  const counts = existsSync(DIR + "/counts.json") ? JSON.parse(readFileSync(DIR + "/counts.json", "utf8")) : {};
  const index = counts[key] ?? 0;
  counts[key] = index + 1;
  writeFileSync(DIR + "/counts.json", JSON.stringify(counts));
  return { key, index, ...load(key, index) };
};
const load = (key, index) => {
  const steps = JSON.parse(readFileSync(DIR + "/script.json", "utf8"))[key] ?? [];
  return steps[Math.min(index, steps.length - 1)] ?? { reply: "All good." };
};
const gated = (turn) => {
  if (!existsSync(DIR + "/release-" + turn.gate)) return setTimeout(() => gated(turn), 25);
  const { gate, ...next } = load(turn.key, turn.index);
  callNext({ ...turn, ...next, gate: undefined });
};
const finish = (turn) => {
  const { threadId, turnId } = turn;
  if (turn.hold && !existsSync(DIR + "/release-" + turn.hold)) return setTimeout(() => finish(turn), 25);
  const item = { type: "agentMessage", id: "message-" + turnId, text: turn.reply ?? "All good.", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
  log({ turnId, key: turn.key, ended: true });
};
const callNext = (turn) => {
  const call = (turn.calls ?? []).shift();
  if (!call) return setTimeout(() => finish(turn), 20);
  const id = "tool-" + turn.turnId + "-" + turn.calls.length;
  waiting.set(id, turn);
  write({ id, method: "item/tool/call", params: { threadId: turn.threadId, turnId: turn.turnId, callId: "call-" + id, namespace: "marion", tool: call.tool, arguments: call.arguments || {} } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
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
      log({ turnId, key: turn.key, started: true });
      if (turn.early) {
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
        return setTimeout(() => write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } }), 50);
      }
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      if (turn.ghost) { ghosts.add(turnId); return; }
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      return turn.gate ? gated(turn) : callNext(turn);
    }
    case "turn/steer": {
      log({ steered: params.expectedTurnId });
      return write({ id: message.id, result: { turnId: params.expectedTurnId } });
    }
    case "turn/interrupt": {
      if (ghosts.has(params.turnId)) return write({ id: message.id, result: { turnActive: false } });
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

export function writeScript(dir: string, script: Record<string, ScriptStep[]>): void {
  writeFileSync(join(dir, "script.json"), JSON.stringify(script));
}

export function release(dir: string, name: string): void {
  writeFileSync(join(dir, `release-${name}`), "");
}

const unused = () => Effect.die(new Error("Not used by this check."));
export const browser: AgentBrowserHost = {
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

export const OFF_PROVIDERS = AGENT_PROVIDERS.filter((provider) => provider !== "codex");

interface FakeRun {
  run: CoderRunStart;
  finished: CoderFinished;
  terminal: (() => void) | undefined;
}

export class FakeBuilders {
  readonly runs = new Map<string, FakeRun>();
  readonly unsettled: Set<string>;

  constructor(unsettled: Iterable<string> = []) {
    this.unsettled = new Set(unsettled);
  }

  readonly host: PersonalToolsHost = {
    coder: {
      folderApproved: () => true,
      approveFolder: () => Effect.void,
      running: () =>
        [...this.runs.values()].map(({ run }) => ({
          runId: run.runId,
          agentId: run.agentId,
          folder: run.folder,
          provider: run.provider,
        })),
      unsettled: (_agentId, runId) => this.unsettled.has(runId),
      stop: (agentId, runId) => {
        let stopped = 0;
        for (const [id, entry] of this.runs)
          if (entry.run.agentId === agentId && (runId === undefined || id === runId)) {
            stopped += 1;
            void this.finish(id, "stopped", "Stopped.");
          }
        return stopped;
      },
      start: (run, finished, _progress, terminal) =>
        Effect.sync(() => {
          this.runs.set(run.runId, { run, finished, terminal });
          this.unsettled.add(run.runId);
        }),
    },
    cloud: {
      preflight: () => Effect.fail(new CloudLaunchFailed({ detail: "Not used by this check.", retryable: false })),
      launch: () => Effect.fail(new CloudLaunchFailed({ detail: "Not used by this check.", retryable: false })),
    },
  };

  async finish(runId: string, status: CoderRunReport["status"], text: string): Promise<void> {
    const entry = this.runs.get(runId);
    if (!entry) throw new Error(`No fake Builder run ${runId}.`);
    this.runs.delete(runId);
    const report: CoderRunReport = {
      runId,
      label: "Codex",
      provider: entry.run.provider,
      model: entry.run.model,
      folder: entry.run.folder,
      status,
      text,
      error: status === "failed" ? "The fake Builder failed." : null,
      usage: null,
    };
    const result = entry.finished(report, (_completion: CoderCompletion) => Effect.void);
    if (result) await Effect.runPromise(result);
    this.unsettled.delete(runId);
    entry.terminal?.();
  }
}

export function prepareFolders(root: string): { userData: string; home: string; fakes: string } {
  const userData = join(root, "user-data");
  const home = join(root, "home");
  const fakes = join(root, "fakes");
  for (const folder of [userData, home, fakes]) mkdirSync(folder, { recursive: true });
  return { userData, home, fakes };
}

export async function waitFor<T>(
  label: string,
  read: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}
