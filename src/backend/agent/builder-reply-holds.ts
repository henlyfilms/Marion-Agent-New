import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { parseStoredJson } from "../atomic-json-file";
import { isMissingFileError } from "../file-errors";

const logger = createMarionLogger("builder-reply-holds");

export const BUILDER_REPLY_HOLDS_FILE = "builder-reply-holds.json";
const BUILDER_REPLY_HOLDS_VERSION = 1;

export interface BuilderReplyHold {
  readonly agentId: string;
  readonly requestId: string;
  readonly startTurnId: string;
  readonly threadId: string | null;
  readonly runs: Readonly<Record<string, BuilderHoldRun>>;
}

export type BuilderHoldRun = { readonly state: "running" } | { readonly state: "reported"; readonly text: string };

export type BuilderHoldOutcome =
  | { readonly kind: "waits" }
  | { readonly kind: "answer"; readonly hold: BuilderReplyHold; readonly text: string };

interface StoredHolds {
  version: number;
  holds: BuilderReplyHold[];
}

function decodeRun(value: unknown): BuilderHoldRun | null {
  if (!isDynamicRecord(value)) return null;
  if (value.state === "running") return { state: "running" };
  if (value.state === "reported" && isString(value.text)) return { state: "reported", text: value.text };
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
    runIds: readonly string[],
    threadId: string | null,
  ): void {
    if (runIds.length === 0 || this.holdsRequest(agentId, requestId)) return;
    const runs = Object.fromEntries(runIds.map((runId) => [runId, { state: "running" as const }]));
    this.#save([...this.#load(), { agentId, requestId, startTurnId, threadId, runs }]);
  }

  reported(agentId: string, runId: string, text: string): BuilderHoldOutcome[] {
    const outcomes: BuilderHoldOutcome[] = [];
    const kept: BuilderReplyHold[] = [];
    let changed = false;
    for (const hold of this.#load()) {
      if (hold.agentId !== agentId || !(runId in hold.runs)) {
        kept.push(hold);
        continue;
      }
      changed = true;
      const runs = { ...hold.runs, [runId]: { state: "reported" as const, text } };
      const texts = Object.values(runs).flatMap((run) => (run.state === "reported" ? [run.text] : []));
      if (texts.length < Object.keys(runs).length) {
        kept.push({ ...hold, runs });
        outcomes.push({ kind: "waits" });
      } else outcomes.push({ kind: "answer", hold: { ...hold, runs }, text: texts.join("\n\n") });
    }
    if (changed) this.#save(kept);
    return outcomes;
  }

  release(agentId: string, runId: string): BuilderReplyHold[] {
    const released = this.#load().filter((hold) => hold.agentId === agentId && runId in hold.runs);
    if (released.length > 0) this.#save(this.#load().filter((hold) => !released.includes(hold)));
    return released;
  }

  forgetAgent(agentId: string): void {
    const kept = this.#load().filter((hold) => hold.agentId !== agentId);
    if (kept.length !== this.#load().length) this.#save(kept);
  }

  list(): readonly BuilderReplyHold[] {
    return this.#load();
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
