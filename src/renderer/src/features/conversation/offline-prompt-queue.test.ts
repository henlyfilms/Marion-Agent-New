import { describe, expect, it, vi } from "vitest";
import {
  createOfflinePromptQueue,
  isPermanentOfflineSendError,
  OFFLINE_PROMPT_QUEUE_STORAGE_KEY,
  type OfflinePromptItem,
  type OfflinePromptStorage,
} from "./offline-prompt-queue";

function createMemoryStorage(): OfflinePromptStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe("offline-prompt-queue", () => {
  it("persists FIFO items across reloads and flushes in strict order with stable clientMessageId", async () => {
    const storage = createMemoryStorage();
    let idCounter = 0;
    const firstInstance = createOfflinePromptQueue({
      storage,
      isOnline: () => false,
      makeId: () => `id-${++idCounter}`,
      send: async () => ({ messageId: "unused" }),
    });

    const first = firstInstance.enqueue({ serverId: "local", agentId: "kanye", text: "first", attachmentsCount: 0 });
    const second = firstInstance.enqueue({ serverId: "local", agentId: "kanye", text: "second", attachmentsCount: 0 });
    expect(first.queued).toBe(true);
    expect(second.queued).toBe(true);
    expect(storage.getItem(OFFLINE_PROMPT_QUEUE_STORAGE_KEY)).toBeTruthy();

    // Simulate reload with a fresh queue instance reading from the same storage.
    const sent: Array<{ text: string; clientMessageId: string }> = [];
    const reloaded = createOfflinePromptQueue({
      storage,
      isOnline: () => true,
      send: async (item) => {
        sent.push({ text: item.text, clientMessageId: item.clientMessageId });
        return { messageId: `msg-${sent.length}` };
      },
    });

    expect(reloaded.items().map((item) => item.text)).toEqual(["first", "second"]);
    await reloaded.flush();
    expect(sent).toEqual([
      { text: "first", clientMessageId: "offline-id-1" },
      { text: "second", clientMessageId: "offline-id-2" },
    ]);
    expect(reloaded.items()).toEqual([]);
    expect(storage.getItem(OFFLINE_PROMPT_QUEUE_STORAGE_KEY)).toBeNull();
  });

  it("refuses to queue prompts with attachments so attachments remain in draft", () => {
    const storage = createMemoryStorage();
    const queue = createOfflinePromptQueue({
      storage,
      isOnline: () => false,
      send: async () => ({ messageId: "m1" }),
    });

    const result = queue.enqueue({ serverId: "local", agentId: "kanye", text: "see image", attachmentsCount: 1 });
    expect(result).toEqual({ queued: false, reason: "has-attachments" });
    expect(queue.items()).toEqual([]);
  });

  it("enforces single-flight flush and respects health gate", async () => {
    const storage = createMemoryStorage();
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const sent: string[] = [];
    let healthy = false;

    const queue = createOfflinePromptQueue({
      storage,
      isOnline: () => true,
      isHealthy: async () => healthy,
      send: async (item) => {
        sent.push(item.text);
        if (item.text === "a") await firstGate;
        return { messageId: `msg-${item.text}` };
      },
    });

    queue.enqueue({ serverId: "local", agentId: "kanye", text: "a", attachmentsCount: 0 });
    queue.enqueue({ serverId: "local", agentId: "kanye", text: "b", attachmentsCount: 0 });

    // Unhealthy server prevents flushing.
    await queue.flush();
    expect(sent).toEqual([]);
    expect(queue.items()).toHaveLength(2);

    // Concurrent flush calls share a single flight.
    healthy = true;
    const p1 = queue.flush();
    const p2 = queue.flush();
    expect(p1).toBe(p2);
    releaseFirst();
    await Promise.all([p1, p2]);
    expect(sent).toEqual(["a", "b"]);
    expect(queue.items()).toEqual([]);
  });

  it("stops cleanly on mid-flush disconnect and preserves remaining FIFO items with same clientMessageId for dedup", async () => {
    const storage = createMemoryStorage();
    let online = true;
    const seenClientIds: string[] = [];

    const queue = createOfflinePromptQueue({
      storage,
      isOnline: () => online,
      send: async (item) => {
        seenClientIds.push(item.clientMessageId);
        if (item.text === "two" && seenClientIds.length === 2) {
          online = false;
          return { error: "Network disconnected" };
        }
        return { messageId: `ok-${item.text}` };
      },
    });

    queue.enqueue({ serverId: "local", agentId: "kanye", text: "one", attachmentsCount: 0 });
    queue.enqueue({ serverId: "local", agentId: "kanye", text: "two", attachmentsCount: 0 });
    queue.enqueue({ serverId: "local", agentId: "kanye", text: "three", attachmentsCount: 0 });

    await queue.flush();
    expect(queue.items().map((item) => item.text)).toEqual(["two", "three"]);

    // Reconnect and retry: "two" is retried with the exact same clientMessageId.
    online = true;
    await queue.flush();
    expect(queue.items()).toEqual([]);
    expect(seenClientIds[1]).toBe(seenClientIds[2]);
  });

  it("drops permanent 4xx/refused items without blocking the rest of the FIFO queue", async () => {
    const storage = createMemoryStorage();
    const rejected: Array<{ item: OfflinePromptItem; error: string }> = [];
    const sent: string[] = [];

    const queue = createOfflinePromptQueue({
      storage,
      isOnline: () => true,
      onItemRejected: (item, error) => rejected.push({ item, error }),
      send: async (item) => {
        if (item.text === "bad") return { error: "HTTP 404: Agent not found" };
        sent.push(item.text);
        return { messageId: `ok-${item.text}` };
      },
    });

    queue.enqueue({ serverId: "local", agentId: "deleted", text: "bad", attachmentsCount: 0 });
    queue.enqueue({ serverId: "local", agentId: "kanye", text: "good", attachmentsCount: 0 });

    await queue.flush();
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.item.text).toBe("bad");
    expect(sent).toEqual(["good"]);
    expect(queue.items()).toEqual([]);
  });

  it("classifies permanent 4xx errors vs transient network/5xx errors accurately", () => {
    expect(isPermanentOfflineSendError("HTTP 400 Bad Request")).toBe(true);
    expect(isPermanentOfflineSendError("Unknown agent")).toBe(true);
    expect(isPermanentOfflineSendError("HTTP 503 Service Unavailable")).toBe(false);
    expect(isPermanentOfflineSendError("Failed to fetch")).toBe(false);
    expect(isPermanentOfflineSendError("Request timed out")).toBe(false);
  });

  it("supports removing individual items and ignores corrupted storage", () => {
    const storage = createMemoryStorage();
    storage.setItem(OFFLINE_PROMPT_QUEUE_STORAGE_KEY, "{broken json");
    const send = vi.fn(async () => ({ messageId: "m1" }));
    const queue = createOfflinePromptQueue({ storage, isOnline: () => false, send });
    expect(queue.items()).toEqual([]);

    const added = queue.enqueue({ serverId: "local", agentId: "kanye", text: "hello", attachmentsCount: 0 });
    expect(added.queued).toBe(true);
    if (added.queued) {
      expect(queue.remove(added.item.id)).toBe(true);
      expect(queue.items()).toEqual([]);
    }
  });

  it("preserves FIFO order when a new prompt is enqueued while an earlier item is mid-flush", async () => {
    const storage = createMemoryStorage();
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const sent: string[] = [];

    const queue = createOfflinePromptQueue({
      storage,
      isOnline: () => true,
      send: async (item) => {
        if (item.text === "queued-first") await firstGate;
        sent.push(item.text);
        return { messageId: `msg-${item.text}` };
      },
    });

    queue.enqueue({ serverId: "local", agentId: "kanye", text: "queued-first", attachmentsCount: 0 });
    const flushing = queue.flush();

    // User sends another message while "queued-first" is still in flight; it must queue behind it.
    queue.enqueue({ serverId: "local", agentId: "kanye", text: "sent-second", attachmentsCount: 0 });
    releaseFirst();
    await flushing;

    expect(sent).toEqual(["queued-first", "sent-second"]);
    expect(queue.items()).toEqual([]);
  });

  it("stays in sync across multiple queue instances sharing the same storage", async () => {
    const storage = createMemoryStorage();
    const sent: string[] = [];
    const send = async (item: OfflinePromptItem) => {
      sent.push(item.text);
      return { messageId: `msg-${item.text}` };
    };

    const scopeA = createOfflinePromptQueue({ storage, isOnline: () => true, send });
    const scopeB = createOfflinePromptQueue({ storage, isOnline: () => true, send });

    scopeA.enqueue({ serverId: "local", agentId: "kanye", text: "from-a", attachmentsCount: 0 });
    scopeB.enqueue({ serverId: "local", agentId: "kanye", text: "from-b", attachmentsCount: 0 });

    await scopeA.flush();
    // Scope B re-reads storage before flushing and sees nothing left to duplicate-send.
    await scopeB.flush();

    expect(sent).toEqual(["from-a", "from-b"]);
    expect(scopeA.items()).toEqual([]);
    expect(scopeB.items()).toEqual([]);
  });

  it("sends one request when the view remounts while the first send is in flight", async () => {
    const storage = createMemoryStorage();
    let idCounter = 0;
    const offline = createOfflinePromptQueue({
      storage,
      isOnline: () => false,
      makeId: () => `held-${++idCounter}`,
      send: async () => ({ messageId: "unused" }),
    });
    offline.enqueue({ serverId: "local", agentId: "kanye", text: "held", attachmentsCount: 0 });
    offline.enqueue({ serverId: "local", agentId: "kanye", text: "after", attachmentsCount: 0 });

    const sent: string[] = [];
    let started!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send = async (item: OfflinePromptItem) => {
      sent.push(item.clientMessageId);
      if (item.text === "held") {
        started();
        await firstGate;
      }
      return { messageId: `msg-${item.text}` };
    };
    const sentFromFirst = vi.fn();
    const sentFromRemount = vi.fn();

    const first = createOfflinePromptQueue({ storage, isOnline: () => true, send, onItemSent: sentFromFirst });
    const firstFlush = first.flush();
    await firstStarted;

    const remounted = createOfflinePromptQueue({ storage, isOnline: () => true, send, onItemSent: sentFromRemount });
    const remountFlush = remounted.flush();
    release();
    await Promise.all([firstFlush, remountFlush]);

    expect(sent).toEqual(["offline-held-1", "offline-held-2"]);
    expect(sentFromFirst.mock.calls.length + sentFromRemount.mock.calls.length).toBe(2);
    expect(storage.getItem(OFFLINE_PROMPT_QUEUE_STORAGE_KEY)).toBeNull();
    expect(first.syncFromStorage()).toEqual([]);
    expect(remounted.items()).toEqual([]);
  });

  it("keeps the item for the remounted view when the in-flight send fails, then sends it once more", async () => {
    const storage = createMemoryStorage();
    const offline = createOfflinePromptQueue({
      storage,
      isOnline: () => false,
      makeId: () => "retry",
      send: async () => ({ messageId: "unused" }),
    });
    offline.enqueue({ serverId: "local", agentId: "kanye", text: "retry me", attachmentsCount: 0 });

    const sent: string[] = [];
    let started!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let failNext = true;
    const send = async (item: OfflinePromptItem) => {
      sent.push(item.clientMessageId);
      if (!failNext) return { messageId: "ok" };
      failNext = false;
      started();
      await firstGate;
      return { error: "Network disconnected" };
    };

    const first = createOfflinePromptQueue({ storage, isOnline: () => true, send });
    const firstFlush = first.flush();
    await firstStarted;
    const remounted = createOfflinePromptQueue({ storage, isOnline: () => true, send });
    const remountFlush = remounted.flush();
    release();
    await Promise.all([firstFlush, remountFlush]);

    expect(sent).toEqual(["offline-retry"]);
    expect(remounted.syncFromStorage().map((item) => item.text)).toEqual(["retry me"]);

    await remounted.flush();
    expect(sent).toEqual(["offline-retry", "offline-retry"]);
    expect(remounted.items()).toEqual([]);
    expect(storage.getItem(OFFLINE_PROMPT_QUEUE_STORAGE_KEY)).toBeNull();
  });
});
