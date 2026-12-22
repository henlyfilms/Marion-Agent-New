import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMockMarion } from "../../../stories/mock-marion";
import { createWorkflowsController } from "./workflows-controller";
import { desktopWorkflowHost } from "./workflows-port";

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

it("shows the new version after a bot changed the open workflow", async () => {
  const host = desktopWorkflowHost("local");
  let changed: Parameters<typeof host.onChanged>[0] = () => undefined;
  const versions = vi.spyOn(host.workflows, "versions").mockResolvedValue([]);
  const read = host.workflows.get;
  let edits = 0;
  vi.spyOn(host.workflows, "get").mockImplementation(async (workflowId) => {
    const detail = await read(workflowId);
    return { ...detail, revision: detail.revision + edits };
  });
  vi.spyOn(host, "onChanged").mockImplementation((listener) => {
    changed = listener;
    return () => undefined;
  });
  const shown: { controller?: ReturnType<typeof createWorkflowsController> } = {};
  render(() => {
    shown.controller = createWorkflowsController(host);
    return null;
  });
  await waitFor(() => expect(shown.controller?.detail()).toBeTruthy());
  const before = shown.controller?.detail();
  if (!before) throw new Error("No workflow is open.");
  expect(shown.controller?.props.versions).toHaveLength(0);
  edits = 1;
  versions.mockResolvedValue([
    { id: "v2", at: "2026-01-02T00:00:00.000Z", kind: "auto", revision: before.revision + 1 },
  ]);
  changed(before.summary.id, "bot");
  await waitFor(() => expect(shown.controller?.detail()?.revision).toBe(before.revision + 1), { timeout: 3000 });
  await waitFor(() => expect(shown.controller?.props.versions).toHaveLength(1));
});
