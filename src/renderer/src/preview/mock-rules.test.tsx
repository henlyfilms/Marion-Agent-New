import { afterEach, beforeEach, expect, it } from "vitest";
import { createMockMarion } from "../../stories/mock-marion";

const HOUR = 3_600_000;
let mock: ReturnType<typeof createMockMarion>;

beforeEach(() => {
  mock = createMockMarion();
});

afterEach(() => mock.dispose());

const later = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
const mission = (deadline: string) => ({
  agentId: "chief",
  objective: "Launch the site",
  criteria: ["The site is live"],
  deadline,
  budget: { kind: "tokens" as const, limit: 2_000_000 },
});

it("refuses a mission deadline that the host refuses", async () => {
  const { missions } = mock.api;
  await expect(missions.create(mission(later(-1)))).rejects.toThrow();
  await expect(missions.create(mission(later(8 * 24)))).rejects.toThrow();
  const made = await missions.create(mission(later(2)));
  await expect(missions.update({ missionId: made.id, deadline: later(-1) })).rejects.toThrow();
});

it("keeps an idle task recorder idle, and removes the field of an undone step", async () => {
  const { taskTeach } = mock.api;
  expect((await taskTeach.pause()).phase).toBe("idle");
  await taskTeach.start({ surface: "linux", agentId: "chief" });
  await expect(taskTeach.start({ surface: "linux", agentId: "sales" })).rejects.toThrow();
  await taskTeach.undo();
  expect((await taskTeach.undo()).parameters).toEqual([]);
});

it("keeps the last run of a renamed workflow and one version for each revision", async () => {
  const { workflows } = mock.api;
  const { summary } = await workflows.create({ title: "Report" });
  await workflows.startRun({ workflowId: summary.id, requestId: "one" });
  await workflows.startRun({ workflowId: summary.id, requestId: "two" });
  expect(await workflows.versions(summary.id)).toHaveLength(1);
  expect((await workflows.rename({ workflowId: summary.id, title: "Weekly report" })).lastRun).not.toBeNull();
});

it("gives each browser tab its own id", async () => {
  const { browser } = mock.api;
  await browser.open({ url: "https://example.com/1" });
  await browser.open({ url: "https://example.com/2" });
  const [first] = await browser.listTabs();
  if (!first) throw new Error("No tab is open.");
  await browser.close(first.id);
  await browser.open({ url: "https://example.com/3" });
  const ids = (await browser.listTabs()).map((tab) => tab.id);
  expect(new Set(ids).size).toBe(ids.length);
});

it("plans the next run of a routine from its schedule", async () => {
  const made = await mock.api.agent.createRoutine({
    agentId: "chief",
    name: "Report",
    instruction: "Write the report",
    active: true,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  expect(made.trigger.nextRunAt).toMatch(/T09:00:00\.000Z$/u);
  const changed = await mock.api.agent.updateRoutine({
    agentId: "chief",
    routineId: made.id,
    schedule: { kind: "daily", time: "17:30" },
  });
  expect(changed.trigger.nextRunAt).toMatch(/T17:30:00\.000Z$/u);
});

it("keeps the changes in the learning and notification settings", async () => {
  const { learning, notifications } = mock.api;
  const before = await learning.overview();
  if (!before) throw new Error("There is no learning overview.");
  await learning.setSettings({ ...before.settings, consolidation: false });
  const [revision] = before.history;
  if (!revision) throw new Error("There is no revision.");
  expect(await learning.undo({ revisionId: revision.id })).toEqual({ ok: true });
  expect(await learning.undo({ revisionId: revision.id })).toEqual({ ok: false, reason: "decided" });
  expect((await learning.overview())?.settings.consolidation).toBe(false);
  await notifications.setPreference({ desktopNotifications: false, messagePreview: true });
  expect((await notifications.getPreference()).desktopNotifications).toBe(false);
});
