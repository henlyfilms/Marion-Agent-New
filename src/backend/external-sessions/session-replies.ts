import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import type { SourceSession } from "./external-session-source";
import { fileStamp, readRows } from "./session-files";
import { openRpc, runCli, type SessionCli } from "./session-processes";

const CLAUDE_MODES = new Set(["default", "acceptEdits", "plan", "auto", "dontAsk"]);
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const DECLINED_REQUESTS = new Set(["item/commandExecution/requestApproval", "item/fileChange/requestApproval"]);
const NEXT_TURN_MS = 700;
const NAME = /^[\w.[\]-]+$/u;

export interface SessionReply {
  cli: SessionCli;
  session: SourceSession;
  text: string;
  signal: AbortSignal;
}

function claudeSettings({ model, settings }: SourceSession): string[] {
  const { effort, permissionMode } = settings;
  return [
    ...(model && NAME.test(model) ? ["--model", model] : []),
    ...(effort && EFFORTS.has(effort) ? ["--effort", effort] : []),
    ...(permissionMode && CLAUDE_MODES.has(permissionMode) ? ["--permission-mode", permissionMode] : []),
  ];
}

export async function replyToClaude(
  { cli, session, text, signal }: SessionReply,
  copyId: string | null,
): Promise<void> {
  const copy = copyId ? ["--fork-session", "--session-id", copyId] : [];
  const argv = ["-p", "--resume", session.nativeId, ...copy, ...claudeSettings(session), "--output-format", "json"];
  await runCli({ cli, argv, folder: session.folder, signal, input: text });
}

function claudeReplyFolder(inbox: string, session: SourceSession): string {
  return join(inbox, session.nativeId);
}

export async function giveToOpenClaude(inbox: string, session: SourceSession, text: string): Promise<void> {
  const path = join(claudeReplyFolder(inbox, session), randomUUID());
  await writeFile(`${path}.tmp`, text, { mode: 0o600 });
  await rename(`${path}.tmp`, `${path}.reply`);
}

export async function takesOpenReplies(inbox: string, session: SourceSession): Promise<boolean> {
  return (await fileStamp(join(claudeReplyFolder(inbox, session), "ready"))) !== null;
}

export async function clearClaudeReplies(inbox: string): Promise<void> {
  await rm(inbox, { recursive: true, force: true });
}

export async function queueForCodex({ cli, session, text, signal }: SessionReply): Promise<void> {
  const argv = ["queue", "--thread", session.nativeId, `--message=${text}`];
  await runCli({ cli, argv, folder: session.folder, signal });
}

async function codexQueueLength(codexHome: string, threadId: string): Promise<number> {
  const path = join(codexHome, "queue_1.sqlite");
  if (!(await fileStamp(path))) return 0;
  return readRows(path, "SELECT 1 AS waiting FROM queued_items WHERE thread_id = ?", threadId).length;
}

export async function runCodexQueue(
  codexHome: string,
  { cli, session, signal }: Omit<SessionReply, "text">,
): Promise<void> {
  if ((await codexQueueLength(codexHome, session.nativeId)) === 0) return;
  let turnRunning = false;
  let finish: (error: Error | null) => void = () => undefined;
  const finished = new Promise<Error | null>((resolve) => {
    finish = resolve;
  });
  const connection = await openRpc(
    { cli, argv: ["app-server"], folder: session.folder, signal },
    {
      onRequest: (method) => (DECLINED_REQUESTS.has(method) ? { decision: "decline" } : null),
      onNotification: (method, params) => {
        if (params.threadId !== session.nativeId) return;
        if (method === "turn/started") turnRunning = true;
        if (method !== "turn/completed") return;
        turnRunning = false;
        const turn = isDynamicRecord(params.turn) ? params.turn : {};
        const error = isDynamicRecord(turn.error) && isString(turn.error.message) ? turn.error.message : null;
        if (turn.status === "failed") return finish(new Error(error ?? "The turn failed."));
        setTimeout(() => {
          codexQueueLength(codexHome, session.nativeId).then(
            (length) => {
              if (length === 0 && !turnRunning) finish(null);
            },
            (cause: unknown) => finish(cause instanceof Error ? cause : new Error(String(cause))),
          );
        }, NEXT_TURN_MS);
      },
    },
  );
  try {
    await connection.call("initialize", {
      clientInfo: { name: "marion_agent_replies", title: "Marion Agent", version: "1" },
      capabilities: { experimentalApi: true },
    });
    connection.notify("initialized", {});
    await connection.call("thread/resume", { threadId: session.nativeId, excludeTurns: true });
    const error = await Promise.race([finished, connection.closed]);
    if (error) throw error;
  } finally {
    connection.close();
  }
}

export async function replyToAntigravity(geminiHome: string, reply: SessionReply): Promise<void> {
  const { cli, session, text, signal } = reply;
  const argv = ["acp", `--gemini_dir=${geminiHome}`, `--app-data-dir=${session.settings.home}`];
  const connection = await openRpc(
    { cli, argv, folder: session.folder, signal },
    {
      onRequest: (method) => (method === "session/request_permission" ? { outcome: { outcome: "cancelled" } } : null),
    },
  );
  const cwd = session.folder ?? geminiHome;
  try {
    await connection.call("initialize", { protocolVersion: 1, clientCapabilities: {} });
    await connection.call("session/load", { sessionId: session.nativeId, cwd, mcpServers: [] });
    await connection.call("session/prompt", { sessionId: session.nativeId, prompt: [{ type: "text", text }] });
  } finally {
    connection.close();
  }
}
