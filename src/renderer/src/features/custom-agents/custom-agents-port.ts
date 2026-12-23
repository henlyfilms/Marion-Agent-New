import type {
  CheckCustomAgentInput,
  CustomAgentCheckResult,
  CustomAgentResult,
  CustomAgentSummary,
  CustomAgentUsage,
  DeleteCustomAgentInput,
  MarionDesktopApi,
  SaveCustomAgentInput,
} from "@marion/contracts/ipc";

interface CustomAgentsPort {
  customAgents: MarionDesktopApi["customAgents"];
}

function customAgentsPort(): CustomAgentsPort {
  return window.marion;
}

export interface CustomAgentsEndpointApi {
  list: () => Promise<CustomAgentSummary[]>;
  save: (input: SaveCustomAgentInput) => Promise<CustomAgentResult>;
  delete: (input: DeleteCustomAgentInput) => Promise<CustomAgentResult>;
  check?: ((input: CheckCustomAgentInput) => Promise<CustomAgentCheckResult>) | undefined;
  usage?: (() => Promise<CustomAgentUsage[]>) | undefined;
}

export function desktopCustomAgentsApi(serverId: string): CustomAgentsEndpointApi {
  const api = () => customAgentsPort().customAgents;
  return {
    list: () => api().list(serverId),
    save: (input) => api().save(input, serverId),
    delete: (input) => api().delete(input, serverId),
    check: (input) => api().check(input),
    usage: () => api().usage(),
  };
}
