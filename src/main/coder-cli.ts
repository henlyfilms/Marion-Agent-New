import { spawn } from "node:child_process";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import type { CoderEffort, CoderProvider } from "../backend/agent/coder-relay-rules";

const OUTPUT_LIMIT = 4 * 1024 * 1024;
const ERROR_TAIL = 2000;

export interface CoderCommandInput {
  provider: CoderProvider;
  model: string;
  effort: CoderEffort;
  prompt: string;
  resumeId: string | null;
}

export interface CoderCommand {
  program: string;
  args: string[];
}

export function coderCommand(input: CoderCommandInput): CoderCommand {
  switch (input.provider) {
    case "claude":
      return {
        program: "claude",
        args: [
          "-p",
          input.prompt,
          "--model",
          input.model,
          "--effort",
          input.effort,
          "--permission-mode",
          "auto",
          "--output-format",
          "json",
          ...(input.resumeId ? ["--resume", input.resumeId] : []),
        ],
      };
    case "codex":
      return {
        program: "codex",
        args: [
          "exec",
          ...(input.resumeId ? ["resume", input.resumeId] : []),
          "--json",
          "-m",
          input.model,
          "-c",
          `model_reasoning_effort="${input.effort}"`,
          "--sandbox",
          "workspace-write",
          "--skip-git-repo-check",
          input.prompt,
        ],
      };
    case "gemini":
      return {
        program: "gemini",
        args: ["-p", input.prompt, "-m", input.model, "--approval-mode", "auto_edit", "--output-format", "json"],
      };
  }
}

export interface CoderOutput {
  text: string;
  sessionId: string | null;
  error: string | null;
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
    const result = lines.findLast((line) => isDynamicRecord(line) && line.type === "result");
    if (!isDynamicRecord(result)) return { text: stdout.trim(), sessionId: null, error: null };
    const text = isString(result.result) ? result.result : "";
    const sessionId = isString(result.session_id) ? result.session_id : null;
    return { text, sessionId, error: result.is_error === true ? text || "Claude Code reported an error." : null };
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
    return { text: text || (lines.length === 0 ? stdout.trim() : ""), sessionId, error };
  }
  const result = lines.at(-1);
  if (!isDynamicRecord(result)) return { text: stdout.trim(), sessionId: null, error: null };
  const text = isString(result.response) ? result.response : "";
  const failure = isDynamicRecord(result.error) && isString(result.error.message) ? result.error.message : null;
  return { text, sessionId: isString(result.session_id) ? result.session_id : null, error: failure };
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
      let stdout = "";
      let stderr = "";
      const child = spawn(command.program, command.args, {
        cwd,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
        signal,
      });
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        if (stdout.length < OUTPUT_LIMIT) stdout += chunk;
      });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-ERROR_TAIL);
      });
      child.once("error", (error) => resume(Effect.fail(error)));
      child.once("close", (exitCode) => resume(Effect.succeed({ exitCode, stdout, stderr })));
    }),
};
