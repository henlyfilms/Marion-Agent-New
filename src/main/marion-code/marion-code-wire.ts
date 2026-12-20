import { Option, Schema } from "effect";

export const MARION_CODE_PROTOCOL_VERSION = "2";
export const MARION_CODE_PROTOCOL_HEADER = "x-t3-orchestration-protocol";

const MARION_CODE_RUNTIME_MODES = ["approval-required", "auto-accept-edits", "auto", "full-access"] as const;
export type MarionCodeRuntimeMode = (typeof MARION_CODE_RUNTIME_MODES)[number];

const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

export function isTerminalRunStatus(status: string): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

const ModelSelection = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
});

const Project = Schema.Struct({
  id: Schema.String,
  workspaceRoot: Schema.String,
  deletedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  archivedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type MarionCodeProject = typeof Project.Type;

const ProjectSnapshot = Schema.Struct({ projects: Schema.Array(Schema.Unknown) });

const Run = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  ordinal: Schema.Number,
  status: Schema.String,
  userMessageId: Schema.String,
  modelSelection: Schema.optionalKey(ModelSelection),
  startedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  queueHeld: Schema.optionalKey(Schema.Boolean),
  restartContinuationOfRunId: Schema.optionalKey(Schema.String),
});
export type MarionCodeRun = typeof Run.Type;

const Message = Schema.Struct({
  id: Schema.String,
  runId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  role: Schema.String,
  text: Schema.String,
  streaming: Schema.optionalKey(Schema.Boolean),
});
export type MarionCodeMessage = typeof Message.Type;

const Failure = Schema.Struct({
  message: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.String),
  class: Schema.optionalKey(Schema.String),
});

const ApprovalOption = Schema.Struct({ decision: Schema.String, label: Schema.optionalKey(Schema.String) });

const Question = Schema.Struct({
  question: Schema.optionalKey(Schema.String),
  header: Schema.optionalKey(Schema.String),
});

const PlanStep = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  status: Schema.String,
});

const TurnItem = Schema.Struct({
  id: Schema.String,
  runId: Schema.NullOr(Schema.String),
  type: Schema.String,
  status: Schema.String,
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  parentItemId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  input: Schema.optionalKey(Schema.Unknown),
  toolName: Schema.optionalKey(Schema.String),
  fileName: Schema.optionalKey(Schema.String),
  pattern: Schema.optionalKey(Schema.String),
  patterns: Schema.optionalKey(Schema.Array(Schema.String)),
  text: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  messageId: Schema.optionalKey(Schema.String),
  inputIntent: Schema.optionalKey(Schema.String),
  exitCode: Schema.optionalKey(Schema.Number),
  outputIndicatesFailure: Schema.optionalKey(Schema.Boolean),
  requestId: Schema.optionalKey(Schema.String),
  requestKind: Schema.optionalKey(Schema.String),
  prompt: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  options: Schema.optionalKey(Schema.Array(ApprovalOption)),
  questions: Schema.optionalKey(Schema.Array(Question)),
  failure: Schema.optionalKey(Failure),
  steps: Schema.optionalKey(Schema.Array(PlanStep)),
  explanation: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type MarionCodeTurnItem = typeof TurnItem.Type;

const RuntimeRequest = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  status: Schema.String,
});
type MarionCodeRuntimeRequest = typeof RuntimeRequest.Type;

const ContextUsage = Schema.Struct({
  usedTokens: Schema.Number,
  maxTokens: Schema.optionalKey(Schema.NullOr(Schema.Number)),
});

const ProviderThread = Schema.Struct({
  id: Schema.String,
  contextUsage: Schema.optionalKey(Schema.NullOr(ContextUsage)),
});
type MarionCodeProviderThread = typeof ProviderThread.Type;

const TurnTokenUsage = Schema.Struct({
  inputTokens: Schema.optionalKey(Schema.Number),
  cachedInputTokens: Schema.optionalKey(Schema.Number),
  cacheCreationTokens: Schema.optionalKey(Schema.Number),
  outputTokens: Schema.optionalKey(Schema.Number),
  reasoningTokens: Schema.optionalKey(Schema.Number),
  costUsd: Schema.optionalKey(Schema.Number),
});

const RunAttempt = Schema.Struct({
  id: Schema.String,
  runId: Schema.String,
});
type MarionCodeRunAttempt = typeof RunAttempt.Type;

const ProviderTurn = Schema.Struct({
  id: Schema.String,
  runAttemptId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.String,
  model: Schema.optionalKey(Schema.NullOr(Schema.String)),
  tokenUsage: Schema.optionalKey(Schema.NullOr(ContextUsage)),
  turnTokenUsage: Schema.optionalKey(Schema.NullOr(TurnTokenUsage)),
});
export type MarionCodeProviderTurn = typeof ProviderTurn.Type;

const Thread = Schema.Struct({
  id: Schema.String,
  projectId: Schema.optionalKey(Schema.String),
  runtimeMode: Schema.optionalKey(Schema.String),
  branch: Schema.optionalKey(Schema.NullOr(Schema.String)),
  worktreePath: Schema.optionalKey(Schema.NullOr(Schema.String)),
  deletedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
type MarionCodeThread = typeof Thread.Type;

const Projection = Schema.Struct({
  thread: Thread,
  runs: Schema.Array(Schema.Unknown),
  attempts: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  messages: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  turnItems: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  runtimeRequests: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  providerThreads: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  providerTurns: Schema.optionalKey(Schema.Array(Schema.Unknown)),
});

const HostOptionsOutcome = Schema.Struct({
  notApplied: Schema.Array(Schema.Struct({ option: Schema.String, reason: Schema.String })),
});

const LaunchResult = Schema.Struct({
  threadId: Schema.String,
  projection: Projection,
  hostOptions: Schema.optionalKey(HostOptionsOutcome),
});

const TextDelta = Schema.Struct({
  sequence: Schema.Int,
  target: Schema.Literals(["message", "turn-item", "plan"]),
  id: Schema.String,
  mirrorItemId: Schema.optionalKey(Schema.String),
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  chunk: Schema.String,
  done: Schema.optionalKey(Schema.Boolean),
});

const StreamEnvelope = Schema.Struct({
  kind: Schema.String,
  sequence: Schema.optionalKey(Schema.Number),
  snapshotSequence: Schema.optionalKey(Schema.Number),
  projection: Schema.optionalKey(Schema.Unknown),
  event: Schema.optionalKey(
    Schema.Struct({
      type: Schema.String,
      runId: Schema.optionalKey(Schema.String),
      payload: Schema.optionalKey(Schema.Unknown),
    }),
  ),
});

const TranscriptRow = Schema.Struct({ item: Schema.Unknown });
const Transcript = Schema.Struct({ items: Schema.Array(TranscriptRow) });

const RpcExit = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal("Success"), value: Schema.optionalKey(Schema.Unknown) }),
  Schema.Struct({ _tag: Schema.Literal("Failure"), cause: Schema.Array(Schema.Unknown) }),
]);

const RpcFrame = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal("Chunk"),
    requestId: Schema.Union([Schema.String, Schema.Number]),
    values: Schema.Array(Schema.Unknown),
  }),
  Schema.Struct({
    _tag: Schema.Literal("Exit"),
    requestId: Schema.Union([Schema.String, Schema.Number]),
    exit: RpcExit,
  }),
  Schema.Struct({ _tag: Schema.Literal("Defect"), defect: Schema.optionalKey(Schema.Unknown) }),
  Schema.Struct({ _tag: Schema.Literal("ClientProtocolError"), error: Schema.optionalKey(Schema.Unknown) }),
  Schema.Struct({ _tag: Schema.Literal("Pong") }),
]);
export type MarionCodeRpcFrame = typeof RpcFrame.Type;
export type MarionCodeRpcExit = typeof RpcExit.Type;

const RpcCauseEntry = Schema.Struct({
  _tag: Schema.String,
  error: Schema.optionalKey(Schema.Unknown),
  defect: Schema.optionalKey(Schema.Unknown),
});

const RpcErrorBody = Schema.Struct({
  _tag: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
});

const HttpErrorBody = Schema.Struct({
  _tag: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
});

const decodeProject = Schema.decodeUnknownOption(Project);
const decodeProjectSnapshot = Schema.decodeUnknownOption(ProjectSnapshot);
const decodeRun = Schema.decodeUnknownOption(Run);
const decodeMessage = Schema.decodeUnknownOption(Message);
const decodeTurnItem = Schema.decodeUnknownOption(TurnItem);
const decodeRuntimeRequest = Schema.decodeUnknownOption(RuntimeRequest);
const decodeProviderThread = Schema.decodeUnknownOption(ProviderThread);
const decodeRunAttempt = Schema.decodeUnknownOption(RunAttempt);
const decodeProviderTurn = Schema.decodeUnknownOption(ProviderTurn);
const decodeThread = Schema.decodeUnknownOption(Thread);
const decodeProjection = Schema.decodeUnknownOption(Projection);
const decodeLaunchResult = Schema.decodeUnknownOption(LaunchResult);
const decodeHostOptionsOutcome = Schema.decodeUnknownOption(HostOptionsOutcome);
const decodeTextDelta = Schema.decodeUnknownOption(TextDelta);
const decodeEnvelope = Schema.decodeUnknownOption(StreamEnvelope);
const decodeTranscript = Schema.decodeUnknownOption(Transcript);
const decodeFrame = Schema.decodeUnknownOption(RpcFrame);
const decodeCauseEntry = Schema.decodeUnknownOption(RpcCauseEntry);
const decodeErrorBody = Schema.decodeUnknownOption(RpcErrorBody);
const decodeHttpError = Schema.decodeUnknownOption(HttpErrorBody);

function decodeEach<A>(values: readonly unknown[] | undefined, decode: (value: unknown) => Option.Option<A>): A[] {
  return (values ?? []).flatMap((value) => Option.toArray(decode(value)));
}

interface MarionCodeThreadSnapshot {
  sequence: number;
  thread: MarionCodeThread;
  runs: readonly MarionCodeRun[];
  attempts: readonly MarionCodeRunAttempt[];
  messages: readonly MarionCodeMessage[];
  turnItems: readonly MarionCodeTurnItem[];
  runtimeRequests: readonly MarionCodeRuntimeRequest[];
  providerThreads: readonly MarionCodeProviderThread[];
  providerTurns: readonly MarionCodeProviderTurn[];
}

type MarionCodeThreadEvent =
  | ({ type: "text-delta" } & typeof TextDelta.Type)
  | { type: "run"; sequence: number; run: MarionCodeRun }
  | { type: "message"; sequence: number; runId: string | null; message: MarionCodeMessage }
  | { type: "turn-item"; sequence: number; item: MarionCodeTurnItem }
  | { type: "runtime-request"; sequence: number; runId: string | null; request: MarionCodeRuntimeRequest }
  | { type: "provider-thread"; sequence: number; providerThread: MarionCodeProviderThread }
  | { type: "provider-turn"; sequence: number; runId: string | null; turn: MarionCodeProviderTurn }
  | { type: "thread"; sequence: number; thread: MarionCodeThread }
  | { type: "other"; sequence: number | null; name: string };

export type MarionCodeStreamItem =
  | { kind: "snapshot"; snapshot: MarionCodeThreadSnapshot }
  | { kind: "event"; event: MarionCodeThreadEvent };

function snapshotOf(sequence: number, projection: unknown): MarionCodeThreadSnapshot | null {
  const decoded = Option.getOrNull(decodeProjection(projection));
  if (!decoded) return null;
  return {
    sequence,
    thread: decoded.thread,
    runs: decodeEach(decoded.runs, decodeRun),
    attempts: decodeEach(decoded.attempts, decodeRunAttempt),
    messages: decodeEach(decoded.messages, decodeMessage),
    turnItems: decodeEach(decoded.turnItems, decodeTurnItem),
    runtimeRequests: decodeEach(decoded.runtimeRequests, decodeRuntimeRequest),
    providerThreads: decodeEach(decoded.providerThreads, decodeProviderThread),
    providerTurns: decodeEach(decoded.providerTurns, decodeProviderTurn),
  };
}

function eventOf(sequence: number, event: { type: string; runId?: string; payload?: unknown }): MarionCodeThreadEvent {
  const runId = event.runId ?? null;
  const other: MarionCodeThreadEvent = { type: "other", sequence, name: event.type };
  switch (event.type) {
    case "run.created":
    case "run.updated": {
      const run = Option.getOrNull(decodeRun(event.payload));
      return run ? { type: "run", sequence, run } : other;
    }
    case "message.updated": {
      const message = Option.getOrNull(decodeMessage(event.payload));
      return message ? { type: "message", sequence, runId: message.runId ?? runId, message } : other;
    }
    case "turn-item.updated": {
      const item = Option.getOrNull(decodeTurnItem(event.payload));
      return item ? { type: "turn-item", sequence, item } : other;
    }
    case "runtime-request.updated": {
      const request = Option.getOrNull(decodeRuntimeRequest(event.payload));
      return request ? { type: "runtime-request", sequence, runId, request } : other;
    }
    case "provider-thread.updated": {
      const providerThread = Option.getOrNull(decodeProviderThread(event.payload));
      return providerThread ? { type: "provider-thread", sequence, providerThread } : other;
    }
    case "provider-turn.updated": {
      const turn = Option.getOrNull(decodeProviderTurn(event.payload));
      return turn ? { type: "provider-turn", sequence, runId, turn } : other;
    }
    case "thread.metadata-updated": {
      const thread = Option.getOrNull(decodeThread(event.payload));
      return thread ? { type: "thread", sequence, thread } : other;
    }
    default:
      return other;
  }
}

export function decodeStreamItem(value: unknown): MarionCodeStreamItem | null {
  const envelope = Option.getOrNull(decodeEnvelope(value));
  if (!envelope) return null;
  if (envelope.kind === "text-delta") {
    const delta = Option.getOrNull(decodeTextDelta(value));
    return delta ? { kind: "event", event: { type: "text-delta", ...delta } } : null;
  }
  if (envelope.kind === "snapshot") {
    const snapshot = snapshotOf(envelope.snapshotSequence ?? 0, envelope.projection);
    return snapshot ? { kind: "snapshot", snapshot } : null;
  }
  if (envelope.kind === "event" && envelope.event && envelope.sequence !== undefined)
    return { kind: "event", event: eventOf(envelope.sequence, envelope.event) };
  return { kind: "event", event: { type: "other", sequence: envelope.sequence ?? null, name: envelope.kind } };
}

export function decodeProjects(value: unknown): MarionCodeProject[] | null {
  const snapshot = Option.getOrNull(decodeProjectSnapshot(value));
  return snapshot ? decodeEach(snapshot.projects, decodeProject) : null;
}

export function decodeCreatedProject(value: unknown): MarionCodeProject | null {
  return Option.getOrNull(decodeProject(value));
}

export type MarionCodeUnusedOptions = readonly { readonly option: string; readonly reason: string }[];

export interface MarionCodeLaunchResult {
  threadId: string;
  snapshot: MarionCodeThreadSnapshot;
  notApplied: MarionCodeUnusedOptions;
}

export function decodeUnusedOptions(value: unknown): MarionCodeUnusedOptions {
  return Option.getOrNull(decodeHostOptionsOutcome(value))?.notApplied ?? [];
}

export function decodeLaunch(value: unknown): MarionCodeLaunchResult | null {
  const result = Option.getOrNull(decodeLaunchResult(value));
  if (!result) return null;
  const snapshot = snapshotOf(0, result.projection);
  return snapshot ? { threadId: result.threadId, snapshot, notApplied: result.hostOptions?.notApplied ?? [] } : null;
}

export function decodeTranscriptItems(value: unknown): MarionCodeTurnItem[] | null {
  const transcript = Option.getOrNull(decodeTranscript(value));
  return transcript
    ? decodeEach(
        transcript.items.map((row) => row.item),
        decodeTurnItem,
      )
    : null;
}

export function decodeRpcFrames(value: unknown): MarionCodeRpcFrame[] {
  return decodeEach(Array.isArray(value) ? value : [value], decodeFrame);
}

function errorText(value: unknown): string | null {
  if (typeof value === "string") return value;
  const body = Option.getOrNull(decodeErrorBody(value));
  if (!body) return null;
  const text = [body.message, body.detail].filter((part) => part !== undefined && part !== "").join(" ");
  return text || body._tag || null;
}

export function rpcFailureText(exit: MarionCodeRpcExit): string | null {
  if (exit._tag === "Success") return null;
  for (const raw of exit.cause) {
    const entry = Option.getOrNull(decodeCauseEntry(raw));
    if (!entry) continue;
    const text = entry._tag === "Fail" ? errorText(entry.error) : entry._tag === "Die" ? errorText(entry.defect) : null;
    if (text) return text;
    if (entry._tag === "Interrupt") return "The request was interrupted.";
  }
  return "Marion Code refused the request.";
}

export function httpFailureText(status: number, body: unknown): string {
  const decoded = Option.getOrNull(decodeHttpError(body));
  const detail = decoded?.message ?? decoded?.reason ?? decoded?.code ?? decoded?._tag;
  return detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`;
}
