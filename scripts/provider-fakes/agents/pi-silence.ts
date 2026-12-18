import { join } from "node:path";
import { createInterface } from "node:readline";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { logEntry } from "../acp-agent";

const NL = "\n";
const sessionFile = join(process.env.FAKE_DIR ?? process.cwd(), `pi-${process.pid}.jsonl`);

function write(record: DynamicRecord): void {
  process.stdout.write(`${JSON.stringify(record)}${NL}`);
}

function answer(command: DynamicRecord, data: DynamicRecord = {}): void {
  write({ type: "response", id: command.id, command: command.type, success: true, data });
}

function settle(): void {
  const message = { role: "assistant", content: [{ type: "text", text: "finished" }], stopReason: "stop" };
  write({ type: "message_end", message });
  write({ type: "agent_settled" });
}

const signals: Record<string, () => void> = {
  "tool-start": () =>
    write({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "train" } }),
  "tool-output": () => write({ type: "tool_execution_update", toolCallId: "t1", toolName: "bash" }),
  "tool-end": () =>
    write({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", result: { content: [] }, isError: false }),
  "compact-start": () => write({ type: "compaction_start" }),
  ask: () =>
    write({ type: "extension_ui_request", id: "q1", method: "select", title: "Which one?", options: ["A", "B"] }),
  done: settle,
};

createInterface({ input: process.stdin }).on("line", (line) => {
  const command = line.trim() ? JSON.parse(line) : null;
  if (!isDynamicRecord(command)) return;
  if (command.type === "get_state") return answer(command, { sessionFile, isStreaming: true, isCompacting: false });
  if (command.type === "extension_ui_response") return;
  if (command.type === "steer") {
    signals[String(command.message)]?.();
    return answer(command, { disposition: "queued" });
  }
  if (command.type === "abort") logEntry({ event: "abort" });
  answer(command, command.type === "prompt" ? { disposition: "started" } : {});
});
