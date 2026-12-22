import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StoryAppProviders } from "../../../stories/conversation-story-support";
import { createMockMarion } from "../../../stories/mock-marion";
import { SettingsConnectionsTab } from "./SettingsConnectionsTab";
import { SettingsTeamTab } from "./SettingsTeamTab";

let mock: ReturnType<typeof createMockMarion>;

beforeEach(() => {
  mock = createMockMarion();
  vi.stubGlobal("marion", mock.api);
  vi.stubGlobal("matchMedia", (query: string) => Object.assign(new EventTarget(), { matches: false, media: query }));
});

afterEach(() => {
  cleanup();
  mock.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const connections = () =>
  render(() => (
    <StoryAppProviders>
      <SettingsConnectionsTab />
    </StoryAppProviders>
  ));

async function retryIn(text: string): Promise<void> {
  const message = await screen.findByText(text);
  const alert = message.closest<HTMLElement>('[role="alert"]');
  if (!alert) throw new Error("The message is not an alert.");
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.queryByText(text)).toBeNull());
}

it("keeps the other connections when Marion Life cannot be read", async () => {
  vi.spyOn(mock.api.marionLife, "get").mockRejectedValueOnce(new Error(""));
  connections();
  expect(await screen.findByText("Messaging apps")).toBeInTheDocument();
  await retryIn("Marion Agent could not read the Marion Life connection. Try again.");
});

it("offers Try again for the messaging apps and the webhook relay", async () => {
  vi.spyOn(mock.api.messagingGateways, "list").mockRejectedValueOnce(new Error(""));
  vi.spyOn(mock.api.webhookRelay, "getStatus").mockRejectedValueOnce(new Error(""));
  connections();
  await retryIn("Marion Agent could not read the messaging apps. Try again.");
  await retryIn("Marion Agent could not read the webhook relay. Try again.");
});

it("offers Try again for the team memories and skills", async () => {
  vi.spyOn(mock.api, "getUniversalMemories").mockRejectedValueOnce(new Error(""));
  vi.spyOn(mock.api, "getUniversalSkills").mockRejectedValueOnce(new Error(""));
  render(() => (
    <StoryAppProviders>
      <SettingsTeamTab />
    </StoryAppProviders>
  ));
  await retryIn("Marion Agent could not read the team memories. Try again.");
  await retryIn("Marion Agent could not read the team skills. Try again.");
});
