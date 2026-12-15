import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  AGENT_ACCESS_MODES,
  AGENT_BACKUP_MODEL_LIMIT,
  AGENT_PROVIDERS,
  AGENT_REASONING_EFFORTS,
  AGENT_ROLE_MODES,
  type AgentAccess,
  type AgentSummary,
  AVATAR_HUES,
  AVATAR_SEED_PATTERN,
  type AvatarHue,
  agentComputerUseEnabled,
  isAvatarHue,
  isProviderAccountId,
  MODEL_DEFAULT_PROVIDERS,
  type UpdateAgentInput,
  workspaceAccessEnforced,
} from "@marion/contracts/ipc";
import { z } from "zod";

const AVATAR_HUE_NAMES = {
  0: "red",
  30: "orange",
  55: "yellow",
  100: "lime",
  150: "green",
  185: "cyan",
  215: "blue",
  245: "indigo",
  280: "violet",
  320: "magenta",
} as const satisfies Record<AvatarHue, string>;

const profileFields = {
  name: z.string().trim().min(1).max(INPUT_LIMITS.agentName),
  title: z.string().max(INPUT_LIMITS.agentTitle),
  description: z
    .string()
    .max(INPUT_LIMITS.agentDescription)
    .describe(`A short summary of the agent's work, at most ${INPUT_LIMITS.agentDescription} characters.`),
  avatarSeed: z.string().regex(AVATAR_SEED_PATTERN, "Invalid avatar seed."),
  avatarHue: z
    .number()
    .int()
    .refine(isAvatarHue, "Invalid avatar hue.")
    .nullable()
    .describe(
      `Color, only ${AVATAR_HUES.map((hue) => `${hue} ${AVATAR_HUE_NAMES[hue]}`).join(", ")}, or null for automatic. Else use the nearest.`,
    ),
};

export const createAgentToolSchema = z
  .object({
    ...profileFields,
    title: profileFields.title.optional(),
    avatarSeed: profileFields.avatarSeed.optional(),
    avatarHue: profileFields.avatarHue.optional(),
    initialMessage: z.string().trim().min(1).max(INPUT_LIMITS.messageText),
    provider: z
      .enum(AGENT_PROVIDERS)
      .describe(
        "Provider for the new agent. Omit provider and model for your provider, model and account. See list_models.",
      )
      .optional(),
    model: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.modelName)
      .describe("Model id from list_models. Omit it with a provider to use that provider's default model.")
      .optional(),
    reasoningEffort: z
      .enum(AGENT_REASONING_EFFORTS)
      .describe(
        "An effort of the model from list_models. Omit for your own effort when the new agent gets your model, else the model's default.",
      )
      .optional(),
    roleMode: z
      .enum(AGENT_ROLE_MODES)
      .describe(
        "builder edits project code itself, reporter plans, delegates and reports but never edits a project, builder_reporter does both. Omit for builder_reporter.",
      )
      .optional(),
  })
  .strict();

export const listModelsToolSchema = z
  .object({
    provider: z.enum(AGENT_PROVIDERS).describe("Show only the models of this provider.").optional(),
    query: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe("Words that a model id or name contains. Searches all models.")
      .optional(),
  })
  .strict();

const providerAccountId = z.string().refine(isProviderAccountId, "Use an account id from list_models.");

const backupModelToolSchema = z
  .object({
    provider: z.enum(AGENT_PROVIDERS),
    model: z.string().trim().min(1).max(INPUT_LIMITS.modelName).describe("Model id from list_models."),
    providerAccountId: providerAccountId
      .describe("Account id from list_models. Omit it for the provider's own sign-in.")
      .optional(),
  })
  .strict();

const backupModelsToolSchema = z
  .object({
    automatic: z
      .boolean()
      .describe(
        "true: when a usage limit holds a message, or a provider error fails a turn before it did work, the agent moves at once to the first ready model in order. false: it asks in the chat first.",
      ),
    order: z
      .array(backupModelToolSchema)
      .max(AGENT_BACKUP_MODEL_LIMIT)
      .describe("The backup models to try, first to last. They use the agent's reasoning effort where they can."),
  })
  .strict();

const defaultChoiceFields = {
  useDefaultModel: z
    .literal(true)
    .describe(
      "true makes the agent follow the owner's default chat provider and model (Settings > Models) again. Not with provider or model. Applies from the agent's next turn.",
    )
    .optional(),
  useDefaultEffort: z
    .literal(true)
    .describe(
      "true removes the agent's own effort, so it uses the default effort of its provider. Not with reasoningEffort. Applies from the agent's next turn.",
    )
    .optional(),
};

export function defaultChoiceInput(request: {
  useDefaultModel?: true | undefined;
  useDefaultEffort?: true | undefined;
  provider?: unknown;
  model?: unknown;
  reasoningEffort?: unknown;
}): Pick<UpdateAgentInput, "followsDefaultModel" | "followsDefaultEffort"> {
  if (request.useDefaultModel && (request.provider !== undefined || request.model !== undefined))
    throw new Error("Use useDefaultModel or provider and model, not both.");
  if (request.useDefaultEffort && request.reasoningEffort !== undefined)
    throw new Error("Use useDefaultEffort or reasoningEffort, not both.");
  return {
    ...(request.useDefaultModel ? { followsDefaultModel: true } : {}),
    ...(request.useDefaultEffort ? { followsDefaultEffort: true } : {}),
  };
}

export const updateProfileToolSchema = z
  .object({
    agentId: z.string().trim().min(1).max(INPUT_LIMITS.identifier),
    name: profileFields.name.optional(),
    title: profileFields.title.optional(),
    description: profileFields.description.optional(),
    avatarSeed: profileFields.avatarSeed.optional(),
    avatarHue: profileFields.avatarHue.optional(),
    avatarPath: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.path)
      .describe(
        "Local PNG, JPEG, or WebP image up to 512 KB, absolute or relative to your workspace. It replaces the generated face; never use it for a color. Not with avatarSeed.",
      )
      .optional(),
    provider: z
      .enum(AGENT_PROVIDERS)
      .describe("New provider for the agent. Pass a model with it, or omit the model to use the provider's default.")
      .optional(),
    model: z.string().trim().min(1).max(INPUT_LIMITS.modelName).describe("New model id from list_models.").optional(),
    reasoningEffort: z
      .enum(AGENT_REASONING_EFFORTS)
      .describe(
        "New effort of the model from list_models. Omit to keep the current effort when the model supports it, else the model's default.",
      )
      .optional(),
    providerAccountId: providerAccountId
      .nullable()
      .describe(
        "Account id from list_models ('default' is the provider's own sign-in), or null for it (also after a provider change). A runtime change during work waits as pendingRuntime for the next turn. With pooled accounts, a named account stays until a limit; null gives it to the pool.",
      )
      .optional(),
    backupModels: backupModelsToolSchema
      .nullable()
      .describe(
        "Replaces the agent's backup models. null removes them: the agent asks in the chat, with no saved order.",
      )
      .optional(),
    access: z
      .enum(AGENT_ACCESS_MODES)
      .describe("workspace limits the agent to writing in its workspace. Only the user can set full.")
      .optional(),
    computerUse: z
      .boolean()
      .describe("false turns Computer Use off for the agent. Only the user can turn it on.")
      .optional(),
    notifications: z.boolean().describe("Whether the user gets notifications for the agent.").optional(),
    ...defaultChoiceFields,
  })
  .strict();

const UPDATE_AGENTS_LIMIT = 100;

const updateProfileFields = updateProfileToolSchema.shape;

export const updateAgentsToolSchema = z
  .object({
    agentIds: z
      .array(updateProfileFields.agentId)
      .min(1)
      .max(UPDATE_AGENTS_LIMIT)
      .refine((ids) => new Set(ids).size === ids.length, "Pass each agent id once.")
      .describe("Stable ids from list_agents of the agents to change."),
    provider: updateProfileFields.provider,
    model: updateProfileFields.model,
    reasoningEffort: updateProfileFields.reasoningEffort,
    access: updateProfileFields.access,
    computerUse: updateProfileFields.computerUse,
    notifications: updateProfileFields.notifications,
    ...defaultChoiceFields,
  })
  .strict();

export const modelDefaultsToolSchema = z
  .object({
    action: z
      .enum(["read", "set"])
      .describe(
        "read shows the owner's default chat provider, the default model and effort of each provider, the quota fallback chain, and the effective model and effort of each agent with its source. set changes the defaults.",
      ),
    defaultProvider: z
      .enum(MODEL_DEFAULT_PROVIDERS)
      .describe("For set: the provider that agents which follow the default model use.")
      .optional(),
    provider: z
      .enum(MODEL_DEFAULT_PROVIDERS)
      .describe("For set: the provider whose default model or effort changes.")
      .optional(),
    model: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.modelName)
      .describe("For set with provider: the new default model id from list_models.")
      .optional(),
    effort: z
      .enum(AGENT_REASONING_EFFORTS)
      .describe("For set with provider: the new default effort of that provider.")
      .optional(),
    quotaFallback: z
      .boolean()
      .describe("For set: true turns the quota fallback chain on, false turns it off.")
      .optional(),
  })
  .strict();

export const readAgentToolSchema = z
  .object({
    agentId: z
      .string()
      .trim()
      .min(1)
      .max(INPUT_LIMITS.identifier)
      .describe("Stable id from list_agents. Omit it to read your own agent.")
      .optional(),
  })
  .strict();

export const PROFILE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "list_models",
  "read_agent",
  "create_agent",
  "update_profile",
  "update_agents",
  "model_defaults",
  "set_browser_profile",
  "set_commit_co_author",
  "delete_agent",
]);

export function widensAgentSettings(
  target: AgentSummary,
  access: AgentAccess | undefined,
  computerUse: boolean | undefined,
): boolean {
  return (
    (access === "full" && workspaceAccessEnforced(target)) || (computerUse === true && !agentComputerUseEnabled(target))
  );
}

export function restrictionInput(
  access: AgentAccess | undefined,
  computerUse: boolean | undefined,
): Pick<UpdateAgentInput, "access" | "computerUse"> {
  return { ...(access === "workspace" ? { access } : {}), ...(computerUse === false ? { computerUse } : {}) };
}

const UNSUPPORTED_PROFILE_FIELDS = "Remove unsupported profile fields.";

export function profileToolErrorMessage(
  error: unknown,
  unsupportedFields: (path: readonly PropertyKey[]) => string = () => UNSUPPORTED_PROFILE_FIELDS,
): string {
  if (!(error instanceof z.ZodError)) return error instanceof Error ? error.message : String(error);
  const details = error.issues.map((issue) => {
    if (issue.code === "unrecognized_keys") return unsupportedFields(issue.path);
    const field = issue.path.join(".") || "arguments";
    if (issue.code === "too_big" && issue.origin === "string" && typeof issue.input === "string") {
      return `${field} must have at most ${issue.maximum} characters; received ${issue.input.length}. Shorten it and retry.`;
    }
    return `${field}: ${issue.message}`;
  });
  return `${details.join(" ")} Correct the arguments and retry.`;
}

const PROFILE_TOOL_FIELDS: ReadonlyMap<string, readonly string[]> = new Map([
  ["create_agent", Object.keys(createAgentToolSchema.shape)],
  ["update_profile", Object.keys(updateProfileToolSchema.shape)],
  ["update_agents", Object.keys(updateAgentsToolSchema.shape)],
  ["model_defaults", Object.keys(modelDefaultsToolSchema.shape)],
]);
const BACKUP_MODELS_FIELDS = Object.keys(backupModelsToolSchema.shape).join(", ");
const BACKUP_MODEL_FIELDS = Object.keys(backupModelToolSchema.shape).join(", ");

export function profileAgentToolErrorMessage(tool: string, error: unknown): string {
  return profileToolErrorMessage(error, (path) => {
    const toolFields = path.length === 0 ? PROFILE_TOOL_FIELDS.get(tool) : undefined;
    if (toolFields) return `${UNSUPPORTED_PROFILE_FIELDS} ${tool} takes only: ${toolFields.join(", ")}.`;
    if (tool !== "update_profile" || path[0] !== "backupModels") return UNSUPPORTED_PROFILE_FIELDS;
    const entryFields = `Each backupModels.order entry takes only: ${BACKUP_MODEL_FIELDS}.`;
    if (path.length === 1)
      return `${UNSUPPORTED_PROFILE_FIELDS} backupModels takes only: ${BACKUP_MODELS_FIELDS}. ${entryFields}`;
    if (path.length === 3 && path[1] === "order" && typeof path[2] === "number")
      return `${UNSUPPORTED_PROFILE_FIELDS} ${entryFields}`;
    return UNSUPPORTED_PROFILE_FIELDS;
  });
}
