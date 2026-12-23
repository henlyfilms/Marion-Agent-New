import type { ExternalSessionStep } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import {
  isClaudeCompactionSummary,
  isClaudeInterruptMarker,
  isClaudeTaskNotification,
} from "../conversation-snapshots";
import { timeOf } from "./external-session-source";
import { jsonRecord, textOf } from "./session-files";
import { diffCounts, planItems, planState, questionsOf, TranscriptBuilder, toolLabel } from "./transcript-builder";

const PLAN_TOOL = "mcp__ccd_turn__update_plan";
const RECAP_TOOL = "mcp__ccd_turn__wrap_up";
const HIDDEN_TOOLS = new Set([
  "ToolSearch",
  "SubagentHandback",
  "ScheduleWakeup",
  "TaskGet",
  "TaskList",
  "mcp__ccd_session__mark_chapter",
]);
export const OWN_ENTRYPOINTS = /^marion/u;
const OWN_ORIGIN = "marion";
const NO_MODEL = "<synthetic>";
const HOST_BLOCK = /<(system-reminder|marion_[a-z_]+)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gu;

type StepShape = Pick<ExternalSessionStep, "kind" | "title"> & { detail?: string | null };

export class ClaudeTranscript {
  readonly builder = new TranscriptBuilder();
  readonly #helper: boolean;
  readonly #tasks = new Map<string, { text: string; state: ReturnType<typeof planState> }>();
  readonly #tools = new Map<string, string>();
  #model: string | null = null;

  constructor({ helper = false }: { helper?: boolean } = {}) {
    this.#helper = helper;
  }

  get model(): string | null {
    return this.#model;
  }

  add(line: string | DynamicRecord | null): void {
    const record = typeof line === "string" ? jsonRecord(line) : line;
    if (!record || (record.isSidechain === true && !this.#helper)) return;
    const entrypoint = textOf(record.entrypoint);
    this.builder.from(entrypoint !== null && OWN_ENTRYPOINTS.test(entrypoint) ? OWN_ORIGIN : entrypoint);
    const at = timeOf(record.timestamp);
    if (record.type === "system") {
      if (record.subtype === "compact_boundary" && isString(record.uuid))
        this.builder.notice(record.uuid, "compacted", null, at);
      return;
    }
    if (record.type === "attachment") {
      this.#attachment(record, at);
      return;
    }
    if (!isString(record.uuid) || !isDynamicRecord(record.message)) return;
    const { content } = record.message;
    const blocks = isString(content) ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
    const shown = blocks.filter(isDynamicRecord);
    if (record.type === "assistant") {
      const model = textOf(record.message.model);
      if (model !== null && model !== NO_MODEL) this.#model = model;
      this.#assistant(record, shown, at);
    }
    if (record.type === "user") this.#user(record, shown, at);
  }

  #assistant(record: DynamicRecord, blocks: readonly DynamicRecord[], at: number | null): void {
    blocks.forEach((block, index) => {
      const id = `${record.uuid}:${index}`;
      const text = textOf(block.text);
      const thought = textOf(block.thinking);
      if (block.type === "text" && text) {
        if (record.isApiErrorMessage === true) this.builder.notice(id, "error", text, at);
        else this.builder.assistant(id, text, at);
      }
      if (block.type === "thinking" && thought)
        this.builder.step(id, { kind: "thought", title: thought, output: thought, state: "done" }, at);
      if (block.type === "tool_use" && isString(block.name) && isString(block.id))
        this.#tool(block.id, block.name, isDynamicRecord(block.input) ? block.input : {}, at);
    });
  }

  #tool(id: string, name: string, input: DynamicRecord, at: number | null): void {
    this.#tools.set(id, name);
    if (HIDDEN_TOOLS.has(name)) return;
    if (name === PLAN_TOOL) {
      const items = planItems(input.items, ["content"]);
      if (items.length > 0) this.builder.plan(id, textOf(input.intro), items, at);
      else
        this.builder.changePlan({
          advance: input.advance === true,
          done: Array.isArray(input.done) ? input.done.map(Number).filter(Number.isInteger) : [],
          start: Number.isInteger(input.start) ? Number(input.start) : null,
        });
      return;
    }
    if (name === RECAP_TOOL) {
      const recap = textOf(input.recap);
      if (recap) this.builder.recap(id, recap, textOf(input.ask), at);
      return;
    }
    if (name === "TodoWrite") {
      this.builder.plan(id, null, planItems(input.todos, ["content"]), at);
      return;
    }
    if (name === "TaskCreate") {
      const text = textOf(input.subject);
      if (text) this.#tasks.set(id, { text, state: "pending" });
      this.builder.plan("tasks", null, [...this.#tasks.values()], at);
      return;
    }
    if (name === "TaskUpdate") {
      const task = this.#tasks.get(String(input.taskId));
      if (!task) return;
      if (input.status === "deleted") this.#tasks.delete(String(input.taskId));
      else if (input.status !== undefined) task.state = planState(input.status);
      task.text = textOf(input.subject) ?? task.text;
      this.builder.plan("tasks", null, [...this.#tasks.values()], at);
      return;
    }
    if (name === "AskUserQuestion") {
      this.builder.question(id, questionsOf(input.questions), at);
      return;
    }
    this.builder.step(id, claudeStep(name, input), at);
  }

  #user(record: DynamicRecord, blocks: readonly DynamicRecord[], at: number | null): void {
    for (const block of blocks) if (block.type === "tool_result") this.#result(record, block);
    const id = `${record.uuid}:text`;
    const origin = isDynamicRecord(record.origin) ? record.origin : {};
    const texts = blocks.flatMap((block) => (block.type === "text" && isString(block.text) ? [block.text] : []));
    if (this.#fromProgram(id, origin, texts.join("\n"), at)) return;
    if (record.isMeta === true || record.isCompactSummary === true) return;
    this.#person(id, texts, blocks.filter((block) => block.type === "image").length, at);
  }

  #attachment(record: DynamicRecord, at: number | null): void {
    const { attachment } = record;
    if (!isDynamicRecord(attachment) || attachment.type !== "queued_command") return;
    const id = `${textOf(attachment.source_uuid) ?? String(record.uuid)}:text`;
    if (this.builder.has(id)) return;
    const { prompt } = attachment;
    const blocks = isString(prompt) ? [{ type: "text", text: prompt }] : Array.isArray(prompt) ? prompt : [];
    const shown = blocks.filter(isDynamicRecord);
    const texts = shown.flatMap((block) => (isString(block.text) ? [block.text] : []));
    const origin = isDynamicRecord(attachment.origin) ? attachment.origin : {};
    if (this.#fromProgram(id, origin, texts.join("\n"), at) || attachment.isMeta === true) return;
    this.#person(id, texts, shown.filter((block) => block.type === "image").length, at);
  }

  #fromProgram(id: string, origin: DynamicRecord, text: string, at: number | null): boolean {
    if (origin.kind === "peer") {
      const report = textOf(origin.handbackReportText) ?? textOf(origin.body) ?? text;
      this.builder.report(id, textOf(origin.name), report, at);
      return true;
    }
    if (origin.kind !== "task-notification" && !isClaudeTaskNotification(text.trimStart())) return false;
    const summary = tagged(text, "summary");
    if (summary) this.builder.report(id, summary, tagged(text, "result") ?? "", at);
    return true;
  }

  #person(id: string, texts: readonly string[], images: number, at: number | null): void {
    const text = texts.join("\n").replace(HOST_BLOCK, "").trim();
    if (isClaudeCompactionSummary(text) || /^<local-command-/u.test(text)) return;
    if (isClaudeInterruptMarker(text)) {
      this.builder.notice(id, "interrupted", null, at);
      return;
    }
    const command = tagged(text, "command-name");
    this.builder.user(id, command ? `${command} ${tagged(text, "command-args") ?? ""}`.trim() : text, images, at);
  }

  #nameTask(toolUseId: string, taskId: string | null): void {
    if (taskId === null) return;
    const tasks = [...this.#tasks].map(([id, task]) => [id === toolUseId ? taskId : id, task] as const);
    this.#tasks.clear();
    for (const [id, task] of tasks) this.#tasks.set(id, task);
  }

  #result(record: DynamicRecord, block: DynamicRecord): void {
    if (!isString(block.tool_use_id)) return;
    const result = isDynamicRecord(record.toolUseResult) ? record.toolUseResult : {};
    const name = this.#tools.get(block.tool_use_id);
    if (name === "TaskCreate") {
      this.#nameTask(block.tool_use_id, createdTaskId(result, block));
      return;
    }
    if (name === "AskUserQuestion" && isDynamicRecord(result.answers)) {
      this.builder.answer(
        block.tool_use_id,
        new Map(Object.entries(result.answers).flatMap(([question, answer]) => [[question, answerText(answer)]])),
      );
      return;
    }
    const diff = patchText(result.structuredPatch);
    const counts = diff ? diffCounts(diff) : shellCounts(result.bashEditDiff);
    this.builder.finishStep(block.tool_use_id, {
      state: block.is_error === true ? "failed" : "done",
      output: block.is_error === true ? resultText(block.content) : (diff ?? resultText(block.content)),
      ...(counts ?? {}),
    });
  }
}

function createdTaskId(result: DynamicRecord, block: DynamicRecord): string | null {
  if (isDynamicRecord(result.task) && isString(result.task.id)) return result.task.id;
  return /^Task #(\d+) created/u.exec(resultText(block.content) ?? "")?.[1] ?? null;
}

function claudeStep(name: string, input: DynamicRecord): StepShape {
  const description = textOf(input.description);
  const path = textOf(input.file_path) ?? textOf(input.notebook_path) ?? textOf(input.path);
  switch (name) {
    case "Bash":
    case "Monitor": {
      const command = textOf(input.command);
      return { kind: "command", title: description ?? command ?? name, detail: command };
    }
    case "Read":
      return { kind: "read", title: path ?? name, detail: path };
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return { kind: "edit", title: path ?? name, detail: path };
    case "Write":
      return { kind: "write", title: path ?? name, detail: path };
    case "Grep":
    case "Glob":
      return { kind: "search", title: textOf(input.pattern) ?? name, detail: path };
    case "WebSearch":
      return { kind: "web", title: textOf(input.query) ?? name };
    case "WebFetch":
      return { kind: "web", title: textOf(input.url) ?? name, detail: textOf(input.prompt) };
    case "Agent":
    case "Task":
      return { kind: "agent", title: description ?? name, detail: textOf(input.prompt) };
    case "SendMessage":
      return {
        kind: "message",
        title: textOf(input.summary) ?? textOf(input.to) ?? name,
        detail: textOf(input.message) ?? textOf(input.content),
      };
    case "Skill":
      return { kind: "skill", title: textOf(input.skill) ?? name, detail: textOf(input.args) };
    default:
      return { kind: "tool", title: toolLabel(name), detail: inputText(input) };
  }
}

export function inputText(input: DynamicRecord): string | null {
  const entries = Object.entries(input).filter(([, value]) => value !== null && value !== "");
  if (entries.length === 0) return null;
  return entries.map(([name, value]) => `${name}: ${isString(value) ? value : JSON.stringify(value)}`).join("\n");
}

function answerText(answer: unknown): string {
  return isString(answer)
    ? answer
    : Array.isArray(answer)
      ? answer.filter(isString).join(", ")
      : JSON.stringify(answer);
}

function tagged(text: string, tag: string): string | null {
  return textOf(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "u").exec(text)?.[1])?.trim() ?? null;
}

function resultText(content: unknown): string | null {
  const text = isString(content)
    ? content
    : Array.isArray(content)
      ? content
          .filter(isDynamicRecord)
          .flatMap((part) => textOf(part.text) ?? [])
          .join("\n")
      : "";
  return textOf(text.replace(HOST_BLOCK, "").trim());
}

function patchText(patch: unknown): string | null {
  if (!Array.isArray(patch)) return null;
  const hunks = patch.filter(isDynamicRecord).map(({ lines }) => (Array.isArray(lines) ? lines.join("\n") : ""));
  return textOf(hunks.join("\n⋯\n"));
}

function shellCounts(diff: unknown): { added: number; removed: number } | null {
  if (!isDynamicRecord(diff) || !Array.isArray(diff.changedLines)) return null;
  const changed = diff.changedLines.filter(isDynamicRecord);
  if (changed.length === 0) return null;
  return {
    added: changed.reduce((total, line) => total + (Number(line.added) || 0), 0),
    removed: changed.reduce((total, line) => total + (Number(line.removed) || 0), 0),
  };
}
