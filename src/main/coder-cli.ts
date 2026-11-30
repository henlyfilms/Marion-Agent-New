import { spawn } from "node:child_process";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { Effect, Option, Schema } from "effect";
import type { CoderEffort, CoderProvider } from "../backend/agent/coder-relay-rules";
import type { CoderRunUsage } from "../backend/agent/personal-tools";

const OUTPUT_HEAD_LIMIT = 2 * 1024 * 1024;
const OUTPUT_TAIL_LIMIT = 2 * 1024 * 1024;
const ERROR_TAIL = 2000;

export interface CoderCommandInput {
  provider: CoderProvider;
  model: string;
  effort: CoderEffort;
  prompt: string;
  resumeId: string | null;
  mcpConfigFile?: string | null | undefined;
  addDirs?: readonly string[] | undefined;
  fullAccess?: boolean | undefined;
  environment?: Readonly<Record<string, string>> | undefined;
}

export interface CoderCommand {
  program: string;
  args: string[];
  environment: Readonly<Record<string, string>>;
}

function coderArgs(input: CoderCommandInput): string[] {
  switch (input.provider) {
    case "claude":
      return [
        "-p",
        input.prompt,
        "--model",
        input.model,
        "--effort",
        input.effort,
        "--permission-mode",
        input.fullAccess ? "bypassPermissions" : "auto",
        ...(input.fullAccess ? ["--dangerously-skip-permissions"] : []),
        "--output-format",
        "stream-json",
        "--verbose",
        ...(input.addDirs ?? []).flatMap((dir) => ["--add-dir", dir]),
        ...(input.mcpConfigFile ? ["--mcp-config", input.mcpConfigFile] : []),
        ...(input.resumeId ? ["--resume", input.resumeId] : []),
      ];
    case "codex":
      return [
        "exec",
        ...(input.resumeId ? ["resume", input.resumeId] : []),
        "--json",
        "-m",
        input.model,
        "-c",
        `model_reasoning_effort="${input.effort}"`,
        ...(input.fullAccess ? ["--dangerously-bypass-approvals-and-sandbox"] : ["--sandbox", "workspace-write"]),
        "--skip-git-repo-check",
        input.prompt,
      ];
    case "gemini":
      return [
        "-p",
        input.prompt,
        "-m",
        input.model,
        "--approval-mode",
        input.fullAccess ? "yolo" : "auto_edit",
        "--output-format",
        "json",
      ];
  }
}

export function coderCommand(input: CoderCommandInput): CoderCommand {
  return { program: input.provider, args: coderArgs(input), environment: { ...input.environment } };
}

export interface CoderOutput {
  text: string;
  sessionId: string | null;
  error: string | null;
  usage: CoderRunUsage | null;
}

const ClaudeTokenUsage = Schema.Struct({
  input_tokens: Schema.optionalKey(Schema.Number),
  output_tokens: Schema.optionalKey(Schema.Number),
  cache_read_input_tokens: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  cache_creation_input_tokens: Schema.optionalKey(Schema.NullOr(Schema.Number)),
});

const ClaudeInitLine = Schema.Struct({
  type: Schema.Literal("system"),
  subtype: Schema.Literal("init"),
  model: Schema.optionalKey(Schema.String),
});

const ClaudeAssistantLine = Schema.Struct({
  type: Schema.Literal("assistant"),
  parent_tool_use_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  message: Schema.Struct({
    model: Schema.optionalKey(Schema.String),
    usage: Schema.optionalKey(ClaudeTokenUsage),
  }),
});

const ClaudeModelUsage = Schema.Struct({
  inputTokens: Schema.optionalKey(Schema.Number),
  outputTokens: Schema.optionalKey(Schema.Number),
  cacheReadInputTokens: Schema.optionalKey(Schema.Number),
  cacheCreationInputTokens: Schema.optionalKey(Schema.Number),
  contextWindow: Schema.optionalKey(Schema.Number),
  costUSD: Schema.optionalKey(Schema.Number),
});

const ClaudeResultLine = Schema.Struct({
  type: Schema.Literal("result"),
  result: Schema.optionalKey(Schema.String),
  session_id: Schema.optionalKey(Schema.String),
  is_error: Schema.optionalKey(Schema.Boolean),
  modelUsage: Schema.optionalKey(Schema.Record(Schema.String, ClaudeModelUsage)),
});

const GeminiStats = Schema.Struct({
  stats: Schema.Struct({ models: Schema.Record(Schema.String, Schema.Unknown) }),
});

const decodeClaudeInit = Schema.decodeUnknownOption(ClaudeInitLine);
const decodeClaudeAssistant = Schema.decodeUnknownOption(ClaudeAssistantLine);
const decodeClaudeResult = Schema.decodeUnknownOption(ClaudeResultLine);
const decodeGeminiStats = Schema.decodeUnknownOption(GeminiStats);

type ClaudeModelUsageEntry = typeof ClaudeModelUsage.Type;

function tokenCount(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function mainClaudeModel(
  initModel: string | null,
  modelUsage: Readonly<Record<string, ClaudeModelUsageEntry>>,
): { model: string; usage: ClaudeModelUsageEntry | undefined } | null {
  const entries = Object.entries(modelUsage);
  const matching = initModel === null ? undefined : entries.find(([model]) => model.startsWith(initModel));
  if (initModel !== null) return { model: initModel, usage: matching?.[1] };
  const [first] = entries.toSorted(([, left], [, right]) => (right.costUSD ?? 0) - (left.costUSD ?? 0));
  return first ? { model: first[0], usage: first[1] } : null;
}

function claudeUsage(lines: readonly unknown[], modelUsage: Readonly<Record<string, ClaudeModelUsageEntry>>) {
  const initModel =
    lines
      .map((line) => decodeClaudeInit(line))
      .flatMap(Option.toArray)
      .at(-1)?.model ?? null;
  const main = mainClaudeModel(initModel, modelUsage);
  if (!main) return null;
  const lastCall = lines
    .map((line) => decodeClaudeAssistant(line))
    .flatMap(Option.toArray)
    .findLast(
      (line) =>
        (line.parent_tool_use_id ?? null) === null &&
        line.message.usage !== undefined &&
        (line.message.model === undefined || line.message.model.startsWith(main.model)),
    )?.message.usage;
  const window = tokenCount(main.usage?.contextWindow);
  const used = lastCall
    ? tokenCount(lastCall.input_tokens) +
      tokenCount(lastCall.cache_read_input_tokens) +
      tokenCount(lastCall.cache_creation_input_tokens) +
      tokenCount(lastCall.output_tokens)
    : 0;
  return {
    model: main.model,
    context: window > 0 && used > 0 ? { used: Math.min(used, window), window } : null,
  };
}

function jsonLines(stdout: string): unknown[] {
  return stdout.split("\n").flatMap((line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return [];
    try {
      return [JSON.parse(trimmed)];
    } catch {
      return [];
    }
  });
}

export function parseCoderOutput(provider: CoderProvider, stdout: string): CoderOutput {
  const lines = jsonLines(stdout);
  if (provider === "claude") {
    const result = lines
      .map((line) => decodeClaudeResult(line))
      .flatMap(Option.toArray)
      .at(-1);
    if (!result) return { text: lines.length > 0 ? "" : stdout.trim(), sessionId: null, error: null, usage: null };
    const text = result.result ?? "";
    return {
      text,
      sessionId: result.session_id ?? null,
      error: result.is_error === true ? text || "Claude Code reported an error." : null,
      usage: claudeUsage(lines, result.modelUsage ?? {}),
    };
  }
  if (provider === "codex") {
    let sessionId: string | null = null;
    let text = "";
    let error: string | null = null;
    for (const line of lines) {
      if (!isDynamicRecord(line)) continue;
      if (line.type === "thread.started" && isString(line.thread_id)) sessionId = line.thread_id;
      const item = line.item;
      if (
        line.type === "item.completed" &&
        isDynamicRecord(item) &&
        item.type === "agent_message" &&
        isString(item.text)
      )
        text = item.text;
      if ((line.type === "error" || line.type === "turn.failed") && isString(line.message)) error = line.message;
    }
    return { text: text || (lines.length === 0 ? stdout.trim() : ""), sessionId, error, usage: null };
  }
  const result = lines.at(-1);
  if (!isDynamicRecord(result)) return { text: stdout.trim(), sessionId: null, error: null, usage: null };
  const text = isString(result.response) ? result.response : "";
  const failure = isDynamicRecord(result.error) && isString(result.error.message) ? result.error.message : null;
  const geminiModel = Option.match(decodeGeminiStats(result), {
    onNone: () => null,
    onSome: (stats) => Object.keys(stats.stats.models).at(0) ?? null,
  });
  return {
    text,
    sessionId: isString(result.session_id) ? result.session_id : null,
    error: failure,
    usage: geminiModel === null ? null : { model: geminiModel, context: null },
  };
}

export interface CoderProcessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export interface CoderProcessRunner {
  run(command: CoderCommand, cwd: string, signal: AbortSignal): Effect.Effect<CoderProcessResult, Error>;
}

export const spawnCoderProcess: CoderProcessRunner = {
  run: (command, cwd, signal) =>
    Effect.callback<CoderProcessResult, Error>((resume) => {
      let head = "";
      let tail = "";
      let stderr = "";
      const child = spawn(command.program, command.args, {
        cwd,
        env: { ...process.env, ...command.environment },
        stdio: ["ignore", "pipe", "pipe"],
        signal,
      });
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        if (head.length < OUTPUT_HEAD_LIMIT) head += chunk;
        else tail = (tail + chunk).slice(-OUTPUT_TAIL_LIMIT);
      });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-ERROR_TAIL);
      });
      child.once("error", (error) => resume(Effect.fail(error)));
      child.once("close", (exitCode) =>
        resume(Effect.succeed({ exitCode, stdout: tail ? `${head}\n${tail}` : head, stderr })),
      );
    }),
};
