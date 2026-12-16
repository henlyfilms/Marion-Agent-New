import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import type { AgentProviderId } from "@marion/contracts/agent-providers";
import {
  AGENT_REASONING_EFFORTS,
  type AgentReasoningEffort,
  folderInside,
  type ModelDefaultProvider,
  type ModelDefaults,
  QUOTA_FALLBACK_CHAIN,
} from "@marion/contracts/ipc";
import type { ProviderStatusRow } from "./model-tools";

export const CODER_PROVIDERS = ["claude", "codex", "gemini", "antigravity", "opencode", "ollama"] as const;
export type CoderProvider = (typeof CODER_PROVIDERS)[number];

export type CoderRunnerProvider = Exclude<CoderProvider, "gemini">;

export const BUILDER_PROVIDERS = [
  "claude",
  "codex",
  "antigravity",
  "opencode",
  "ollama",
] as const satisfies readonly CoderRunnerProvider[];

export function coderRunnerProvider(provider: CoderProvider): CoderRunnerProvider {
  return provider === "gemini" ? "antigravity" : provider;
}

export function builderEngineProviders(provider: CoderProvider): readonly CoderRunnerProvider[] {
  const runner = coderRunnerProvider(provider);
  return runner === "ollama" ? ["ollama", "opencode"] : [runner];
}

export interface MarionCodeProviderRoute {
  instanceId: string;
  command: string;
  effortOption: string | null;
}

export const MARION_CODE_PROVIDERS: Readonly<Record<CoderRunnerProvider, MarionCodeProviderRoute>> = {
  claude: { instanceId: "claudeAgent", command: "claude", effortOption: "effort" },
  codex: { instanceId: "codex", command: "codex", effortOption: "reasoningEffort" },
  antigravity: { instanceId: "antigravity", command: "agy", effortOption: "thought_level" },
  opencode: { instanceId: "opencode", command: "opencode", effortOption: "variant" },
  ollama: { instanceId: "ollama", command: "opencode", effortOption: null },
};

export interface MarionCodeBuilderModel {
  instanceId: string;
  model: string;
  options?: readonly { id: string; value: string }[];
}

export function marionCodeBuilderModel(
  provider: CoderProvider,
  model: string,
  effort: CoderEffort,
): MarionCodeBuilderModel {
  const route = MARION_CODE_PROVIDERS[coderRunnerProvider(provider)];
  return {
    instanceId: route.instanceId,
    model,
    ...(route.effortOption === null ? {} : { options: [{ id: route.effortOption, value: effort }] }),
  };
}

export const CODER_EFFORTS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly AgentReasoningEffort[];
export type CoderEffort = (typeof CODER_EFFORTS)[number];

const CODER_PROVIDER_EFFORTS: Readonly<Record<CoderProvider, readonly CoderEffort[]>> = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  codex: ["minimal", "low", "medium", "high", "xhigh"],
  gemini: ["low", "medium", "high"],
  antigravity: ["low", "medium", "high", "xhigh"],
  opencode: ["low", "medium", "high", "xhigh"],
  ollama: ["medium"],
};

function effortRank(effort: AgentReasoningEffort): number {
  return AGENT_REASONING_EFFORTS.indexOf(effort);
}

export function coderEffortFor(provider: CoderProvider, effort: AgentReasoningEffort): CoderEffort {
  const supported = CODER_PROVIDER_EFFORTS[provider];
  const exact = supported.find((candidate) => candidate === effort);
  if (exact) return exact;
  const distance = (candidate: CoderEffort) => Math.abs(effortRank(candidate) - effortRank(effort));
  return supported.reduce((best, candidate) => (distance(candidate) < distance(best) ? candidate : best));
}

const CODER_MODEL_FAMILY: Readonly<Record<CoderProvider, (model: string) => boolean>> = {
  claude: (model) => model.startsWith("claude-"),
  codex: (model) => model.startsWith("gpt-") || model.includes("codex"),
  gemini: (model) => model.startsWith("gemini-"),
  antigravity: (model) => model.startsWith("gemini-"),
  opencode: (model) => model.length > 0,
  ollama: (model) => model.length > 0,
};

export function coderModelFits(provider: CoderProvider, model: string): boolean {
  return CODER_MODEL_FAMILY[provider](model.trim().toLowerCase());
}

const CLAUDE_FAMILY = /^(opus|sonnet|haiku|fable)\b/u;

export function normalizeCoderModel(provider: CoderProvider, model: string): string {
  const plain = model.trim().toLowerCase().replace(/\s+/gu, "-");
  if (provider !== "claude") return plain;
  const id = plain.replace(/[._]+/gu, "-").replace(/-+/gu, "-");
  return CLAUDE_FAMILY.test(id) ? `claude-${id}` : id;
}

function modelBase(model: string): string {
  return model.replace(/\[[a-z0-9]+\]$/u, "").replace(/-\d{8}$/u, "");
}

export type CoderModelCheck = { model: string | undefined } | { refusal: string };

export function checkCoderModel(
  provider: CoderProvider,
  requested: string | undefined,
  known: readonly string[],
  defaults: CoderDefaults = CODER_DEFAULTS,
): CoderModelCheck {
  if (requested === undefined || requested.trim() === "") return { model: undefined };
  const model = normalizeCoderModel(provider, requested);
  const alias = provider === "claude" ? /^claude-(opus|sonnet|haiku|fable)$/u.exec(model)?.[1] : undefined;
  if (alias) return { model: alias };
  const label = defaults[provider].label;
  const fallback = defaults[provider].model;
  const choices = `Use one of these ids, or leave model unset for the owner's default, ${fallback}. Ask the owner before you use a model that is not listed.`;
  if (!coderModelFits(provider, model))
    return {
      refusal: `"${requested}" is not a ${label} model. Current ${label} models: ${known.join(", ") || fallback}. ${choices}`,
    };
  const listed = known.filter(
    (entry) =>
      /\d/u.test(modelBase(entry.toLowerCase())) && coderModelFits(provider, normalizeCoderModel(provider, entry)),
  );
  if (
    listed.length === 0 ||
    listed.some((entry) => modelBase(normalizeCoderModel(provider, entry)) === modelBase(model))
  )
    return { model };
  return {
    refusal: `${label} has no current model "${requested}". Current ${label} models: ${listed.join(", ")}. ${choices}`,
  };
}

export interface CoderDefault {
  agentProvider: AgentProviderId;
  label: string;
  model: string;
  effort: CoderEffort;
}

export const CODER_DEFAULTS: Readonly<Record<CoderProvider, CoderDefault>> = {
  claude: { agentProvider: "claude", label: "Claude Code", model: "claude-opus-5-5", effort: "medium" },
  codex: { agentProvider: "codex", label: "Codex", model: "gpt-6.2-sol", effort: "medium" },
  gemini: { agentProvider: "antigravity", label: "Gemini", model: "gemini-4-neon", effort: "medium" },
  antigravity: { agentProvider: "antigravity", label: "Antigravity", model: "gemini-4-neon", effort: "medium" },
  opencode: { agentProvider: "opencode", label: "OpenCode", model: "openai/gpt-5", effort: "medium" },
  ollama: { agentProvider: "ollama", label: "Ollama", model: "default", effort: "medium" },
};

export type CoderDefaults = Readonly<Record<CoderProvider, CoderDefault>>;

const CODER_MODEL_DEFAULT_PROVIDER: Readonly<Record<CoderProvider, ModelDefaultProvider | null>> = {
  claude: "claude",
  codex: "codex",
  gemini: "antigravity",
  antigravity: "antigravity",
  opencode: null,
  ollama: null,
};

export function coderDefaultsFrom(defaults: ModelDefaults): CoderDefaults {
  const entry = (provider: CoderProvider): CoderDefault => {
    const built = CODER_DEFAULTS[provider];
    const source = CODER_MODEL_DEFAULT_PROVIDER[provider];
    if (source === null) return built;
    const saved = defaults.providers[source];
    const model = coderModelFits(provider, saved.model) ? saved.model : built.model;
    return { ...built, model, effort: coderEffortFor(provider, saved.effort) };
  };
  return {
    claude: entry("claude"),
    codex: entry("codex"),
    gemini: entry("gemini"),
    antigravity: entry("antigravity"),
    opencode: entry("opencode"),
    ollama: entry("ollama"),
  };
}

export interface CoderRoute {
  model: string;
  effort: CoderEffort;
}

function coderFallbackRoute(provider: CoderProvider, defaults: CoderDefaults = CODER_DEFAULTS): CoderRoute {
  const step = QUOTA_FALLBACK_CHAIN.find((entry) => entry.provider === CODER_MODEL_DEFAULT_PROVIDER[provider]);
  return {
    model: step?.model ?? defaults[provider].model,
    effort: coderEffortFor(provider, step?.effort ?? "medium"),
  };
}

export function coderCandidateRoute(
  candidate: CoderProvider,
  request: CoderRequest,
  defaults: CoderDefaults = CODER_DEFAULTS,
): CoderRoute {
  if (candidate !== request.provider) return coderFallbackRoute(candidate, defaults);
  return {
    model: request.model?.trim() || defaults[candidate].model,
    effort: request.effort === undefined ? defaults[candidate].effort : coderEffortFor(candidate, request.effort),
  };
}

export interface CoderRequest {
  provider: CoderProvider;
  model?: string | undefined;
  effort?: CoderEffort | undefined;
}

export interface CoderProviderState {
  status: ProviderStatusRow | undefined;
  limited: boolean;
  resetsAt: number | null;
}

type CoderRefusal = "off" | "not-installed" | "signed-out" | "unavailable" | "limited";

export type CoderDecision =
  | { kind: "run"; provider: CoderProvider; model: string; effort: CoderEffort }
  | { kind: "refuse"; provider: CoderProvider; reason: CoderRefusal; message: string };

function resetText(resetsAt: number | null): string {
  return resetsAt === null ? "an unknown time" : new Date(resetsAt).toISOString();
}

export function decideCoderRun(
  request: CoderRequest,
  state: CoderProviderState,
  defaults: CoderDefaults = CODER_DEFAULTS,
): CoderDecision {
  const chosen = defaults[request.provider];
  const refuse = (reason: CoderRefusal, message: string): CoderDecision => ({
    kind: "refuse",
    provider: request.provider,
    reason,
    message: `${message} Marion Agent does not switch to another provider for coding work. Tell the owner, or ask again later.`,
  });
  const status = state.status;
  if (status?.off) return refuse("off", `${chosen.label} is turned off in Settings.`);
  if (status?.state === "not-installed")
    return refuse("not-installed", `${chosen.label} is not installed on this Mac.`);
  if (status?.state === "sign-in-required") return refuse("signed-out", `${chosen.label} is signed out.`);
  if (status === undefined || status.state === "error" || status.state === "outdated")
    return refuse("unavailable", `${chosen.label} is not ready${status?.message ? `: ${status.message}` : "."}`);
  if (state.limited)
    return refuse("limited", `${chosen.label} is at its usage limit until ${resetText(state.resetsAt)}.`);
  return {
    kind: "run",
    provider: request.provider,
    model: request.model?.trim() || chosen.model,
    effort: request.effort === undefined ? chosen.effort : coderEffortFor(request.provider, request.effort),
  };
}

export interface FolderRoots {
  workspace: string;
  granted: readonly string[];
}

export type FolderResolution = { folder: string } | { ungranted: string } | { error: string };

function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return `${homedir()}${path.slice(1)}`;
  return path;
}

export type RealPath = (path: string) => string | null;

function existingRealPath(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

export function resolveCoderFolder(
  requested: string,
  roots: FolderRoots,
  realPath: RealPath = existingRealPath,
): FolderResolution {
  const text = requested.trim();
  if (!text) return { error: "Name a folder." };
  const allowed = [roots.workspace, ...roots.granted];
  const confined = (candidate: string): FolderResolution => {
    const real = realPath(candidate);
    if (real === null) return { error: `The folder ${candidate} does not exist.` };
    const realRoots = allowed.flatMap((root) => {
      const resolvedRoot = realPath(root);
      return resolvedRoot === null ? [] : [resolvedRoot];
    });
    return realRoots.some((root) => folderInside(root, real)) ? { folder: real } : { ungranted: real };
  };
  const expanded = expandHome(text);
  if (isAbsolute(expanded)) return confined(resolve(expanded));
  if (text.includes("/") || text.includes("\\") || text === "." || text === "..")
    return { error: "Give an absolute path or the name of one of your folders." };
  const name = text.toLowerCase();
  const byBase = roots.granted.filter((root) => basename(root).toLowerCase() === name);
  const named =
    byBase.length > 0 ? byBase : roots.granted.filter((root) => basename(dirname(root)).toLowerCase() === name);
  if (named.length === 1 && named[0] !== undefined) return confined(named[0]);
  if (named.length > 1) return { error: `Several of your folders are named ${text}. Give the absolute path.` };
  return { error: `No folder named ${text} is in your folder list.` };
}

export type FolderRefusal = "protected" | "limit";

export type CoderFolderAccess = { folder: string; needsGrant: boolean } | { error: string };

export function coderFolderAccess(resolved: FolderResolution, fullAccess: boolean): CoderFolderAccess {
  if ("error" in resolved) return resolved;
  if ("folder" in resolved) return { folder: resolved.folder, needsGrant: false };
  return { folder: resolved.ungranted, needsGrant: !fullAccess };
}

export function folderRefusalText(refusal: FolderRefusal, folder: string): string {
  return refusal === "protected"
    ? `Marion Agent does not give agents ${folder}, because it holds the system or Marion Agent data. Use a folder inside it.`
    : `You have the most folders you can have, so ${folder} cannot be added. Ask the owner to remove one in your agent settings.`;
}

export interface CoderApprovalInput {
  folder: string;
  approvedFolders: ReadonlySet<string>;
  fullAccess: boolean;
  alwaysAsk: boolean;
  ownerFullAccess: boolean;
}

export function coderNeedsApproval(input: CoderApprovalInput): boolean {
  if (input.ownerFullAccess) return false;
  if (input.alwaysAsk) return true;
  if (input.fullAccess) return false;
  return !input.approvedFolders.has(input.folder);
}

export function coderRunLabel(
  provider: CoderProvider,
  folder: string,
  running: ReadonlyArray<{ folder: string }>,
): { label: string; sameFolder: number } {
  const sameFolder = running.filter((run) => run.folder === folder).length;
  const name = basename(folder) || folder;
  const base = `${CODER_DEFAULTS[provider].label} in ${name}`;
  return { label: sameFolder > 0 ? `${base} (run ${sameFolder + 1} in this folder)` : base, sameFolder };
}
