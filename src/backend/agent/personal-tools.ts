import { createHash, randomUUID } from "node:crypto";
import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  type AgentSummary,
  BUILDER_LOCATIONS,
  type BuilderLocation,
  type ConversationPlan,
  type ConversationWorkRun,
  type ConversationWorkRunActivity,
  type ConversationWorkRunContext,
  type ConversationWorkRunUsage,
  clampConversationPlan,
  isComposioUrl,
  WORK_RUN_ACTIVITY_DETAIL_LIMIT,
  WORK_RUN_DETAIL_LIMIT,
  workRunText,
} from "@marion/contracts/ipc";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { Effect, Result, Schema, Semaphore } from "effect";
import { z } from "zod";
import type { ClaudeMcpServer } from "../mcp-provider-shapes";
import type { DynamicToolCallParams } from "../protocol";
import type { ToolApprovalDecision } from "./attention-registry";
import { type CoderFileEvidence, coderFileMatches } from "./coder-file-evidence";
import {
  CODER_DEFAULTS,
  CODER_EFFORTS,
  CODER_PROVIDERS,
  type CoderDefaults,
  type CoderEffort,
  type CoderProvider,
  type CoderProviderState,
  checkCoderModel,
  coderCandidateRoute,
  coderFolderAccess,
  coderNeedsApproval,
  coderRunLabel,
  decideCoderRun,
  type FolderRefusal,
  folderRefusalText,
  resolveCoderFolder,
} from "./coder-relay-rules";
import { approvalTextReason } from "./owner-approval-rules";
import { isUsageLimitDiagnostic } from "./provider-diagnostics";
import type { QuotaReading } from "./quota-reservations";
import { type MarionToolResponse, marionToolFailure, marionToolResult } from "./routine-tools";
import { ToolOperationFailed } from "./tool-operation";
import { endWorkRun, startWorkRun } from "./work-run-cards";

const ASK_CODER_TOOL = "ask_coder";
const START_CLOUD_SESSION_TOOL = "start_cloud_session";
const REQUEST_APP_CONNECTION_TOOL = "request_app_connection";

export const CLAUDE_CLOUD_SETTINGS = { permissionMode: "auto", model: "claude-opus-5-5", effort: "medium" } as const;

export const PERSONAL_TOOLS: ReadonlySet<string> = new Set([
  ASK_CODER_TOOL,
  START_CLOUD_SESSION_TOOL,
  REQUEST_APP_CONNECTION_TOOL,
]);

const PROMPT_LIMIT = 20_000;

export const coderRequestSchema = z.strictObject({
  provider: z
    .enum(CODER_PROVIDERS)
    .describe("The first Builder provider to use. gemini is another name for antigravity."),
  quota_fallbacks: z
    .array(z.enum(CODER_PROVIDERS))
    .max(2)
    .optional()
    .describe("Ordered backups when the owner authorizes multiple providers. Never set for a single-provider request."),
  prompt: z.string().trim().min(1).max(PROMPT_LIMIT).describe("Everything the coder needs; it does not see this chat."),
  folder: z
    .string()
    .trim()
    .min(1)
    .max(INPUT_LIMITS.path)
    .describe(
      "An absolute path, or the name of one of your folders. For a folder outside your workspace and folders, the owner gets a card to give it to you.",
    ),
  model: z
    .string()
    .trim()
    .min(1)
    .max(INPUT_LIMITS.identifier)
    .optional()
    .describe(
      "Model id, such as claude-opus-5-5 or claude-sonnet-5-5 for claude, gpt-6.2-sol for codex, gemini-4-neon for antigravity. Use the model the owner names; leave unset for the owner's default.",
    ),
  effort: z.enum(CODER_EFFORTS).optional().describe("Leave unset to use the owner's default effort for this provider."),
  new_session: z.boolean().optional().describe("True to start fresh instead of continuing the last session there."),
  worktree: z
    .boolean()
    .optional()
    .describe(
      "True to work in a separate copy of the repository (a git worktree on a new branch from the current branch). The run then does not wait for other runs in the folder, and the folder itself does not change. A later worktree run continues the thread and branch of the last worktree run that ended there, so a follow-up fixes the same branch. While that thread still runs, or with new_session, the run gets its own new thread and branch. Leave unset to edit the folder directly.",
    ),
  follow_run_id: z
    .string()
    .regex(/^[a-f0-9]{16}$/u)
    .optional()
    .describe(
      "With worktree: the runId of an earlier worktree run. The run continues the thread and branch of that run. Set it when several worktree runs worked in the folder.",
    ),
});

const continuationToolSchema = z.strictObject({
  continue_run_id: z.string().regex(/^[a-f0-9]{16}$/u),
  provider: coderRequestSchema.shape.provider,
  observed_file: z.strictObject({
    path: z.string().trim().min(1).max(INPUT_LIMITS.path),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  }),
  completed_work: z.string().trim().min(1).max(400),
  remaining_work: z.string().trim().min(1).max(600),
});

export const coderContinuationRoutesSchema = z
  .array(
    z.strictObject({
      provider: coderRequestSchema.shape.provider,
      model: coderRequestSchema.shape.model.unwrap(),
      effort: coderRequestSchema.shape.effort.unwrap(),
    }),
  )
  .min(1)
  .max(3);

export interface CoderContinuation {
  folder: string;
  routes: z.infer<typeof coderContinuationRoutesSchema>;
}

const repoSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u);

const builderRoutingSchema = z.looseObject({
  location: z.enum(BUILDER_LOCATIONS).optional(),
  repo: repoSchema.optional(),
});

function builderLocationFor(
  agent: Pick<AgentSummary, "builderLocation">,
  requested: BuilderLocation | undefined,
): BuilderLocation {
  return agent.builderLocation === "cloud" ? "cloud" : (requested ?? "local");
}

const askCoderToolSchema = z.union([
  continuationToolSchema,
  coderRequestSchema,
  z.strictObject({ resume_request_id: z.string().regex(/^[a-f0-9]{16}$/u) }),
]);

export const CODER_WAKE_STOP_REASONS = [
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "receipt-missing",
  "provider-unavailable",
] as const;
export type CoderWakeStopReason = (typeof CODER_WAKE_STOP_REASONS)[number];

export type CoderWakeResult =
  | { status: "retry" | "discarded" }
  | { status: "pending"; receiptId: string }
  | { status: "stopped"; reason: CoderWakeStopReason; receiptId?: string };

export interface ParkedCoderRequest {
  agentId: string;
  runId: string;
  request: z.infer<typeof coderRequestSchema>;
  wakeAt: number | null;
  generation: number;
  wakeReceiptId?: string;
  wakeStopped?: CoderWakeStopReason;
  threadId?: string;
  turnId?: string;
}

const startCloudSessionToolSchema = z.strictObject({
  repo: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u)
    .optional()
    .describe("The exact GitHub owner/name. Give it whenever you know it; Marion Agent then needs no local clone."),
  goal: z.string().trim().min(1).max(PROMPT_LIMIT).describe("The task for the Claude cloud session."),
  folder: z
    .string()
    .trim()
    .min(1)
    .max(INPUT_LIMITS.path)
    .optional()
    .describe(
      "Optional. A local clone of the repository in your folders. Leave it out to let Marion Agent use its own fresh GitHub checkout.",
    ),
});

const requestAppConnectionToolSchema = z.strictObject({
  app: z.string().trim().min(1).max(80).describe("The app to connect, such as Gmail or Notion."),
  reason: z.string().trim().min(1).max(500).describe("Why you need it, in one sentence for the owner."),
  connectUrl: z
    .string()
    .trim()
    .max(INPUT_LIMITS.mcpUrl)
    .optional()
    .describe("A Composio connect link (https, composio.dev) from a Composio tool, when you have one."),
});

export const PERSONAL_TOOL_DEFINITIONS = [
  {
    name: ASK_CODER_TOOL,
    description:
      "Start a Builder: Claude Code, Codex, Antigravity (Gemini), OpenCode or Ollama does coding, audit or research work in one of your folders. Each run is a thread in Marion Code that the owner can open, read and steer. Required: provider, prompt and folder (or location cloud with repo). Use this, never your own subagent tools, for project work; start several runs for parallel parts. The run shows in the chat as a Builder card, runs as long as it needs, and its answer comes back to this chat as a coder report. It uses the requested provider unless an owner-authorized quota backup is listed and the request is blocked by quota before launch. After a late quota failure, inspect the current effects before proposing any continuation. Use continue_run_id with observed_file, completed_work, remaining_work and an authorized provider for owner review. If any effect is uncertain or outside the local folder, stop for review. The owner approves the first run in each folder unless you have full access. Without model or effort, each provider uses the owner's default from Settings > Models. Claude Code takes low to max effort, Codex minimal to xhigh, OpenCode and Antigravity low to xhigh, and Ollama has no effort setting; another level uses the nearest one. By default it continues your last session with that provider in that folder; set new_session to start fresh. Several runs in one folder are allowed and labeled; they take turns, so a new run waits until the earlier run in that folder ends. Set worktree to true to run in a separate copy without waiting.",
    shape: {
      ...Object.fromEntries(Object.entries(coderRequestSchema.shape).map(([key, field]) => [key, field.optional()])),
      location: z
        .enum(BUILDER_LOCATIONS)
        .optional()
        .describe(
          "Where the Builder runs: local (on this Mac, in folder) or cloud (Claude on claude.ai, for repo). Set cloud when the owner asks for cloud work in this chat. When your Builder location setting is Cloud, every Builder runs in the cloud.",
        ),
      repo: repoSchema
        .optional()
        .describe("The GitHub owner/name for a cloud Builder. With repo, a cloud Builder needs no local folder."),
      continue_run_id: continuationToolSchema.shape.continue_run_id
        .optional()
        .describe(
          "ID of a Builder stopped by a late quota failure. Use only with provider, observed_file, completed_work and remaining_work.",
        ),
      observed_file: continuationToolSchema.shape.observed_file
        .optional()
        .describe("A verified file changed by the earlier run. Specify its folder-relative path and current SHA-256."),
      completed_work: continuationToolSchema.shape.completed_work
        .optional()
        .describe("The local effect you verified independently of the Builder report."),
      remaining_work: continuationToolSchema.shape.remaining_work
        .optional()
        .describe("Only the unfinished steps. Stop for review if any effects remain unclear."),
      resume_request_id: z
        .string()
        .optional()
        .describe("Resume a parked request using the ID from its wake message. Pass only this field."),
    },
  },
  {
    name: START_CLOUD_SESSION_TOOL,
    description:
      "Start a Builder in the cloud: a Claude Opus 5.5 Medium session in Auto mode on claude.ai for an exact GitHub repository. Pass repo (owner/name); a local folder is optional. Marion Agent checks the Claude sign-in, Auto mode, and GitHub access before it asks the owner to approve each start. Use this, not a local run, when the owner asks for cloud work or your Builder location is Cloud. The call reports any failed check or returns the session link.",
    shape: startCloudSessionToolSchema.shape,
  },
  {
    name: REQUEST_APP_CONNECTION_TOOL,
    description:
      "Ask the owner to connect an app that you need, such as Gmail or Notion through Composio. It shows a card in the chat that opens Settings > Connections. Pass connectUrl when a Composio tool gave you a connect link; tell the owner to open it. Then end your turn and wait for the owner.",
    shape: requestAppConnectionToolSchema.shape,
  },
] as const;

export interface CoderCompletion {
  continuationRoutes?: CoderContinuation["routes"];
  card: ConversationWorkRun;
  text: string;
}

export interface CoderRecovery {
  threadId: string;
  turnId: string;
  card: ConversationWorkRun;
  handoff: string;
  completion?: CoderCompletion;
}

export type CoderFinished = (
  report: CoderRunReport,
  checkpoint: (completion: CoderCompletion) => Effect.Effect<void, ToolOperationFailed>,
) => Effect.Effect<void, ToolOperationFailed> | void;

export interface CoderRunStart {
  runId: string;
  agentId: string;
  provider: CoderProvider;
  model: string;
  effort: CoderEffort;
  folder: string;
  prompt: string;
  newSession: boolean;
  label: string;
  mcpServers: Record<string, ClaudeMcpServer>;
  addDirs: readonly string[];
  worktree?: boolean | undefined;
  followRunId?: string | undefined;
  recovery?: CoderRecovery | undefined;
  continuation?: { runId: string; evidence: CoderFileEvidence };
}

export interface CoderRunUsage {
  model: string | null;
  context: ConversationWorkRunContext | null;
  usage: ConversationWorkRunUsage | null;
  activity?: readonly ConversationWorkRunActivity[] | undefined;
  plan?: ConversationPlan | undefined;
  marionCodeThreadId?: string | undefined;
  waitingForOwner?: string | null | undefined;
}

export interface CoderRunReport {
  runId: string;
  label: string;
  provider: CoderProvider;
  model: string;
  folder: string;
  status: "completed" | "failed" | "stopped";
  text: string;
  error: string | null;
  usage: CoderRunUsage | null;
  usageLimited?: boolean | undefined;
}

export interface CoderHost {
  continuation?(agentId: string, runId: string): CoderContinuation | undefined;
  parked?(agentId: string, runId: string): ParkedCoderRequest | undefined;
  park?(request: ParkedCoderRequest): Effect.Effect<void, ToolOperationFailed>;
  discardParked?(agentId: string, runId: string): Effect.Effect<void, ToolOperationFailed>;
  folderApproved(agentId: string, folder: string): boolean;
  approveFolder(agentId: string, folder: string): Effect.Effect<void>;
  running(): ReadonlyArray<{ runId: string; agentId: string; folder: string; provider?: CoderProvider }>;
  unsettled?(agentId: string, runId: string): boolean;
  folderBusy?(folder: string): boolean;
  stop?(agentId: string, runId?: string): number;
  start(
    run: CoderRunStart,
    finished: CoderFinished,
    progress?: (usage: CoderRunUsage) => void,
    terminal?: () => void,
  ): Effect.Effect<void, ToolOperationFailed>;
}

export class CloudLaunchFailed extends Schema.TaggedError<CloudLaunchFailed>()("CloudLaunchFailed", {
  detail: Schema.String,
  retryable: Schema.Boolean,
}) {}

export interface CloudLaunchPlan {
  folder: string;
  repo: string;
  managed: boolean;
  fingerprint: string;
}

export interface CloudSessionHost {
  preflight(input: { folder: string | null; repo: string | null }): Effect.Effect<CloudLaunchPlan, CloudLaunchFailed>;
  launch(input: { plan: CloudLaunchPlan; goal: string }): Effect.Effect<{ url: string }, CloudLaunchFailed>;
}

export interface PersonalToolsHost {
  coder: CoderHost;
  cloud: CloudSessionHost;
}

export interface PersonalToolContext {
  agent: AgentSummary;
  grantedFolders: readonly string[];
  fullAccess: boolean;
  ownerFullAccess: boolean;
  executionThreadId: string;
  providerState(provider: CoderProvider, model?: string): CoderProviderState;
  coderDefaults?(): CoderDefaults;
  coderModels?(provider: CoderProvider): readonly string[];
  refreshProvider?(provider: CoderProvider): Effect.Effect<void>;
  readQuota?(provider: CoderProvider, model: string): Effect.Effect<QuotaReading | null>;
  readProviderReserve?(provider: CoderProvider, model: string): Effect.Effect<CoderProviderState | null>;
  approve(reason: string, reconciliation?: true): Effect.Effect<ToolApprovalDecision, ToolOperationFailed>;
  continuationFolderAllowed?(folder: string): boolean;
  folderRefusal(folder: string): Effect.Effect<FolderRefusal | null>;
  grantFolder(folder: string): Effect.Effect<FolderRefusal | null, ToolOperationFailed>;
  existingWorkRun?(runId: string): ConversationWorkRun | undefined;
  showWorkRun(run: ConversationWorkRun): void;
  builderRunsChanged?(): void;
  coderMcpServers(): Effect.Effect<Record<string, ClaudeMcpServer>>;
  settleCoderRun(recovery: CoderRecovery): Effect.Effect<void, ToolOperationFailed>;
  showSetting(): void;
  redact(text: string): string;
}

const REPORT_TEXT_LIMIT = 6000;

const refreshUnreadyProviders = Effect.fn("PersonalTools.refreshUnreadyProviders")(function* (
  providers: readonly CoderProvider[],
  context: PersonalToolContext,
) {
  const refresh = context.refreshProvider;
  if (!refresh) return;
  for (const provider of new Set(providers)) {
    const status = context.providerState(provider).status;
    if (status?.off || status?.state === "available") continue;
    yield* refresh(provider);
  }
});

const coderDispatchLocks = new WeakMap<CoderHost, Semaphore.Semaphore>();

function coderDispatchLock(host: CoderHost): Semaphore.Semaphore {
  const existing = coderDispatchLocks.get(host);
  if (existing) return existing;
  const lock = Semaphore.makeUnsafe(1);
  coderDispatchLocks.set(host, lock);
  return lock;
}

function reachedUsageLimit(report: CoderRunReport): boolean {
  return (
    report.status === "failed" &&
    (report.usageLimited === true || (report.error !== null && isUsageLimitDiagnostic(report.error)))
  );
}

function coderReportText(report: CoderRunReport, handoff: string, canContinue: boolean): string {
  const body = report.text.length > REPORT_TEXT_LIMIT ? `${report.text.slice(0, REPORT_TEXT_LIMIT)}…` : report.text;
  return [
    `Coder report (Marion Agent note): ${report.label}, ${report.model}, run ${report.runId}.`,
    `Status: ${report.status}`,
    ...(report.error ? [`Error: ${report.error}`] : []),
    ...(report.status === "stopped"
      ? [
          "The owner stopped this Builder. Do not start it again or continue its work unless the owner asks. Check what it changed before you describe it.",
        ]
      : []),
    ...(reachedUsageLimit(report)
      ? [
          "The requested provider hit its usage limit. Check the actual effects. Do not replay the original request.",
          ...(canContinue
            ? [
                `After reconciling local changes, propose the unfinished work with continue_run_id "${report.runId}" for owner review.`,
              ]
            : []),
          "Saved task:",
          handoff,
        ]
      : []),
    "Result:",
    body || "(no answer)",
  ].join("\n");
}

function folderGrantRequest(agentName: string, folder: string, then: string): string {
  return `Give ${agentName} access to ${folder} (it is added to ${agentName}'s folders). Then: ${then}`;
}

const coderFolder = Effect.fn("PersonalTools.coderFolder")(function* (requested: string, context: PersonalToolContext) {
  const resolved = resolveCoderFolder(requested, {
    workspace: context.agent.workspacePath,
    granted: context.grantedFolders,
  });
  const refusal = "ungranted" in resolved ? yield* context.folderRefusal(resolved.ungranted) : null;
  if (refusal !== null && "ungranted" in resolved) return { error: folderRefusalText(refusal, resolved.ungranted) };
  return coderFolderAccess(resolved, context.fullAccess || context.ownerFullAccess);
});

const cloudAskSchema = z.strictObject({
  provider: z.literal("claude").optional(),
  prompt: coderRequestSchema.shape.prompt,
  folder: coderRequestSchema.shape.folder.optional(),
  model: coderRequestSchema.shape.model,
  effort: coderRequestSchema.shape.effort,
  new_session: coderRequestSchema.shape.new_session,
});

const askCloudBuilder = Effect.fn("PersonalTools.askCloudBuilder")(function* (
  args: DynamicRecord,
  repo: string | null,
  host: PersonalToolsHost,
  context: PersonalToolContext,
) {
  if ("continue_run_id" in args || "resume_request_id" in args)
    return marionToolFailure(
      "The Builder location is Cloud. A local Builder run cannot be continued in the cloud. Start a new cloud Builder with repo and prompt, or ask the owner to set the Builder location to Local.",
    );
  if (args.provider !== undefined && args.provider !== "claude")
    return marionToolFailure(
      `The Builder location is Cloud, and cloud Builders run only on Claude. Marion Agent did not run ${String(args.provider)} on this Mac. Ask the owner to set the Builder location to Local to use it.`,
    );
  if (args.model !== undefined && args.model !== CLAUDE_CLOUD_SETTINGS.model)
    return marionToolFailure("Cloud Builders run Claude Opus 5.5 at Medium effort. Leave model out.");
  const parsed = cloudAskSchema.safeParse(args);
  if (!parsed.success) return marionToolFailure(`The ask_coder request is not valid: ${parsed.error.message}`);
  return yield* runCloudBuilder({ repo, folder: parsed.data.folder ?? null, goal: parsed.data.prompt }, host, context);
});

const handleAskCoder = Effect.fn("PersonalTools.askCoder")(function* (
  params: DynamicToolCallParams,
  host: PersonalToolsHost,
  context: PersonalToolContext,
) {
  const routing = builderRoutingSchema.safeParse(params.arguments ?? {});
  if (!routing.success) return marionToolFailure(`The ask_coder request is not valid: ${routing.error.message}`);
  const { location: requestedLocation, repo, ...localArguments } = routing.data;
  const location = builderLocationFor(context.agent, requestedLocation);
  if (location === "cloud") return yield* askCloudBuilder(localArguments, repo ?? null, host, context);
  const parsed = askCoderToolSchema.safeParse(localArguments);
  if (!parsed.success) return marionToolFailure(`The ask_coder request is not valid: ${parsed.error.message}`);
  const continuation = "continue_run_id" in parsed.data ? parsed.data : null;
  const saved = continuation ? host.coder.continuation?.(context.agent.id, continuation.continue_run_id) : undefined;
  const route = continuation && saved?.routes.find(({ provider }) => provider === continuation.provider);
  if (continuation && (!saved || !route))
    return marionToolFailure(
      "This Builder continuation or provider is unavailable. Review the work before starting anything else.",
    );
  if (
    continuation &&
    (context.redact(continuation.completed_work) !== continuation.completed_work ||
      context.redact(continuation.remaining_work) !== continuation.remaining_work ||
      context.redact(continuation.observed_file.path) !== continuation.observed_file.path)
  )
    return marionToolFailure("Review the continuation details and remove private data before requesting approval.");

  const resumeId = "resume_request_id" in parsed.data ? parsed.data.resume_request_id : undefined;
  const resume = resumeId !== undefined;
  const parked = resumeId ? host.coder.parked?.(context.agent.id, resumeId) : undefined;
  if (resume && !parked) return marionToolFailure("This parked Builder request is no longer available.");
  const runId =
    parked?.runId ??
    createHash("sha256")
      .update(
        JSON.stringify(
          continuation
            ? ["coder-continuation", context.agent.id, continuation.continue_run_id]
            : [context.agent.id, params.threadId, params.turnId, params.callId],
        ),
      )
      .digest("hex")
      .slice(0, 16);
  if (!continuation && context.existingWorkRun?.(runId)) {
    return marionToolResult({ status: "already-recorded", runId, note: "Use the existing coder work card." });
  }
  const requested =
    continuation && saved && route
      ? {
          ...route,
          folder: saved.folder,
          new_session: true,
          prompt: [
            "Continue only the unfinished work below. Do not repeat earlier operations.",
            `Reviewed local file: ${continuation.observed_file.path} (SHA-256 ${continuation.observed_file.sha256}).`,
            `Completed work to leave in place: ${continuation.completed_work}`,
            "Stop and report any uncertainty about prior effects.",
            "Unfinished work:",
            continuation.remaining_work,
          ].join("\n"),
        }
      : (parked?.request ?? coderRequestSchema.parse(parsed.data));
  const prior = host.coder.parked?.(context.agent.id, runId);
  if (prior && (!resume || (prior.wakeAt !== null && prior.wakeAt > Date.now())))
    return marionToolResult({ status: "parked", runId, wakeAt: prior.wakeAt });
  const discard = () => host.coder.discardParked?.(context.agent.id, runId) ?? Effect.void;
  const coderDefaults = context.coderDefaults?.() ?? CODER_DEFAULTS;
  const modelCheck = checkCoderModel(
    requested.provider,
    requested.model,
    context.coderModels?.(requested.provider) ?? [],
    coderDefaults,
  );
  if ("refusal" in modelCheck && !parked) return marionToolFailure(modelCheck.refusal);
  const input =
    "model" in modelCheck && modelCheck.model !== undefined ? { ...requested, model: modelCheck.model } : requested;
  yield* refreshUnreadyProviders([input.provider, ...(input.quota_fallbacks ?? [])], context);
  const primary = decideCoderRun(input, context.providerState(input.provider, input.model), coderDefaults);
  if (primary.kind === "refuse" && primary.reason !== "limited") {
    if (parked) yield* discard();
    return marionToolFailure(primary.message);
  }
  const providers = [...new Set([input.provider, ...(input.quota_fallbacks ?? [])])];
  const readReserve =
    continuation || resume || providers.length > 1
      ? (context.readProviderReserve ??
        (context.readQuota
          ? (provider: CoderProvider, model: string) =>
              Effect.gen(function* () {
                const state = context.providerState(provider, model);
                if (state.limited) return state;
                const reading = yield* context.readQuota?.(provider, model) ?? Effect.succeed(null);
                const reserve = reading?.check();
                return reserve ? { ...state, ...reserve } : null;
              })
          : undefined))
      : undefined;
  if (continuation && !readReserve)
    return marionToolFailure("Verify provider quota before requesting a Builder continuation.");
  const access = yield* coderFolder(input.folder, context);
  if ("error" in access) {
    if (parked) yield* discard();
    return marionToolFailure(access.error);
  }
  const { folder } = access;
  let { needsGrant } = access;
  if (
    continuation &&
    (needsGrant || folder !== saved?.folder || !(yield* coderFileMatches(folder, continuation.observed_file)))
  )
    return marionToolFailure(
      "The reviewed file or folder could not be verified. Reconcile the effects before requesting a continuation.",
    );
  let lastRefusal = primary.kind === "refuse" ? primary.message : null;
  const quotaResets: (number | null)[] = [];
  for (const candidateProvider of readReserve ? providers : [input.provider]) {
    const request =
      candidateProvider === input.provider
        ? input
        : { provider: candidateProvider, ...coderCandidateRoute(candidateProvider, input, coderDefaults) };
    const candidateModel = coderCandidateRoute(candidateProvider, input, coderDefaults).model;
    const state = readReserve ? yield* readReserve(candidateProvider, candidateModel) : null;
    if (readReserve && !state) {
      if (parked) quotaResets.push(null);
      continue;
    }
    const decision = state ? decideCoderRun(request, state, coderDefaults) : primary;
    if (decision.kind === "refuse") {
      if (candidateProvider === input.provider && decision.reason !== "limited")
        return marionToolFailure(decision.message);
      lastRefusal = decision.message;
      if (decision.reason === "limited")
        quotaResets.push(state?.resetsAt ?? context.providerState(candidateProvider, candidateModel).resetsAt);
      continue;
    }
    const { provider, model, effort } = decision;
    const handedOff = provider !== input.provider;
    const alwaysAsk = continuation !== null || resume || handedOff || approvalTextReason(input.prompt) !== null;
    const approvedFolders = new Set(host.coder.folderApproved(context.agent.id, folder) ? [folder] : []);
    if (
      continuation ||
      needsGrant ||
      coderNeedsApproval({
        folder,
        approvedFolders,
        fullAccess: context.fullAccess,
        alwaysAsk,
        ownerFullAccess: context.ownerFullAccess,
      })
    ) {
      const label = CODER_DEFAULTS[provider].label;
      const run = `${label} (${decision.model}, ${decision.effort}) works in ${folder}: ${input.prompt.slice(0, 400)}`;
      const answer = yield* continuation
        ? context.approve(
            [
              `Review continuation of Builder ${continuation.continue_run_id} with ${label} (${model}, ${effort}) in ${folder}.`,
              "Approve only after checking all prior effects. If anything is uncertain or outside this folder, decline.",
              input.prompt,
            ].join("\n"),
            true,
          )
        : context.approve(needsGrant ? folderGrantRequest(context.agent.name, folder, run) : run);
      if (answer !== "accept") {
        if (parked) yield* discard();
        return marionToolFailure("The owner did not approve this coder run. Do not retry it in this turn.");
      }
      if (needsGrant) {
        const refusal = yield* context.grantFolder(folder);
        if (refusal !== null) return marionToolFailure(folderRefusalText(refusal, folder));
        needsGrant = false;
      }
      if (!alwaysAsk) yield* host.coder.approveFolder(context.agent.id, folder);
    }
    const { label, sameFolder } = coderRunLabel(provider, folder, host.coder.running());
    const followRunId = "follow_run_id" in input ? input.follow_run_id : undefined;
    const worktree = !continuation && (("worktree" in input && input.worktree === true) || followRunId !== undefined);
    const waitsForFolder = !worktree && (host.coder.folderBusy?.(folder) ?? false);
    const newSession = handedOff || input.new_session === true;
    const card = startWorkRun({
      id: runId,
      kind: "coder",
      provider,
      model,
      effort,
      title: context.redact(input.prompt),
      folder,
      step: {
        kind: "start",
        detail: handedOff ? `${CODER_DEFAULTS[input.provider].label} → ${label} (${folder})` : folder,
      },
    });
    const mcpServers = yield* context.coderMcpServers();
    const quota = yield* context.readQuota?.(provider, model) ?? Effect.succeed(null);
    const dispatched = yield* coderDispatchLock(host.coder).withPermit(
      Effect.gen(function* () {
        const currentState = context.providerState(provider, model);
        const pressure = quota?.check();
        const dispatchState = quota
          ? currentState.limited || !readReserve || pressure
            ? currentState
            : null
          : readReserve
            ? yield* readReserve(provider, model)
            : currentState;
        if (resume && !host.coder.parked?.(context.agent.id, runId)) {
          return marionToolFailure("This parked Builder request was already handled.");
        }
        if (continuation && !host.coder.continuation?.(context.agent.id, continuation.continue_run_id))
          return marionToolFailure("This Builder continuation was already handled.");
        if (continuation && !pressure)
          return marionToolFailure("Provider quota could not be verified. Review again when it is available.");
        if (continuation && context.continuationFolderAllowed?.(folder) === false)
          return marionToolFailure("Access to the reviewed folder changed. Review the folder grant before continuing.");
        if (continuation && !(yield* coderFileMatches(folder, continuation.observed_file)))
          return marionToolFailure("The reviewed file changed. Reconcile the effects again.");
        if (!dispatchState) {
          if (parked) quotaResets.push(null);
          return null;
        }
        const dispatchDecision = decideCoderRun({ provider, model, effort }, dispatchState, coderDefaults);
        if (dispatchDecision.kind === "refuse") {
          lastRefusal = dispatchDecision.message;
          if (dispatchDecision.reason === "limited" && (readReserve || host.coder.park)) {
            quotaResets.push(dispatchState.resetsAt);
            return null;
          }
          if (parked) yield* discard();
          return marionToolFailure(dispatchDecision.message);
        }
        let done = false;
        let latest: CoderRunUsage | null = null;
        const handoff = context.redact(input.prompt);
        const progress = (usage: CoderRunUsage) => {
          if (done) return;
          latest = usage;
          context.showWorkRun(withRunUsage(card, usage, decision.model, context.redact));
        };
        const recovery: CoderRecovery = { threadId: context.executionThreadId, turnId: params.turnId, card, handoff };
        const finished: CoderFinished = (report, checkpoint) => {
          done = true;
          const lateQuota = reachedUsageLimit(report);
          const continuationRoutes =
            lateQuota && host.coder.continuation
              ? providers.map((candidate) =>
                  candidate === provider
                    ? { provider, model, effort }
                    : { provider: candidate, ...coderCandidateRoute(candidate, input, coderDefaults) },
                )
              : undefined;
          const completion = coderCompletion(recovery, report, latest, continuationRoutes, context.redact);
          return checkpoint(completion).pipe(Effect.andThen(context.settleCoderRun({ ...recovery, completion })));
        };
        const existing = context.existingWorkRun?.(runId);
        if (existing && (!continuation || existing.status !== "failed")) {
          return marionToolResult({ status: "already-recorded", runId, note: "Use the existing coder work card." });
        }
        const admission = quota?.reserve();
        if (admission && !("lease" in admission)) {
          quotaResets.push(admission.waitsForRelease ? null : admission.resetsAt);
          const refusal = decideCoderRun({ provider, model, effort }, { ...currentState, ...admission }, coderDefaults);
          if (refusal.kind === "refuse") lastRefusal = refusal.message;
          return null;
        }
        const release = admission?.lease;
        const ended = () => {
          release?.();
          context.builderRunsChanged?.();
        };
        yield* Effect.sync(() => context.showWorkRun(card)).pipe(
          Effect.andThen(
            Effect.suspend(() =>
              host.coder.start(
                {
                  runId,
                  agentId: context.agent.id,
                  provider,
                  model,
                  effort,
                  folder,
                  prompt: input.prompt,
                  newSession,
                  worktree,
                  ...(followRunId ? { followRunId } : {}),
                  label,
                  mcpServers,
                  addDirs: continuation
                    ? []
                    : [context.agent.workspacePath, ...context.grantedFolders].filter((dir) => dir !== folder),
                  recovery,
                  ...(continuation
                    ? { continuation: { runId: continuation.continue_run_id, evidence: continuation.observed_file } }
                    : {}),
                },
                (report, checkpoint) => {
                  release?.();
                  return finished(report, checkpoint);
                },
                progress,
                ended,
              ),
            ),
          ),
          Effect.tap(() => Effect.sync(() => context.builderRunsChanged?.())),
          Effect.uninterruptible,
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (exit._tag === "Failure") release?.();
            }),
          ),
          Effect.tapError((failure) =>
            Effect.sync(() =>
              context.showWorkRun(
                endWorkRun(card, { status: "failed", error: context.redact(toolFailureText(failure.cause)) }),
              ),
            ),
          ),
        );
        return marionToolResult({
          status: "started",
          runId,
          label,
          provider,
          model,
          effort,
          folder,
          location: "local",
          ...(handedOff ? { handedOffFrom: input.provider } : {}),
          ...(sameFolder > 0 ? { otherRunsInFolder: sameFolder } : {}),
          ...(waitsForFolder ? { waitsForFolder: true } : {}),
          note: waitsForFolder
            ? "Another Builder edits this folder now. This run starts when it ends, so their edits never overlap. Its answer comes to this chat as a coder report. Tell the owner in one sentence what waits, then end your turn."
            : "The run continues after this turn. Its answer comes to this chat as a coder report. Tell the owner in one sentence what runs, then end your turn.",
        });
      }),
    );
    if (dispatched) return dispatched;
  }
  if (!continuation && quotaResets.length > 0 && host.coder.park && context.redact(input.prompt) === input.prompt) {
    const resets = quotaResets.filter((reset): reset is number => reset !== null && reset > Date.now());
    const wakeAt = Math.min(Date.now() + 15 * 60_000, ...resets);
    const due = resets.length === quotaResets.length ? Math.min(...resets) : wakeAt;
    yield* host.coder.park({
      agentId: context.agent.id,
      runId,
      request: { ...input, folder },
      wakeAt: due,
      generation: (parked?.generation ?? 0) + 1,
      threadId: parked?.threadId ?? context.executionThreadId,
      turnId: parked?.turnId ?? params.turnId,
    });
    return marionToolResult({
      status: "parked",
      runId,
      wakeAt: due,
      note: "Marion Agent will recheck quota and notify you when this request can be reviewed again.",
    });
  }
  if (parked) yield* discard();
  return marionToolFailure(lastRefusal ?? "No approved coder has verified capacity for this request.");
});

function coderCompletion(
  { card, handoff }: CoderRecovery,
  report: CoderRunReport,
  latest: CoderRunUsage | null,
  continuationRoutes: CoderContinuation["routes"] | undefined,
  redact: (text: string) => string,
): CoderCompletion {
  return {
    card: endWorkRun(
      withRunActivity(
        {
          ...withThread(card, report.usage?.marionCodeThreadId ?? latest?.marionCodeThreadId),
          ...withRunPlan(report.usage?.plan ?? latest?.plan, redact),
        },
        endActivity(report.usage, latest, report.status),
        redact,
      ),
      {
        status: report.status,
        error: report.status === "failed" && report.error ? redact(report.error) : null,
        model: shownCoderModel(report.model, report.usage?.model ?? latest?.model ?? null),
        context: report.usage?.context ?? latest?.context ?? null,
        usage: report.usage?.usage ?? latest?.usage ?? null,
      },
    ),
    text: redact(coderReportText(report, handoff, continuationRoutes !== undefined)),
    ...(continuationRoutes ? { continuationRoutes } : {}),
  };
}

export interface ResumedCoderRun {
  progress: (usage: CoderRunUsage) => void;
  finished: CoderFinished;
  changed: () => void;
}

export function resumedCoderRun(
  recovery: CoderRecovery,
  host: {
    redact: (text: string) => string;
    showWorkRun: (run: ConversationWorkRun) => void;
    settleCoderRun: (recovery: CoderRecovery) => Effect.Effect<void, ToolOperationFailed>;
    builderRunsChanged: () => void;
  },
): ResumedCoderRun {
  const { card } = recovery;
  let done = false;
  let latest: CoderRunUsage | null = null;
  return {
    progress: (usage) => {
      if (done) return;
      latest = usage;
      host.showWorkRun(withRunUsage(card, usage, card.model ?? "", host.redact));
    },
    finished: (report, checkpoint) => {
      done = true;
      const routes = reachedUsageLimit(report)
        ? coderContinuationRoutesSchema.safeParse([
            { provider: report.provider, model: report.model, effort: card.effort },
          ])
        : null;
      const completion = coderCompletion(recovery, report, latest, routes?.data, host.redact);
      return checkpoint(completion).pipe(Effect.andThen(host.settleCoderRun({ ...recovery, completion })));
    },
    changed: host.builderRunsChanged,
  };
}

function withRunUsage(
  card: ConversationWorkRun,
  usage: CoderRunUsage,
  requested: string,
  redact: (text: string) => string,
): ConversationWorkRun {
  return withRunActivity(
    {
      ...card,
      model: shownCoderModel(requested, usage.model),
      ...(usage.context ? { context: usage.context } : {}),
      ...(usage.usage ? { usage: usage.usage } : {}),
      ...(usage.marionCodeThreadId ? { marionCodeThreadId: usage.marionCodeThreadId } : {}),
      ...withRunPlan(usage.plan, redact),
      ...(usage.waitingForOwner
        ? { waitingForOwner: workRunText(redact(usage.waitingForOwner), WORK_RUN_DETAIL_LIMIT) }
        : {}),
    },
    usage.activity,
    redact,
  );
}

function withThread(card: ConversationWorkRun, threadId: string | undefined): ConversationWorkRun {
  return threadId ? { ...card, marionCodeThreadId: threadId } : card;
}

function withRunPlan(
  plan: ConversationPlan | undefined,
  redact: (text: string) => string,
): { plan?: ConversationPlan } {
  if (!plan) return {};
  const shown = clampConversationPlan({
    explanation: plan.explanation === null ? null : redact(plan.explanation),
    steps: plan.steps.map((step) => ({
      ...step,
      text: redact(step.text),
      ...(step.activeText ? { activeText: redact(step.activeText) } : {}),
    })),
  });
  return shown ? { plan: shown } : {};
}

function withRunActivity(
  card: ConversationWorkRun,
  activity: readonly ConversationWorkRunActivity[] | undefined,
  redact: (text: string) => string,
): ConversationWorkRun {
  if (!activity || activity.length === 0) return card;
  return {
    ...card,
    activity: activity.map((entry) => ({
      ...entry,
      detail: workRunText(redact(entry.detail), WORK_RUN_ACTIVITY_DETAIL_LIMIT),
    })),
  };
}

function endActivity(
  report: CoderRunUsage | null,
  latest: CoderRunUsage | null,
  status: CoderRunReport["status"],
): readonly ConversationWorkRunActivity[] | undefined {
  const final = report?.activity ?? [];
  const live = latest?.activity ?? [];
  const chosen = final.length >= live.length && final.length > 0 ? final : live.length > 0 ? live : undefined;
  const settled = status === "completed" ? "done" : status === "stopped" ? "stopped" : "failed";
  return chosen?.map((entry) => (entry.status === "running" ? { ...entry, status: settled } : entry));
}

function shownCoderModel(requested: string, reported: string | null): string {
  return reported && !reported.startsWith(requested) ? reported : requested;
}

function toolFailureText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

interface CloudBuilderRequest {
  repo: string | null;
  folder: string | null;
  goal: string;
}

const runCloudBuilder = Effect.fn("PersonalTools.runCloudBuilder")(function* (
  input: CloudBuilderRequest,
  host: PersonalToolsHost,
  context: PersonalToolContext,
) {
  const { model, effort } = CLAUDE_CLOUD_SETTINGS;
  yield* refreshUnreadyProviders(["claude"], context);
  const claude = decideCoderRun({ provider: "claude", model, effort }, context.providerState("claude", model));
  if (claude.kind === "refuse") return marionToolFailure(claude.message);
  let folder: string | null = null;
  let needsGrant = false;
  if (input.folder !== null) {
    const access = yield* coderFolder(input.folder, context);
    if ("error" in access) return marionToolFailure(access.error);
    folder = access.folder;
    needsGrant = access.needsGrant;
  }
  const preflight = yield* Effect.result(host.cloud.preflight({ folder, repo: input.repo }));
  if (Result.isFailure(preflight)) return marionToolFailure(context.redact(preflight.failure.detail));
  const plan = preflight.success;
  const source = plan.managed ? "a fresh GitHub checkout" : plan.folder;
  const launch = `Start a Builder in the cloud: Claude Opus 5.5 Medium in Auto mode on claude.ai for ${plan.repo} (from ${source}): ${input.goal.slice(0, 400)}`;
  const answer = yield* context.approve(
    needsGrant && folder !== null ? folderGrantRequest(context.agent.name, folder, launch) : launch,
  );
  if (answer !== "accept")
    return marionToolFailure("The owner did not approve the cloud session. Do not retry it in this turn.");
  if (needsGrant && folder !== null) {
    const refusal = yield* context.grantFolder(folder);
    if (refusal !== null) return marionToolFailure(folderRefusalText(refusal, folder));
  }
  const card = startWorkRun({
    id: randomUUID().slice(0, 8),
    kind: "cloud",
    provider: "claude",
    model,
    effort,
    title: context.redact(input.goal),
    folder: plan.managed ? null : plan.folder,
    step: { kind: "launch-repo", detail: plan.repo },
  });
  context.showWorkRun(card);
  const launched = yield* Effect.result(
    host.cloud
      .launch({ plan, goal: input.goal })
      .pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => context.showWorkRun(endWorkRun(card, { status: "stopped", error: null }))),
        ),
      ),
  );
  if (Result.isFailure(launched)) {
    const detail = context.redact(launched.failure.detail);
    context.showWorkRun(endWorkRun(card, { status: "failed", error: detail }));
    return marionToolFailure(
      launched.failure.retryable
        ? detail
        : `${detail} This is not retryable: do not start the cloud session again until the owner fixes it.`,
    );
  }
  context.showWorkRun(endWorkRun(card, { status: "completed", error: null, url: launched.success.url }));
  return marionToolResult({
    status: "started",
    location: "cloud",
    repo: plan.repo,
    url: launched.success.url,
    note: "The Builder runs in the cloud on claude.ai, not on this Mac. Give the owner the link in your answer.",
  });
});

const handleStartCloudSession = Effect.fn("PersonalTools.startCloudSession")(function* (
  params: DynamicToolCallParams,
  host: PersonalToolsHost,
  context: PersonalToolContext,
) {
  const parsed = startCloudSessionToolSchema.safeParse(params.arguments ?? {});
  if (!parsed.success)
    return marionToolFailure(`The start_cloud_session request is not valid: ${parsed.error.message}`);
  const input = parsed.data;
  return yield* runCloudBuilder(
    { repo: input.repo ?? null, folder: input.folder ?? null, goal: input.goal },
    host,
    context,
  );
});

function handleRequestAppConnection(params: DynamicToolCallParams, context: PersonalToolContext): MarionToolResponse {
  const parsed = requestAppConnectionToolSchema.safeParse(params.arguments ?? {});
  if (!parsed.success)
    return marionToolFailure(`The request_app_connection request is not valid: ${parsed.error.message}`);
  const input = parsed.data;
  if (input.connectUrl !== undefined && !isComposioUrl(input.connectUrl))
    return marionToolFailure("connectUrl must be an https link on composio.dev. Leave it out otherwise.");
  context.showSetting();
  return marionToolResult({
    status: "shown",
    app: input.app,
    ...(input.connectUrl ? { connectUrl: input.connectUrl } : {}),
    note: input.connectUrl
      ? "The card is in the chat. Give the owner the connect link in one sentence; it opens in the browser. Then end your turn."
      : "The card is in the chat and opens Settings > Connections. Tell the owner in one sentence what to connect and why, then end your turn.",
  });
}

export const handlePersonalTool = Effect.fn("PersonalTools.handle")(
  function* (
    params: DynamicToolCallParams,
    host: PersonalToolsHost | null,
    context: PersonalToolContext,
  ): Effect.fn.Return<MarionToolResponse, ToolOperationFailed> {
    if (params.tool === REQUEST_APP_CONNECTION_TOOL) return handleRequestAppConnection(params, context);
    if (!host) return marionToolFailure("This tool is not available on this computer.");
    if (params.tool === ASK_CODER_TOOL) return yield* handleAskCoder(params, host, context);
    return yield* handleStartCloudSession(params, host, context);
  },
  Effect.catchDefect((cause) => Effect.fail(new ToolOperationFailed({ cause }))),
);
