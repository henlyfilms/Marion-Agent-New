import { PHONE_REFRESH_DATA_EVENT } from "@marion/contracts/ipc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installAppRefresh } from "./app-refresh";
import type { PhoneResync } from "./transport";

interface Harness {
  steps: string[];
  resync: () => void;
  setBusy: (busy: boolean) => void;
  stop: () => void;
}

function harness(servedBuild: string): Harness {
  const steps: string[] = [];
  const listeners = new Set<(resync: PhoneResync) => void>();
  let busy = false;
  const onRefresh = () => steps.push("refresh-data");
  window.addEventListener(PHONE_REFRESH_DATA_EVENT, onRefresh);
  const stopRefresh = installAppRefresh({
    onResync: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    busy: () => busy,
    saveDrafts: () => steps.push("save-drafts"),
    reload: () => steps.push("reload"),
    report: (text) => steps.push(`report:${text}`),
    fetchBuild: async () => servedBuild,
    now: () => Date.now(),
  });
  return {
    steps,
    resync: () => {
      for (const listener of listeners) listener({ restarted: true });
    },
    setBusy: (value) => {
      busy = value;
    },
    stop: () => {
      stopRefresh();
      window.removeEventListener(PHONE_REFRESH_DATA_EVENT, onRefresh);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  document.head.innerHTML = '<meta name="marion-build" content="build-one" />';
  document.body.innerHTML = '<textarea aria-label="Message"></textarea><button type="button">Other</button>';
});

afterEach(() => {
  vi.useRealTimers();
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

describe("phone app refresh after a full catch-up", () => {
  it("reloads for a new app build only after typing and sending stop, and saves drafts first", async () => {
    const test = harness("build-two");
    const composer = document.querySelector("textarea");
    composer?.focus();
    composer?.dispatchEvent(new Event("input", { bubbles: true }));
    test.setBusy(true);
    test.resync();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(test.steps).toEqual([]);

    composer?.blur();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(test.steps).toEqual([]);

    test.setBusy(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(test.steps).toEqual(["save-drafts", "reload"]);
    test.stop();
  });

  it("refreshes the app data in place, with no reload, when the build is the same", async () => {
    const test = harness("build-one");
    test.resync();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(test.steps).toEqual(["save-drafts", "refresh-data"]);
    test.stop();
  });
});
