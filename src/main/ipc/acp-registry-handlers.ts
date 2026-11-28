import { parseRegistryId, parseRegistryInstall, parseRegistryQuery } from "@openbot/contracts/ipc";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { AcpRegistry } from "../acp-registry";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

export function acpRegistryIpcHandlers(registry: AcpRegistry): Pick<IpcGroupHandlers, "acpRegistry"> {
  return {
    acpRegistry: {
      search: scopedHandler(parseRegistryQuery, (query) => runCauseEffect(registry.search(query))),
      installed: scopedQueryHandler(() => runCauseEffect(registry.listInstalled())),
      status: scopedQueryHandler(() => runCauseEffect(registry.status())),
      install: scopedHandler(parseRegistryInstall, (input) => runCauseEffect(registry.install(input))),
      cancel: scopedHandler(parseRegistryId, (id) => runCauseEffect(registry.cancel(id))),
      remove: scopedHandler(parseRegistryId, (id) => runCauseEffect(registry.uninstall(id))),
    },
  };
}
