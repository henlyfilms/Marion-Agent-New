import { GEMINI_BATCH_KEY_ENV } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { geminiBatchKeyControl } from "./gemini-batch-key";

describe("geminiBatchKeyControl", () => {
  it("tells the running bots after the key is saved and after it is cleared", async () => {
    let stored: string | null = null;
    const seen: (string | undefined)[] = [];
    const changed = vi.fn(() => {
      seen.push(control.environment()[GEMINI_BATCH_KEY_ENV]);
    });
    const control = geminiBatchKeyControl(
      {
        secret: () => stored,
        setSecrets: (entries) =>
          Effect.sync(() => {
            for (const [, value] of entries) stored = value;
          }),
      },
      changed,
    );
    await Effect.runPromise(control.set(" batch-key "));
    await Effect.runPromise(control.set(null));
    expect(seen).toEqual(["batch-key", undefined]);
  });
});
