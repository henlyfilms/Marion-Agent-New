import { ORCHESTRATION_V2_WS_METHODS } from "@marion-code/contracts";
import { createOrchestrationEnvironmentAtoms } from "@marion-code/client-runtime/state/orchestration";
import { createEnvironmentRpcCommand } from "@marion-code/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentShell } from "./shell";

export const orchestrationEnvironment = createOrchestrationEnvironmentAtoms(connectionAtomRuntime, {
  shellState: environmentShell.stateValueAtom,
});

export const threadTitlesRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:thread-titles-read",
  tag: ORCHESTRATION_V2_WS_METHODS.getThreadTitles,
});

/** Without a first message the server makes the chat and its workspace, and starts no agent. */
export const threadLaunch = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:thread-launch",
  tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
});
