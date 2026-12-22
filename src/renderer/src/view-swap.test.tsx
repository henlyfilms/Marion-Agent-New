import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindViewSwapHost, createShownView, holdViewSwap, swapView } from "./view-swap";

interface FakeTransition {
  run: () => Promise<void>;
  skipped: boolean;
}

let transitions: FakeTransition[] = [];
let host: HTMLElement;
let unbind: () => void;

function setReducedMotion(matches: boolean): void {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches }) });
}

beforeEach(() => {
  transitions = [];
  setReducedMotion(false);
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  host = document.createElement("div");
  Object.defineProperty(host, "startViewTransition", {
    configurable: true,
    value: ({ update }: { update: () => Promise<void> }) => {
      const transition: FakeTransition = { run: update, skipped: false };
      transitions.push(transition);
      return {
        ready: Promise.resolve(),
        finished: new Promise(() => undefined),
        skipTransition: () => {
          transition.skipped = true;
        },
      };
    },
  });
  unbind = bindViewSwapHost(() => host);
});

afterEach(() => {
  unbind();
  Reflect.deleteProperty(window, "matchMedia");
  Reflect.deleteProperty(document, "visibilityState");
});

describe("view swap", () => {
  it("keeps the old view until the transition has a picture of it, and joins a second click", async () => {
    const order: string[] = [];
    swapView(() => order.push("first"));
    swapView(() => order.push("second"));
    expect(order).toEqual([]);
    expect(transitions).toHaveLength(1);
    await transitions[0]?.run();
    expect(order).toEqual(["first", "second"]);
  });

  it("stops the running transition when the next view is opened", async () => {
    swapView(() => undefined);
    await transitions[0]?.run();
    swapView(() => undefined);
    expect(transitions[0]?.skipped).toBe(true);
    expect(transitions).toHaveLength(2);
    await transitions[1]?.run();
  });

  it("waits for the first data of the new view", async () => {
    let ready: () => void = () => undefined;
    let shown = false;
    swapView(() => holdViewSwap(new Promise<void>((resolve) => (ready = resolve))));
    const run = transitions[0]?.run().then(() => {
      shown = true;
    });
    await Promise.resolve();
    expect(shown).toBe(false);
    ready();
    await run;
    expect(shown).toBe(true);
  });

  it("also waits for a preview that starts after the first data arrives", async () => {
    let dataReady: () => void = () => undefined;
    let previewReady: () => void = () => undefined;
    let shown = false;
    const data = new Promise<void>((resolve) => (dataReady = resolve)).then(() =>
      holdViewSwap(new Promise<void>((resolve) => (previewReady = resolve))),
    );
    swapView(() => holdViewSwap(data));
    const run = transitions[0]?.run().then(() => {
      shown = true;
    });
    dataReady();
    await data;
    await Promise.resolve();
    expect(shown).toBe(false);
    previewReady();
    await run;
    expect(shown).toBe(true);
  });

  it("changes the view at once with reduced motion", () => {
    setReducedMotion(true);
    const apply = vi.fn();
    swapView(apply);
    expect(apply).toHaveBeenCalledOnce();
    expect(transitions).toHaveLength(0);
  });
});

describe("shown view", () => {
  it("follows the last target when the owner clicks quickly", async () => {
    const [target, setTarget] = createSignal("chat");
    const { shown, dispose } = createRoot((dispose) => ({
      shown: createShownView({ target, same: (left, right) => left === right, area: () => "chat" }),
      dispose,
    }));
    flush();
    setTarget("tasks");
    flush();
    setTarget("sessions");
    flush();
    expect(shown()).toBe("chat");
    await transitions[0]?.run();
    expect(shown()).toBe("sessions");
    dispose();
  });
});
