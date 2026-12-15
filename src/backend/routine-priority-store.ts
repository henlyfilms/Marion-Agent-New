import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger } from "@marion/logging";
import { parseStoredJson } from "./atomic-json-file";
import { isMissingFileError } from "./file-errors";

const logger = createMarionLogger("routine-priority");

export const ROUTINE_PRIORITY_FILE = "routine-priorities.json";
const ROUTINE_PRIORITY_VERSION = 1;

export class RoutinePriorityStore {
  readonly #path: string;
  #lowPriority: Set<string> | null = null;
  #newerVersion = false;

  constructor(path: string) {
    this.#path = path;
  }

  lowPriority(routineId: string): boolean {
    return this.#load().has(routineId);
  }

  set(routineId: string, lowPriority: boolean): void {
    const current = this.#load();
    if (current.has(routineId) === lowPriority) return;
    if (this.#newerVersion) throw new Error(sourceText("error.backend.routinePriorityNewer"));
    const next = new Set(current);
    if (lowPriority) next.add(routineId);
    else next.delete(routineId);
    this.#write(next);
    this.#lowPriority = next;
  }

  forget(routineId: string): void {
    try {
      this.set(routineId, false);
    } catch (error) {
      logger.warn("Could not remove a deleted routine from the routine priorities.", { error });
    }
  }

  #load(): Set<string> {
    if (this.#lowPriority) return this.#lowPriority;
    this.#lowPriority = this.#read();
    return this.#lowPriority;
  }

  #read(): Set<string> {
    let text: string;
    try {
      text = readFileSync(this.#path, "utf8");
    } catch (error) {
      if (!isMissingFileError(error)) logger.warn("Could not read the routine priorities.", { error });
      return new Set();
    }
    try {
      const stored = parseStoredJson(this.#path, text, decodeStoredPriorities);
      if (stored.version > ROUTINE_PRIORITY_VERSION) {
        this.#newerVersion = true;
        logger.warn("A newer version wrote the routine priorities. The file stays unchanged.");
        return new Set();
      }
      return new Set(stored.lowPriority);
    } catch (error) {
      logger.warn("The routine priorities file is damaged. All routines run at normal priority.", { error });
      return new Set();
    }
  }

  #write(ids: ReadonlySet<string>): void {
    mkdirSync(dirname(this.#path), { recursive: true });
    const temporary = `${this.#path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(
        temporary,
        `${JSON.stringify({ version: ROUTINE_PRIORITY_VERSION, lowPriority: [...ids].sort() })}\n`,
        { mode: 0o600 },
      );
      renameSync(temporary, this.#path);
    } catch (error) {
      rmSync(temporary, { force: true });
      logger.warn("Could not save the routine priorities.", { error });
      throw error;
    }
  }
}

function decodeStoredPriorities(value: unknown): { version: number; lowPriority: readonly string[] } {
  if (!isDynamicRecord(value) || typeof value.version !== "number") throw new Error("No version.");
  if (value.version > ROUTINE_PRIORITY_VERSION) return { version: value.version, lowPriority: [] };
  const ids = value.lowPriority;
  if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === "string"))
    throw new Error("Invalid routine ids.");
  return { version: value.version, lowPriority: ids };
}
