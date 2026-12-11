import type { EnvironmentId } from "@marion-code/contracts";

export function startGitHubStarPromptSync(): () => void {
  return () => {};
}

export async function recordPromptSent(_environmentId: EnvironmentId): Promise<void> {}
