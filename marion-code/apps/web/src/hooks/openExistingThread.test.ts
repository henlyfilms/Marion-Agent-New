import { EnvironmentId, ProjectId, ThreadId } from "@marion-code/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  LATE_THREAD_WAIT_MS,
  LISTED_THREAD_WAIT_MS,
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

  it("takes an archived thread out of the archive when the request asks for it", async () => {
    const archived = { deletedAt: null, archivedAt: "2026-12-01T00:00:00.000Z" };
    const test = dependencies({
      lookedUp: Promise.resolve(archived),
      appears: Promise.resolve(live),
    });
    const unarchiveThread = vi.fn(async () => {
      test.order.push("unarchive");
      return true;
    });
    await expect(
      openExistingThreadInProject(projectRef, threadRef, { ...test.deps, unarchiveThread }),
    ).resolves.toEqual({ threadId: threadRef.threadId });
    expect(unarchiveThread).toHaveBeenCalledWith(threadRef);
    expect(test.order).toEqual(["unarchive", "thread"]);

    const refused = dependencies({ lookedUp: Promise.resolve(archived) });
    await expect(
      openExistingThreadInProject(projectRef, threadRef, {
        ...refused.deps,
        unarchiveThread: async () => false,
      }),
    ).resolves.toBeNull();
    expect(refused.order).toEqual([]);
  });

  // regression: a click on a thread archived a moment ago opened the project's draft.
  it("unarchives a thread that the lookup shows as live but the list does not have", async () => {
    const test = dependencies({ lookedUp: Promise.resolve(live) });
    const unarchiveThread = vi.fn(async () => true);
    await openExistingThreadInProject(projectRef, threadRef, { ...test.deps, unarchiveThread });
    expect(test.waitForShell).toHaveBeenNthCalledWith(1, threadRef, LISTED_THREAD_WAIT_MS);
    expect(unarchiveThread).toHaveBeenCalledWith(threadRef);
    expect(test.order).toEqual(["thread"]);
  });

  it("does not unarchive a live or a deleted thread", async () => {
    const unarchiveThread = vi.fn(async () => true);
    const late = dependencies({
      lookedUp: Promise.resolve(live),
      appears: Promise.resolve(live),
    });
    await openExistingThreadInProject(projectRef, threadRef, { ...late.deps, unarchiveThread });
    expect(late.order).toEqual(["draft", "thread"]);
    const open = dependencies({ shell: live });
    await openExistingThreadInProject(projectRef, threadRef, { ...open.deps, unarchiveThread });
    expect(open.order).toEqual(["thread"]);
    const deleted = dependencies({
      lookedUp: Promise.resolve({ deletedAt: "2026-12-01T00:00:00.000Z", archivedAt: null }),
    });
    await openExistingThreadInProject(projectRef, threadRef, { ...deleted.deps, unarchiveThread });
    expect(deleted.order).toEqual(["draft"]);
    expect(unarchiveThread).not.toHaveBeenCalled();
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
