import type { AgentEvent } from "./ipc-agent-events";
import type { AgentFolderChange } from "./ipc-agent-folders";
import type { AttachmentImportEvent } from "./ipc-attachments";
import type { BridgedDesktopApi, GroupApi, IpcEndpoints, PathApi } from "./ipc-endpoints";

interface AgentDesktopApi extends PathApi<"agent"> {
  addDroppedAgentFolder: (agentId: string, folder: File) => Promise<AgentFolderChange>;
  onAttachmentImport: (listener: (event: AttachmentImportEvent) => void) => () => void;
  retryAttachmentImport: (requestId: string) => void;
  discardAttachmentImport: (requestId: string) => void;
  onEvent: (listener: (event: AgentEvent) => void) => () => void;
}

type BrowserDesktopApi = GroupApi<IpcEndpoints["browser"]>;

export type ProviderRuntimesDesktopApi = GroupApi<IpcEndpoints["providerRuntimes"]>;

export type GitHubConnectorDesktopApi = GroupApi<IpcEndpoints["githubConnector"]>;
export type LinkAccountDesktopApi = GroupApi<IpcEndpoints["linkAccount"]>;
export type OnePasswordConnectorDesktopApi = GroupApi<IpcEndpoints["onePasswordConnector"]>;
export type RoutineFeedDesktopApi = GroupApi<IpcEndpoints["routineFeed"]>;

export type CustomProvidersDesktopApi = GroupApi<IpcEndpoints["customProviders"]>;

export type HostAdminDesktopApi = GroupApi<IpcEndpoints["hostAdmin"]>;

export type StorageDesktopApi = GroupApi<IpcEndpoints["storage"]>;

export interface ComputersDesktopApi extends GroupApi<IpcEndpoints["computers"]> {
  select: (computerId: string) => void;
  phoneAccess: (computerId: string) => ComputerPhoneAccess;
}

export type ComputerPhoneAccess = Pick<
  GroupApi<IpcEndpoints["phoneAccess"]>,
  "getStatus" | "setEnabled" | "linkTailscale" | "resetPairing"
>;

export interface MarionDesktopApi extends Omit<BridgedDesktopApi, "agent" | "browser" | "computers"> {
  agent: AgentDesktopApi;
  computers: ComputersDesktopApi;
  browser: BrowserDesktopApi;
}
