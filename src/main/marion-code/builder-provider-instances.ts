import { createHash } from "node:crypto";
import { Effect } from "effect";
import { CODER_DEFAULTS, type CoderRunnerProvider, MARION_CODE_PROVIDERS } from "../../backend/agent/coder-relay-rules";
import {
  type MarionCodeProviderInstance,
  type MarionCodeRequestFailed,
  marionCodeVariables,
} from "./marion-code-client";

const INSTANCE_PREFIX = "marion-agent";
const REMOVED = "removed";

export interface BuilderProviderSetup {
  readonly accountId: string | null;
  readonly environment: Readonly<Record<string, string>>;
}

export interface BuilderProviderInstanceWriter {
  upsertProviderInstance(
    instanceId: string,
    instance: MarionCodeProviderInstance,
  ): Effect.Effect<void, MarionCodeRequestFailed>;
  removeProviderInstance(instanceId: string): Effect.Effect<void, MarionCodeRequestFailed>;
}

export function builderSavedKeyEnvironment(
  provider: CoderRunnerProvider,
  savedKey: string | null,
  variables: Readonly<Record<string, string>>,
  claudeSignedOut: boolean,
): Readonly<Record<string, string>> {
  if (!savedKey) return {};
  if (provider === "antigravity" && !("AGY_LLM_GATEWAY_URL" in variables) && !("GEMINI_API_KEY" in variables))
    return { GEMINI_API_KEY: savedKey };
  if (
    provider === "claude" &&
    claudeSignedOut &&
    !("ANTHROPIC_API_KEY" in variables) &&
    !("ANTHROPIC_AUTH_TOKEN" in variables)
  )
    return { ANTHROPIC_API_KEY: savedKey };
  return {};
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export class BuilderProviderInstances {
  readonly #writer: BuilderProviderInstanceWriter;
  readonly #setup: (agentId: string, provider: CoderRunnerProvider) => BuilderProviderSetup;
  #saved = new Map<string, string>();

  constructor(
    writer: BuilderProviderInstanceWriter,
    setup: (agentId: string, provider: CoderRunnerProvider) => BuilderProviderSetup,
  ) {
    this.#writer = writer;
    this.#setup = setup;
  }

  reset(): void {
    this.#saved = new Map();
  }

  instanceFor(agentId: string, provider: CoderRunnerProvider): Effect.Effect<string, MarionCodeRequestFailed> {
    const saved = this.#saved;
    const route = MARION_CODE_PROVIDERS[provider];
    const setup = this.#setup(agentId, provider);
    const entries = Object.entries(setup.environment).sort(([left], [right]) => left.localeCompare(right));
    const account = setup.accountId ?? "default";
    const instanceId = `${INSTANCE_PREFIX}-${route.instanceId}-${digest(`${provider}\0${account}`).slice(0, 12)}`;
    if (entries.length === 0) {
      if (saved.get(instanceId) === REMOVED) return Effect.succeed(route.instanceId);
      return this.#writer.removeProviderInstance(instanceId).pipe(
        Effect.tap(() => Effect.sync(() => saved.set(instanceId, REMOVED))),
        Effect.as(route.instanceId),
      );
    }
    const fingerprint = digest(JSON.stringify(entries));
    if (saved.get(instanceId) === fingerprint) return Effect.succeed(instanceId);
    const label = CODER_DEFAULTS[provider].label;
    const instance: MarionCodeProviderInstance = {
      driver: route.instanceId,
      displayName: setup.accountId === null ? `${label} for Marion Agent` : `${label} for Marion Agent (${account})`,
      enabled: true,
      environment: marionCodeVariables(Object.fromEntries(entries)),
    };
    return this.#writer.upsertProviderInstance(instanceId, instance).pipe(
      Effect.tap(() => Effect.sync(() => saved.set(instanceId, fingerprint))),
      Effect.as(instanceId),
    );
  }
}
