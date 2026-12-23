import { randomUUID } from "node:crypto";
import { isPhoneValue, type PhoneValue } from "@marion/contracts/phone-wire";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import { PreferenceStore } from "../preference-file";
import { ComputerOffline } from "./computer-link";

export const OUTBOX_FILE = "computers-outbox-v1.json";

export interface WaitingSend {
  id: string;
  computerId: string;
  agentId: string;
  text: string;
  request: string;
  problem: string | null;
}

interface StoredOutbox {
  version: 1;
  sends: WaitingSend[];
}

type Send = (payload: PhoneValue) => Promise<PhoneValue>;

function phoneValue(value: unknown): PhoneValue {
  if (!isPhoneValue(value)) throw new Error("A waiting message cannot be read.");
  return value;
}

function decodeSend(value: unknown): WaitingSend | null {
  if (!isDynamicRecord(value)) return null;
  const { id, computerId, agentId, text, request, problem } = value;
  if (
    typeof id !== "string" ||
    typeof computerId !== "string" ||
    typeof agentId !== "string" ||
    typeof text !== "string" ||
    typeof request !== "string"
  )
    return null;
  return { id, computerId, agentId, text, request, problem: typeof problem === "string" ? problem : null };
}

function decodeOutbox(value: unknown): StoredOutbox | null {
  if (!isDynamicRecord(value) || value.version !== 1 || !Array.isArray(value.sends)) return null;
  return { version: 1, sends: value.sends.map(decodeSend).filter((send) => send !== null) };
}

interface NamedSend {
  id: string;
  agentId: string;
  text: string;
  payload: PhoneValue;
}

function named(payload: PhoneValue): NamedSend | null {
  if (!isDynamicRecord(payload) || !isDynamicRecord(payload.payload)) return null;
  const input = payload.payload;
  if (typeof input.agentId !== "string" || typeof input.text !== "string") return null;
  const id = typeof input.clientMessageId === "string" ? input.clientMessageId : randomUUID();
  return {
    id,
    agentId: input.agentId,
    text: input.text,
    payload: phoneValue({ ...payload, payload: { ...input, clientMessageId: id } }),
  };
}

function isMoving(error: unknown): boolean {
  return error instanceof Error && error.message === sourceText("error.backend.recipientMoving");
}

export class Outbox {
  readonly #store: PreferenceStore<StoredOutbox>;
  readonly #changed: () => void;
  readonly #held: (agentId: string) => boolean;
  readonly #flushing = new Map<string, Promise<void>>();

  constructor(path: string, changed: () => void, held: (agentId: string) => boolean = () => false) {
    this.#changed = changed;
    this.#held = held;
    this.#store = new PreferenceStore({ path, defaultValue: { version: 1, sends: [] }, decode: decodeOutbox });
  }

  async load(): Promise<void> {
    await runCauseEffect(this.#store.load());
  }

  agents(): string[] {
    return this.#store.get().sends.map(({ agentId }) => agentId);
  }

  waiting(computerId: string): WaitingSend[] {
    return this.#store.get().sends.filter((send) => send.computerId === computerId);
  }

  async send(computerId: string, payload: PhoneValue, send: Send): Promise<PhoneValue> {
    const message = named(payload);
    if (!message) return send(payload);
    const behind = this.waiting(computerId).some(
      (entry) => entry.agentId === message.agentId && entry.problem === null && entry.id !== message.id,
    );
    if (!behind && !this.#held(message.agentId)) {
      try {
        const receipt = await send(message.payload);
        await this.dismiss(message.id);
        return receipt;
      } catch (error) {
        if (!(error instanceof ComputerOffline) && !isMoving(error)) throw error;
      }
    }
    const { id, agentId, text } = message;
    const entry: WaitingSend = {
      id,
      computerId,
      agentId,
      text,
      request: JSON.stringify(message.payload),
      problem: null,
    };
    await this.#update((sends) => [...sends.filter((other) => other.id !== id), entry]);
    return { messageId: id, deliveries: [] };
  }

  flush(computerId: string, send: Send): Promise<void> {
    const running = this.#flushing.get(computerId);
    if (running) return running;
    const work = this.#flush(computerId, send).finally(() => this.#flushing.delete(computerId));
    this.#flushing.set(computerId, work);
    return work;
  }

  dismiss(id: string): Promise<void> {
    if (!this.#store.get().sends.some((send) => send.id === id)) return Promise.resolve();
    return this.#update((sends) => sends.filter((send) => send.id !== id));
  }

  async handOver(agentId: string, send: Send): Promise<void> {
    for (const entry of this.#store.get().sends.filter((waiting) => waiting.agentId === agentId))
      await this.#deliver(entry, send);
  }

  async #flush(computerId: string, send: Send): Promise<void> {
    const moving = new Set<string>();
    let entry = this.#next(computerId, moving);
    while (entry) {
      const result = await this.#deliver(entry, send);
      if (result === "offline") return;
      if (result === "moving") moving.add(entry.agentId);
      entry = this.#next(computerId, moving);
    }
  }

  #next(computerId: string, moving: ReadonlySet<string>): WaitingSend | undefined {
    return this.waiting(computerId).find(
      (entry) => entry.problem === null && !moving.has(entry.agentId) && !this.#held(entry.agentId),
    );
  }

  async #deliver(entry: WaitingSend, send: Send): Promise<"done" | "offline" | "moving"> {
    try {
      await send(phoneValue(JSON.parse(entry.request)));
      await this.dismiss(entry.id);
      return "done";
    } catch (error) {
      if (error instanceof ComputerOffline) return "offline";
      if (isMoving(error)) return "moving";
      const problem = error instanceof Error ? error.message : String(error);
      await this.#update((sends) => sends.map((other) => (other.id === entry.id ? { ...other, problem } : other)));
      return "done";
    }
  }

  async #update(change: (sends: WaitingSend[]) => WaitingSend[]): Promise<void> {
    await runCauseEffect(this.#store.update(({ sends }) => ({ version: 1, sends: change(sends) })));
    this.#changed();
  }
}
