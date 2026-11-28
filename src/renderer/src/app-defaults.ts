import {
  AGENT_PROVIDERS,
  type AgentStatus,
  type ProviderRuntimeSnapshot,
  type TeamPresenceSnapshot,
  type UpdateStatus,
} from "@openbot/contracts/ipc";

const NO_PROVIDER_RUNTIME = { phase: "not-downloaded", progress: null, message: null, version: null } as const;

export const FALLBACK_STATUS: AgentStatus = {
  phase: "starting",
  cliVersion: null,
  auth: { kind: "unknown" },
  providers: AGENT_PROVIDERS.map((id) => ({ id, state: "not-started", version: null, message: null })),
  capabilities: {
    chat: "unavailable",
    browser: "unavailable",
    computerUse: "unavailable",
  },
  message: "Starting local agent CLIs…",
  fullAccess: true,
};

export const FALLBACK_UPDATE_STATUS: UpdateStatus = {
  phase: "unsupported",
  currentVersion: "",
  availableVersion: null,
  progress: null,
  checkedAt: null,
  message: null,
  errorCode: null,
};

export const FALLBACK_PROVIDER_RUNTIMES: ProviderRuntimeSnapshot = {
  revision: -1,
  providers: {
    codex: NO_PROVIDER_RUNTIME,
    claude: NO_PROVIDER_RUNTIME,
    grok: NO_PROVIDER_RUNTIME,
    opencode: NO_PROVIDER_RUNTIME,
    antigravity: NO_PROVIDER_RUNTIME,
    cursor: NO_PROVIDER_RUNTIME,
    cline: NO_PROVIDER_RUNTIME,
    kimi: NO_PROVIDER_RUNTIME,
    pi: NO_PROVIDER_RUNTIME,
    muse: NO_PROVIDER_RUNTIME,
    devin: NO_PROVIDER_RUNTIME,
    copilot: NO_PROVIDER_RUNTIME,
    mistral: NO_PROVIDER_RUNTIME,
  },
  toolRuntimes: { bun: NO_PROVIDER_RUNTIME },
};

export const EMPTY_TEAM_PRESENCE: TeamPresenceSnapshot = {
  serverId: null,
  members: [],
  updatedAt: "",
};
