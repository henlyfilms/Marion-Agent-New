import type { AgentIpcRequest } from "@openbot/contracts/ipc";
import type { PayloadDecoder } from "../trusted-ipc";
import { agentRequest, agentScope } from "./agent-inputs";
import { type BoundHandler, payloadHandler } from "./define-ipc-group";
import { routeToServer } from "./route-to-server";

export function scopedHandler<Payload, Result>(
  decode: PayloadDecoder<Payload>,
  local: (payload: Payload) => Result | Promise<Result>,
): BoundHandler<AgentIpcRequest<Payload>, Result> {
  return payloadHandler(agentRequest(decode), ({ serverId, payload }) => routeToServer(serverId, () => local(payload)));
}

export function scopedQueryHandler<Result>(
  local: () => Result | Promise<Result>,
): BoundHandler<AgentIpcRequest<null>, Result> {
  return payloadHandler(agentScope, ({ serverId }) => routeToServer(serverId, local));
}
