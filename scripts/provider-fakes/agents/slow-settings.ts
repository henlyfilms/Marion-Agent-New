import { existsSync } from "node:fs";
import { logEntry, serveFakeAcpAgent } from "../acp-agent";

const START_MS = 700;
const SESSION_MS = 900;
const MODEL = { modelId: "grok-fake", name: "Grok Fake" };
const sessions = new Map<string, boolean>();
const offFlag = process.env.FAKE_OFF_FLAG ?? "";
let count = 0;

if (process.argv.includes("--version")) {
  process.stdout.write("1.1.0\n");
  process.exit(0);
}

function configOptions(sessionId: string) {
  return [
    {
      id: "fast",
      name: "Fast answers",
      type: "boolean",
      currentValue: existsSync(offFlag) ? false : (sessions.get(sessionId) ?? true),
    },
  ];
}

serveFakeAcpAgent(
  {
    initialize: (request, peer) =>
      void setTimeout(
        () =>
          peer.reply(request, {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
            authMethods: [],
          }),
        START_MS,
      ),
    "session/resume": (request, peer) =>
      void setTimeout(
        () => peer.reply(request, { configOptions: configOptions(request.params.sessionId ?? "") }),
        SESSION_MS,
      ),
    "session/new": (request, peer) => {
      count += 1;
      const sessionId = `s-${process.pid}-${count}`;
      sessions.set(sessionId, true);
      setTimeout(
        () =>
          peer.reply(request, {
            sessionId,
            configOptions: configOptions(sessionId),
            models: { availableModels: [MODEL], currentModelId: MODEL.modelId },
          }),
        SESSION_MS,
      );
    },
    "session/set_config_option": (request, peer) => {
      const { sessionId = "", configId = "", value } = request.params;
      logEntry({ event: "set", configId, value });
      if (configId === "fast") sessions.set(sessionId, String(value) === "true");
      peer.reply(request, { configOptions: configOptions(sessionId) });
    },
    "session/prompt": (request, peer) => {
      peer.say(request.params.sessionId, "Done.");
      peer.reply(request, { stopReason: "end_turn" });
    },
  },
  { onRequest: (request) => logEntry({ event: request.method, text: String(process.pid) }) },
);
