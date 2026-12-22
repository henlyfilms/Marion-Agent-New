import { normalizeAgentAvatarShape } from "@marion/contracts/agent-berry-avatar";
import { type AvatarColor, isAvatarColor, type MarionStatsAvatar } from "@marion/contracts/ipc";
import type { ImportedStatsRows, LocalStatsRows } from "./marion-stats-store";
import {
  LOCAL_CHAT_PROVIDER,
  type StatsIdentity,
  type StatsMessage,
  type StatsRecords,
  type StatsRun,
  type StatsUsage,
} from "./marion-stats-summary";

export interface LocalStatsAgent {
  id: string;
  name: string;
  title: string;
  avatar: MarionStatsAvatar | null;
}

export interface StatsRecordsInput {
  imported: ImportedStatsRows;
  local: LocalStatsRows;
  agents: readonly LocalStatsAgent[];
  linkedAgentId: (sourceId: string) => string | null;
  avatarColor: (color: string | null) => AvatarColor | null;
}

const OLD_CHAT_PROVIDERS = new Set([LOCAL_CHAT_PROVIDER, "claude", "codex", "gemini"]);
const OLD_RUN_PROVIDERS = new Set(["claude", "codex", "gemini"]);
const SUBSCRIPTION_RUN = "subscription_bot";

function currentProvider(provider: string): string {
  return provider === "gemini" ? "antigravity" : provider;
}

function importedKey(sourceId: string): string {
  return `imported:${sourceId}`;
}

export function marionStatsRecords(input: StatsRecordsInput): StatsRecords {
  const identities = new Map<string, StatsIdentity>();
  for (const agent of input.agents)
    identities.set(agent.id, {
      key: agent.id,
      agentId: agent.id,
      name: agent.name,
      label: agent.title,
      avatar: agent.avatar,
      imported: false,
    });
  const localIds = new Set(input.agents.map((agent) => agent.id));
  const keyOf = new Map<string, string>();
  for (const agent of input.imported.agents) {
    const linked = input.linkedAgentId(agent.id);
    if (linked && localIds.has(linked)) {
      keyOf.set(agent.id, linked);
      continue;
    }
    const key = importedKey(agent.id);
    keyOf.set(agent.id, key);
    identities.set(key, {
      key,
      agentId: null,
      name: agent.name,
      label: agent.label,
      avatar: {
        shape: normalizeAgentAvatarShape(agent.avatar.shape),
        color: input.avatarColor(agent.avatar.color),
        stemColor: isAvatarColor(agent.avatar.stemColor) ? agent.avatar.stemColor : null,
        glow: agent.avatar.glow,
      },
      imported: true,
    });
  }

  const messages: StatsMessage[] = [];
  const usage: StatsUsage[] = [];
  const runs: StatsRun[] = [];
  for (const message of input.imported.messages) {
    const agent = keyOf.get(message.agentId);
    if (!agent) continue;
    const chat = `imported:${message.agentId}:${message.chat}`;
    messages.push({ agent, chat, at: message.at, kind: message.kind, provider: "", model: "", role: "chat" });
    if (message.kind !== "reply") continue;
    for (const entry of message.usage) {
      const provider = OLD_CHAT_PROVIDERS.has(entry.provider) ? currentProvider(entry.provider) : LOCAL_CHAT_PROVIDER;
      usage.push({
        agent,
        chat,
        at: message.at,
        provider,
        model: entry.model,
        label: entry.label || entry.model,
        input: entry.input,
        output: entry.output,
        run: provider === LOCAL_CHAT_PROVIDER,
        role: "chat",
        status: null,
        durationMs: null,
      });
    }
  }
  for (const run of input.imported.runs) {
    const agent = keyOf.get(run.agentId);
    if (!agent) continue;
    runs.push({
      agent,
      at: run.startedAt,
      provider: currentProvider(OLD_RUN_PROVIDERS.has(run.provider) ? run.provider : "claude"),
      kind: run.kind,
      status: run.status,
      folderPath: run.folderPath,
      folderLabel: run.folderLabel,
      model: run.model,
      modelLabel: run.modelLabel,
      input: run.tokensIn,
      output: run.tokensOut,
      durationMs: run.durationMs,
      endedAt: run.endedAt,
      countTokens: run.kind !== SUBSCRIPTION_RUN,
    });
  }

  for (const message of input.local.messages)
    if (localIds.has(message.agentId))
      messages.push({
        agent: message.agentId,
        chat: null,
        at: message.at,
        kind: message.kind === "user" ? "sent" : "reply",
        provider: message.provider,
        model: message.model,
        role: message.role,
      });
  for (const turn of input.local.turns)
    if (localIds.has(turn.agentId))
      usage.push({
        agent: turn.agentId,
        chat: turn.sessionId ? `local:${turn.agentId}:${turn.sessionId}` : null,
        at: turn.at,
        provider: turn.provider,
        model: turn.model,
        label: turn.model,
        input: turn.input,
        output: turn.output,
        run: true,
        role: turn.role,
        status: turn.status,
        durationMs: turn.durationMs,
        spend: turn.spend,
      });

  for (const run of input.local.workRuns)
    if (localIds.has(run.agentId))
      runs.push({
        agent: run.agentId,
        at: run.startedAt,
        provider: run.provider,
        kind: run.kind,
        status: run.status,
        folderPath: run.folder,
        folderLabel: null,
        model: run.model,
        modelLabel: run.model,
        input: run.input,
        output: run.output,
        durationMs: run.endedAt === null ? 0 : Math.max(0, run.endedAt - run.startedAt),
        endedAt: run.endedAt,
        countTokens: true,
        spend: run.spend,
      });

  const skillLoads = input.local.skillLoads
    .filter((load) => localIds.has(load.agentId))
    .map((load) => ({
      agent: load.agentId,
      at: load.at,
      provider: load.provider,
      model: load.model,
      role: load.role,
    }));

  return {
    identities: [...identities.values()],
    messages,
    usage,
    runs,
    skillLoads,
    sources: {
      importedAt: input.imported.importedAt,
      importedMessages: input.imported.messages.length,
      importedRuns: input.imported.runs.length,
      localSince: input.local.since,
    },
  };
}
