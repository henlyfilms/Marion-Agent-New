import type { McpServerConfig } from "./ipc-mcp-servers";

export const MARION_LIFE_MCP_SERVER_ID = "marion-life";
const MARION_LIFE_MCP_SERVER_NAME = "marion_life";
export const MARION_LIFE_ENDPOINT = "https://marionberry.app/api/mcp";
export const MARION_LIFE_KEY_LIMIT = 512;

export const COMPOSIO_MCP_SERVER_NAME = "composio";
const COMPOSIO_PROJECT_KEY_HEADER = "x-api-key" as const;
const COMPOSIO_CONSUMER_KEY_HEADER = "x-consumer-api-key" as const;
const COMPOSIO_CONNECT_HOST = "connect.composio.dev";
export const COMPOSIO_CONNECT_URL = `https://${COMPOSIO_CONNECT_HOST}/mcp`;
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
type ConnectivityNoticeKind = (typeof CONNECTIVITY_NOTICE_KINDS)[number];

const FAILURE_GROUPS = ["runner", "network", "provider"] as const;
export type FailureGroup = (typeof FAILURE_GROUPS)[number];

export interface ConnectivityNotice {
  kind: ConnectivityNoticeKind;
  outageId: string;
  at: number;
  downForMs: number | null;
}

function composioKeyHeader(url: string, apiKey: string) {
  const connect = URL.parse(url.trim())?.hostname === COMPOSIO_CONNECT_HOST;
  return connect || apiKey.trim().startsWith("ck_") ? COMPOSIO_CONSUMER_KEY_HEADER : COMPOSIO_PROJECT_KEY_HEADER;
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
    headers: input.apiKey.trim()
      ? [{ key: composioKeyHeader(input.url, input.apiKey), value: input.apiKey.trim() }]
      : [],
  };
}

const MARION_LIFE_KEY_VERSION_HEADER = "X-Marion-Agent-Key-Version";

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
