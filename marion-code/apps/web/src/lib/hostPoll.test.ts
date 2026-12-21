import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { startHostPoll } from "./hostPoll";

function pollWith(active = true) {
  const answers: Array<{ resolve: (value: string) => void; reject: (error: Error) => void }> = [];
  const page = { active, changed: () => {} };
  const onValue = vi.fn();
  const onError = vi.fn();
  const poll = startHostPoll<string>({
    load: () => new Promise((resolve, reject) => answers.push({ resolve, reject })),
    everyMs: 1000,
    isActive: () => page.active,
    subscribeActive: (listener) => {
      page.changed = listener;
      return () => {
        page.changed = () => {};
      };
    },
    onValue,
    onError,
  });
  return { answers, page, onValue, onError, poll };
}

describe("startHostPoll", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks again only after the last answer", async () => {
    const { answers, onValue, poll } = pollWith();
    await vi.advanceTimersByTimeAsync(5000);
    expect(answers).toHaveLength(1);
    answers[0]?.resolve("first");
    await vi.advanceTimersByTimeAsync(999);
    expect(onValue).toHaveBeenCalledWith("first", expect.any(Number));
    expect(answers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(answers).toHaveLength(2);
    poll.stop();
  });

  it("asks one more time at once after a refresh during a request", async () => {
    const { answers, poll } = pollWith();
    poll.refresh();
    poll.refresh();
    expect(answers).toHaveLength(1);
    answers[0]?.resolve("old");
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toHaveLength(2);
    poll.stop();
  });

  it("rests while the page is hidden and asks at once when it shows", async () => {
    const { answers, page, poll } = pollWith(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(answers).toHaveLength(0);
    page.active = true;
    page.changed();
    expect(answers).toHaveLength(1);
    poll.stop();
  });

  it("goes on after an error and is silent after it stops", async () => {
    const { answers, onError, onValue, poll } = pollWith();
    answers[0]?.reject(new Error("busy"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(answers).toHaveLength(2);
    poll.stop();
    answers[1]?.resolve("late");
    await vi.advanceTimersByTimeAsync(5000);
    expect(onValue).not.toHaveBeenCalled();
    expect(answers).toHaveLength(2);
  });
});
