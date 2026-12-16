import type { ProviderRuntimeStatus } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import {
  PROVIDER_UPDATE_OFFER_MS,
  type ProviderUpdate,
  type ProviderUpdatePresentation,
  providerUpdateNoticeDuration,
  providerUpdatesWaiting,
} from "./provider-update";

function presentation(state: Partial<ProviderUpdatePresentation>): ProviderUpdatePresentation {
  return {
    updatable: true,
    busy: false,
    failed: false,
    actionLabel: "Update",
    title: "Claude update available",
    detail: "v1.0.0 → v1.0.1",
    progress: null,
    ...state,
  };
}

function update(
  name: string,
  runtime: Partial<ProviderRuntimeStatus>,
  availableVersion: string | null,
): ProviderUpdate {
  return {
    provider: "claude",
    name,
    runtime: { phase: "ready", progress: null, message: null, version: "1.0.0", ...runtime },
    availableVersion,
  };
}

describe("providerUpdateNoticeDuration", () => {
  it("hides an update offer after ten seconds", () => {
    expect(PROVIDER_UPDATE_OFFER_MS).toBe(10_000);
    expect(providerUpdateNoticeDuration(presentation({}))).toBe(10_000);
  });

  it("keeps the notice while the update runs or after it fails", () => {
    expect(providerUpdateNoticeDuration(presentation({ updatable: false, busy: true }))).toBe(Number.POSITIVE_INFINITY);
    expect(providerUpdateNoticeDuration(presentation({ busy: true }))).toBe(Number.POSITIVE_INFINITY);
    expect(providerUpdateNoticeDuration(presentation({ failed: true }))).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("providerUpdatesWaiting", () => {
  it("keeps only providers with a newer version to install", () => {
    const waiting = update("Claude", {}, "1.0.1");
    const current = update("Codex", {}, "1.0.0");
    const unknown = update("Gemini", {}, null);
    const installing = update("Grok", { phase: "downloading" }, "1.0.1");
    expect(providerUpdatesWaiting([waiting, current, unknown, installing])).toEqual([waiting]);
  });
});
