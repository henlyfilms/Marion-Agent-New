import type { McpServerConfig } from "./ipc-mcp-servers";

export const MARION_LIFE_MCP_SERVER_ID = "marion-life";
export const MARION_LIFE_MCP_SERVER_NAME = "marion_life";
export const MARION_LIFE_ENDPOINT = "https://marionberry.app/api/mcp";
export const MARION_LIFE_KEY_LIMIT = 512;

export const MARION_LIFE_PLANNER_TOOLS = [
  "get_today",
  "list_tasks",
  "list_projects",
  "list_events",
  "search",
  "add_task",
  "update_task",
  "complete_task",
  "add_event",
] as const;

export const MARION_LIFE_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "add_task",
  "update_task",
  "complete_task",
  "add_event",
]);

export const COMPOSIO_MCP_SERVER_NAME = "composio";
export const COMPOSIO_API_KEY_HEADER = "x-api-key";
export const COMPOSIO_KEY_LIMIT = 512;

export interface MarionLifeOutboxStatus {
  pendingSessions: number;
  sentSessions: number;
  pendingDeleted: number;
  sentDeleted: number;
  lastError: string | null;
  lastSentAt: number | null;
}

export interface MarionLifeState {
  hasKey: boolean;
  enabled: boolean;
  outboxEnabled: boolean;
  heartbeatEnabled: boolean;
  heartbeatAvailable: boolean;
  endpoint: string;
  outbox: MarionLifeOutboxStatus;
}

export interface SetMarionLifeKeyInput {
  key: string | null;
}

export interface SetMarionLifeOptionsInput {
  enabled?: boolean;
  outboxEnabled?: boolean;
  heartbeatEnabled?: boolean;
}

export interface MarionLifeTestResult {
  ok: boolean;
  toolCount: number;
  error: string | null;
}

export interface AddComposioServerInput {
  url: string;
  apiKey: string;
}

export const CONNECTIVITY_NOTICE_KINDS = ["offline", "woke", "recovered"] as const;
export type ConnectivityNoticeKind = (typeof CONNECTIVITY_NOTICE_KINDS)[number];

export const FAILURE_GROUPS = ["runner", "network", "provider"] as const;
export type FailureGroup = (typeof FAILURE_GROUPS)[number];

export interface ConnectivityNotice {
  kind: ConnectivityNoticeKind;
  outageId: string;
  at: number;
  downForMs: number | null;
}

export function composioServerConfig(input: AddComposioServerInput, id = ""): McpServerConfig {
  return {
    id,
    name: COMPOSIO_MCP_SERVER_NAME,
    transport: "http",
    enabled: true,
    command: "",
    args: [],
    env: [],
    envPassthrough: [],
    workingDirectory: "",
    url: input.url.trim(),
    headers: input.apiKey.trim() ? [{ key: COMPOSIO_API_KEY_HEADER, value: input.apiKey.trim() }] : [],
  };
}

export const MARION_LIFE_KEY_VERSION_HEADER = "X-Marion-Agent-Key-Version";

export function marionLifeServerConfig(enabled: boolean, keyVersion: string): McpServerConfig {
  return {
    id: MARION_LIFE_MCP_SERVER_ID,
    name: MARION_LIFE_MCP_SERVER_NAME,
    transport: "http",
    enabled,
    command: "",
    args: [],
    env: [],
    envPassthrough: [],
    workingDirectory: "",
    url: MARION_LIFE_ENDPOINT,
    headers: keyVersion ? [{ key: MARION_LIFE_KEY_VERSION_HEADER, value: keyVersion }] : [],
  };
}

export function isComposioUrl(value: string): boolean {
  const url = URL.parse(value.trim());
  if (url?.protocol !== "https:") return false;
  return url.hostname === "composio.dev" || url.hostname.endsWith(".composio.dev");
}
