import { EnvironmentId } from "@marion-code/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import type { toastManager } from "./ui/toast";

const { add } = vi.hoisted(() => ({ add: vi.fn<typeof toastManager.add>() }));

vi.mock("./ui/toast", () => ({ toastManager: { add, update: vi.fn(), close: vi.fn() } }));

const environmentId = EnvironmentId.make("environment-1");

describe("recordPromptSent", () => {
  it("never asks for a GitHub star in Marion Code", async () => {
    const { recordPromptSent, startGitHubStarPromptSync } = await import("./GitHubStarPrompt");
    const stopSync = startGitHubStarPromptSync();
    for (let sent = 0; sent < 10; sent++) {
      await expect(recordPromptSent(environmentId)).resolves.toBeUndefined();
    }
    expect(add).not.toHaveBeenCalled();
    expect(stopSync()).toBeUndefined();
  });
});
