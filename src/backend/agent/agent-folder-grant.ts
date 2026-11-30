import { AGENT_FOLDER_LIMIT, type AgentSummary, folderInside } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { FolderRefusal } from "./coder-relay-rules";
import { isProtectedFolder, realFolder } from "./protected-folders";
import { ToolOperationFailed } from "./tool-operation";

export interface AgentFolderGrantHost {
  agent(agentId: string): AgentSummary | undefined;
  sharedRoot: string;
  userDataPath: string;
  saveFolders(agentId: string, folders: string[]): Effect.Effect<unknown, ToolOperationFailed>;
}

function keptFolders(agent: AgentSummary, folder: string): string[] {
  return (agent.additionalFolders ?? []).filter((current) => !folderInside(folder, current));
}

export const agentFolderRefusal = Effect.fn("AgentFolderGrant.refusal")(function* (
  host: AgentFolderGrantHost,
  agentId: string,
  folder: string,
) {
  const agent = host.agent(agentId);
  if (!agent) return "protected" satisfies FolderRefusal;
  const roots = yield* Effect.promise(() =>
    Promise.all([realFolder(agent.workspacePath), realFolder(host.sharedRoot)]),
  );
  if (yield* Effect.promise(() => isProtectedFolder(folder, roots, host.sharedRoot, host.userDataPath)))
    return "protected" satisfies FolderRefusal;
  if (keptFolders(agent, folder).length >= AGENT_FOLDER_LIMIT) return "limit" satisfies FolderRefusal;
  return null;
});

export const grantAgentFolder = Effect.fn("AgentFolderGrant.grant")(function* (
  host: AgentFolderGrantHost,
  agentId: string,
  folder: string,
) {
  const refusal = yield* agentFolderRefusal(host, agentId, folder);
  if (refusal !== null) return refusal;
  const agent = host.agent(agentId);
  if (!agent) return yield* new ToolOperationFailed({ cause: new Error("Unknown agent.") });
  const current = agent.additionalFolders ?? [];
  if (!current.includes(folder)) yield* host.saveFolders(agentId, [...keptFolders(agent, folder), folder]);
  return null;
});
