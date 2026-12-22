import { copyFile, readFile, rm } from "node:fs/promises";
import { GATEWAY_PLAIN_FIELDS } from "@marion/contracts/ipc";
import { registerSecretValue } from "@marion/logging";
import { Effect } from "effect";
import { z } from "zod";
import { writeFileAtomically } from "../atomic-json-file";
import type { GatewayCredentialPort } from "./messaging-gateways";

export interface GatewaySecretCipher {
  encrypt: (value: string) => Buffer;
  decrypt: (value: Buffer) => string;
}

const envelopeSchema = z.object({
  version: z.literal(1),
  connections: z.record(z.string(), z.string()),
});
const valuesSchema = z.record(z.string(), z.string());
const MAX_ENVELOPE_BYTES = 256 * 1024;
const PLAIN_KEYS: ReadonlySet<string> = new Set(Object.values(GATEWAY_PLAIN_FIELDS).flat());

function registerSecrets(values: Readonly<Record<string, string>>): void {
  for (const [key, value] of Object.entries(values)) if (!PLAIN_KEYS.has(key) && value) registerSecretValue(value);
}

export class GatewayCredentialStore implements GatewayCredentialPort {
  readonly #path: string;
  readonly #cipher: GatewaySecretCipher;
  #values = new Map<string, Record<string, string>>();
  #unreadable = false;
  #writing: Promise<void> = Promise.resolve();

  constructor(path: string, cipher: GatewaySecretCipher) {
    this.#path = path;
    this.#cipher = cipher;
  }

  async load(): Promise<boolean> {
    this.#values = new Map();
    this.#unreadable = false;
    let source: string;
    try {
      source = await readFile(this.#path, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return true;
      this.#unreadable = true;
      return false;
    }
    try {
      if (source.length > MAX_ENVELOPE_BYTES) throw new Error("The messaging credential file is too large.");
      const envelope = envelopeSchema.parse(JSON.parse(source));
      for (const [connectionId, encrypted] of Object.entries(envelope.connections)) {
        const values = valuesSchema.parse(JSON.parse(this.#cipher.decrypt(Buffer.from(encrypted, "base64"))));
        registerSecrets(values);
        this.#values.set(connectionId, values);
      }
      return true;
    } catch {
      this.#values = new Map();
      this.#unreadable = true;
      return false;
    }
  }

  unreadable(): boolean {
    return this.#unreadable;
  }

  get(connectionId: string): Record<string, string> | null {
    const values = this.#values.get(connectionId);
    return values ? { ...values } : null;
  }

  set(connectionId: string, values: Record<string, string>): Promise<void> {
    registerSecrets(values);
    return this.#change((next) => next.set(connectionId, { ...values }));
  }

  clear(connectionId: string): Promise<void> {
    return this.#change((next) => next.delete(connectionId));
  }

  #change(change: (next: Map<string, Record<string, string>>) => void): Promise<void> {
    const run = this.#writing.then(async () => {
      if (this.#unreadable && !(await this.load()))
        await copyFile(this.#path, `${this.#path}.unreadable-${Date.now()}`);
      const next = new Map(this.#values);
      change(next);
      await this.#write(next);
      this.#values = next;
      this.#unreadable = false;
    });
    this.#writing = run.catch(() => undefined);
    return run;
  }

  async #write(values: Map<string, Record<string, string>>): Promise<void> {
    if (values.size === 0) {
      await rm(this.#path, { force: true });
      return;
    }
    const connections: Record<string, string> = {};
    for (const [connectionId, value] of values)
      connections[connectionId] = this.#cipher.encrypt(JSON.stringify(value)).toString("base64");
    await Effect.runPromise(
      writeFileAtomically(this.#path, `${JSON.stringify({ version: 1, connections })}\n`, { createDirectory: true }),
    );
  }
}
