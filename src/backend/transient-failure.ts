import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { type CauseCode, classifyFailure } from "@marion/user-errors/failure-cause";

const TRANSIENT_CAUSES: ReadonlySet<CauseCode> = new Set([
  "conflict",
  "network",
  "provider_exited",
  "provider_internal_error",
  "provider_unavailable",
  "rate_limit",
  "stalled",
  "timeout",
]);
const TRANSIENT_CODES = /^(?:EAGAIN|EBUSY|EMFILE|ENFILE|SQLITE_BUSY|SQLITE_LOCKED)$/u;
const TRANSIENT_TEXT = /\b(?:queue is (?:busy|full)|database (?:table )?is (?:busy|locked)|temporarily)\b/iu;
const CAUSE_DEPTH = 5;

export function transientFailure(cause: unknown): boolean {
  let current: unknown = cause;
  for (let depth = 0; depth < CAUSE_DEPTH && current !== undefined && current !== null; depth += 1) {
    const kind = classifyFailure(current);
    if (kind !== "unknown") return TRANSIENT_CAUSES.has(kind);
    const record = isDynamicRecord(current) ? current : null;
    const message = typeof current === "string" ? current : record?.message;
    if (typeof record?.code === "string" && TRANSIENT_CODES.test(record.code)) return true;
    if (typeof message === "string" && TRANSIENT_TEXT.test(message)) return true;
    current = record?.cause;
  }
  return false;
}
