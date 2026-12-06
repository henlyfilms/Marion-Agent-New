import { createMemo, createRoot } from "solid-js";
import { expect, it } from "vitest";
import {
  createOfflinePromptQueue,
  OFFLINE_PROMPT_QUEUE_STORAGE_KEY,
  type OfflinePromptItem,
} from "./offline-prompt-queue";

it("flushes a stored prompt from inside an owned scope without a reactive write error", async () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  storage.setItem(
    OFFLINE_PROMPT_QUEUE_STORAGE_KEY,
    JSON.stringify([
      { id: "a", clientMessageId: "offline-a", serverId: "local", agentId: "kanye", text: "hi", createdAt: 1 },
    ]),
  );
  const sent: OfflinePromptItem[] = [];
  let flushing: Promise<void> = Promise.resolve();
  createRoot(() => {
    const scope = createMemo(() => {
      const queue = createOfflinePromptQueue({
        storage,
        isOnline: () => true,
        send: async (item) => {
          sent.push(item);
          return { messageId: "m1" };
        },
      });
      flushing = queue.flush();
      return queue;
    });
    scope();
  });
  await expect(flushing).resolves.toBeUndefined();
  expect(sent.map((item) => item.clientMessageId)).toEqual(["offline-a"]);
  expect(storage.getItem(OFFLINE_PROMPT_QUEUE_STORAGE_KEY)).toBeNull();
});
