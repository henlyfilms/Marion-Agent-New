import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { type AgentSummary, isComposioUrl } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { z } from "zod";
import type { DynamicToolCallParams } from "../protocol";
import type { ToolApprovalDecision } from "./attention-registry";
import {
  CODER_DEFAULTS,
  CODER_EFFORTS,
  CODER_PROVIDERS,
  type CoderEffort,
  type CoderProvider,
  type CoderProviderState,
  coderNeedsApproval,
  coderRunLabel,
  decideCoderRun,
  resolveCoderFolder,
} from "./coder-relay-rules";
import { approvalTextReason } from "./owner-approval-rules";
import { type OpenBotToolResponse, openBotToolFailure, openBotToolResult } from "./routine-tools";
import { ToolOperationFailed } from "./tool-operation";

export const ASK_CODER_TOOL = "ask_coder";
export const START_CLOUD_SESSION_TOOL = "start_cloud_session";
export const REQUEST_APP_CONNECTION_TOOL = "request_app_connection";

export const MARION_TOOLS: ReadonlySet<string> = new Set([
  ASK_CODER_TOOL,
  START_CLOUD_SESSION_TOOL,
  REQUEST_APP_CONNECTION_TOOL,
]);

const PROMPT_LIMIT = 20_000;

export const askCoderToolSchema = z.strictObject({
  provider: z.enum(CODER_PROVIDERS).describe("The coding CLI to use. Marion Agent never uses another one."),
  prompt: z.string().trim().min(1).max(PROMPT_LIMIT).describe("Everything the coder needs; it does not see this chat."),
  folder: z
    .string()
    .trim()
    .min(1)
    .max(INPUT_LIMITS.path)
    .describe("An absolute path inside your workspace or your folders, or the name of one of your folders."),
  model: z.string().trim().min(1).max(INPUT_LIMITS.identifier).optional(),
  effort: z.enum(CODER_EFFORTS).optional(),
  new_session: z.boolean().optional().describe("True to start fresh instead of continuing the last session there."),
});

export const startCloudSessionToolSchema = z.strictObject({
  folder: z
    .string()
    .trim()
    .min(1)
    .max(INPUT_LIMITS.path)
    .describe("A clone of the GitHub repository: an absolute path inside your folders, or a folder name."),
  goal: z.string().trim().min(1).max(PROMPT_LIMIT).describe("The task for the Claude cloud session."),
  repo: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u)
    .optional()
    .describe("owner/name of the GitHub repository, to check the clone."),
});

export const requestAppConnectionToolSchema = z.strictObject({
  app: z.string().trim().min(1).max(80).describe("The app to connect, such as Gmail or Notion."),
  reason: z.string().trim().min(1).max(500).describe("Why you need it, in one sentence for the owner."),
  connectUrl: z
    .string()
    .trim()
    .max(INPUT_LIMITS.mcpUrl)
    .optional()
    .describe("A Composio connect link (https, composio.dev) from a Composio tool, when you have one."),
});

export const MARION_TOOL_DEFINITIONS = [
  {
    name: ASK_CODER_TOOL,
    description:
      "Ask Claude Code, Codex or Gemini to do coding work in one of your folders. The run shows in the chat, runs as long as it needs, and its answer comes back to this chat as a coder report. It uses exactly the provider you ask for: when that provider is signed out or at its limit, the call fails and you tell the owner. The owner approves the first run in each folder unless you have full access. Defaults: Claude claude-opus-5-5, Codex gpt-6.2-sol, Gemini gemini-4-neon, all at medium effort. By default it continues your last session with that provider in that folder; set new_session to start fresh. Several runs in one folder are allowed and labeled.",
    shape: askCoderToolSchema.shape,
  },
  {
    name: START_CLOUD_SESSION_TOOL,
    description:
      "Start a Claude cloud session (claude --cloud) for a GitHub repository from a clone in one of your folders, through the Claude CLI on this Mac. The owner approves each start on a card. The session link shows in the chat. If the Claude CLI on this Mac cannot start cloud sessions, the call fails with the reason.",
    shape: startCloudSessionToolSchema.shape,
  },
  {
    name: REQUEST_APP_CONNECTION_TOOL,
    description:
      "Ask the owner to connect an app that you need, such as Gmail or Notion through Composio. It shows a card in the chat that opens Settings > Connections. Pass connectUrl when a Composio tool gave you a connect link; tell the owner to open it. Then end your turn and wait for the owner.",
    shape: requestAppConnectionToolSchema.shape,
  },
] as const;

export interface CoderRunStart {
  agentId: string;
  provider: CoderProvider;
  model: string;
  effort: CoderEffort;
  folder: string;
  prompt: string;
  newSession: boolean;
  label: string;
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
}

export interface CoderHost {
  folderApproved(agentId: string, folder: string): boolean;
  approveFolder(agentId: string, folder: string): Effect.Effect<void>;
  running(): ReadonlyArray<{ runId: string; agentId: string; folder: string }>;
  start(
    run: CoderRunStart,
    finished: (report: CoderRunReport) => void,
  ): Effect.Effect<{ runId: string }, ToolOperationFailed>;
}

export interface CloudSessionHost {
  supported(): Effect.Effect<{ supported: boolean; reason: string | null }>;
  launch(input: {
    folder: string;
    goal: string;
    repo: string | null;
  }): Effect.Effect<{ url: string }, ToolOperationFailed>;
}

export interface MarionToolsHost {
  coder: CoderHost;
  cloud: CloudSessionHost;
}

export interface MarionToolContext {
  agent: AgentSummary;
  grantedFolders: readonly string[];
  fullAccess: boolean;
  providerState(provider: CoderProvider): CoderProviderState;
  approve(reason: string): Effect.Effect<ToolApprovalDecision, ToolOperationFailed>;
  postCard(card: { itemType: string; text: string; eventType: string; detail: Record<string, string> }): void;
  deliverReport(text: string, idempotencyKey: string): void;
  showSetting(): void;
  redact(text: string): string;
}

const REPORT_TEXT_LIMIT = 6000;

export function coderReportText(report: CoderRunReport): string {
  const body = report.text.length > REPORT_TEXT_LIMIT ? `${report.text.slice(0, REPORT_TEXT_LIMIT)}…` : report.text;
  return [
    `Coder report (Marion Agent note): ${report.label}, ${report.model}, run ${report.runId}.`,
    `Status: ${report.status}`,
    ...(report.error ? [`Error: ${report.error}`] : []),
    "Result:",
    body || "(no answer)",
  ].join("\n");
}

const handleAskCoder = Effect.fn("MarionTools.askCoder")(function* (
  params: DynamicToolCallParams,
  host: MarionToolsHost,
  context: MarionToolContext,
) {
  const parsed = askCoderToolSchema.safeParse(params.arguments ?? {});
  if (!parsed.success) return openBotToolFailure(`The ask_coder request is not valid: ${parsed.error.message}`);
  const input = parsed.data;
  const decision = decideCoderRun(input, context.providerState(input.provider));
  if (decision.kind === "refuse") return openBotToolFailure(decision.message);
  const resolved = resolveCoderFolder(input.folder, {
    workspace: context.agent.workspacePath,
    granted: context.grantedFolders,
  });
  if ("error" in resolved) return openBotToolFailure(resolved.error);
  const { folder } = resolved;
  const alwaysAsk = approvalTextReason(input.prompt) !== null;
  const approvedFolders = new Set(host.coder.folderApproved(context.agent.id, folder) ? [folder] : []);
  if (coderNeedsApproval({ folder, approvedFolders, fullAccess: context.fullAccess, alwaysAsk })) {
    const label = CODER_DEFAULTS[input.provider].label;
    const answer = yield* context.approve(
      `${label} (${decision.model}, ${decision.effort}) works in ${folder}: ${input.prompt.slice(0, 400)}`,
    );
    if (answer !== "accept")
      return openBotToolFailure("The owner did not approve this coder run. Do not retry it in this turn.");
    if (!alwaysAsk) yield* host.coder.approveFolder(context.agent.id, folder);
  }
  const { label, sameFolder } = coderRunLabel(input.provider, folder, host.coder.running());
  const started = yield* host.coder.start(
    {
      agentId: context.agent.id,
      provider: input.provider,
      model: decision.model,
      effort: decision.effort,
      folder,
      prompt: input.prompt,
      newSession: input.new_session === true,
      label,
    },
    (report) => context.deliverReport(context.redact(coderReportText(report)), `coder-report:${report.runId}`),
  );
  context.postCard({
    itemType: "marion:coder-run",
    text: `${label} started (${decision.model}, ${decision.effort}).`,
    eventType: "coder.started",
    detail: { runId: started.runId, provider: input.provider, folder },
  });
  return openBotToolResult({
    status: "started",
    runId: started.runId,
    label,
    provider: input.provider,
    model: decision.model,
    effort: decision.effort,
    folder,
    ...(sameFolder > 0 ? { otherRunsInFolder: sameFolder } : {}),
    note: "The run continues after this turn. Its answer comes to this chat as a coder report. Tell the owner in one sentence what runs, then end your turn.",
  });
});

const handleStartCloudSession = Effect.fn("MarionTools.startCloudSession")(function* (
  params: DynamicToolCallParams,
  host: MarionToolsHost,
  context: MarionToolContext,
) {
  const parsed = startCloudSessionToolSchema.safeParse(params.arguments ?? {});
  if (!parsed.success)
    return openBotToolFailure(`The start_cloud_session request is not valid: ${parsed.error.message}`);
  const input = parsed.data;
  const claude = decideCoderRun({ provider: "claude" }, context.providerState("claude"));
  if (claude.kind === "refuse") return openBotToolFailure(claude.message);
  const resolved = resolveCoderFolder(input.folder, {
    workspace: context.agent.workspacePath,
    granted: context.grantedFolders,
  });
  if ("error" in resolved) return openBotToolFailure(resolved.error);
  const support = yield* host.cloud.supported();
  if (!support.supported)
    return openBotToolFailure(
      `The Claude CLI on this Mac cannot start cloud sessions${support.reason ? `: ${support.reason}` : "."}`,
    );
  const answer = yield* context.approve(
    `Start a Claude cloud session${input.repo ? ` for ${input.repo}` : ""} from ${resolved.folder}: ${input.goal.slice(0, 400)}`,
  );
  if (answer !== "accept")
    return openBotToolFailure("The owner did not approve the cloud session. Do not retry it in this turn.");
  const launched = yield* host.cloud.launch({ folder: resolved.folder, goal: input.goal, repo: input.repo ?? null });
  context.postCard({
    itemType: "marion:cloud-session",
    text: `Claude cloud session: ${launched.url}`,
    eventType: "cloud-session.started",
    detail: { url: launched.url, folder: resolved.folder },
  });
  return openBotToolResult({
    status: "started",
    url: launched.url,
    note: "The session runs on claude.ai. Give the owner the link in your answer.",
  });
});

function handleRequestAppConnection(params: DynamicToolCallParams, context: MarionToolContext): OpenBotToolResponse {
  const parsed = requestAppConnectionToolSchema.safeParse(params.arguments ?? {});
  if (!parsed.success)
    return openBotToolFailure(`The request_app_connection request is not valid: ${parsed.error.message}`);
  const input = parsed.data;
  if (input.connectUrl !== undefined && !isComposioUrl(input.connectUrl))
    return openBotToolFailure("connectUrl must be an https link on composio.dev. Leave it out otherwise.");
  context.showSetting();
  return openBotToolResult({
    status: "shown",
    app: input.app,
    ...(input.connectUrl ? { connectUrl: input.connectUrl } : {}),
    note: input.connectUrl
      ? "The card is in the chat. Give the owner the connect link in one sentence; it opens in the browser. Then end your turn."
      : "The card is in the chat and opens Settings > Connections. Tell the owner in one sentence what to connect and why, then end your turn.",
  });
}

export const handleMarionTool = Effect.fn("MarionTools.handle")(
  function* (
    params: DynamicToolCallParams,
    host: MarionToolsHost | null,
    context: MarionToolContext,
  ): Effect.fn.Return<OpenBotToolResponse, ToolOperationFailed> {
    if (params.tool === REQUEST_APP_CONNECTION_TOOL) return handleRequestAppConnection(params, context);
    if (!host) return openBotToolFailure("This tool is not available on this computer.");
    if (params.tool === ASK_CODER_TOOL) return yield* handleAskCoder(params, host, context);
    return yield* handleStartCloudSession(params, host, context);
  },
  Effect.catchDefect((cause) => Effect.fail(new ToolOperationFailed({ cause }))),
);
