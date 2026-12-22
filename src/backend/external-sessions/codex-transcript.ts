import type { ExternalStepState } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { inputText } from "./claude-transcript";
import { timeOf } from "./external-session-source";
import { jsonRecord, textOf } from "./session-files";
import { diffCounts, planItems, type TranscriptBuilder, toolLabel } from "./transcript-builder";

const SHELL_WRAPPER = /^(?:\S*\/)?(?:bash|zsh|sh) -l?c (["'])([\s\S]*)\1$/u;

export function addCodexItem(builder: TranscriptBuilder, row: DynamicRecord): void {
  const id = textOf(row.item_id);
  const item = isString(row.item_json) ? jsonRecord(row.item_json) : null;
  if (!id || !item) return;
  builder.from(textOf(row.turn_id));
  const at = timeOf(row.created_at_ms);
  const state = stepState(item.status);
  switch (row.item_type) {
    case "userMessage": {
      const parts = Array.isArray(item.content) ? item.content.filter(isDynamicRecord) : [];
      const text = parts.flatMap((part) => textOf(part.text) ?? []).join("\n");
      builder.user(id, text.trim(), parts.filter((part) => /image/iu.test(String(part.type))).length, at);
      return;
    }
    case "agentMessage":
      builder.assistant(id, textOf(item.text) ?? "", at);
      return;
    case "reasoning": {
      const text = [item.summary, item.content].flatMap((parts) => partTexts(parts)).join("\n\n");
      if (text)
        builder.step(id, { kind: "thought", title: text.replace(/\*\*/gu, ""), output: text, state: "done" }, at);
      return;
    }
    case "commandExecution": {
      const command = (textOf(item.command) ?? "").replace(SHELL_WRAPPER, "$2");
      const output = textOf(item.aggregatedOutput);
      builder.step(id, { kind: "command", title: command, detail: command, output, state }, at);
      return;
    }
    case "fileChange":
      addFileChanges(builder, id, item, state, at);
      return;
    case "webSearch": {
      const action = isDynamicRecord(item.action) ? item.action : {};
      const title = textOf(item.query) ?? textOf(action.url) ?? "";
      builder.step(id, { kind: "web", title, detail: textOf(action.url), state: "done" }, at);
      return;
    }
    case "imageView":
      builder.step(id, { kind: "image", title: textOf(item.path) ?? "", detail: textOf(item.path), state: "done" }, at);
      return;
    case "imageGeneration": {
      const prompt = textOf(item.revisedPrompt);
      builder.step(id, { kind: "image", title: textOf(item.savedPath) ?? "", detail: prompt, state }, at);
      return;
    }
    case "mcpToolCall":
    case "dynamicToolCall": {
      const input = isDynamicRecord(item.arguments) ? item.arguments : {};
      const plan = item.tool === "update_plan" ? planItems(input.plan, ["step"]) : [];
      if (plan.length > 0) {
        builder.plan(id, textOf(input.explanation), plan, at);
        return;
      }
      const name = [textOf(item.server) ?? textOf(item.namespace), textOf(item.tool)].filter(isString).join("__");
      const result = isDynamicRecord(item.result) ? item.result : item;
      const failure = isDynamicRecord(item.error) ? textOf(item.error.message) : null;
      const output = failure ?? partTexts(result.content ?? result.contentItems).join("\n");
      builder.step(id, { kind: "tool", title: toolLabel(name), detail: inputText(input), output, state }, at);
      return;
    }
    case "collabAgentToolCall": {
      const prompt = textOf(item.prompt);
      if (prompt) builder.step(id, { kind: "agent", title: prompt, detail: prompt, state }, at);
      return;
    }
    case "contextCompaction":
      builder.notice(id, "compacted", null, at);
      return;
    case "error":
      builder.notice(id, "error", textOf(item.message), at);
      return;
  }
}

function addFileChanges(
  builder: TranscriptBuilder,
  id: string,
  item: DynamicRecord,
  state: ExternalStepState,
  at: number | null,
): void {
  const changes = Array.isArray(item.changes) ? item.changes.filter(isDynamicRecord) : [];
  changes.forEach((change, index) => {
    const path = textOf(change.path) ?? "";
    const added = isDynamicRecord(change.kind) && change.kind.type === "add";
    const diff = textOf(change.diff);
    const counts = diff === null ? {} : added ? { added: diff.split("\n").length, removed: 0 } : diffCounts(diff);
    const step = {
      kind: added ? ("write" as const) : ("edit" as const),
      title: path,
      detail: path,
      output: diff,
      state,
    };
    builder.step(`${id}:${index}`, { ...step, ...counts }, at);
  });
}

function stepState(status: unknown): ExternalStepState {
  if (status === "inProgress" || status === "in_progress") return "running";
  return status === "failed" || status === "declined" ? "failed" : "done";
}

function partTexts(parts: unknown): string[] {
  if (!Array.isArray(parts)) return [];
  return parts.flatMap((part) => (isString(part) ? part : isDynamicRecord(part) ? (textOf(part.text) ?? []) : []));
}
