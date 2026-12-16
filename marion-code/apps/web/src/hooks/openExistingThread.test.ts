import { EnvironmentId, ProjectId, ThreadId } from "@marion-code/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  LATE_THREAD_WAIT_MS,
  openExistingThreadInProject,
  type ThreadAvailability,
} from "./openExistingThread";

const environmentId = EnvironmentId.make("environment");
const projectRef = { environmentId, projectId: ProjectId.make("project") };
const threadRef = { environmentId, threadId: ThreadId.make("thread") };
const draftThreadId = ThreadId.make("draft");
const live: ThreadAvailability = { deletedAt: null, archivedAt: null };

function dependencies(input: {
  readonly shell?: ThreadAvailability | null;
  readonly lookedUp?: Promise<ThreadAvailability | null>;
  readonly appears?: Promise<ThreadAvailability | null>;
}) {
  const order: string[] = [];
  const navigateToThread = vi.fn(async () => {
    order.push("thread");
  });
  const openProjectDraft = vi.fn(async () => {
    order.push("draft");
    return { threadId: draftThreadId };
  });
  const lookupThread = vi.fn(() => input.lookedUp ?? Promise.resolve(null));
  const waitForShell = vi.fn(() => input.appears ?? Promise.resolve(null));
  return {
    deps: {
      readShell: () => input.shell ?? null,
      lookupThread,
      waitForShell,
      navigateToThread,
      openProjectDraft,
    },
    order,
    navigateToThread,
    openProjectDraft,
    lookupThread,
    waitForShell,
  };
}

describe("openExistingThreadInProject", () => {
  it("opens a live thread from the shell at once", async () => {
    const test = dependencies({ shell: live });
    await expect(openExistingThreadInProject(projectRef, threadRef, test.deps)).resolves.toEqual({
      threadId: threadRef.threadId,
    });
    expect(test.order).toEqual(["thread"]);
    expect(test.lookupThread).not.toHaveBeenCalled();
  });

  it("opens the thread when the server knows it but the shell does not yet", async () => {
    const test = dependencies({
      lookedUp: Promise.resolve(live),
      appears: new Promise<ThreadAvailability | null>(() => undefined),
    });
    await expect(openExistingThreadInProject(projectRef, threadRef, test.deps)).resolves.toEqual({
      threadId: threadRef.threadId,
    });
    expect(test.order).toEqual(["draft", "thread"]);
  });

  it("shows the project while it waits for a thread registered a moment later", async () => {
    let appear: (thread: ThreadAvailability | null) => void = () => undefined;
    const test = dependencies({
      appears: new Promise<ThreadAvailability | null>((resolve) => {
        appear = resolve;
      }),
    });
    const opened = openExistingThreadInProject(projectRef, threadRef, test.deps);
    await vi.waitFor(() => expect(test.waitForShell).toHaveBeenCalled());
    expect(test.order).toEqual(["draft"]);
    expect(test.waitForShell).toHaveBeenCalledWith(threadRef, LATE_THREAD_WAIT_MS);
    expect(LATE_THREAD_WAIT_MS).toBe(10_000);
    appear(live);
    await expect(opened).resolves.toEqual({ threadId: threadRef.threadId });
    expect(test.order).toEqual(["draft", "thread"]);
  });

  it("stays on the project's draft when the thread never appears", async () => {
    const test = dependencies({});
    await expect(openExistingThreadInProject(projectRef, threadRef, test.deps)).resolves.toEqual({
      threadId: draftThreadId,
    });
    expect(test.order).toEqual(["draft"]);
    expect(test.navigateToThread).not.toHaveBeenCalled();
  });

  it("opens the project's draft when the thread is archived", async () => {
    const test = dependencies({
      shell: { deletedAt: null, archivedAt: "2026-12-01T00:00:00.000Z" },
    });
    await expect(openExistingThreadInProject(projectRef, threadRef, test.deps)).resolves.toEqual({
      threadId: draftThreadId,
    });
    expect(test.order).toEqual(["draft"]);
    expect(test.waitForShell).not.toHaveBeenCalled();
  });

  it("opens the project's draft when the thread is deleted", async () => {
    const test = dependencies({
      lookedUp: Promise.resolve({ deletedAt: "2026-12-01T00:00:00.000Z", archivedAt: null }),
    });
    await expect(openExistingThreadInProject(projectRef, threadRef, test.deps)).resolves.toEqual({
      threadId: draftThreadId,
    });
    expect(test.order).toEqual(["draft"]);
    expect(test.navigateToThread).not.toHaveBeenCalled();
  });
});
