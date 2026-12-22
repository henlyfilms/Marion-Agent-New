import type { AgentProviderId, ProviderRuntimeStatus } from "@marion/contracts/ipc";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { STORY_AGENT_STATUS } from "../../../stories/fixtures";
import { createMockMarion } from "../../../stories/mock-marion";
import { FirstRunFlow } from "./FirstRunFlow";

let mock: ReturnType<typeof createMockMarion>;

beforeEach(() => {
  mock = createMockMarion();
  vi.stubGlobal("marion", mock.api);
  vi.stubGlobal("matchMedia", (query: string) => Object.assign(new EventTarget(), { matches: false, media: query }));
});

afterEach(() => {
  cleanup();
  mock.dispose();
  vi.unstubAllGlobals();
});

const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
const runtime = (phase: ProviderRuntimeStatus["phase"]): ProviderRuntimeStatus => ({
  phase,
  progress: null,
  message: null,
  version: null,
});

it("opens the app when the free model downloads after a failed download", async () => {
  const [status, setStatus] = createSignal(runtime("download-error"));
  const [installed, setInstalled] = createSignal(false);
  const save = vi.fn(async (_provider: AgentProviderId) => undefined);
  const download = vi.fn(async () => {
    await pause();
    setStatus(runtime("downloading"));
    await pause();
    setStatus(runtime("ready"));
    setInstalled(true);
  });
  const setup = await mock.api.getSetupState();
  render(() => (
    <FirstRunFlow
      state={setup}
      platform="linux"
      agentStatus={{
        ...STORY_AGENT_STATUS,
        providers: [
          { id: "opencode", state: installed() ? "available" : "not-installed", version: null, message: null },
        ],
      }}
      providerRuntimeStatuses={{ opencode: status() }}
      onDownloadProvider={download}
      onSave={save}
    />
  ));
  const [start] = await screen.findAllByRole("button");
  if (!start) throw new Error("The start button is missing.");
  fireEvent.click(start);
  await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(save).toHaveBeenCalledWith("opencode", null));
});
