import { createInterface } from "node:readline";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { EXPECTED_SCHEMA_FINGERPRINT } from "@muse-code/sdk";
import { Schema } from "effect";
import { getArray, getRecord, getString, isRpcMessage, type RpcMessage } from "../../../src/backend/protocol";
import { logEntry } from "../acp-agent";

const parse = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const send = (entry: RpcMessage) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...entry })}\n`);
let turnId = "";
let sessionId = "";
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = parse(line);
  if (!isRpcMessage(request) || !("method" in request) || !("id" in request)) return;
  const params = getRecord(request, "params");
  const respond = (result: DynamicRecord) => send({ id: request.id, result });
  switch (request.method) {
    case "initialize":
      return respond({
        experimentalApi: false,
        grantedCapabilities: ["sessionMcp"],
        museHome: process.env.HOME,
        platformFamily: "unix",
        platformOs: process.platform,
        schema: { version: 1, fingerprint: EXPECTED_SCHEMA_FINGERPRINT },
        serverInfo: { name: "role-guard", version: "1" },
        sessionDurability: "durable",
        userAgent: "local-test",
      });
    case "initialized":
      return;
    case "session/start":
      sessionId = getString(params, "sessionId") ?? "";
      return respond({ session: { sessionId } });
    case "session/read":
      return respond({
        session: { sessionId },
        history: { mode: "inline", items: [], snapshot: null },
        pendingRequests: [],
        viewCursor: "1",
      });
    case "turn/start": {
      turnId = getString(params, "commandId") ?? "";
      respond({ commandId: turnId, status: "accepted", turnId });
      const text = getArray(params, "input")
        .map((block) => getString(block, "text"))
        .join(" ");
      const path = /\bEDIT (\S+)/u.exec(text)?.[1];
      const command = /\bSHELL (.+)/u.exec(text)?.[1];
      send({
        method: "approval/requested",
        params: {
          sessionId,
          turnId,
          approvalId: turnId,
          currentRequirementId: { approvalId: turnId, sourceIndex: 0 },
          subject: path ? { kind: "edit", path } : { kind: "command", command },
          availableChoices: [
            { choiceId: "yes", decision: "approved", scope: "once" },
            { choiceId: "no", decision: "denied", scope: "once" },
          ],
        },
      });
      return;
    }
    case "approval/decide":
      logEntry({ event: "decision", outcome: getString(params, "choiceId") });
      respond({ commandId: params?.commandId, status: "accepted" });
      send({ method: "approval/resolved", params: { sessionId, approvalId: turnId } });
      send({ method: "turn/completed", params: { sessionId, turnId, terminal: "completed" } });
      return;
    default:
      send({ id: request.id, error: { code: -32601, message: "Unsupported test method." } });
  }
});
