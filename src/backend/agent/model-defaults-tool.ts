import { type ModelDefaults, type ModelDefaultsChange, QUOTA_FALLBACK_CHAIN } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { DynamicToolCallParams } from "../protocol";
import { effectiveRuntimeView, requestedToolModel } from "./model-tools";
import type { OpenBotToolRouterHooks } from "./openbot-tool-router";
import { modelDefaultsToolSchema } from "./profile-tools";
import { type OpenBotToolResponse, openBotToolResult } from "./routine-tools";
import { ToolOperationFailed } from "./tool-operation";

type ModelDefaultsHooks = Pick<
  OpenBotToolRouterHooks,
  "listAgents" | "agentModels" | "modelDefaults" | "setModelDefaults" | "resolvedRuntime"
>;

function defaultsView(defaults: ModelDefaults, hooks: ModelDefaultsHooks, senderAgentId: string) {
  return {
    defaultProvider: defaults.provider,
    providers: defaults.providers,
    quotaFallback: {
      on: defaults.quotaFallback,
      chain: QUOTA_FALLBACK_CHAIN.map((step) => ({
        provider: step.provider,
        model: step.model ?? defaults.providers[step.provider].model,
        effort: step.effort,
      })),
    },
    agents: hooks.listAgents().map((agent) => ({
      agentId: agent.id,
      name: agent.name,
      ...(agent.id === senderAgentId ? { you: true } : {}),
      ...effectiveRuntimeView(hooks.resolvedRuntime(agent)),
      ...(agent.pendingRuntime ? { pendingRuntime: agent.pendingRuntime } : {}),
    })),
    note: "A change applies to each agent that follows the defaults from its next turn. A turn that runs now keeps its model and effort.",
  };
}

function requestedChange(
  args: ReturnType<typeof modelDefaultsToolSchema.parse>,
  hooks: ModelDefaultsHooks,
): ModelDefaultsChange {
  if (args.provider === undefined && (args.model !== undefined || args.effort !== undefined))
    throw new Error("Pass provider with model or effort.");
  if (args.provider !== undefined && args.model === undefined && args.effort === undefined)
    throw new Error("Pass model or effort with provider.");
  const change: ModelDefaultsChange = {
    ...(args.defaultProvider === undefined ? {} : { provider: args.defaultProvider }),
    ...(args.quotaFallback === undefined ? {} : { quotaFallback: args.quotaFallback }),
  };
  if (args.provider === undefined) return change;
  const models = hooks.agentModels({ provider: args.provider });
  const current = hooks.modelDefaults().providers[args.provider];
  const chosen = requestedToolModel(
    {
      provider: args.provider,
      model: args.model ?? current.model,
      ...(args.effort === undefined ? {} : { reasoningEffort: args.effort }),
    },
    models,
  );
  return {
    ...change,
    providers: {
      [args.provider]: {
        ...(args.model === undefined ? {} : { model: chosen?.id ?? args.model }),
        ...(args.effort === undefined ? {} : { effort: args.effort }),
      },
    },
  };
}

export const handleModelDefaultsTool = Effect.fn("ModelDefaultsTool.handle")(
  function* (
    params: DynamicToolCallParams,
    senderAgentId: string,
    hooks: ModelDefaultsHooks,
  ): Effect.fn.Return<OpenBotToolResponse, ToolOperationFailed> {
    const args = modelDefaultsToolSchema.parse(params.arguments ?? {}, { reportInput: true });
    if (args.action === "read") return openBotToolResult(defaultsView(hooks.modelDefaults(), hooks, senderAgentId));
    const change = requestedChange(args, hooks);
    if (Object.keys(change).length === 0) throw new Error("Pass at least one default to change.");
    const defaults = yield* hooks.setModelDefaults(change);
    return openBotToolResult({ updated: true, ...defaultsView(defaults, hooks, senderAgentId) });
  },
  Effect.catchDefect((cause) => Effect.fail(new ToolOperationFailed({ cause }))),
);
