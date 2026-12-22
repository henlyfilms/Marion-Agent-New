import type { ClientAgentSummary, HostAnalyticsInput } from "@marion/contracts/ipc";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StoryAppProviders } from "../../../stories/conversation-story-support";
import { createMockMarion } from "../../../stories/mock-marion";
import { mockHostAnalytics } from "../../preview/mock-agent-analytics";
import { AgentsProvider } from "../agents/agents-context";
import { PresenceProvider } from "../team/team-context";
import { AgentUsagePanel } from "./AgentUsagePanel";
import type { UsagePort } from "./usage-port";

const asked: HostAnalyticsInput[] = [];
let agents: ClientAgentSummary[] = [];
let port: UsagePort;
let mock: ReturnType<typeof createMockMarion>;

beforeEach(async () => {
  mock = createMockMarion();
  vi.stubGlobal("marion", mock.api);
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), { matches: query.includes("prefers-reduced-motion"), media: query }),
  );
  agents = await mock.api.agent.listAgents("local");
  asked.length = 0;
  port = {
    billing: mock.api.billing,
    openUrl: mock.api.openUrl,
    agent: {
      getHostAnalytics: async (input) => {
        asked.push(input);
        return mockHostAnalytics(input, agents);
      },
      listAgents: async () => agents,
      onScopedEvent: () => () => {},
    },
  };
});

afterEach(() => {
  cleanup();
  mock.dispose();
  vi.unstubAllGlobals();
});

function open(serverId: string, agentId?: string) {
  asked.length = 0;
  render(() => (
    <StoryAppProviders>
      <PresenceProvider>
        <AgentsProvider>
          <AgentUsagePanel serverId={serverId} hostName="This Mac" agentId={agentId} onBack={vi.fn()} port={port} />
        </AgentsProvider>
      </PresenceProvider>
    </StoryAppProviders>
  ));
}

async function chooseAgent(name: string) {
  const trigger = document.querySelector<HTMLElement>(".usage-crumbs .usage-crumb-select[aria-haspopup=listbox]");
  if (!trigger) throw new Error("The agent filter is missing.");
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.keyUp(trigger, { key: "Enter" });
  const option = await screen.findByRole("option", { name });
  option.focus();
  fireEvent.keyDown(option, { key: "Enter" });
  fireEvent.keyUp(option, { key: "Enter" });
}

it("keeps the agent filter, the metric and the period of each server when the page opens again", async () => {
  const agent = agents[0];
  if (!agent) throw new Error("The mock has no agent.");
  open("kept");
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]?.agentId).toBeUndefined();
  await chooseAgent(agent.name);
  await waitFor(() => expect(asked.at(-1)?.agentId).toBe(agent.id));
  fireEvent.click(await screen.findByRole("tab", { name: "Tokens" }));
  fireEvent.click(screen.getByRole("tab", { name: "1 year" }));
  await waitFor(() => expect(asked.at(-1)?.startDate).not.toBe(asked[0]?.startDate));
  fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
  await waitFor(() => expect(screen.getByRole("tab", { name: "Limits" })).toHaveAttribute("aria-selected", "true"));
  cleanup();

  open("kept");
  await waitFor(() => expect(asked[0]?.agentId).toBe(agent.id));
  expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByRole("tab", { name: "Tokens" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: "1 year" })).toHaveAttribute("aria-selected", "true");
  cleanup();

  open("other");
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]?.agentId).toBeUndefined();
  cleanup();

  agents = agents.filter((other) => other.id !== agent.id);
  open("kept");
  await waitFor(() => expect(asked.at(-1)?.agentId).toBeUndefined());
});

it("requests only the selected machine's agent filter when the machine changes in place", async () => {
  const agent = agents[0];
  if (!agent) throw new Error("The mock has no agent.");
  const requests = vi.spyOn(port.agent, "getHostAnalytics");
  const [serverId, switchServer] = createSignal("room-a");
  render(() => (
    <StoryAppProviders>
      <PresenceProvider>
        <AgentsProvider>
          <AgentUsagePanel serverId={serverId()} hostName="Machine" onBack={vi.fn()} port={port} />
        </AgentsProvider>
      </PresenceProvider>
    </StoryAppProviders>
  ));
  await waitFor(() => expect(asked).toHaveLength(1));
  await chooseAgent(agent.name);
  await waitFor(() => expect(asked.at(-1)?.agentId).toBe(agent.id));
  fireEvent.click(screen.getByRole("tab", { name: "Tokens" }));
  switchServer("room-b");
  await waitFor(() => expect(asked.at(-1)?.agentId).toBeUndefined());
  switchServer("room-a");
  await waitFor(() => expect(asked.at(-1)?.agentId).toBe(agent.id));
  expect(requests.mock.calls.map(([range, host]) => [host, range.agentId])).toEqual([
    ["room-a", undefined],
    ["room-a", agent.id],
    ["room-b", undefined],
    ["room-a", agent.id],
  ]);
  expect(screen.getByRole("tab", { name: "Tokens" })).toHaveAttribute("aria-selected", "true");
});

it.each([
  [1, 2, "1 message from you · 2 completed replies"],
  [4, 1, "4 messages from you · 1 completed reply"],
  [0, 0, "0 messages from you · 0 completed replies"],
] as const)("counts %i messages and %i replies independently", async (userMessages, assistantMessages, label) => {
  port.agent.getHostAnalytics = async (input) => {
    const result = mockHostAnalytics(input, agents);
    return { ...result, totals: { ...result.totals, userMessages, assistantMessages } };
  };
  open(`counts-${userMessages}-${assistantMessages}`);
  expect(await screen.findByText(label)).toBeVisible();
});
