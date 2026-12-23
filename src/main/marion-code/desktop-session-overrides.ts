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
  #loading: Promise<void> | null = null;
  #writes: Promise<void> = Promise.resolve();

  constructor(path: string) {
    this.#path = path;
  }

  async load(): Promise<void> {
    await this.#loaded().catch((error: unknown) => {
      logger.warn("Could not read the changes to desktop app sessions.", toLogValue(error));
    });
  }

  #loaded(): Promise<void> {
    this.#loading ??= this.#load().catch((error: unknown) => {
      this.#loading = null;
      throw error;
    });
    return this.#loading;
  }

  async #load(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.#path, "utf8");
    } catch (error) {
      if (isMissingFile(error)) return;
      throw error;
    }
    try {
      const saved = JSON.parse(text);
      if (!isDynamicRecord(saved)) throw new Error("The file holds no list of changes.");
      for (const [id, entry] of Object.entries(saved)) {
        const input = isDynamicRecord(entry) ? { ...entry, id } : null;
        if (isExternalSessionUpdateInput(input)) this.#change(input);
      }
    } catch {
      logger.warn("The file with the changes to desktop app sessions is damaged. Marion Agent keeps it apart.");
      await rename(this.#path, `${this.#path}.damaged-${Date.now()}`);
    }
  }

  readonly of = (sessionId: string): ExternalSessionOverride | undefined => this.#entries.get(sessionId);

  async update(input: ExternalSessionUpdateInput): Promise<void> {
    await this.#loaded();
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
