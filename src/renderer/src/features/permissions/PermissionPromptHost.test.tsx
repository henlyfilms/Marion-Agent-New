import type { MacAccessItem, MacAccessState } from "@marion/contracts/ipc";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { MacAccessRow } from "../settings/MacAccessRow";
import { PermissionPromptHost } from "./PermissionPromptHost";
import {
  confirmBrowserSignIn,
  createPermissionGate,
  ensureMicrophoneExplained,
  explainScreenshotsFolder,
} from "./permission-gate";

function macAccessPort(state: MacAccessState = "not-determined") {
  return {
    accessState: vi.fn(async (_item: MacAccessItem) => state),
    requestItem: vi.fn(async (item: MacAccessItem) => ({ item, status: "granted" as const })),
  };
}

describe("PermissionPromptHost", () => {
  it("explains each Mac access item before macOS asks, and Not now skips the OS call", async () => {
    const gate = createPermissionGate();
    const port = macAccessPort();
    vi.stubGlobal("marion", { macAutomation: port });
    render(() => (
      <>
        <MacAccessRow gate={gate} />
        <PermissionPromptHost gate={gate} />
      </>
    ));

    fireEvent.click(await screen.findByRole("button", { name: "Review access" }));

    expect(await screen.findByRole("alertdialog", { name: "Allow microphone access?" })).toBeVisible();
    expect(screen.getByText("macOS will ask if Marion Agent can use your microphone.")).toBeVisible();
    expect(port.requestItem).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await screen.findByRole("alertdialog", { name: "Allow Accessibility access?" });
    expect(port.requestItem).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("alertdialog", { name: "Allow Screen Recording?" });
    expect(port.requestItem).toHaveBeenCalledTimes(1);
    expect(port.requestItem).toHaveBeenCalledWith("accessibility");

    for (const title of [
      "Allow Screen Recording?",
      ...["Calendar", "Contacts", "Mail", "Notes", "Reminders", "Messages", "Safari"].map(
        (app) => `Allow Marion Agent to control ${app}?`,
      ),
    ]) {
      await screen.findByRole("alertdialog", { name: title });
      fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    }

    expect(
      await screen.findByText(/^Skipped for now: Microphone, Screen Recording, Automation \(Calendar\)/u),
    ).toBeVisible();
    expect(port.requestItem).toHaveBeenCalledTimes(1);
    expect(port.accessState).toHaveBeenCalledTimes(10);
    vi.unstubAllGlobals();
  });

  it("asks for the microphone only after the owner continues, and a skip stops getUserMedia", async () => {
    const gate = createPermissionGate();
    const port = macAccessPort("not-determined");
    render(() => <PermissionPromptHost gate={gate} />);
    const getUserMedia = vi.fn(async () => "stream");
    const startVoice = async () => {
      await ensureMicrophoneExplained(gate, port);
      return getUserMedia();
    };

    const skipped = startVoice();
    await waitFor(() => expect(gate.current()).not.toBeNull());
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    await expect(skipped).rejects.toMatchObject({ name: "NotAllowedError" });
    expect(getUserMedia).not.toHaveBeenCalled();

    const allowed = startVoice();
    await waitFor(() => expect(gate.current()).not.toBeNull());
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await expect(allowed).resolves.toBe("stream");
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("asks nothing when macOS already answered for the microphone", async () => {
    const gate = createPermissionGate();
    await ensureMicrophoneExplained(gate, macAccessPort("granted"));
    await ensureMicrophoneExplained(gate, macAccessPort("denied"));
    expect(gate.current()).toBeNull();
  });

  it("explains the screenshots folder once and remembers Continue", async () => {
    const gate = createPermissionGate();
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    render(() => <PermissionPromptHost gate={gate} />);

    const skipped = explainScreenshotsFolder(gate, storage);
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    await expect(skipped).resolves.toBe(false);

    const allowed = explainScreenshotsFolder(gate, storage);
    await waitFor(() => expect(gate.current()).not.toBeNull());
    await screen.findByRole("alertdialog", { name: "Read your screenshots folder?" });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await expect(allowed).resolves.toBe(true);

    await expect(explainScreenshotsFolder(gate, storage)).resolves.toBe(true);
    expect(gate.current()).toBeNull();
  });
});

describe("contextual sign-in prompt", () => {
  async function signInIfConfirmed(
    gate: ReturnType<typeof createPermissionGate>,
    openExternal: (url: string) => Promise<void>,
    userActivated: boolean,
    providerId = "antigravity",
  ): Promise<void> {
    const confirmed = await confirmBrowserSignIn(gate, { providerId, providerName: "Gemini", userActivated });
    if (confirmed) await openExternal("https://accounts.google.com/o/oauth2/auth");
  }

  it("never opens the browser for a sign-in the owner did not start until they choose to", async () => {
    const gate = createPermissionGate();
    const openExternal = vi.fn(async (_url: string) => undefined);
    render(() => <PermissionPromptHost gate={gate} />);

    const dismissed = signInIfConfirmed(gate, openExternal, false);
    expect(await screen.findByRole("alertdialog", { name: "Sign in to Gemini?" })).toBeVisible();
    expect(screen.getByText("Marion Agent will open your browser to the Gemini sign-in page.")).toBeVisible();
    expect(openExternal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Not Now" }));
    await dismissed;
    expect(openExternal).not.toHaveBeenCalled();

    const confirmed = signInIfConfirmed(gate, openExternal, false);
    await waitFor(() => expect(gate.current()).not.toBeNull());
    fireEvent.click(await screen.findByRole("button", { name: "Open Browser to Sign In" }));
    await confirmed;
    expect(openExternal).toHaveBeenCalledTimes(1);
  });

  it("does not add a second step when the owner clicked Sign in or the provider opens no browser", async () => {
    const gate = createPermissionGate();
    const openExternal = vi.fn(async (_url: string) => undefined);
    await signInIfConfirmed(gate, openExternal, true);
    await signInIfConfirmed(gate, openExternal, false, "opencode");
    expect(gate.current()).toBeNull();
    expect(openExternal).toHaveBeenCalledTimes(2);
  });
});
