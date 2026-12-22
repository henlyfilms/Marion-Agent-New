import type { ExternalSessionsRequest, ExternalSessionsValue } from "../marion-code/marion-code-frame";
import type { ExternalSessionsPort } from "./sessions-port";

export async function runExternalSessionsRequest(
  port: ExternalSessionsPort,
  request: ExternalSessionsRequest,
): Promise<ExternalSessionsValue> {
  switch (request.op) {
    case "list":
      return await port.list();
    case "read":
      return await port.read(request.input);
    case "reply":
      return await port.reply(request.input);
    case "stop":
      await port.stop(request.input);
      return undefined;
    case "open":
      await port.open(request.input);
      return undefined;
    case "setClaudeReplies":
      await port.setClaudeReplies(request.input);
      return undefined;
  }
}
