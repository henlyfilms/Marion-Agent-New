import { isDynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import { createSignal } from "solid-js";

export const OFFLINE_PROMPT_QUEUE_STORAGE_KEY = "marion-offline-prompt-queue-v1";
const MAX_OFFLINE_QUEUE_ITEMS = 50;

export interface OfflinePromptItem {
  readonly id: string;
  readonly clientMessageId: string;
  readonly serverId: string;
  readonly agentId: string;
  readonly text: string;
  readonly replyToMessageId: string | null;
  readonly createdAt: number;
}

export interface OfflinePromptEnqueueInput {
  readonly serverId: string;
  readonly agentId: string;
  readonly text: string;
  readonly attachmentsCount: number;
  readonly replyToMessageId?: string | null | undefined;
}

export type OfflinePromptEnqueueResult =
  | { readonly queued: true; readonly item: OfflinePromptItem }
  | { readonly queued: false; readonly reason: "empty" | "has-attachments" | "full" };

export type OfflinePromptSendResult =
  | { readonly messageId: string }
  | { readonly error: string; readonly permanent?: boolean | undefined };

export interface OfflinePromptStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface OfflinePromptQueueOptions {
  readonly storage?: OfflinePromptStorage | undefined;
  readonly isOnline?: (() => boolean) | undefined;
  readonly isHealthy?: ((serverId: string) => Promise<boolean> | boolean) | undefined;
  readonly send: (item: OfflinePromptItem) => Promise<OfflinePromptSendResult>;
  readonly onItemSent?: ((item: OfflinePromptItem, messageId: string) => void) | undefined;
  readonly onItemRejected?: ((item: OfflinePromptItem, error: string) => void) | undefined;
  readonly now?: (() => number) | undefined;
  readonly makeId?: (() => string) | undefined;
}

const PERMANENT_ERROR_PATTERN =
  /\b(400|401|403|404|409|410|413|422)\b|bad request|invalid|not found|unknown agent|deleted|archived|read[- ]only|forbidden|unauthorized|permission denied|too long|exceeds|unsupported/iu;

const TRANSIENT_ERROR_PATTERN =
  /\b(408|429|500|502|503|504)\b|offline|network|failed to fetch|econnrefused|econnreset|etimedout|enotfound|timed out|timeout|disconnected|unreachable|connection lost|unavailable/iu;

export function isPermanentOfflineSendError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : String(error ?? "");
  if (!message.trim()) return false;
  if (TRANSIENT_ERROR_PATTERN.test(message)) return false;
  return PERMANENT_ERROR_PATTERN.test(message);
}

type OfflineDelivery = Promise<"next" | "stop">;

const deliveriesByStorage = new WeakMap<OfflinePromptStorage, Map<string, OfflineDelivery>>();

function sharedDeliveries(storage: OfflinePromptStorage | undefined): Map<string, OfflineDelivery> {
  if (!storage) return new Map();
  const existing = deliveriesByStorage.get(storage);
  if (existing) return existing;
  const created = new Map<string, OfflineDelivery>();
  deliveriesByStorage.set(storage, created);
  return created;
}

function defaultStorage(): OfflinePromptStorage | undefined {
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

function defaultMakeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `offline-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function readStoredItems(storage: OfflinePromptStorage | undefined): OfflinePromptItem[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(OFFLINE_PROMPT_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: OfflinePromptItem[] = [];
    for (const entry of parsed) {
      if (!isDynamicRecord(entry)) continue;
      if (
        !isString(entry.id) ||
        !isString(entry.clientMessageId) ||
        !isString(entry.serverId) ||
        !isString(entry.agentId) ||
        !isString(entry.text) ||
        !isNumber(entry.createdAt)
      ) {
        continue;
      }
      if (!entry.text.trim()) continue;
      const replyToMessageId = isString(entry.replyToMessageId) ? entry.replyToMessageId : null;
      valid.push({
        id: entry.id,
        clientMessageId: entry.clientMessageId,
        serverId: entry.serverId,
        agentId: entry.agentId,
        text: entry.text,
        replyToMessageId,
        createdAt: entry.createdAt,
      });
    }
    return valid.slice(0, MAX_OFFLINE_QUEUE_ITEMS);
  } catch {
    return [];
  }
}

function writeStoredItems(storage: OfflinePromptStorage | undefined, items: readonly OfflinePromptItem[]): void {
  if (!storage) return;
  try {
    if (items.length === 0) storage.removeItem(OFFLINE_PROMPT_QUEUE_STORAGE_KEY);
    else storage.setItem(OFFLINE_PROMPT_QUEUE_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore quota/private-mode storage errors; in-memory queue still works.
  }
}

export function createOfflinePromptQueue(options: OfflinePromptQueueOptions) {
  const storage = options.storage ?? defaultStorage();
  const isOnline = options.isOnline ?? (() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const now = options.now ?? (() => Date.now());
  const makeId = options.makeId ?? defaultMakeId;

  const [items, setItemsSignal] = createSignal<readonly OfflinePromptItem[]>(readStoredItems(storage));
  const [flushing, setFlushing] = createSignal(false);
  let activeFlush: Promise<void> | null = null;
  const deliveries = sharedDeliveries(storage);

  function syncFromStorage(): readonly OfflinePromptItem[] {
    if (!storage) return items();
    const stored = readStoredItems(storage);
    const current = items();
    if (
      stored.length !== current.length ||
      stored.some((item, index) => item.id !== current[index]?.id || item.text !== current[index]?.text)
    ) {
      setItemsSignal(stored);
    }
    return stored;
  }

  function commit(next: readonly OfflinePromptItem[]): void {
    setItemsSignal(next);
    writeStoredItems(storage, next);
  }

  function enqueue(input: OfflinePromptEnqueueInput): OfflinePromptEnqueueResult {
    if (input.attachmentsCount > 0) return { queued: false, reason: "has-attachments" };
    if (!input.text.trim()) return { queued: false, reason: "empty" };
    const current = syncFromStorage();
    if (current.length >= MAX_OFFLINE_QUEUE_ITEMS) return { queued: false, reason: "full" };
    const id = makeId();
    const item: OfflinePromptItem = {
      id,
      clientMessageId: `offline-${id}`,
      serverId: input.serverId,
      agentId: input.agentId,
      text: input.text,
      replyToMessageId: input.replyToMessageId ?? null,
      createdAt: now(),
    };
    commit([...current, item]);
    return { queued: true, item };
  }

  function remove(id: string): boolean {
    const current = syncFromStorage();
    const next = current.filter((item) => item.id !== id);
    if (next.length === current.length) return false;
    commit(next);
    return true;
  }

  function clear(): void {
    if (syncFromStorage().length === 0) return;
    commit([]);
  }

  function itemsFor(
    target: { readonly serverId: string; readonly agentId: string } | undefined,
  ): readonly OfflinePromptItem[] {
    if (!target) return [];
    return items().filter((item) => item.serverId === target.serverId && item.agentId === target.agentId);
  }

  async function deliver(head: OfflinePromptItem): OfflineDelivery {
    if (options.isHealthy) {
      let healthy = false;
      try {
        healthy = await options.isHealthy(head.serverId);
      } catch {
        healthy = false;
      }
      if (!healthy) return "stop";
    }
    if (!isOnline()) return "stop";

    let result: OfflinePromptSendResult;
    try {
      result = await options.send(head);
    } catch (error) {
      if (!isPermanentOfflineSendError(error)) return "stop";
      remove(head.id);
      options.onItemRejected?.(head, error instanceof Error ? error.message : String(error));
      return "next";
    }

    if ("messageId" in result) {
      remove(head.id);
      options.onItemSent?.(head, result.messageId);
      return "next";
    }

    if (result.permanent === true || isPermanentOfflineSendError(result.error)) {
      remove(head.id);
      options.onItemRejected?.(head, result.error);
      return "next";
    }

    return "stop";
  }

  async function deliverOnce(head: OfflinePromptItem): OfflineDelivery {
    const shared = deliveries.get(head.id);
    if (shared) {
      await shared;
      return syncFromStorage().some((item) => item.id === head.id) ? "stop" : "next";
    }
    const delivery = deliver(head);
    deliveries.set(head.id, delivery);
    try {
      return await delivery;
    } finally {
      if (deliveries.get(head.id) === delivery) deliveries.delete(head.id);
    }
  }

  async function runFlush(): Promise<void> {
    setFlushing(true);
    try {
      while (syncFromStorage().length > 0) {
        if (!isOnline()) break;
        const head = items()[0];
        if (!head) break;
        if ((await deliverOnce(head)) === "stop") break;
      }
    } finally {
      setFlushing(false);
    }
  }

  function flush(): Promise<void> {
    if (activeFlush) return activeFlush;
    const task = Promise.resolve()
      .then(runFlush)
      .finally(() => {
        if (activeFlush === task) activeFlush = null;
      });
    activeFlush = task;
    return task;
  }

  return {
    items,
    itemsFor,
    flushing,
    enqueue,
    remove,
    clear,
    flush,
    syncFromStorage,
  };
}

export type OfflinePromptQueue = ReturnType<typeof createOfflinePromptQueue>;
