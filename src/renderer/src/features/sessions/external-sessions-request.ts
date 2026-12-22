import type { ExternalSessionsRequest, ExternalSessionsValue } from "../marion-code/marion-code-frame";
import type { ExternalSessionsPort } from "./sessions-port";

export async function runExternalSessionsRequest(
  port: ExternalSessionsPort,
  request: ExternalSessionsRequest,
): Promise<ExternalSessionsValue> {
  switch (request.op) {
    case "list":
      return await port.list(request.input);
    case "read":
      return await port.read(request.input);
    case "continue":
      return await port.continue(request.input);
    case "thread":
      return await port.thread(request.input);
    case "copy":
      return await port.copy(request.input);
    case "takeOver":
      return await port.takeOver(request.input);
    case "open":
      await port.open(request.input);
      return undefined;
    case "update":
      await port.update(request.input);
      return undefined;
  }
}
