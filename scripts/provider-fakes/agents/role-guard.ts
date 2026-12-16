import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ToolKind } from "@agentclientprotocol/sdk";
import { getRecord, getString } from "../../../src/backend/protocol";
import { type AcpPeer, type AcpRequest, logEntry, serveFakeAcpAgent } from "../acp-agent";

const openCode = process.env.FAKE_PROVIDER === "opencode";
const launchArgs = process.argv.slice(2);
const skipsPermissions = launchArgs.includes("--dangerously-skip-permissions");
const MODELS = openCode
  ? { availableModels: [{ modelId: "opencode/fake-free", name: "Fake Free" }], currentModelId: "opencode/fake-free" }
  : { availableModels: [{ modelId: "gemini-fake", name: "Gemini Fake" }], currentModelId: "gemini-fake" };
let sessions = 0;
let toolCalls = 0;

interface ToolPermissions {
  edit: string | null;
  bash: string | null;
}

function permissionLayer(text: string | undefined): ToolPermissions {
  const permission = text ? getRecord(JSON.parse(text), "permission") : null;
  return { edit: getString(permission, "edit"), bash: getString(permission, "bash") };
}

const fileLayer = permissionLayer(
  process.env.OPENCODE_CONFIG ? readFileSync(process.env.OPENCODE_CONFIG, "utf8") : undefined,
);
const inlineLayer = permissionLayer(process.env.OPENCODE_CONFIG_CONTENT);
const permissions: ToolPermissions = {
  edit: inlineLayer.edit ?? fileLayer.edit,
  bash: inlineLayer.bash ?? fileLayer.bash,
};

function asks(tool: "edit" | "bash"): boolean {
  return openCode ? permissions[tool] === "ask" : !skipsPermissions;
}

function selectedOption(reply: unknown): string {
  const outcome = getRecord(reply, "outcome");
  return outcome === null ? "none" : (getString(outcome, "optionId") ?? "cancelled");
}

function promptText(blocks: AcpRequest["params"]["prompt"]): string {
  return (blocks ?? [])
    .map((block) => block.text ?? "")
    .join("")
    .replace(/^[\s\S]*<\/marion-developer-instructions>/u, "")
    .trim();
}

async function useTool(
  peer: AcpPeer,
  sessionId: string,
  tool: "edit" | "bash",
  target: string,
  run: () => void,
): Promise<boolean> {
  toolCalls += 1;
  const kind: ToolKind = tool === "edit" ? "edit" : "execute";
  const toolCall = {
    toolCallId: `call-${process.pid}-${toolCalls}`,
    title: tool === "edit" ? `Edit ${target}` : target,
    kind,
    ...(tool === "edit" ? { locations: [{ path: target }] } : {}),
    rawInput: tool === "edit" ? (openCode ? { filePath: target } : { TargetFile: target }) : { command: target },
  };
  peer.update(sessionId, { sessionUpdate: "tool_call", status: "pending", ...toolCall });
  let allowed = true;
  if (asks(tool)) {
    const reply = await peer.ask("session/request_permission", {
      sessionId,
      toolCall: { ...toolCall, status: "pending" },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    });
    const outcome = selectedOption(reply);
    logEntry({ event: "permission", sessionId, tool, text: target, outcome });
    allowed = outcome === "allow";
  }
  if (allowed) {
    run();
    logEntry({ event: "ran", sessionId, tool, text: target });
  }
  peer.update(sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId: toolCall.toolCallId,
    status: allowed ? "completed" : "failed",
  });
  return allowed;
}

logEntry({
  event: "launch",
  args: launchArgs,
  skipsPermissions,
  edit: permissions.edit,
  bash: permissions.bash,
});

serveFakeAcpAgent({
  initialize: (request, peer) =>
    peer.reply(request, {
      protocolVersion: 1,
      agentInfo: openCode
        ? { name: "OpenCode", version: "2.3.0" }
        : { name: "Antigravity ACP Server", version: "1.5.30" },
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
      authMethods: [],
    }),
  "session/new": (request, peer) => {
    sessions += 1;
    peer.reply(request, { sessionId: `ses-${process.pid}-${sessions}`, models: MODELS });
  },
  "session/resume": (request, peer) => peer.reply(request, { models: MODELS }),
  "session/load": (request, peer) => peer.reply(request, { models: MODELS }),
  "session/prompt": async (request, peer) => {
    const sessionId = request.params.sessionId ?? "";
    const text = promptText(request.params.prompt);
    logEntry({ event: "prompt", sessionId, text });
    const edit = /\bEDIT (\S+)/u.exec(text)?.[1];
    const command = /\bRUN ([^\n]+)/u.exec(text)?.[1];
    const results: string[] = [];
    if (edit) {
      const done = await useTool(peer, sessionId, "edit", edit, () => {
        mkdirSync(dirname(edit), { recursive: true });
        writeFileSync(edit, "changed\n");
      });
      results.push(done ? "EDITED" : "REFUSED");
    }
    if (command) {
      const done = await useTool(peer, sessionId, "bash", command, () => undefined);
      results.push(done ? "RAN" : "NOT RUN");
    }
    peer.say(sessionId, results.length > 0 ? results.join(" ") : "NOTED");
    peer.reply(request, { stopReason: "end_turn" });
  },
});
