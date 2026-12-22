import type { ExternalSession, ExternalSessionMessage } from "@marion/contracts/ipc";
import { EXTERNAL_MESSAGE_TEXT_LIMIT } from "@marion/contracts/ipc";
import type { OpenFiles } from "./open-session-files";

export type SourceSession = Omit<ExternalSession, "reply" | "replying"> & {
  nativeId: string;
  settings: { effort: string | null; permissionMode: string | null; home: string | null };
};

export interface SourceTranscript {
  messages: ExternalSessionMessage[];
  earlier: boolean;
}

export interface ExternalSessionSource {
  readonly available: () => Promise<boolean>;
  readonly list: (openFiles: OpenFiles) => Promise<SourceSession[]>;
  readonly read: (session: SourceSession, limit: number) => Promise<SourceTranscript>;
}

const TOOL_DETAIL_LIMIT = 240;

export function message(
  id: string,
  role: ExternalSessionMessage["role"],
  text: string,
  at: number | null,
): ExternalSessionMessage {
  return { id, role, text: text.slice(0, EXTERNAL_MESSAGE_TEXT_LIMIT), at };
}

export function toolLine(name: string, detail: string | null): string {
  const line = detail?.replace(/\s+/gu, " ").trim();
  return line ? `${name}: ${line}`.slice(0, TOOL_DETAIL_LIMIT) : name;
}

export function lastMessages(messages: ExternalSessionMessage[], limit: number, whole: boolean): SourceTranscript {
  const joined: ExternalSessionMessage[] = [];
  for (const entry of messages) {
    const last = joined.at(-1);
    if (entry.role !== "tool" || last?.role !== "tool") joined.push(entry);
    else if (last.text.length + entry.text.length < EXTERNAL_MESSAGE_TEXT_LIMIT)
      joined[joined.length - 1] = { ...last, text: `${last.text}\n${entry.text}` };
  }
  return { messages: joined.slice(-limit), earlier: !whole || joined.length > limit };
}

export function timeOf(value: unknown): number | null {
  const time = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) && time >= 0 ? Math.round(time) : null;
}
