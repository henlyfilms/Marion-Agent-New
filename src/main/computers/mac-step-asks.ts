import { randomUUID } from "node:crypto";
import {
  decodeMacStepRequest,
  isMacStepsSetting,
  MAC_STEP_LIMITS,
  type MacStepAnswer,
  type MacStepRequest,
  type MacStepsSetting,
  sameMacStepText,
} from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import {
  type AskedMacStep,
  MAC_STEP_ANSWER_KEY_PREFIX,
  type MacStepAsk,
  macStepAnswerText,
} from "../../backend/agent/mac-step-tool";
import { runCauseEffect } from "../../backend/effect-boundary";
import { PreferenceStore } from "../preference-file";

export const MAC_STEP_ASKS_FILE = "mac-step-asks-v1.json";

interface StoredAsk {
  request: MacStepRequest;
  threadId: string;
}

interface StoredAsks {
  version: 1;
  setting: MacStepsSetting;
  asks: StoredAsk[];
}

export interface MacStepAsksOptions {
  path: string;
  chatOpen: (agentId: string, threadId: string) => boolean;
  deliver: (ask: { agentId: string; threadId: string; text: string; idempotencyKey: string }) => Promise<void>;
  changed: () => void;
}

function decodeAsk(value: unknown): StoredAsk | null {
  if (!isDynamicRecord(value) || typeof value.threadId !== "string") return null;
  const request = decodeMacStepRequest(value.request);
  return request && { request, threadId: value.threadId };
}

function decodeAsks(value: unknown): StoredAsks | null {
  if (!isDynamicRecord(value) || value.version !== 1 || !isMacStepsSetting(value.setting) || !Array.isArray(value.asks))
    return null;
  return { version: 1, setting: value.setting, asks: value.asks.map(decodeAsk).filter((ask) => ask !== null) };
}

export class MacStepAsks {
  readonly #options: MacStepAsksOptions;
  readonly #store: PreferenceStore<StoredAsks>;

  constructor(options: MacStepAsksOptions) {
    this.#options = options;
    this.#store = new PreferenceStore<StoredAsks>({
      path: options.path,
      defaultValue: { version: 1, setting: "ask", asks: [] },
      decode: decodeAsks,
    });
  }

  async load(): Promise<void> {
    await runCauseEffect(this.#store.load());
  }

  setting(): MacStepsSetting {
    return this.#store.get().setting;
  }

  async useSetting(setting: MacStepsSetting): Promise<void> {
    await runCauseEffect(
      this.#store.update((stored) => (stored.setting === setting ? stored : { ...stored, setting })),
    );
  }

  async ask({ threadId, ...asked }: MacStepAsk): Promise<AskedMacStep> {
    let outcome: AskedMacStep = "asked";
    await this.#update((asks) => {
      const own = asks.filter(({ request }) => request.agentId === asked.agentId);
      if (own.some((ask) => ask.threadId === threadId && sameMacStepText(ask.request, asked))) {
        outcome = "already-asked";
        return asks;
      }
      if (own.length >= MAC_STEP_LIMITS.openPerAgent || asks.length >= MAC_STEP_LIMITS.open) {
        outcome = "full";
        return asks;
      }
      const request = decodeMacStepRequest({ ...asked, id: randomUUID() });
      if (!request) throw new Error("The request for a step on the Mac is not valid.");
      return [...asks, { request, threadId }];
    });
    return outcome;
  }

  async list(): Promise<MacStepRequest[]> {
    await this.closeEnded();
    return this.#store.get().asks.map(({ request }) => request);
  }

  open(id: string): MacStepRequest | null {
    return this.#find(id)?.request ?? null;
  }

  async answer(id: string, answer: MacStepAnswer): Promise<void> {
    const ask = this.#find(id);
    if (ask)
      await this.#options.deliver({
        agentId: ask.request.agentId,
        threadId: ask.threadId,
        text: macStepAnswerText(ask.request, answer),
        idempotencyKey: `${MAC_STEP_ANSWER_KEY_PREFIX}${id}`,
      });
    await this.#update((asks) => asks.filter(({ request }) => request.id !== id));
  }

  async closeChat(agentId: string, threadId: string): Promise<void> {
    if (this.#store.get().asks.length === 0) return;
    await this.#update((asks) => asks.filter((ask) => ask.request.agentId !== agentId || ask.threadId !== threadId));
  }

  async closeEnded(): Promise<void> {
    if (this.#store.get().asks.length === 0) return;
    await this.#update((asks) => asks.filter((ask) => this.#stillOpen(ask)));
  }

  #find(id: string): StoredAsk | undefined {
    return this.#store.get().asks.find((ask) => ask.request.id === id && this.#stillOpen(ask));
  }

  #stillOpen({ request, threadId }: StoredAsk): boolean {
    return this.#options.chatOpen(request.agentId, threadId);
  }

  async #update(change: (asks: StoredAsk[]) => StoredAsk[]): Promise<void> {
    let changed = false;
    await runCauseEffect(
      this.#store.update((stored) => {
        const asks = change(stored.asks);
        changed = asks.length !== stored.asks.length;
        return changed ? { ...stored, asks } : stored;
      }),
    );
    if (changed) this.#options.changed();
  }
}
