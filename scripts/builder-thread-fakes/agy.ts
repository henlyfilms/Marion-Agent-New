import { appendFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { type AcpPeer, type AcpRequest, serveFakeAcpAgent } from "../provider-fakes/acp-agent";

const log = (entry: unknown) => {
  if (process.env.BUILDER_FAKE_LOG) appendFileSync(process.env.BUILDER_FAKE_LOG, `${JSON.stringify(entry)}\n`);
};
log({ argv: process.argv.slice(2), cwd: process.cwd() });
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("1.5.30\n");
  process.exit(0);
}
if (args.includes("--help")) {
  process.stdout.write("Usage: agy acp [flags]\n\nStart the Agent Client Protocol (ACP) stdio server\n");
  process.exit(0);
}

process.stdin.on("end", () => process.exit(0));

const MODELS = {
  availableModels: [{ modelId: "gemini-4-neon", name: "Gemini 4 Neon" }],
  currentModelId: "gemini-4-neon",
};
const CONFIG = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "gemini-4-neon",
    options: [
      { value: "gemini-4-neon", name: "Gemini 4 Neon" },
      { value: "gemini-4-neon-low", name: "Gemini 4 Neon Low" },
    ],
  },
];
const open = new Map<string, AcpRequest>();
let sessions = 0;
let lastPeer: AcpPeer | undefined;

const text = (request: AcpRequest) => (request.params.prompt ?? []).map((block) => block.text ?? "").join("");
const serverNames = (request: AcpRequest) => (request.params.mcpServers ?? []).map((server) => server.name);
const done = (peer: AcpPeer, request: AcpRequest) =>
  peer.reply(request, { stopReason: "end_turn", usage: { inputTokens: 11, outputTokens: 3, totalTokens: 14 } });

serveFakeAcpAgent(
  {
    initialize: (request, peer) =>
      peer.reply(request, {
        protocolVersion: 1,
        agentInfo: { name: "Antigravity ACP Server", version: "1.5.30" },
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
        authMethods: [],
      }),
    "session/new": (request, peer) => {
      sessions += 1;
      log({
        method: "session/new",
        cwd: request.params.cwd,
        mcpServers: serverNames(request),
        mcpTransports: (request.params.mcpServers ?? []).map((server) => server.type ?? "stdio"),
      });
      peer.reply(request, { sessionId: `agy-${process.pid}-${sessions}`, models: MODELS, configOptions: CONFIG });
    },
    "session/resume": (request, peer) => {
      log({ method: "session/resume", mcpServers: serverNames(request) });
      peer.reply(request, { models: MODELS, configOptions: CONFIG });
    },
    "session/load": (request, peer) => {
      log({ method: "session/load", mcpServers: serverNames(request) });
      peer.reply(request, { models: MODELS, configOptions: CONFIG });
    },
    "session/set_config_option": (request, peer) => peer.reply(request, { configOptions: CONFIG }),
    "session/prompt": (request, peer) => {
      const sessionId = request.params.sessionId ?? "";
      const prompt = text(request);
      lastPeer = peer;
      log({ method: "session/prompt", sessionId, prompt, steer: open.has(sessionId) });
      const previous = open.get(sessionId);
      if (previous) {
        open.delete(sessionId);
        done(peer, previous);
        peer.update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-1", status: "completed" });
        peer.say(sessionId, `steered: ${prompt.slice(-40)}`);
        done(peer, request);
        return;
      }
      if (prompt.includes("FAKE:WORK")) {
        open.set(sessionId, request);
        peer.update(sessionId, {
          sessionUpdate: "tool_call",
          toolCallId: "tool-1",
          title: "sleep 25",
          kind: "execute",
          status: "in_progress",
        });
        return;
      }
      const hold = /FAKE:HOLD:([a-z0-9-]+)/u.exec(prompt)?.[1];
      if (hold) {
        open.set(sessionId, request);
        const release = join(dirname(process.env.BUILDER_FAKE_LOG ?? ""), `release-${hold}`);
        const timer = setInterval(() => {
          if (!open.has(sessionId)) {
            clearInterval(timer);
            return;
          }
          if (!existsSync(release)) return;
          clearInterval(timer);
          open.delete(sessionId);
          peer.say(sessionId, `Done ${hold}.`);
          done(peer, request);
        }, 100);
        return;
      }
      if (prompt.includes("FAKE:STALL")) {
        open.set(sessionId, request);
        return;
      }
      if (prompt.includes("FAKE:ASK")) {
        open.set(sessionId, request);
        void peer
          .ask("session/request_permission", {
            sessionId,
            toolCall: { toolCallId: "tool-2", title: "rm -rf build", kind: "execute", status: "pending" },
            options: [
              { optionId: "allow", name: "Allow", kind: "allow_once" },
              { optionId: "reject", name: "Reject", kind: "reject_once" },
            ],
          })
          .then((reply) => {
            open.delete(sessionId);
            log({ permission: reply });
            peer.say(sessionId, `asked: ${JSON.stringify(reply)}`);
            done(peer, request);
          });
        return;
      }
      if (prompt.includes("FAKE:FAIL")) {
        peer.fail(request, { code: -32603, message: "The fake provider failed on purpose." });
        return;
      }
      peer.update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "tool-r",
        title: "Read README.md",
        kind: "read",
        status: "completed",
        locations: [{ path: join(process.cwd(), "README.md") }],
        rawInput: { path: join(process.cwd(), "README.md") },
      });
      peer.say(sessionId, "OK from fake");
      done(peer, request);
    },
  },
  {
    onNotification: (method, params) => {
      log({ notification: method, params });
      if (method !== "session/cancel") return;
      const sessionId = params.sessionId ?? "";
      const prompt = open.get(sessionId);
      open.delete(sessionId);
      if (prompt) lastPeer?.reply(prompt, { stopReason: "cancelled" });
    },
  },
);
