import type { CreateAgentInput } from "@marion/contracts/ipc";
import { createAgentInitialMessage } from "@marion/ui/features/agents/agent-initial-message";
import type { FirstAgentDraft } from "@marion/ui/features/agents/FirstAgentSetup";

export type NewAgentDraft = Pick<
  FirstAgentDraft,
  "name" | "purpose" | "avatarSeed" | "avatarHue" | "avatarColor" | "avatarShape"
> &
  Partial<Pick<FirstAgentDraft, "provider" | "model" | "reasoningEffort" | "providerAccountId" | "roleMode">>;

export function newAgentInput(
  draft: NewAgentDraft,
  createModelSupported: boolean,
  welcomeSupported: boolean,
  followsDefaults = false,
): CreateAgentInput {
  return {
    name: draft.name.trim(),
    description: draft.purpose.trim() || "General-purpose assistant",
    avatarSeed: draft.avatarSeed,
    avatarHue: draft.avatarHue,
    avatarColor: draft.avatarColor ?? null,
    ...(draft.avatarShape ? { avatarShape: draft.avatarShape } : {}),
    ...(draft.roleMode ? { roleMode: draft.roleMode } : {}),
    ...(createModelSupported && !followsDefaults && draft.provider && draft.model
      ? {
          provider: draft.provider,
          model: draft.model,
          ...(draft.reasoningEffort ? { reasoningEffort: draft.reasoningEffort } : {}),
          ...(draft.providerAccountId ? { providerAccountId: draft.providerAccountId } : {}),
        }
      : {}),
    initialMessage: createAgentInitialMessage(draft, welcomeSupported),
  };
}
