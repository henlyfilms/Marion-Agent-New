import { isFreeOpencodeModel, KEY_ONLY_PROVIDERS } from "@marion/contracts/agent-providers";
import type { AssumedUsageBilling, UsageBillingKind } from "@marion/contracts/usage-pricing";
import {
  CLAUDE_API_KEY_ACCOUNT_TYPE,
  CLAUDE_CLI_API_KEY_ACCOUNT_TYPE,
  CODEX_MODEL_PROVIDER_ACCOUNT_TYPE,
} from "../protocol";
import { ollamaCloudModel } from "./local-model-load";

export interface UsageBilling {
  mode: UsageBillingKind;
  accountId: string | null;
}

export const UNKNOWN_USAGE_BILLING: UsageBilling = { mode: "unknown", accountId: null };

export interface UsageBillingFacts {
  provider: string;
  model: string;
  accountType: string | null;
  ownApiKey: boolean;
  endpoint: "local" | "remote" | "ollama-cloud" | null;
}

const PLAN_SIGN_IN_PROVIDERS: ReadonlySet<string> = new Set([
  "codex",
  "claude",
  "antigravity",
  "kimi",
  "copilot",
  "devin",
  "mistral",
  "muse",
]);

const API_KEY_ACCOUNT_TYPES: ReadonlySet<string> = new Set([
  "apiKey",
  CODEX_MODEL_PROVIDER_ACCOUNT_TYPE,
  CLAUDE_API_KEY_ACCOUNT_TYPE,
  CLAUDE_CLI_API_KEY_ACCOUNT_TYPE,
]);

const PLAN_FIRST_PROVIDERS: ReadonlySet<string> = new Set(["codex", "claude", "antigravity"]);

export function assumedUsageBilling(currentMode: (provider: string) => UsageBillingKind): AssumedUsageBilling {
  const assumed: Record<string, UsageBillingKind> = {};
  for (const provider of PLAN_SIGN_IN_PROVIDERS) {
    const mode = currentMode(provider);
    if (mode !== "unknown") assumed[provider] = mode;
    else if (PLAN_FIRST_PROVIDERS.has(provider)) assumed[provider] = "subscription";
  }
  return assumed;
}

const FREE_ROUTER_MODEL = /:free$/iu;

export function usageBillingMode(facts: UsageBillingFacts): UsageBillingKind {
  if (facts.endpoint === "local") return "free";
  if (facts.endpoint === "remote") return "api";
  if (facts.endpoint === "ollama-cloud") return "unknown";
  if (KEY_ONLY_PROVIDERS.some((provider) => provider === facts.provider))
    return FREE_ROUTER_MODEL.test(facts.model) ? "free" : "api";
  if (facts.provider === "ollama") return ollamaCloudModel(facts.model) ? "unknown" : "free";
  if (facts.provider === "opencode") return openCodeBillingMode(facts.model);
  if (facts.ownApiKey || (facts.accountType !== null && API_KEY_ACCOUNT_TYPES.has(facts.accountType))) return "api";
  if (!PLAN_SIGN_IN_PROVIDERS.has(facts.provider)) return "unknown";
  return facts.accountType !== null ? "subscription" : "unknown";
}

function openCodeBillingMode(model: string): UsageBillingKind {
  const id = model.trim().toLowerCase();
  if (isFreeOpencodeModel(id, id.slice(id.indexOf("/") + 1))) return "free";
  if (id.startsWith("opencode-go/")) return "subscription";
  if (id.startsWith("opencode/")) return "api";
  if (KEY_ONLY_PROVIDERS.some((provider) => id.startsWith(`${provider}/`))) return "api";
  return "unknown";
}
