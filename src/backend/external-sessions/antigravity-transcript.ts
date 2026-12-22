import type { ExternalSessionStep } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { inputText } from "./claude-transcript";
import { timeOf } from "./external-session-source";
import { jsonRecord, textOf } from "./session-files";
import { diffCounts, planItems, questionsOf, TranscriptBuilder, toolLabel } from "./transcript-builder";

const HIDDEN_TOOLS = new Set(["update_focus", "manage_task", "manage_subagents"]);
const RESULT_TIMES = /^(?:(?:Created|Completed) At: \S+\n)+/u;

type StepShape = Pick<ExternalSessionStep, "kind" | "title"> &
  Partial<Pick<ExternalSessionStep, "detail" | "output" | "added" | "removed">>;

export class AntigravityTranscript {
  readonly builder = new TranscriptBuilder();
  #waiting: string[] = [];

  add(line: string): void {
    const record = jsonRecord(line);
    if (!record) return;
    const id = String(record.step_index);
    const at = timeOf(record.created_at);
    const content = textOf(record.content);
    switch (record.type) {
      case "USER_INPUT": {
        const text = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/u.exec(content ?? "")?.[1] ?? content ?? "";
        this.#waiting = [];
        this.builder.user(id, text.trim(), 0, at);
        return;
      }
      case "PLANNER_RESPONSE":
        this.#response(id, record, at);
        return;
      case "ERROR_MESSAGE":
        this.builder.notice(id, "error", textOf(record.error) ?? content, at);
        return;
      case "GENERIC": {
        const step = this.#waiting.shift();
        if (step) this.builder.finishStep(step, { output: content?.replace(RESULT_TIMES, "") ?? null });
        return;
      }
    }
  }

  #response(id: string, record: DynamicRecord, at: number | null): void {
    const thought = textOf(record.thinking);
    if (thought)
      this.builder.step(
        `${id}:thought`,
        { kind: "thought", title: thought.replace(/\*\*/gu, ""), output: thought, state: "done" },
        at,
      );
    this.builder.assistant(id, textOf(record.content) ?? "", at);
    const calls = Array.isArray(record.tool_calls) ? record.tool_calls.filter(isDynamicRecord) : [];
    for (const step of this.#waiting) this.builder.finishStep(step, {});
    this.#waiting = calls.map((_call, index) => `${id}:${index}`);
    calls.forEach((call, index) => {
      const name = textOf(call.name) ?? "tool";
      const input = plainArguments(call.args);
      const key = `${id}:${index}`;
      if (HIDDEN_TOOLS.has(name)) return;
      if (name === "update_steps") this.builder.plan(key, null, planItems(input.steps, ["title"]), at);
      else if (name === "ask_question") this.builder.question(key, questionsOf(input.questions), at);
      else this.builder.step(key, antigravityStep(name, input), at);
    });
  }
}

function antigravityStep(name: string, input: DynamicRecord): StepShape {
  const text = (...names: string[]) => names.map((key) => textOf(input[key])).find((value) => value !== null) ?? null;
  const path = text("Path", "AbsolutePath", "TargetFile");
  switch (name) {
    case "run_command": {
      const command = text("CommandLine");
      return { kind: "command", title: text("toolSummary") ?? command ?? toolLabel(name), detail: command };
    }
    case "read_file":
    case "view_file":
      return { kind: "read", title: path ?? toolLabel(name), detail: path };
    case "edit_file": {
      const removed = text("Target");
      const added = text("Replacement");
      const diff = [...diffLines("-", removed), ...diffLines("+", added)].join("\n");
      return { kind: "edit", title: path ?? toolLabel(name), detail: path, output: diff, ...diffCounts(diff) };
    }
    case "write_file":
      return { kind: "write", title: path ?? toolLabel(name), detail: path };
    case "search_web":
      return { kind: "web", title: text("query", "Query") ?? toolLabel(name) };
    case "invoke_subagent":
      return { kind: "agent", title: text("Role") ?? toolLabel(name), detail: text("Prompt") };
    case "send_message":
      return { kind: "message", title: text("Recipient") ?? toolLabel(name), detail: text("Message") };
    case "generate_image":
      return { kind: "image", title: text("ImageName") ?? "", detail: text("Prompt") };
    case "call_mcp_tool":
      return {
        kind: "tool",
        title: toolLabel([text("ServerName"), text("ToolName")].filter(isString).join("__")),
        detail: text("Arguments") ?? inputText(input),
      };
    default:
      return { kind: "tool", title: text("toolSummary") ?? toolLabel(name), detail: inputText(input) };
  }
}

function diffLines(sign: "+" | "-", text: string | null): string[] {
  return text === null ? [] : text.split("\n").map((line) => sign + line);
}

function plainArguments(value: unknown): DynamicRecord {
  if (!isDynamicRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).map(([name, entry]) => [
      name,
      isString(entry) ? (jsonRecord(`{"value":${entry}}`)?.value ?? entry.replace(/^"|"$/gu, "")) : entry,
    ]),
  );
}
