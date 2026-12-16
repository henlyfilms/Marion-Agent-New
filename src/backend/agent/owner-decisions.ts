import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { parseStoredJson } from "../atomic-json-file";
import { isMissingFileError } from "../file-errors";

const logger = createMarionLogger("owner-decisions");

export const OWNER_DECISIONS_FILE = "owner-decisions.json";
const OWNER_DECISIONS_VERSION = 1;

export type OwnerDecisionKind = "dynamic-tool" | "user-input" | "ui-block";

export interface OwnerDecision {
  readonly agentId: string;
  readonly publicThreadId: string;
  readonly turnId: string;
  readonly messageId: string;
  readonly requestId: string | number;
  readonly responseKind: OwnerDecisionKind;
}

function decodeDecision(value: unknown): OwnerDecision | null {
  if (!isDynamicRecord(value)) return null;
  const { agentId, publicThreadId, turnId, messageId, requestId, responseKind } = value;
  if (!isString(agentId) || !isString(publicThreadId) || !isString(turnId) || !isString(messageId)) return null;
  if (!isString(requestId) && typeof requestId !== "number") return null;
  if (responseKind !== "dynamic-tool" && responseKind !== "user-input" && responseKind !== "ui-block") return null;
  return { agentId, publicThreadId, turnId, messageId, requestId, responseKind };
}

function decodeStored(value: unknown): { version: number; decisions: OwnerDecision[] } {
  if (!isDynamicRecord(value) || typeof value.version !== "number" || !Array.isArray(value.decisions))
    throw new Error("The owner decisions file has an unknown shape.");
  return {
    version: value.version,
    decisions: value.decisions.flatMap((item) => {
      const decoded = decodeDecision(item);
      return decoded ? [decoded] : [];
    }),
  };
}

export class OwnerDecisionStore {
  readonly #path: string;
  #decisions: OwnerDecision[] | null = null;
  #newerVersion = false;

  constructor(path: string) {
    this.#path = path;
  }

  list(): readonly OwnerDecision[] {
    return this.#load();
  }

  has(agentId: string, messageId: string): boolean {
    return this.#load().some((decision) => decision.agentId === agentId && decision.messageId === messageId);
  }

  add(decision: OwnerDecision): void {
    if (this.has(decision.agentId, decision.messageId)) return;
    this.#save([...this.#load(), decision]);
  }

  remove(agentId: string, messageId: string): void {
    if (!this.has(agentId, messageId)) return;
    this.#save(this.#load().filter((item) => item.agentId !== agentId || item.messageId !== messageId));
  }

  #load(): OwnerDecision[] {
    if (this.#decisions) return this.#decisions;
    this.#decisions = this.#read();
    return this.#decisions;
  }

  #read(): OwnerDecision[] {
    let text: string;
    try {
      text = readFileSync(this.#path, "utf8");
    } catch (error) {
      if (!isMissingFileError(error)) logger.warn("Could not read the owner decisions.", { error });
      return [];
    }
    try {
      const stored = parseStoredJson(this.#path, text, decodeStored);
      if (stored.version > OWNER_DECISIONS_VERSION) {
        this.#newerVersion = true;
        logger.warn("A newer version wrote the owner decisions. The file stays unchanged.");
        return [];
      }
      return stored.decisions;
    } catch (error) {
      logger.warn("The owner decisions file is damaged. Open question cards expire at the next restart.", { error });
      return [];
    }
  }

  #save(decisions: OwnerDecision[]): void {
    this.#decisions = decisions;
    if (this.#newerVersion) return;
    const temporary = `${this.#path}.${randomUUID()}.tmp`;
    try {
      mkdirSync(dirname(this.#path), { recursive: true });
      writeFileSync(temporary, `${JSON.stringify({ version: OWNER_DECISIONS_VERSION, decisions })}\n`, {
        mode: 0o600,
      });
      renameSync(temporary, this.#path);
    } catch (error) {
      rmSync(temporary, { force: true });
      logger.error("Could not save the owner decisions. An open question card can expire at the next restart.", {
        error,
      });
      throw new Error("Could not save the owner decisions.", { cause: error });
    }
  }
}
