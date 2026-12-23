import type { BillingOverview } from "@marion/contracts/ipc";
import { flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMockMarion } from "../../../stories/mock-marion";
import { BILLING_REFRESH_MS, createBillingController } from "./billing-controller";
import type { UsagePort } from "./usage-port";

let mock: ReturnType<typeof createMockMarion>;
let port: UsagePort;
let visibility: DocumentVisibilityState;
let stop: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  mock = createMockMarion();
  port = { billing: { ...mock.api.billing }, agent: mock.api.agent, openUrl: mock.api.openUrl };
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  stop?.();
  stop = undefined;
  mock.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function showWindow(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

function countReads() {
  const read = vi.spyOn(port.billing, "overview");
  return () => read.mock.calls.filter(([input]) => input.refresh).length;
}

async function settle() {
  await vi.advanceTimersByTimeAsync(0);
  flush();
}

function heldOverview() {
  const answers: ((overview: BillingOverview) => void)[] = [];
  vi.spyOn(port.billing, "overview").mockImplementation(({ refresh }) =>
    refresh ? new Promise((resolve) => answers.push(resolve)) : mock.api.billing.overview({ refresh }),
  );
  return answers;
}

it("reads nothing before the billing page opens", async () => {
  const reads = countReads();
  createBillingController(() => port);
  await vi.advanceTimersByTimeAsync(BILLING_REFRESH_MS * 3);
  expect(reads()).toBe(0);
});

it("reads when it opens, then each 5 minutes, and stops at once when it closes", async () => {
  const reads = countReads();
  stop = createBillingController(() => port).watch();
  await settle();
  expect(reads()).toBe(1);
  await vi.advanceTimersByTimeAsync(BILLING_REFRESH_MS - 1);
  expect(reads()).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(reads()).toBe(2);
  await vi.advanceTimersByTimeAsync(BILLING_REFRESH_MS);
  expect(reads()).toBe(3);
  stop();
  await vi.advanceTimersByTimeAsync(BILLING_REFRESH_MS * 3);
  showWindow("hidden");
  showWindow("visible");
  await settle();
  expect(reads()).toBe(3);
  expect(vi.getTimerCount()).toBe(0);
});

it("stops while the window is hidden and reads again when it shows", async () => {
  const reads = countReads();
  stop = createBillingController(() => port).watch();
  await settle();
  showWindow("hidden");
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(BILLING_REFRESH_MS * 3);
  expect(reads()).toBe(1);
  showWindow("visible");
  await settle();
  expect(reads()).toBe(2);
  await vi.advanceTimersByTimeAsync(BILLING_REFRESH_MS);
  expect(reads()).toBe(3);
});

it("does not read when it opens in a hidden window", async () => {
  visibility = "hidden";
  const reads = countReads();
  stop = createBillingController(() => port).watch();
  await vi.advanceTimersByTimeAsync(BILLING_REFRESH_MS * 2);
  expect(reads()).toBe(0);
  showWindow("visible");
  await settle();
  expect(reads()).toBe(1);
});

it("never runs two reads at once, and reads again after a key that it got during a read", async () => {
  const answers = heldOverview();
  const billing = createBillingController(() => port);
  stop = billing.watch();
  await vi.advanceTimersByTimeAsync(BILLING_REFRESH_MS * 2);
  expect(answers).toHaveLength(1);
  await billing.actions.saveKey({ provider: "openai-api", key: "test-key" });
  answers[0]?.(await mock.api.billing.overview({ refresh: false }));
  await settle();
  expect(answers).toHaveLength(2);
  answers[1]?.(await mock.api.billing.overview({ refresh: false }));
  await settle();
  expect(answers).toHaveLength(2);
  expect(billing.state.refreshing).toBe(false);
});

it("keeps both bots when two switches change at the same time", async () => {
  const billing = createBillingController(() => port);
  stop = billing.watch();
  await settle();
  await Promise.all([billing.actions.setAgent("one", true), billing.actions.setAgent("two", true)]);
  flush();
  expect(billing.state.overview?.agentIds).toEqual(["one", "two"]);
  await billing.actions.setAgent("one", false);
  flush();
  expect(billing.state.overview?.agentIds).toEqual(["two"]);
});

it("keeps the last data and says so when a read fails", async () => {
  const billing = createBillingController(() => port);
  stop = billing.watch();
  await settle();
  vi.spyOn(port.billing, "overview").mockRejectedValue(new Error("offline"));
  await billing.actions.refresh();
  flush();
  expect(billing.state.failed).toBe(true);
  expect(billing.state.overview?.payments.length).toBeGreaterThan(0);
  expect(billing.state.refreshing).toBe(false);
});
