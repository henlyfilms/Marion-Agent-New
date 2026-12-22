import type { Mission, Routine } from "@marion/contracts/ipc";
import type { AgentProfile } from "@marion/ui/data";
import type { AgentInstructionsCalls } from "@marion/ui/features/conversation/AgentInstructionsView";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal, flush, Show } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { STORY_AGENT, STORY_AGENT_STATUS, STORY_MODELS, storyRuntimeSettings } from "../../../stories/fixtures";
import { createMockMarion } from "../../../stories/mock-marion";
import { requestMissionsOpen } from "../missions/mission-open-request";
import AgentSettingsPanel from "./AgentSettingsPanel";
import { createLeaveGuards } from "./detail-leave-guard";

const OTHER: AgentProfile = { ...STORY_AGENT, id: "other-bot", name: "Other" };
const ROUTINE: Routine = {
  id: "daily",
  agentId: STORY_AGENT.id,
  name: "Daily report",
  instruction: "Write the report",
  active: true,
  timezone: "UTC",
  trigger: {
    id: "daily-trigger",
    routineId: "daily",
    schedule: { kind: "daily", time: "09:00" },
    nextRunAt: "2099-01-01T09:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const MISSION: Mission = {
  id: "launch",
  agentId: STORY_AGENT.id,
  objective: "Launch the site",
  criteria: [{ id: "c1", text: "The site is live", evidence: null, closedAt: null }],
  deadline: "2099-01-01T00:00:00.000Z",
  budget: { kind: "tokens", limit: 2_000_000 },
  state: "draft",
  proposedBy: "owner",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  startedAt: null,
  endedAt: null,
  spent: { tokens: 0, planPercent: 0 },
  turns: 0,
  turnsWithoutProgress: 0,
  nextTurnAt: null,
  ending: null,
  blockedReason: null,
  lastNote: null,
};

let mock: ReturnType<typeof createMockMarion>;
let serverCount = 0;

beforeEach(() => {
  serverCount += 1;
  mock = createMockMarion({ routines: { [STORY_AGENT.id]: [ROUTINE] }, missions: [MISSION] });
  vi.stubGlobal("marion", mock.api);
  vi.stubGlobal("matchMedia", (query: string) => Object.assign(new EventTarget(), { matches: false, media: query }));
});

afterEach(() => {
  cleanup();
  mock.dispose();
  vi.unstubAllGlobals();
});

function openPanel(instructions?: AgentInstructionsCalls) {
  const guards = createLeaveGuards();
  const serverId = `server-${serverCount}`;
  const [shown, setShown] = createSignal(true);
  const [agent, setAgent] = createSignal<AgentProfile>(STORY_AGENT);
  render(() => (
    <Show when={shown()}>
      <AgentSettingsPanel
        localHost
        skillsServerId={serverId}
        agent={agent()}
        runtimeSettings={storyRuntimeSettings(agent())}
        agentStatus={STORY_AGENT_STATUS}
        modelOptions={STORY_MODELS}
        working={false}
        maxWidth={() => 640}
        onClose={() => setShown(false)}
        onWidthChange={() => undefined}
        onUpdateAgent={async () => undefined}
        onUpdateRuntimeSettings={async () => true}
        onSetAgentAvatar={async () => undefined}
        instructionsFile={instructions}
        registerLeaveGuard={guards.register}
      />
    </Show>
  ));
  const change = (run: () => void) => {
    run();
    flush();
  };
  return {
    guards,
    leaveTab: () => change(() => setShown(false)),
    returnToTab: () => change(() => setShown(true)),
    show: (next: AgentProfile) => change(() => setAgent(next)),
  };
}

async function press(name: string | RegExp): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name }));
  flush();
}

async function type(label: string, value: string): Promise<void> {
  fireEvent.input(await screen.findByRole("textbox", { name: label }), { target: { value } });
  flush();
}

async function editRoutine(name: string): Promise<void> {
  await press(/^Routines/);
  await press(/Daily report/);
  await type("Name", name);
}

it("keeps an unsaved routine for its own bot when the owner opens another tab or another bot", async () => {
  const panel = openPanel();
  await editRoutine("Typed name");
  panel.leaveTab();
  panel.returnToTab();
  expect(await screen.findByDisplayValue("Typed name")).toBeTruthy();
  expect(screen.getByText("These changes are not saved yet.")).toBeTruthy();

  panel.show(OTHER);
  await waitFor(() => expect(screen.queryByDisplayValue("Typed name")).toBeNull());
  panel.show(STORY_AGENT);
  expect(await screen.findByDisplayValue("Typed name")).toBeTruthy();

  await press("Save");
  await waitFor(() => expect(screen.queryByText("These changes are not saved yet.")).toBeNull());
  expect((await mock.api.agent.listRoutines(STORY_AGENT.id))[0]?.name).toBe("Typed name");
  panel.leaveTab();
  panel.returnToTab();
  await screen.findByRole("button", { name: /^Routines/ });
  expect(screen.queryByDisplayValue("Typed name")).toBeNull();
});

it("checks a kept routine against the saved copy before it saves", async () => {
  const panel = openPanel();
  await editRoutine("Typed name");
  panel.leaveTab();
  await mock.api.agent.updateRoutine({
    agentId: STORY_AGENT.id,
    routineId: "daily",
    instruction: "New instruction from the bot",
  });
  const list = vi.spyOn(mock.api.agent, "listRoutines").mockRejectedValue(new Error("The list is not ready."));
  panel.returnToTab();
  expect(await screen.findByText("The list is not ready.")).toBeTruthy();
  await press("Save");
  await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(1));
  list.mockRestore();
  expect((await mock.api.agent.listRoutines(STORY_AGENT.id))[0]?.name).toBe("Daily report");
  await press("Save");
  await waitFor(async () =>
    expect((await mock.api.agent.listRoutines(STORY_AGENT.id))[0]).toMatchObject({
      name: "Typed name",
      instruction: "New instruction from the bot",
    }),
  );
});

it("forgets a routine draft that the owner erased", async () => {
  const panel = openPanel();
  await press(/^Routines/);
  await screen.findByRole("button", { name: /Daily report/ });
  await press(/New routine|Create routine|Add routine/);
  await type("Name", "abc");
  await type("Name", "");
  panel.leaveTab();
  panel.returnToTab();
  await screen.findByRole("button", { name: /^Routines/ });
  expect(screen.queryByText("These changes are not saved yet.")).toBeNull();
});

it("does not bring back a routine that the owner deleted while the tab was closed", async () => {
  const panel = openPanel();
  await editRoutine("Typed name");
  let finish: () => void = () => undefined;
  const remove = mock.api.agent.deleteRoutine;
  vi.spyOn(mock.api.agent, "deleteRoutine").mockImplementation(async (input) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return remove(input);
  });
  await press("Delete");
  await press("Delete now");
  panel.leaveTab();
  panel.returnToTab();
  await screen.findByRole("button", { name: /^Routines/ });
  expect(screen.queryByDisplayValue("Typed name")).toBeNull();
  finish();
  await waitFor(async () => expect(await mock.api.agent.listRoutines(STORY_AGENT.id)).toEqual([]));
});

it("forgets an unsaved routine after the owner discards it", async () => {
  const panel = openPanel();
  await editRoutine("Typed name");
  panel.guards.leave(panel.leaveTab);
  flush();
  await press("Discard changes");
  panel.returnToTab();
  await press(/^Routines/);
  await press(/Daily report/);
  expect(await screen.findByDisplayValue("Daily report")).toBeTruthy();
});

it("tells the owner when the routine changed or was deleted while the text was not saved", async () => {
  const panel = openPanel();
  await editRoutine("Typed name");
  panel.leaveTab();
  await mock.api.agent.updateRoutine({
    agentId: STORY_AGENT.id,
    routineId: "daily",
    name: "Name from the bot",
    instruction: "New instruction from the bot",
  });
  panel.returnToTab();
  expect(await screen.findByText(/This routine changed while you edited it/)).toBeTruthy();
  expect(screen.getByDisplayValue("Typed name")).toBeTruthy();
  expect(screen.getByDisplayValue("New instruction from the bot")).toBeTruthy();

  panel.leaveTab();
  await mock.api.agent.deleteRoutine({ agentId: STORY_AGENT.id, routineId: "daily" });
  panel.returnToTab();
  expect(await screen.findByText(/This routine was deleted while you edited it/)).toBeTruthy();
  await press("Save");
  await waitFor(async () =>
    expect((await mock.api.agent.listRoutines(STORY_AGENT.id)).map((routine) => routine.name)).toEqual(["Typed name"]),
  );
});

it("keeps an unsaved mission and tells the owner when the mission changed", async () => {
  const panel = openPanel();
  requestMissionsOpen(STORY_AGENT.id);
  flush();
  await press("Edit");
  await type("Objective", "Typed goal");
  panel.leaveTab();
  panel.returnToTab();
  expect(await screen.findByDisplayValue("Typed goal")).toBeTruthy();
  expect(await screen.findByText("These changes are not saved yet.")).toBeTruthy();
  panel.leaveTab();
  await mock.api.missions.update({ missionId: "launch", objective: "Goal from the bot" });
  panel.returnToTab();
  expect(await screen.findByText(/This mission changed while you edited it/)).toBeTruthy();
  expect(screen.getByDisplayValue("Typed goal")).toBeTruthy();
  await press("Cancel");
  panel.leaveTab();
  panel.returnToTab();
  await screen.findByRole("button", { name: /^Routines/ });
  expect(screen.queryByDisplayValue("Typed goal")).toBeNull();
});

it("shows missions from a link above open routines, and asks first when a routine is not saved", async () => {
  openPanel();
  await press(/^Routines/);
  requestMissionsOpen(STORY_AGENT.id);
  flush();
  expect(await screen.findByRole("heading", { name: "Missions" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Routines" })).toBeNull();

  await press("Back to bot settings");
  await editRoutine("Typed name");
  requestMissionsOpen(STORY_AGENT.id);
  flush();
  expect(await screen.findByRole("alertdialog")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Missions" })).toBeNull();
  await press("Discard changes");
  expect(await screen.findByRole("heading", { name: "Missions" })).toBeTruthy();
});

it("asks before Escape discards typed instructions, and keeps them for another tab", async () => {
  let text = "Old rules";
  const file = () => ({ fileName: "AGENTS.md" as const, exists: true, text });
  const save = vi.fn(async (_agentId: string, next: string, expected: string) => {
    if (expected !== text) throw new Error("changed");
    text = next;
    return file();
  });
  const panel = openPanel({
    read: async () => file(),
    save,
    watch: () => () => undefined,
    openLink: () => undefined,
  });
  const field = () => screen.findByRole("textbox", { name: "Agent instructions" });
  await press("Instructions");
  await press("Edit instructions");
  fireEvent.input(await field(), { target: { value: "Typed rules" } });
  flush();
  fireEvent.keyDown(await field(), { key: "Escape" });
  flush();
  await press("Keep editing");
  panel.leaveTab();
  panel.returnToTab();
  expect(await screen.findByDisplayValue("Typed rules")).toBeTruthy();
  expect(screen.getByText("These changes are not saved yet.")).toBeTruthy();

  panel.leaveTab();
  text = "Rules from the bot";
  panel.returnToTab();
  expect(await screen.findByText(/The agent changed its instructions while you edited them/)).toBeTruthy();
  await press("Save");
  await waitFor(() => expect(text).toBe("Typed rules"));

  await press("Edit instructions");
  fireEvent.input(await field(), { target: { value: "More rules" } });
  flush();
  fireEvent.keyDown(await field(), { key: "Escape" });
  flush();
  await press("Discard changes");
  await press("Edit instructions");
  expect(await screen.findByDisplayValue("Typed rules")).toBeTruthy();
  expect(save).toHaveBeenCalledTimes(1);
});

it("keeps instructions that the owner types during a save, and asks again before it closes", async () => {
  let text = "Old rules";
  const file = () => ({ fileName: "AGENTS.md" as const, exists: true, text });
  let finish: () => void = () => undefined;
  const panel = openPanel({
    read: async () => file(),
    save: (_agentId, next) =>
      new Promise((resolve) => {
        finish = () => {
          text = next;
          resolve(file());
        };
      }),
    watch: () => () => undefined,
    openLink: () => undefined,
  });
  const field = () => screen.findByRole("textbox", { name: "Agent instructions" });
  const write = async (value: string) => {
    fireEvent.input(await field(), { target: { value } });
    flush();
  };
  await press("Instructions");
  await press("Edit instructions");
  await write("One");
  await press("Save");
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await write("One two");
  finish();
  await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled());
  expect(text).toBe("One");
  expect(await screen.findByDisplayValue("One two")).toBeTruthy();
  fireEvent.keyDown(await field(), { key: "Escape" });
  flush();
  await press("Keep editing");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await press("Save");
  panel.guards.leave(panel.leaveTab);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  finish();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
  expect(text).toBe("One two");
});
