import { isDeleteSharedTableInput } from "@openbot/contracts/ipc";
import { guardedDecoder } from "@openbot/contracts/ipc-decoding";
import type { AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

const parseDeleteSharedTable = guardedDecoder(isDeleteSharedTableInput, "table deletion request");

interface SharedTableIpcDependencies {
  service: AgentService;
}

export function sharedTableIpcHandlers({
  service,
}: SharedTableIpcDependencies): Pick<IpcGroupHandlers, "sharedTables"> {
  return {
    sharedTables: {
      listTables: scopedQueryHandler(() => runCauseEffect(service.listTables())),
      deleteTable: scopedHandler(parseDeleteSharedTable, (input) => runCauseEffect(service.deleteTable(input))),
    },
  };
}
