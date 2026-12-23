import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type ExternalSessionUpdateInput, isExternalSessionUpdateInput } from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { createMarionLogger, toLogValue } from "@marion/logging";
import type { ExternalSessionOverride } from "../../backend/external-sessions/external-sessions";

const logger = createMarionLogger("desktop-session-overrides");

export const DESKTOP_OVERRIDES_FILE = "desktop-session-overrides-v1.json";

function isMissingFile(error: unknown): boolean {
  return isDynamicRecord(error) && error.code === "ENOENT";
}

export class DesktopSessionOverrides {
  readonly #path: string;
  readonly #entries = new Map<string, ExternalSessionOverride>();
  #writes: Promise<void> = Promise.resolve();

  constructor(path: string) {
    this.#path = path;
  }

  async load(): Promise<void> {
    try {
      const saved = JSON.parse(await readFile(this.#path, "utf8"));
      if (!isDynamicRecord(saved)) return;
      for (const [id, entry] of Object.entries(saved)) {
        const input = isDynamicRecord(entry) ? { ...entry, id } : null;
        if (isExternalSessionUpdateInput(input)) this.#change(input);
      }
    } catch (error) {
      if (!isMissingFile(error)) logger.warn("Could not read the changes to desktop app sessions.", toLogValue(error));
    }
  }

  readonly of = (sessionId: string): ExternalSessionOverride | undefined => this.#entries.get(sessionId);

  async update(input: ExternalSessionUpdateInput): Promise<void> {
    const before = this.#entries.get(input.id);
    this.#change(input);
    const after = this.#entries.get(input.id);
    try {
      await this.#save();
    } catch (error) {
      if (this.#entries.get(input.id) === after) this.#set(input.id, before);
      throw error;
    }
  }

  #change({ id, title, archived, hidden }: ExternalSessionUpdateInput): void {
    const { title: oldTitle, archived: oldArchived, hidden: oldHidden } = this.#entries.get(id) ?? {};
    const newTitle = title === undefined ? oldTitle : title?.trim();
    const newArchived = archived ?? oldArchived;
    this.#set(id, {
      ...(newTitle ? { title: newTitle } : {}),
      ...(newArchived === undefined ? {} : { archived: newArchived }),
      ...((hidden ?? oldHidden) ? { hidden: true } : {}),
    });
  }

  #set(id: string, override: ExternalSessionOverride | undefined): void {
    if (override && Object.keys(override).length > 0) this.#entries.set(id, override);
    else this.#entries.delete(id);
  }

  #save(): Promise<void> {
    const write = this.#writes.then(async () => {
      await mkdir(dirname(this.#path), { recursive: true });
      const temporary = `${this.#path}.tmp`;
      await writeFile(temporary, JSON.stringify(Object.fromEntries(this.#entries)), { mode: 0o600 });
      await rename(temporary, this.#path);
    });
    this.#writes = write.catch((error: unknown) => {
      logger.warn("Could not save the changes to desktop app sessions.", toLogValue(error));
    });
    return write;
  }
}
