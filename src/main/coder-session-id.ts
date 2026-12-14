import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import type { CoderProvider } from "../backend/agent/coder-relay-rules";
import { jsonLine } from "./coder-cli";

const PARTIAL_LINE_LIMIT = 4 * 1024 * 1024;
const SESSION_ID = /^[a-z0-9][a-z0-9_-]{0,255}$/iu;

export function coderSessionIdFromLine(provider: CoderProvider, value: unknown): string | null {
  if (!isDynamicRecord(value)) return null;
  const candidate =
    provider === "claude"
      ? value.session_id
      : provider === "codex" && value.type === "thread.started"
        ? value.thread_id
        : null;
  return isString(candidate) && SESSION_ID.test(candidate) ? candidate : null;
}

export function coderSessionWatcher(
  provider: CoderProvider,
  found: (sessionId: string) => void,
): (chunk: string) => void {
  let partial = "";
  let reported = false;
  return (chunk) => {
    if (reported) return;
    const lines = (partial + chunk).split("\n");
    partial = (lines.pop() ?? "").slice(-PARTIAL_LINE_LIMIT);
    for (const line of lines)
      for (const value of jsonLine(line)) {
        const sessionId = coderSessionIdFromLine(provider, value);
        if (sessionId === null) continue;
        reported = true;
        partial = "";
        found(sessionId);
        return;
      }
  };
}
