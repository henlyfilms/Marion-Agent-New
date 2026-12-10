import type { EnvironmentId } from "@t3tools/contracts";

export function startGitHubStarPromptSync(): () => void {
  return () => {};
}

export async function recordPromptSent(_environmentId: EnvironmentId): Promise<void> {}
