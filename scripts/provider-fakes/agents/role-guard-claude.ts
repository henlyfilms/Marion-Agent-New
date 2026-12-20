import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { getArray, getRecord, getString, isRecord } from "../../../src/backend/protocol";
import { logEntry } from "../acp-agent";
import { runFakeShell } from "../shell";

const NL = "\n";
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write(`2.1.302 (Claude Code)${NL}`);
  process.exit(0);
}

interface HookMatcher {
  matcher: string | null;
  callbackIds: string[];
}

function option(name: string): string | null {
  const index = args.findIndex((arg) => arg === name || arg.startsWith(`${name}=`));
  if (index < 0) return null;
  const found = args[index] ?? "";
  return found === name ? (args[index + 1] ?? null) : found.slice(name.length + 1);
}

const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();
let permissionMode = option("--permission-mode") ?? "default";
let preToolUse: HookMatcher[] = [];
const waiting = new Map<string, (response: DynamicRecord | null) => void>();

logEntry({
  event: "launch",
  resumed: option("--resume"),
  permissionMode,
  allowsSkip: args.includes("--allow-dangerously-skip-permissions"),
});

const write = (message: DynamicRecord) => process.stdout.write(`${JSON.stringify(message)}${NL}`);
const frame = (message: DynamicRecord): DynamicRecord => ({
  ...message,
  parent_tool_use_id: null,
  session_id: sessionId,
});
const assistant = (content: DynamicRecord[], userMessageId: string | null = null) =>
  write(
    frame({
      type: "assistant",
      uuid: randomUUID(),
      ...(userMessageId === null ? {} : { user_message_uuid: userMessageId }),
      message: {
        id: `msg_${randomUUID()}`,
        type: "message",
        role: "assistant",
        model: "claude-fake",
        content,
        stop_reason: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    }),
  );

function ask(request: DynamicRecord): Promise<DynamicRecord | null> {
  return new Promise((answered) => {
    const id = `req_${randomUUID()}`;
    waiting.set(id, answered);
    write({ type: "control_request", request_id: id, request });
  });
}

async function hookDecision(tool: string, input: DynamicRecord, toolUseId: string) {
  let decision: "none" | "ask" = "none";
  for (const matcher of preToolUse) {
    if (matcher.matcher !== null && !new RegExp(`^(?:${matcher.matcher})$`, "u").test(tool)) continue;
    for (const callbackId of matcher.callbackIds) {
      const output = getRecord(
        await ask({
          subtype: "hook_callback",
          callback_id: callbackId,
          tool_use_id: toolUseId,
          input: {
            hook_event_name: "PreToolUse",
            tool_name: tool,
            tool_input: input,
            tool_use_id: toolUseId,
            session_id: sessionId,
            transcript_path: "",
            cwd: process.cwd(),
          },
        }),
        "hookSpecificOutput",
      );
      const answer = getString(output, "permissionDecision");
      if (answer === "deny")
        return { decision: "deny" as const, reason: getString(output, "permissionDecisionReason") ?? "" };
      if (answer === "ask") decision = "ask";
    }
  }
  return { decision, reason: "" };
}

async function useTool(tool: "Edit" | "Bash", target: string, run: () => void) {
  const toolUseId = `toolu_${randomUUID().replaceAll("-", "")}`;
  const input: DynamicRecord =
    tool === "Edit" ? { file_path: target, old_string: "", new_string: "changed" } : { command: target };
  assistant([{ type: "tool_use", id: toolUseId, name: tool, input }]);
  const hook = await hookDecision(tool, input, toolUseId);
  if (hook.decision === "deny") {
    logEntry({ event: "denied", tool, text: target, reason: hook.reason });
    return `DENIED ${hook.reason}`;
  }
  if (hook.decision === "ask" || permissionMode !== "bypassPermissions") {
    const outcome =
      getString(await ask({ subtype: "can_use_tool", tool_name: tool, input, tool_use_id: toolUseId }), "behavior") ??
      "none";
    logEntry({ event: "permission", tool, text: target, outcome });
    if (outcome !== "allow") return "REFUSED";
  }
  run();
  logEntry({ event: "ran", tool, text: target });
  return tool === "Edit" ? "EDITED" : "RAN";
}

function shellLaunch(command: string): string[] {
  const prefix = process.env.CLAUDE_CODE_SHELL_PREFIX;
  const body = `eval '${command.replaceAll("'", "'\\''")}' && pwd -P >| /dev/null`;
  return prefix ? ["/bin/sh", "-c", `"${prefix}" "$0"`, body] : ["/bin/sh", "-c"];
}

async function answer(message: DynamicRecord): Promise<void> {
  const userMessageId = getString(message, "uuid");
  const content = getRecord(message, "message")?.content;
  const prompt =
    typeof content === "string"
      ? content
      : getArray(getRecord(message, "message"), "content")
          .map((block) => getString(block, "text") ?? "")
          .join(NL);
  const edit = /\bEDIT (\S+)/u.exec(prompt)?.[1];
  const command = /\bRUN ([^\n]+)/u.exec(prompt)?.[1];
  write(
    frame({
      type: "stream_event",
      uuid: randomUUID(),
      user_message_uuid: userMessageId,
      user_message_uuids: [userMessageId],
      event: {
        type: "message_start",
        message: { id: `msg_${userMessageId}`, type: "message", role: "assistant", content: [] },
      },
    }),
  );
  const results: string[] = [];
  if (edit)
    results.push(
      await useTool("Edit", edit, () => {
        mkdirSync(dirname(edit), { recursive: true });
        writeFileSync(edit, `changed${NL}`);
      }),
    );
  if (command) results.push(await useTool("Bash", command, () => undefined));
  const shell = /\bSHELL ([^\n]+)/u.exec(prompt)?.[1];
  if (shell)
    results.push(await useTool("Bash", shell, () => void runFakeShell(shell, process.cwd(), shellLaunch(shell))));
  const reply = results.length > 0 ? results.join(" ") : "NOTED";
  assistant([{ type: "text", text: reply }], userMessageId);
  write(
    frame({
      type: "result",
      subtype: "success",
      is_error: false,
      result: reply,
      uuid: randomUUID(),
      duration_ms: 1,
      duration_api_ms: 1,
      num_turns: 1,
      total_cost_usd: 0,
      usage: { input_tokens: 1, output_tokens: 1 },
      permission_denials: [],
    }),
  );
}

function hookMatchers(request: DynamicRecord | null): HookMatcher[] {
  return getArray(getRecord(request, "hooks"), "PreToolUse").map((entry) => ({
    matcher: getString(entry, "matcher"),
    callbackIds: getArray(entry, "hookCallbackIds").filter((id) => typeof id === "string"),
  }));
}

function handle(message: DynamicRecord): void {
  const type = getString(message, "type");
  if (type === "control_request") {
    const request = getRecord(message, "request");
    const subtype = getString(request, "subtype");
    const mode = getString(request, "mode");
    if (subtype === "initialize") preToolUse = hookMatchers(request);
    if (subtype === "set_permission_mode" && mode !== null) {
      permissionMode = mode;
      logEntry({ event: "mode", permissionMode });
    }
    write({
      type: "control_response",
      response: { subtype: "success", request_id: getString(message, "request_id"), response: {} },
    });
    return;
  }
  if (type === "control_response") {
    const response = getRecord(message, "response");
    const id = getString(response, "request_id") ?? "";
    const answered = waiting.get(id);
    waiting.delete(id);
    answered?.(getRecord(response, "response"));
    return;
  }
  if (type === "user")
    answer(message).catch((error: Error) => {
      process.stderr.write(`${error.stack ?? error.message}${NL}`);
      process.exit(1);
    });
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  for (let index = buffer.indexOf(NL); index >= 0; index = buffer.indexOf(NL)) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (isRecord(message)) handle(message);
  }
});
process.stdin.on("end", () => process.exit(0));
