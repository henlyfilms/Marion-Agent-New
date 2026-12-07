import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { Effect, Option, Schema } from "effect";
import { type BuilderSkill, builderInstructions } from "../backend/agent/builder-skills";
import { coderActivityFromLines } from "../backend/agent/coder-activity";
import type { CoderEffort, CoderProvider } from "../backend/agent/coder-relay-rules";
import {
  HEADLESS_CLAUDE_ENVIRONMENT,
  headlessCodexArgs,
  headlessGeminiPrompt,
  type UnfinishedSubagent,
  unfinishedSubagents,
} from "../backend/agent/coder-subagent-guard";
import { coderUsageFromLines } from "../backend/agent/coder-usage-meter";
import type { CoderRunUsage } from "../backend/agent/personal-tools";
import { agentLaunchPath } from "../backend/cli";
import { endProcessGroup } from "./process-group";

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
  builderSkills?: readonly BuilderSkill[] | undefined;
}

export interface CoderCommand {
  program: string;
  args: string[];
  environment: Readonly<Record<string, string>>;
}

function coderArgs(input: CoderCommandInput): string[] {
  const instructions = builderInstructions(input.builderSkills);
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
        "--append-system-prompt",
        instructions,
        ...(input.addDirs ?? []).flatMap((dir) => ["--add-dir", dir]),
        ...(input.mcpConfigFile ? ["--mcp-config", input.mcpConfigFile] : []),
        ...(input.resumeId ? ["--resume", input.resumeId] : []),
      ];
    case "codex":
      return [
        "exec",
        "--json",
        "-m",
        input.model,
        "-c",
        `model_reasoning_effort="${input.effort}"`,
        ...headlessCodexArgs(instructions),
        ...(input.fullAccess ? ["--dangerously-bypass-approvals-and-sandbox"] : ["--sandbox", "workspace-write"]),
        "--skip-git-repo-check",
        ...(input.resumeId ? ["resume", input.resumeId] : []),
        input.prompt,
      ];
    case "gemini":
      return [
        "-p",
        headlessGeminiPrompt(input.prompt, instructions),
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
  const guard = input.provider === "claude" ? HEADLESS_CLAUDE_ENVIRONMENT : {};
  return { program: input.provider, args: coderArgs(input), environment: { ...input.environment, ...guard } };
}

export interface CoderOutput {
  text: string;
  sessionId: string | null;
  error: string | null;
  usage: CoderRunUsage | null;
  unfinishedSubagents?: UnfinishedSubagent[];
}

const ClaudeResultLine = Schema.Struct({
  type: Schema.Literal("result"),
  result: Schema.optionalKey(Schema.String),
  session_id: Schema.optionalKey(Schema.String),
  is_error: Schema.optionalKey(Schema.Boolean),
});

const decodeClaudeResult = Schema.decodeUnknownOption(ClaudeResultLine);

function usageOf(provider: CoderProvider, model: string | null, lines: readonly unknown[]): CoderRunUsage | null {
  const reading = coderUsageFromLines(provider, model, lines);
  const activity = coderActivityFromLines(provider, lines);
  const shown = activity.length > 0 ? { activity } : {};
  if (reading) return { model: reading.model, context: reading.context, usage: reading.usage, ...shown };
  return activity.length > 0 ? { model: null, context: null, usage: null, activity } : null;
}

export function jsonLine(line: string): unknown[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return [];
  try {
    return [JSON.parse(trimmed)];
  } catch {
    return [];
  }
}

function jsonLines(stdout: string): unknown[] {
  return stdout.split("\n").flatMap(jsonLine);
}

export function parseCoderOutput(provider: CoderProvider, stdout: string, model: string | null = null): CoderOutput {
  const lines = provider === "gemini" ? jsonLine(stdout) : jsonLines(stdout);
  if (provider === "claude") {
    const result = lines
      .map((line) => decodeClaudeResult(line))
      .flatMap(Option.toArray)
      .at(-1);
    const unfinished = unfinishedSubagents(provider, lines);
    const subagents = unfinished.length > 0 ? { unfinishedSubagents: unfinished } : {};
    if (!result)
      return {
        text: lines.length > 0 ? "" : stdout.trim(),
        sessionId: null,
        error: null,
        usage: usageOf(provider, model, lines),
        ...subagents,
      };
    const text = result.result ?? "";
    return {
      text,
      sessionId: result.session_id ?? null,
      error: result.is_error === true ? text || "Claude Code reported an error." : null,
      usage: usageOf(provider, model, lines),
      ...subagents,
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
      if (line.type !== "error" && line.type !== "turn.failed") continue;
      if (isString(line.message)) error = line.message;
      else if (isDynamicRecord(line.error) && isString(line.error.message)) error = line.error.message;
    }
    const unfinished = unfinishedSubagents(provider, lines);
    return {
      text: text || (lines.length === 0 ? stdout.trim() : ""),
      sessionId,
      error,
      usage: usageOf(provider, model, lines),
      ...(unfinished.length > 0 ? { unfinishedSubagents: unfinished } : {}),
    };
  }
  const geminiLines = lines.length > 0 ? lines : jsonLines(stdout);
  const result = geminiLines.at(-1);
  if (!isDynamicRecord(result)) return { text: stdout.trim(), sessionId: null, error: null, usage: null };
  const text = isString(result.response) ? result.response : "";
  const failure = isDynamicRecord(result.error) && isString(result.error.message) ? result.error.message : null;
  return {
    text,
    sessionId: isString(result.session_id) ? result.session_id : null,
    error: failure,
    usage: usageOf(provider, null, geminiLines),
  };
}

export interface CoderProcessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export interface CoderProcessRunner {
  run(
    command: CoderCommand,
    cwd: string,
    signal: AbortSignal,
    onStdout?: (chunk: string) => void,
  ): Effect.Effect<CoderProcessResult, Error>;
}

export const spawnCoderProcess: CoderProcessRunner = {
  run: (command, cwd, signal, onStdout) =>
    Effect.gen(function* () {
      const loginPath = yield* agentLaunchPath();
      const paths = [
        ...(command.environment.PATH ?? "").split(delimiter),
        ...(loginPath ?? "").split(delimiter),
        join(homedir(), ".local", "bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
      ];
      const PATH = [...new Set(paths.filter(isAbsolute))].join(delimiter);
      return yield* runCoderChild(command, cwd, signal, PATH, onStdout);
    }),
};

function runCoderChild(
  command: CoderCommand,
  cwd: string,
  signal: AbortSignal,
  PATH: string,
  onStdout?: (chunk: string) => void,
): Effect.Effect<CoderProcessResult, Error> {
  return Effect.callback<CoderProcessResult, Error>((resume) => {
    let head = "";
    let tail = "";
    let stderr = "";
    let settled = false;
    let groupEnded = false;
    const child = spawn(command.program, command.args, {
      cwd,
      env: { ...process.env, ...command.environment, PATH },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const endGroup = () => {
      if (groupEnded) return;
      groupEnded = true;
      endProcessGroup(child);
    };
    const abort = () => endGroup();
    const settle = (effect: Effect.Effect<CoderProcessResult, Error>) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      resume(effect);
    };
    if (signal.aborted) endGroup();
    else signal.addEventListener("abort", abort, { once: true });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      onStdout?.(chunk);
      if (head.length < OUTPUT_HEAD_LIMIT) head += chunk;
      else tail = (tail + chunk).slice(-OUTPUT_TAIL_LIMIT);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-ERROR_TAIL);
    });
    child.once("exit", endGroup);
    child.once("error", (error) => {
      endGroup();
      settle(Effect.fail(error));
    });
    child.once("close", (exitCode) =>
      settle(
        signal.aborted
          ? Effect.fail(new Error(sourceText("error.agent.coderRunStopped")))
          : Effect.succeed({ exitCode, stdout: tail ? `${head}\n${tail}` : head, stderr }),
      ),
    );
    return Effect.sync(() => {
      signal.removeEventListener("abort", abort);
      endGroup();
    });
  });
}
