import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { parseStoredJson } from "../atomic-json-file";
import { isMissingFileError } from "../file-errors";
import type { BuilderHoldFailure } from "../mailbox-store";

const logger = createMarionLogger("builder-reply-holds");

export const BUILDER_REPLY_HOLDS_FILE = "builder-reply-holds.json";
const BUILDER_REPLY_HOLDS_VERSION = 1;

export interface BuilderReplyHold {
  readonly agentId: string;
  readonly requestId: string;
  readonly startTurnId: string;
  readonly threadId: string | null;
  readonly runs: Readonly<Record<string, BuilderHoldRun>>;
  readonly note?: string;
}

export type BuilderHoldRun =
  | { readonly state: "running" }
  | { readonly state: "reported"; readonly text: string }
  | { readonly state: "ended"; readonly reason: BuilderHoldFailure; readonly text?: string };

export type HeldAnswer =
  | { readonly kind: "result"; readonly text: string }
  | { readonly kind: "failure"; readonly reason: BuilderHoldFailure; readonly note: string | undefined };

const FAILURE_COUNT_TEXT: Readonly<Record<BuilderHoldFailure, string>> = {
  "builder-failed": "failed before it finished",
  "builder-stopped": "was stopped before it finished",
  "builder-lost": "stopped when Marion Agent restarted",
  "report-failed": "ended, but the teammate's turn that read its report ended without an answer",
};
const FAILURE_REASONS = ["builder-failed", "builder-stopped", "builder-lost", "report-failed"] as const;

function isHoldFailure(value: unknown): value is BuilderHoldFailure {
  return FAILURE_REASONS.some((reason) => reason === value);
}

export function heldAnswer(hold: BuilderReplyHold): HeldAnswer {
  const runs = Object.values(hold.runs);
  const texts = runs.flatMap((run) => (run.state !== "running" && run.text?.trim() ? [run.text.trim()] : []));
  const reasons = runs.flatMap((run) => (run.state === "ended" ? [run.reason] : []));
  const [first = "report-failed"] = reasons;
  if (texts.length === 0 && (reasons.length === 0 || runs.length === 1))
    return { kind: "failure", reason: first, note: hold.note };
  if (reasons.length === 0) return { kind: "result", text: texts.join("\n\n").slice(0, INPUT_LIMITS.messageText) };
  const counts = FAILURE_REASONS.flatMap((reason) => {
    const count = reasons.filter((candidate) => candidate === reason).length;
    return count === 0 ? [] : [`- ${count} ${FAILURE_COUNT_TEXT[reason]}.`];
  });
  const warning = [
    ...(texts.length === 0 ? ["Status: blocked"] : []),
    `Marion Agent note, not written by this teammate: ${reasons.length} of ${runs.length} Builders for this request did not finish.`,
    ...counts,
    "Check what these Builders already changed before you use this answer. Send the request again if you still need the rest.",
  ].join("\n");
  const written = [...(hold.note?.trim() ? [hold.note.trim()] : []), ...texts].join("\n\n");
  const kept = written.slice(0, INPUT_LIMITS.messageText - warning.length - 2);
  return { kind: "result", text: [...(kept ? [kept] : []), warning].join("\n\n") };
}

interface StoredHolds {
  version: number;
  holds: BuilderReplyHold[];
}

function decodeRun(value: unknown): BuilderHoldRun | null {
  if (!isDynamicRecord(value)) return null;
  if (value.state === "running") return { state: "running" };
  if (value.state === "reported" && isString(value.text)) return { state: "reported", text: value.text };
  if (value.state === "ended" && isHoldFailure(value.reason))
    return { state: "ended", reason: value.reason, ...(isString(value.text) ? { text: value.text } : {}) };
  return null;
}

function decodeHold(value: unknown): BuilderReplyHold | null {
  if (!isDynamicRecord(value) || !isString(value.agentId) || !isString(value.requestId)) return null;
  if (!isString(value.startTurnId) || !isDynamicRecord(value.runs)) return null;
  const runs: Record<string, BuilderHoldRun> = {};
  for (const [runId, run] of Object.entries(value.runs)) {
    const decoded = decodeRun(run);
    if (!decoded) return null;
    runs[runId] = decoded;
  }
  return {
    agentId: value.agentId,
    requestId: value.requestId,
    startTurnId: value.startTurnId,
    threadId: isString(value.threadId) ? value.threadId : null,
    runs,
    ...(isString(value.note) ? { note: value.note } : {}),
  };
}

function decodeStored(value: unknown): StoredHolds {
  if (!isDynamicRecord(value) || typeof value.version !== "number" || !Array.isArray(value.holds))
    throw new Error("The Builder reply holds file has an unknown shape.");
  return {
    version: value.version,
    holds: value.holds.flatMap((hold) => {
      const decoded = decodeHold(hold);
      return decoded ? [decoded] : [];
    }),
  };
}

export class BuilderReplyHolds {
  readonly #path: string;
  #holds: BuilderReplyHold[] | null = null;
  #newerVersion = false;

  constructor(path: string) {
    this.#path = path;
  }

  holdsRequest(agentId: string, requestId: string): boolean {
    return this.#load().some((hold) => hold.agentId === agentId && hold.requestId === requestId);
  }

  hasRun(agentId: string, runId: string): boolean {
    return this.#load().some((hold) => hold.agentId === agentId && runId in hold.runs);
  }

  hold(
    agentId: string,
    requestId: string,
    startTurnId: string,
    started: readonly string[] | Readonly<Record<string, BuilderHoldRun>>,
    threadId: string | null,
    note?: string,
  ): void {
    const runs: Readonly<Record<string, BuilderHoldRun>> = Array.isArray(started)
      ? Object.fromEntries(started.map((runId) => [runId, { state: "running" }]))
      : { ...started };
    if (Object.keys(runs).length === 0 || this.holdsRequest(agentId, requestId)) return;
    this.#save([
      ...this.#load(),
      { agentId, requestId, startTurnId, threadId, runs, ...(note === undefined ? {} : { note }) },
    ]);
  }

  reported(agentId: string, runId: string, text: string, started: Readonly<Record<string, BuilderHoldRun>> = {}): void {
    const continues = Object.keys(started).length > 0;
    this.#changeRun(agentId, runId, (hold, run) => {
      const reported = continues ? "" : text;
      return {
        ...hold,
        runs: {
          ...hold.runs,
          [runId]: run.state === "ended" ? { ...run, text: reported } : { state: "reported", text: reported },
          ...started,
        },
        ...(continues ? { note: text } : {}),
      };
    });
  }

  ended(agentId: string, runId: string, reason: BuilderHoldFailure): void {
    this.#changeRun(agentId, runId, (hold, run) =>
      run.state === "running" ? { ...hold, runs: { ...hold.runs, [runId]: { state: "ended", reason } } } : hold,
    );
  }

  ready(agentId?: string): BuilderReplyHold[] {
    return this.#load().filter(
      (hold) =>
        (agentId === undefined || hold.agentId === agentId) &&
        Object.values(hold.runs).every((run) => run.state !== "running"),
    );
  }

  sent(agentId: string, requestId: string): void {
    const kept = this.#load().filter((hold) => hold.agentId !== agentId || hold.requestId !== requestId);
    if (kept.length !== this.#load().length) this.#save(kept);
  }

  forgetAgent(agentId: string): void {
    const kept = this.#load().filter((hold) => hold.agentId !== agentId);
    if (kept.length !== this.#load().length) this.#save(kept);
  }

  list(): readonly BuilderReplyHold[] {
    return this.#load();
  }

  #changeRun(
    agentId: string,
    runId: string,
    change: (hold: BuilderReplyHold, run: BuilderHoldRun) => BuilderReplyHold,
  ): void {
    const current = this.#load();
    const next = current.map((hold) => {
      const run = hold.agentId === agentId ? hold.runs[runId] : undefined;
      return run ? change(hold, run) : hold;
    });
    if (next.some((hold, index) => hold !== current[index])) this.#save(next);
  }

  #load(): BuilderReplyHold[] {
    if (this.#holds) return this.#holds;
    this.#holds = this.#read();
    return this.#holds;
  }

  #read(): BuilderReplyHold[] {
    let text: string;
    try {
      text = readFileSync(this.#path, "utf8");
    } catch (error) {
      if (!isMissingFileError(error)) logger.warn("Could not read the Builder reply holds.", { error });
      return [];
    }
    try {
      const stored = parseStoredJson(this.#path, text, decodeStored);
      if (stored.version > BUILDER_REPLY_HOLDS_VERSION) {
        this.#newerVersion = true;
        logger.warn("A newer version wrote the Builder reply holds. The file stays unchanged.");
        return [];
      }
      return stored.holds;
    } catch (error) {
      logger.warn("The Builder reply holds file is damaged. Held teammate answers are sent at once.", { error });
      return [];
    }
  }

  #save(holds: BuilderReplyHold[]): void {
    this.#holds = holds;
    if (this.#newerVersion) {
      logger.warn("A newer version wrote the Builder reply holds. The change is kept only until Marion Agent quits.");
      return;
    }
    const temporary = `${this.#path}.${randomUUID()}.tmp`;
    try {
      mkdirSync(dirname(this.#path), { recursive: true });
      writeFileSync(
        temporary,
        `${JSON.stringify({ version: BUILDER_REPLY_HOLDS_VERSION, holds } satisfies StoredHolds)}\n`,
        { mode: 0o600 },
      );
      renameSync(temporary, this.#path);
    } catch (error) {
      rmSync(temporary, { force: true });
      logger.error("Could not save the Builder reply holds. A held answer can be lost at the next restart.", {
        error,
      });
      throw new Error("Could not save the Builder reply holds.", { cause: error });
    }
  }
}
