import {
  type ClientAgentModelOption,
  DEFAULT_MODEL_DEFAULTS,
  type ModelDefaults,
  type ModelDefaultsChange,
} from "@marion/contracts/ipc";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StaticI18nProvider } from "../../i18n-context";
import { SettingsModelsTab } from "./SettingsModelsTab";
import type { SettingsPort } from "./settings-port";

const LISTED: readonly ClientAgentModelOption[] = ["GPT-6-Luna", "GPT-5.6-Terra"].map((name) => ({
  provider: "codex",
  id: name.toLowerCase(),
  name,
  description: "",
  hidden: false,
  isDefault: false,
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: ["low", "medium", "high"],
}));

const copy = (defaults: ModelDefaults): ModelDefaults => structuredClone(defaults);
let saves: ModelDefaultsChange[];

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  saves = [];
  let stored = copy(DEFAULT_MODEL_DEFAULTS);
  const listeners = new Set<(defaults: ModelDefaults) => void>();
  const port: Pick<SettingsPort, "getModelDefaults" | "setModelDefaults" | "onModelDefaults"> & {
    agent: Pick<SettingsPort["agent"], "listModels">;
  } = {
    getModelDefaults: async () => copy(stored),
    setModelDefaults: async (change) => {
      saves.push(change);
      const codex = { ...stored.providers.codex, ...change.providers?.codex };
      stored = { ...stored, providers: { ...stored.providers, codex } };
      for (const listener of listeners) listener(copy(stored));
      return copy(stored);
    },
    onModelDefaults: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    agent: { listModels: async () => [...LISTED] },
  };
  vi.stubGlobal("marion", port);
  render(() => (
    <StaticI18nProvider locale="en">
      <SettingsModelsTab />
    </StaticI18nProvider>
  ));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openModelList(): Promise<HTMLElement> {
  const trigger = await screen.findByRole("button", { name: /ChatGPT Model/ });
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
  fireEvent.pointerUp(trigger, { button: 0, pointerType: "mouse" });
  fireEvent.click(trigger);
  await screen.findByRole("option", { name: "GPT-6-Luna" });
  return trigger;
}

async function choose(name: string): Promise<void> {
  const option = await screen.findByRole("option", { name });
  fireEvent.pointerDown(option, { button: 0, pointerType: "mouse" });
  fireEvent.pointerUp(option, { button: 0, pointerType: "mouse" });
  fireEvent.click(option);
}

it("keeps the model list open, saves a choice once, and can go back to the default model", async () => {
  const trigger = await openModelList();
  await vi.advanceTimersByTimeAsync(1000);
  flush();
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  expect(saves).toEqual([]);

  await choose("GPT-6-Luna");
  await vi.waitFor(() => expect(trigger).toHaveTextContent("GPT-6-Luna"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(saves).toEqual([{ providers: { codex: { model: "gpt-6-luna" } } }]);

  await openModelList();
  await choose("GPT-6.3 Astra");
  await vi.waitFor(() => expect(trigger).toHaveTextContent("GPT-6.3 Astra"));
  expect(saves).toHaveLength(2);
});
