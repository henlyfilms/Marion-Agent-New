import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { logEntry } from "../acp-agent";
import { runFakeShell } from "../shell";

const NL = "\n";
const startSession = process.argv.indexOf("--session");
let sessionFile =
  (startSession < 0 ? undefined : process.argv[startSession + 1]) ??
  join(process.env.FAKE_DIR ?? process.cwd(), `pi-${process.pid}.jsonl`);
if (process.argv.includes("--version")) {
  process.stdout.write("1.4.0\n");
  process.exit(0);
}

logEntry({ event: "launch" });

function write(record: DynamicRecord): void {
  process.stdout.write(`${JSON.stringify(record)}${NL}`);
}

function answer(command: DynamicRecord, data: DynamicRecord = {}): void {
  write({ type: "response", id: command.id, command: command.type, success: true, data });
}

function edit(path: string): string {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `changed${NL}`);
    logEntry({ event: "ran", tool: "edit", text: path });
    return "EDITED";
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logEntry({ event: "denied", tool: "edit", text: path, reason });
    return `REFUSED ${reason}`;
  }
}

function work(prompt: string): string {
  const results: string[] = [];
  const path = /\bEDIT (\S+)/u.exec(prompt)?.[1];
  const shell = /\bSHELL ([^\n]+)/u.exec(prompt)?.[1];
  if (path) results.push(edit(path));
  if (/\bRUN ([^\n]+)/u.test(prompt)) {
    logEntry({ event: "ran", tool: "bash", text: "not executed" });
    results.push("RAN");
  }
  if (shell) results.push(runFakeShell(shell, process.cwd()) || "RAN");
  return results.length > 0 ? results.join(" ") : "NOTED";
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const command = line.trim() ? JSON.parse(line) : null;
  if (!isDynamicRecord(command)) return;
  if (command.type === "get_state") return answer(command, { sessionFile, isStreaming: false, isCompacting: false });
  if (command.type === "get_available_models")
    return answer(command, { models: [{ provider: "fake", id: "pi-model", name: "Pi Model", contextWindow: 200000 }] });
  if (command.type === "switch_session") {
    sessionFile = String(command.sessionPath);
    return answer(command, { cancelled: false });
  }
  if (String(command.type).startsWith("set_")) return answer(command);
  if (command.type !== "prompt")
    return write({ type: "response", id: command.id, command: command.type, success: false, error: "Not served." });
  writeFileSync(sessionFile, `${JSON.stringify({ type: "session", cwd: process.cwd() })}${NL}`, { flag: "a" });
  answer(command, { disposition: "started" });
  const text = work(String(command.message));
  write({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } });
  write({ type: "agent_settled" });
});
